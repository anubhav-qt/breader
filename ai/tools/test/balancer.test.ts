import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Rung, Sized } from '../balancer.ts';
import { answerByModel, answerWith, calls } from './nvidia.ts';

/*
 * The balancer in virtual time: NVIDIA is a script (nvidia.ts) and the clock moves only when the
 * test moves it, so an hour of backing off takes a moment. Math.random is pinned at 0.5, which
 * makes every jitter exactly 1, so the waits can be checked to the second.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { Balancer } = await import('../balancer.ts');
const { jitter } = await import('../cooling.ts');
const { memory } = await import('../memory.ts');
const { newJob, runIn, Stopped } = await import('../jobs.ts');

/** Rungs with names of their own, since every Balancer in a process shares a model's state. */
let made = 0;
function rungs() {
  made++;
  const kimi: Rung = { model: `test/kimi-${made}`, name: `kimi-${made}`, maxTokens: 100, maxInFlight: 2, primary: true };
  const nemo: Rung = { model: `test/nemo-${made}`, name: `nemo-${made}`, maxTokens: 100, maxInFlight: 2 };
  return { kimi, nemo };
}

const patient = { waitForTopS: 300, strikesToFall: 3, maxTries: Infinity, patient: true };
const ask = [{ role: 'user' as const, content: 'hello' }];
const who = (r: Rung) => calls.filter((c) => c.model === r.model).length;

function virtualTime(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  t.mock.method(Math, 'random', () => 0.5);
}

/** Lets a call run, a virtual second at a time, for up to `limitS`, and says how long it took. */
async function run<T>(t: TestContext, p: Promise<T>, limitS = 20_000) {
  const t0 = Date.now();
  let settled = false;
  let value: T | undefined;
  let error: Error | undefined;
  p.then(
    (v) => { value = v; settled = true; },
    (e: Error) => { error = e; settled = true; },
  );
  for (let s = 0; s < limitS && !settled; s++) {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(1000);
  }
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return { settled, value, error, secs: (Date.now() - t0) / 1000 };
}

test('jitter is half to one and a half times as long', (t) => {
  t.mock.method(Math, 'random', () => 0);
  assert.equal(jitter(60), 30);
  t.mock.method(Math, 'random', () => 0.999);
  assert.ok(jitter(60) > 89.9 && jitter(60) < 90);
});

test('a 429 sends the call to the second model at once', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [429, 'ok'], [nemo.model]: ['from nemotron'] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(ask, {}));
  assert.equal(r.value?.reply.text, 'from nemotron');
  assert.equal(r.value?.tries, 2);
  assert.ok(r.secs <= 2, `waited ${r.secs} s`);
});

test('the first model takes the calls again once its wait after a 429 is over', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [429, 'ok'], [nemo.model]: ['from nemotron'] });
  const lb = new Balancer([kimi, nemo], patient);
  await run(t, lb.chat(ask, {}));
  await run(t, new Promise((r) => setTimeout(r, 61_000)));
  const r = await run(t, lb.chat(ask, {}));
  assert.equal(r.value?.reply.text, 'ok');
  assert.equal(who(nemo), 1);
});

test('a 429 on a balancer with one model waits it out, then the same call answers', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: [429, 'ok'] });
  const r = await run(t, new Balancer([kimi], patient).chat(ask, {}));
  assert.equal(r.value?.reply.text, 'ok');
  assert.ok(r.secs >= 60 && r.secs <= 62, `waited ${r.secs} s`);
});

test('429 after 429: the waits double, never over 15 minutes, and a patient call never gives up', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: [429, 429, 429, 429, 429, 429, 429, 429, 'ok'] });
  const r = await run(t, new Balancer([kimi], patient).chat(ask, {}));
  assert.equal(r.value?.reply.text, 'ok');
  assert.equal(r.value?.tries, 9);
  // 60, 120, 240, 480, then 600 (two thirds of the cap, so the jitter's top is 900) four times.
  const want = 60 + 120 + 240 + 480 + 600 * 4;
  assert.ok(r.secs >= want && r.secs <= want + 10, `waited ${r.secs} s, wanted about ${want}`);
});

test('both models saying 429 each wait their own backoff, and the call goes to whichever is free first', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [429, 429, 'ok'], [nemo.model]: [429, 'from nemotron'] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(ask, {}));
  // Kimi 60 s, Nemotron 60 s: Kimi is the top, asked again first, and cools 120 s; Nemotron answers.
  assert.equal(r.value?.reply.text, 'from nemotron');
  assert.ok(r.secs >= 60 && r.secs <= 64, `waited ${r.secs} s`);
});

test('a call that is not patient stops after its tries', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: [503] });
  const r = await run(t, new Balancer([kimi], { waitForTopS: 300, strikesToFall: 3, maxTries: 3 }).chat(ask, {}));
  assert.match(r.error?.message ?? '', /No answer after 3 tries/);
});

test('empty answers are that call’s alone: three, and it asks the next model', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: ['', '', '', 'kimi again'], [nemo.model]: ['from nemotron'] });
  const lb = new Balancer([kimi, nemo], patient);
  const r = await run(t, lb.chat(ask, {}));
  assert.equal(r.value?.reply.text, 'from nemotron');
  assert.equal(who(kimi), 3);
  // 20 s, then 40 s, between the empty answers.
  assert.ok(r.secs >= 60 && r.secs <= 62, `waited ${r.secs} s`);
  const next = await run(t, lb.chat(ask, {}));
  assert.equal(next.value?.reply.text, 'kimi again', 'the model itself never cooled');
  assert.ok(next.secs <= 1);
});

test('a refused request goes to the next model at once', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [400], [nemo.model]: ['from nemotron'] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(ask, {}));
  assert.equal(r.value?.reply.text, 'from nemotron');
  assert.ok(r.secs <= 1);
});

test('when every model answers a call empty, it fails, so its book can rest and try later', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [''], [nemo.model]: [''] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(ask, {}));
  assert.match(r.error?.message ?? '', /No model left to ask: kimi-\d+ answered it empty 3 times; nemo-\d+ answered it empty 3 times/);
});

test('a refused key: a patient run asks again about an hour later', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [403, 'kimi is back'], [nemo.model]: ['from nemotron'] });
  const lb = new Balancer([kimi, nemo], patient);
  const r = await run(t, lb.chat(ask, {}));
  assert.equal(r.value?.reply.text, 'from nemotron', 'an hour is too long to wait for the top model');
  assert.ok(Balancer.refused().includes(kimi.name));
  t.mock.timers.tick(3601_000);
  const later = await run(t, lb.chat(ask, {}));
  assert.equal(later.value?.reply.text, 'kimi is back');
  assert.ok(!Balancer.refused().includes(kimi.name));
});

test('a refused key: a run that is not patient drops the model', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: [403] });
  const r = await run(t, new Balancer([kimi], { waitForTopS: 300, strikesToFall: 3, maxTries: 12 }).chat(ask, {}));
  assert.match(r.error?.message ?? '', /No model left to ask: kimi-\d+ refuses the key/);
});

test('notes calls wait while a book is being marked, then go', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: ['a note'] });
  const notes = new Balancer([kimi], { ...patient, low: true });
  const marks = new Balancer([kimi], patient);
  Balancer.holdLow = true;
  const waiting = notes.chat(ask, {});
  const held = await run(t, waiting, 600);
  assert.equal(held.settled, false);
  assert.equal(who(kimi), 0);
  const mark = await run(t, marks.chat(ask, {}));
  assert.equal(mark.value?.reply.text, 'a note', 'marks go straight through');
  Balancer.holdLow = false;
  const r = await run(t, waiting);
  assert.equal(r.value?.reply.text, 'a note');
  assert.ok(r.secs <= 11, `waited ${r.secs} s after the hold`);
});

/** A call in sizes: its one message says the share of the book it was asked with. */
const sized = (keep: number) => [{ role: 'user' as const, content: `size ${keep}` }];
const sizesAsked = (r: Rung) => calls.filter((c) => c.model === r.model).map((c) => c.user);

test('a call in sizes that gets refused is asked again smaller, and answers when it is small enough', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerWith((model, user) => {
    if (model === kimi.model && user !== 'size 0.6') return 400;
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, {}));
  assert.equal(r.value?.reply.text, `${kimi.model} read size 0.6`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', 'size 0.8', 'size 0.6']);
  assert.equal(who(nemo), 0, 'the top model is asked smaller before any other model');
  assert.ok(r.secs <= 1);
});

test('refused at every size, a call goes to the next model, which starts at full size again', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerWith((model, user) => {
    if (model === kimi.model) return 400;
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, {}));
  assert.equal(r.value?.reply.text, `${nemo.model} read size 1`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', 'size 0.8', 'size 0.6', 'size 0.4']);
});

/** NVIDIA's refusal of a prompt longer than the model takes, over `limit` by double. */
const tooLongBy = (limit: number) => ({ refuse: `This model's maximum context length is ${limit} tokens. However, your messages resulted in ${limit * 2} tokens.` });
/** Codex's, which doesn't say by how much. */
const tooLongUnsaid = { refuse: 'Your input exceeds the context window of this model. Please adjust your input and try again.' };
const shareOf = (user: string) => Number(user.replace('size ', ''));

test('a call too long for a model is cut to fit by the share its refusal names, leaving room for the answer', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  const fits = (0.5 * 0.85);
  answerWith((model, user) => {
    if (shareOf(user) > fits) return tooLongBy(1000);
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, { book: 'too-long-1' }));
  assert.equal(r.value?.reply.text, `${kimi.model} read size ${fits}`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', `size ${fits}`]);
  assert.equal(who(nemo), 0, 'cut to fit before any other model');
});

test('the cut is kept for the model and the book, so the book’s next call starts at a size that fits', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  const fits = (0.5 * 0.85);
  answerWith((model, user) => {
    if (shareOf(user) > fits) return tooLongBy(1000);
    return `${model} read ${user}`;
  });
  const lb = new Balancer([kimi], patient);
  await run(t, lb.chat(sized, { book: 'too-long-2' }));
  const again = await run(t, lb.chat(sized, { book: 'too-long-2' }));
  assert.equal(again.value?.tries, 1);
  const other = await run(t, lb.chat(sized, { book: 'another-book' }));
  assert.equal(other.value?.tries, 2, 'another book starts whole');
  assert.deepEqual(sizesAsked(kimi), ['size 1', `size ${fits}`, `size ${fits}`, 'size 1', `size ${fits}`]);
});

test('a refusal that says it is too long but not by how much halves the book until it fits', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerWith((model, user) => {
    if (shareOf(user) > 0.2) return tooLongUnsaid;
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi], patient).chat(sized, { book: 'too-long-3' }));
  assert.equal(r.value?.reply.text, `${kimi.model} read size 0.125`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', 'size 0.5', 'size 0.25', 'size 0.125']);
});

test('a model that takes no cut of the book is passed over after six, and the next starts whole', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerWith((model, user) => {
    if (model === kimi.model) return tooLongUnsaid;
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, { book: 'too-long-4' }));
  assert.equal(r.value?.reply.text, `${nemo.model} read size 1`);
  assert.equal(who(kimi), 7);
});

test('a call that does not come in sizes is not cut: too long goes to the next model', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [tooLongBy(1000)], [nemo.model]: ['from nemotron'] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(ask, { book: 'too-long-5' }));
  assert.equal(r.value?.reply.text, 'from nemotron');
  assert.equal(who(kimi), 1);
});

test('three empty answers at a size, and the call is asked a size smaller', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerWith((model, user) => {
    if (model === kimi.model && user === 'size 1') return '';
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, {}));
  assert.equal(r.value?.reply.text, `${kimi.model} read size 0.8`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', 'size 1', 'size 1', 'size 0.8']);
  assert.equal(who(nemo), 0);
});

test('an answer cut off at its longest is asked again once, then a size smaller', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerWith((model, user) => {
    if (model === kimi.model && user === 'size 1') return { cut: 'round and round' };
    return `${model} read ${user}`;
  });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, {}));
  assert.equal(r.value?.reply.text, `${kimi.model} read size 0.8`);
  assert.deepEqual(sizesAsked(kimi), ['size 1', 'size 1', 'size 0.8']);
  assert.equal(who(nemo), 0);
});

test('cut off at every size, a call goes to the next model, and fails once none is left', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  answerByModel({ [kimi.model]: [{ cut: 'round' }], [nemo.model]: [{ cut: 'round' }] });
  const r = await run(t, new Balancer([kimi, nemo], patient).chat(sized, {}));
  assert.match(String(r.error), /ran out of room 2 times/);
  assert.equal(who(kimi), 8);
  assert.equal(who(nemo), 8);
});

/** NVIDIA answering each call after `secs` virtual seconds, counting the calls it holds at once. */
function slowAnswers(secs: number) {
  const out = { now: 0, most: 0 };
  answerWith((model, user) => `${model} read ${user}`);
  const quick = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    out.now++;
    out.most = Math.max(out.most, out.now);
    await new Promise((r) => setTimeout(r, secs * 1000));
    out.now--;
    return quick(url as string, init);
  }) as typeof fetch;
  return out;
}

test('many calls at once build their text only as a model has a place for them', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  const held = slowAnswers(30);
  const lb = new Balancer([{ ...kimi, primary: true }, { ...nemo, primary: true }], patient);
  let built = 0;
  let answered = 0;
  let mostBuilt = 0;
  // Text built a tick later, as a whole-book step's is: the gap the places were once lost in.
  const later = async (keep: number) => {
    await Promise.resolve();
    built++;
    mostBuilt = Math.max(mostBuilt, built - answered);
    return [{ role: 'user' as const, content: `size ${keep}` }];
  };
  const all = Promise.all(Array.from({ length: 20 }, (_, i) => lb.chat(later, { book: 'many', part: i }).then(() => { answered++; })));
  const r = await run(t, all);
  assert.ok(r.settled, 'every call answered');
  assert.equal(answered, 20);
  assert.equal(held.most, 4, 'two places on each model');
  assert.equal(mostBuilt, 4, 'no text built for a call still waiting for a place');
});

test('calls wait while memory is nearly full and one is out, and go one at a time', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  t.mock.method(memory, 'now', () => ({ usedMb: 600, limitMb: 1000, rssMb: 700 }));
  const held = slowAnswers(30);
  const lb = new Balancer([kimi], patient);
  const r = await run(t, Promise.all(Array.from({ length: 4 }, (_, i) => lb.chat(ask, { part: i }))));
  assert.ok(r.settled, 'every call answered, though the memory never emptied');
  assert.equal(held.most, 1);
});

test('calls go together while memory has room', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  t.mock.method(memory, 'now', () => ({ usedMb: 590, limitMb: 1000, rssMb: 700 }));
  const held = slowAnswers(30);
  const lb = new Balancer([kimi], patient);
  const r = await run(t, Promise.all(Array.from({ length: 4 }, (_, i) => lb.chat(ask, { part: i }))));
  assert.ok(r.settled);
  assert.equal(held.most, kimi.maxInFlight);
});

test('calls waiting for memory go together once it has room', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  let asked = 0;
  t.mock.method(memory, 'now', () => ({ usedMb: ++asked > 5 ? 100 : 900, limitMb: 1000, rssMb: 1000 }));
  const held = slowAnswers(30);
  const lb = new Balancer([kimi], patient);
  const r = await run(t, Promise.all(Array.from({ length: 4 }, (_, i) => lb.chat(ask, { part: i }))));
  assert.ok(r.settled);
  assert.equal(held.most, kimi.maxInFlight);
});

test('places taken together are still checked one at a time, each once the last one’s text is built', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  const four = { ...kimi, maxInFlight: 4 };
  let built = 0;
  // Each text fills 400 of 1000 MB: two fit under 60%, and the third is let in only as one goes.
  t.mock.method(memory, 'now', () => ({ usedMb: built * 400, limitMb: 1000, rssMb: 1000 }));
  const held = slowAnswers(30);
  const text = async () => {
    await Promise.resolve();
    built++;
    return [{ role: 'user' as const, content: 'text' }];
  };
  const lb = new Balancer([four], patient);
  const r = await run(t, Promise.all(Array.from({ length: 8 }, () => lb.chat(text, {}).then(() => { built--; }))));
  assert.ok(r.settled);
  assert.equal(held.most, 2);
});

test('a text that could not be built gives its memory back', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerWith((model, user) => `${model} read ${user}`);
  t.mock.method(memory, 'now', () => ({ usedMb: 900, limitMb: 1000, rssMb: 1000 }));
  const lb = new Balancer([kimi], patient);
  const broken = async (): Promise<never> => { throw new Error('no such part'); };
  const r = await run(t, lb.chat(broken, {}));
  assert.match(r.error!.message, /no such part/);
  const next = await run(t, lb.chat(ask, {}), 60);
  assert.ok(next.settled, 'nothing is left counted as out');
});

test('a call that waits for the book’s digest gives its place to the digest’s calls', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  const one = { ...kimi, maxInFlight: 1 };
  answerWith((model, user) => {
    if (user === 'size 1') return tooLongBy(1000);
    return `${model} read ${user}`;
  });
  const lb = new Balancer([one], patient);
  const digested: string[] = [];
  const whole: Sized = (keep) => [{ role: 'user', content: `size ${keep}` }];
  whole.ready = async () => {
    const a = await lb.chat(ask, { digest: 1 });
    digested.push(a.reply.text);
  };
  const r = await run(t, lb.chat(whole, { book: 'digest-wait' }), 60);
  assert.ok(r.settled, 'no call waits forever on a place it holds itself');
  assert.equal(digested.length, 1);
  assert.equal(r.value?.reply.text, `${one.model} read size ${0.5 * 0.85}`);
});

test('a book stopped while its call waits out a 429 gives up at once, not when the wait ends', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  answerByModel({ [kimi.model]: [429, 'ok'] });
  const job = newJob('stop-in-wait', 'Stop in wait', 'marks');
  const call = runIn(job, () => new Balancer([kimi], patient).chat(ask, {}));
  setTimeout(() => job.controller.abort(), 5_000);
  const r = await run(t, call);
  assert.ok(r.error instanceof Stopped, `ended with ${r.error?.message}`);
  assert.ok(r.secs <= 7, `took ${r.secs} s`);
  assert.equal(who(kimi), 1);
});

test('a book stopped while its call waits for memory builds no text, and gives its place back', async (t) => {
  virtualTime(t);
  const { kimi } = rungs();
  const one = { ...kimi, maxInFlight: 2 };
  slowAnswers(30);
  t.mock.method(memory, 'now', () => ({ usedMb: 900, limitMb: 1000, rssMb: 1000 }));
  const lb = new Balancer([one], patient);
  const out = lb.chat(ask, {});
  const job = newJob('stop-in-memory', 'Stop in memory', 'marks');
  let built = 0;
  const counted: Sized = () => {
    built++;
    return ask;
  };
  const waiting = runIn(job, () => lb.chat(counted, {}));
  setTimeout(() => job.controller.abort(), 5_000);
  const r = await run(t, waiting);
  assert.ok(r.error instanceof Stopped, `ended with ${r.error?.message}`);
  assert.equal(built, 0, 'its text was never built');
  await run(t, out);
  const next = await run(t, lb.chat(ask, {}), 60);
  assert.ok(next.settled, 'its place and its memory went back');
});

test('NVIDIA takes 12 calls at once, both models together, and the rest wait their turn', async (t) => {
  virtualTime(t);
  const { kimi, nemo } = rungs();
  const held = slowAnswers(30);
  const lb = new Balancer([{ ...kimi, maxInFlight: 20 }, { ...nemo, maxInFlight: 20, primary: true }], patient);
  const all = Promise.all(Array.from({ length: 30 }, (_, i) => lb.chat([{ role: 'user', content: `call ${i}` }], {})));
  const r = await run(t, all);
  assert.ok(r.settled);
  assert.equal(r.value?.length, 30);
  assert.equal(held.most, 12);
});
