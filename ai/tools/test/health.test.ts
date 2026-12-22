import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { MarkerStop } from '../../../shared/src/health.ts';
import type { Rung } from '../balancer.ts';
import { answerByModel, answerWith } from './nvidia.ts';

/*
 * The marker's health (health.ts, jobs.ts): what it writes is always taken by Postgres, failures
 * are said and kept for the heartbeat, every call out is counted with what streams back, each
 * call and digest piece is logged from its start, and a stop is kept even when job_runs won't
 * take it.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { cleanText, jsonFor } = await import('../../../server/src/lib/cleanText.ts');
const { callOut, cut, flights, inFlight, newJob, note, passOver, runIn, stopCall, streamed, took, whatOf } = await import('../jobs.ts');
const { beatNow, callsNow, clearTroubles, failed, resendStop, saveStop, stopNow, troublesNow, within, worked } = await import('../health.ts');
const { chat } = await import('../nim.ts');
const { gather } = await import('../nimtools.ts');
const { Balancer } = await import('../balancer.ts');

/** What `fn` printed through `stream` (console.error's or console.log's), line by line. */
async function printed(stream: 'error' | 'log', fn: () => unknown): Promise<string[]> {
  const lines: string[] = [];
  const was = console[stream];
  console[stream] = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    await fn();
  } finally {
    console[stream] = was;
  }
  return lines;
}

/** A line trace wrote: it starts with the time. */
const TRACED = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /;

/** What `fn` traced to stdout, line by line; the test runner's own output still goes through. */
async function traced(fn: () => unknown): Promise<string[]> {
  const lines: string[] = [];
  const was = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    const text = String(chunk);
    if (!TRACED.test(text)) return (was as (...args: unknown[]) => boolean)(chunk, ...rest);
    lines.push(text.trimEnd());
    return true;
  }) as typeof process.stdout.write;
  try {
    await fn();
  } finally {
    process.stdout.write = was;
  }
  return lines;
}

/** Whether a string has half of an emoji in it, which Postgres's JSON turns down. */
const halfAPair = (s: string) => !s.isWellFormed();

test('text for Postgres: half an emoji becomes �, and \\u0000 goes, in strings and keys alike', () => {
  assert.equal(cleanText('ok \ud83d end'), 'ok � end');
  assert.equal(cleanText('a\u0000b'), 'ab');
  assert.equal(cleanText('whole 😀 stays'), 'whole 😀 stays');
  const json = jsonFor({ at: 'x', log: [{ text: 'cut 😀'.slice(0, 5) + '\u0000' }], ['key\ud800']: 1, n: 3, none: null, date: new Date(0) });
  assert.ok(!json.includes('\\u0000'));
  assert.ok(!/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i.test(json), json);
  assert.deepEqual(JSON.parse(json), { at: 'x', log: [{ text: 'cut �' }], 'key�': 1, n: 3, none: null, date: '1970-01-01T00:00:00.000Z' });
  assert.equal(jsonFor(undefined), 'null');
});

test('a log line is cut without splitting an emoji', () => {
  assert.equal(cut('abc', 5), 'abc');
  assert.equal(cut('ab😀', 3), 'ab');
  assert.equal(cut('ab😀', 4), 'ab😀');
  const job = newJob('k', 'Book', 'marks');
  note(job, `${'x'.repeat(299)}😀 and more`);
  assert.equal(job.log[0].text, 'x'.repeat(299));
  assert.ok(!halfAPair(job.log[0].text));
});

test('times as the logs say them', () => {
  assert.equal(took(400), '0s');
  assert.equal(took(45_000), '45s');
  assert.equal(took(130_000), '2m 10s');
  assert.equal(took(3_780_000), '1h 3m');
  assert.equal(took(-5), '0s');
});

test('a failure is said once, again when its reason changes, again after 5 minutes, and when it works again', async () => {
  clearTroubles();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-30T05:00:00.000Z') });
  try {
    const lines = await printed('error', () => {
      failed('writing the live view', new Error('invalid input syntax for type json'));
      failed('writing the live view', new Error('invalid input syntax for type json'));
      mock.timers.tick(60_000);
      failed('writing the live view', new Error('invalid input syntax for type json'));
      failed('writing the live view', new Error('Connection terminated'));
      mock.timers.tick(5 * 60_000);
      failed('writing the live view', new Error('Connection terminated'));
    });
    assert.equal(lines.length, 3);
    assert.match(lines[0], /writing the live view failed: invalid input syntax for type json$/);
    assert.match(lines[1], /failed \(4 in a row\): Connection terminated$/);
    assert.match(lines[2], /still failing \(5 in a row\): Connection terminated$/);
    assert.deepEqual(troublesNow(), [{ where: 'writing the live view', message: 'Connection terminated', since: '2026-11-30T05:00:00.000Z', at: '2026-11-30T05:06:00.000Z', times: 5 }]);
    const back = await printed('error', () => {
      worked('writing the live view');
      worked('writing the live view');
      worked('never failed');
    });
    assert.equal(back.length, 1);
    assert.match(back[0], /writing the live view works again, after 5 failures$/);
    assert.deepEqual(troublesNow(), []);
  } finally {
    mock.timers.reset();
  }
});

test('a failure that isn\'t an Error, or is very long, is kept whole-emoji and short', async () => {
  clearTroubles();
  await printed('error', () => failed('somewhere', `${'y'.repeat(499)}😀`));
  const [t] = troublesNow();
  assert.equal(t.message, 'y'.repeat(499));
  clearTroubles();
});

test('every call out is counted, with what streams back into it, until it ends', async () => {
  const job = newJob('book-key', 'A Book', 'marks', 'sha');
  const flight = await runIn(job, async () => callOut('model-a', 'NVIDIA', 3, 'part 3'));
  assert.equal(job.calls, 1);
  assert.equal(job.parts.get(3), 1);
  assert.ok(flights.has(flight));
  streamed(10, 0);
  assert.equal(flight.chars, 0, 'nothing outside the flight counts into it');
  inFlight(flight, () => {
    streamed(0, 0);
    assert.equal(flight.firstAt, null, 'an empty piece is no answer');
    streamed(5, 7);
    streamed(3, 0);
  });
  assert.equal(flight.chars, 8);
  assert.equal(flight.think, 7);
  assert.ok(flight.firstAt !== null && flight.lastAt !== null);
  const [view] = callsNow(() => 'cast').filter((c) => c.id === 'sha');
  assert.equal(view.book, 'A Book');
  assert.equal(view.task, 'marks');
  assert.equal(view.step, 'cast');
  assert.equal(view.what, 'part 3');
  assert.equal(view.chars, 8);
  flight.end();
  flight.end();
  assert.equal(job.calls, 0);
  assert.equal(job.parts.has(3), false);
  assert.ok(!flights.has(flight));
  const loose = callOut('model-b', 'Codex', null, '', false);
  assert.equal(callsNow(() => null).find((c) => c.model === 'model-b')?.book, null);
  loose.end();
});

test('what a call is for, from its label', () => {
  assert.equal(whatOf({ book: 'b', part: 12 }), 'part 12');
  assert.equal(whatOf({ book: 'b', digest: 40 }), 'digest from part 40');
  assert.equal(whatOf({ notes: 2 }), 'notes 2');
  assert.equal(whatOf({ book: 'b' }), '');
});

test('NVIDIA\'s stream counts into the call it\'s for, the balancer\'s and the harness\'s alike', async () => {
  answerWith(() => 'hello there');
  const flight = callOut('m', 'NVIDIA', null);
  const reply = await inFlight(flight, () => chat('test/m', [{ role: 'user', content: 'hi' }], { maxTokens: 10 }));
  assert.equal(reply.text, 'hello there');
  assert.equal(flight.chars, 'hello there'.length);
  flight.end();
  const harness = callOut('n', 'NVIDIA', null);
  const g = { thinking: '', text: '', calls: [], finish: null, usage: null };
  inFlight(harness, () => {
    gather(g, { choices: [{ delta: { reasoning_content: 'think', content: 'ab', tool_calls: [{ index: 0, function: { name: 'search', arguments: '{"q":1}' } }] } }] });
  });
  assert.equal(harness.chars, 2 + '{"q":1}'.length);
  assert.equal(harness.think, 5);
  harness.end();
});

function rung(name: string): Rung {
  return { model: `test/${name}`, name, maxTokens: 100, maxInFlight: 2, primary: true };
}

test('each of the balancer\'s calls is logged as it\'s asked, and as it ends: how long, and why it failed', async () => {
  let seen: Array<{ book: string | null; what: string }> = [];
  answerByModel({ 'test/logged': [{ refuse: 'not this one' }], 'test/second': ['the answer'] });
  const fetched = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    seen = callsNow(() => 'mark').map((c) => ({ book: c.book, what: c.what }));
    return fetched(...args);
  }) as typeof fetch;
  const lb = new Balancer([rung('logged'), rung('second')], { waitForTopS: 300, strikesToFall: 3, maxTries: 5 });
  const job = newJob('k2', 'Logged Book', 'marks', 'sha2');
  const lines = await traced(() => runIn(job, () => lb.chat([{ role: 'user', content: 'x' }], { book: 'k2', part: 7 })));
  assert.deepEqual(seen, [{ book: 'Logged Book', what: 'part 7' }]);
  const ours = lines.filter((l) => l.includes('Logged Book: call to'));
  assert.equal(ours.length, 4, lines.join('\n'));
  assert.match(ours[0], /call to logged \(part 7\): asked, 100% of the book$/);
  assert.match(ours[1], /call to logged \(part 7\): failed in \d+s: .*not this one/);
  assert.match(ours[2], /call to second \(part 7\) try 2: asked/);
  assert.match(ours[3], /call to second \(part 7\) try 2: answered in \d+s, 10 characters$/);
  assert.equal(job.calls, 0);
});

test('a balancer call stopped from the admin page cools its model, and the next one is asked', async () => {
  const fetched: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    fetched.push(body.model);
    if (body.model === 'test/stuck') {
      // Never answers: it ends only when its call is stopped.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    const chunk = { choices: [{ delta: { content: 'from the next' }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200 });
  }) as typeof fetch;
  const lb = new Balancer([rung('stuck'), { ...rung('next'), primary: false }], { waitForTopS: 300, strikesToFall: 3, maxTries: 5 });
  const job = newJob('k4', 'Stopped Book', 'marks', 'sha4');
  let lines: string[] = [];
  const asked = traced(() => runIn(job, () => lb.chat([{ role: 'user', content: 'x' }], { book: 'k4', part: 2 }))).then((l) => {
    lines = l;
  });
  let key = '';
  for (let i = 0; i < 200 && !key; i++) {
    await new Promise((r) => setTimeout(r, 5));
    for (const f of flights) {
      if (f.model === 'stuck') key = f.key;
    }
  }
  assert.equal(stopCall(key, 'stopped from the admin page'), true);
  await asked;
  assert.deepEqual(fetched, ['test/stuck', 'test/next']);
  const ours = lines.filter((l) => l.includes('Stopped Book: call to'));
  assert.match(ours[1], /call to stuck \(part 2\): stopped from the admin page after \d+s$/);
  assert.match(ours[3], /call to next \(part 2\) try 2: answered in \d+s/);
  assert.equal(job.calls, 0);
});

test('a stopped call passes over its model while another is left to ask, and asks it again when none is', () => {
  const none = new Map<string, string>();
  const stuck = new Map([['a', 'a was stopped']]);
  assert.deepEqual([...passOver(['a', 'b'], none, stuck).keys()], ['a']);
  assert.deepEqual([...passOver(['a'], none, stuck).keys()], []);
  const refused = new Map([['b', 'b refused it']]);
  assert.deepEqual([...passOver(['a', 'b'], refused, stuck).keys()], ['b']);
  assert.deepEqual([...passOver(['a', 'b', 'c'], refused, stuck).keys()], ['b', 'a']);
});

test('a stop is kept on disk, then in job_runs, and off the disk once it\'s there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'breader-stop-'));
  const file = join(dir, 'last-stop.json');
  const stop: MarkerStop = stopNow('SIGTERM', [], () => null);
  const written: MarkerStop[] = [];
  const ok = await saveStop(stop, file, async (s) => written.push(s), 1000);
  assert.equal(ok, true);
  assert.deepEqual(written, [stop]);
  assert.equal(existsSync(file), false);
});

test('a stop job_runs turns down, or that takes too long, stays on disk for the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'breader-stop-'));
  const file = join(dir, 'last-stop.json');
  const stop = stopNow('crashed: out of memory', [], () => null);
  const errors = await printed('error', async () => {
    assert.equal(await saveStop(stop, file, async () => { throw new Error('down'); }, 1000), false);
  });
  assert.match(errors[0], /Couldn't save the stop in job_runs, so the next start does: down/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), stop);
  const t0 = Date.now();
  await printed('error', async () => {
    assert.equal(await saveStop(stop, file, () => new Promise(() => {}), 100), false);
  });
  assert.ok(Date.now() - t0 < 1000);
  const sent: MarkerStop[] = [];
  assert.deepEqual(await resendStop(file, async (s) => sent.push(s)), stop);
  assert.deepEqual(sent, [stop]);
  assert.equal(existsSync(file), false);
  assert.equal(await resendStop(file, async () => assert.fail('nothing to send')), null);
});

test('a stop that can\'t be sent again stays on disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'breader-stop-'));
  const file = join(dir, 'last-stop.json');
  writeFileSync(file, JSON.stringify(stopNow('SIGTERM', [], () => null)));
  await assert.rejects(resendStop(file, async () => { throw new Error('still down'); }), /still down/);
  assert.equal(existsSync(file), true);
});

test('the heartbeat: the calls out with their books\' steps, what keeps failing, and the loop\'s delay', async () => {
  clearTroubles();
  const job = newJob('k3', 'Beating Book', 'notes', 'sha3');
  const flight = runIn(job, async () => callOut('model-c', 'NVIDIA', null, 'research'));
  const f = await flight;
  await printed('error', () => failed('writing the live view', new Error('bad json')));
  const beat = beatNow(Date.parse('2026-11-30T05:38:23.041Z'), () => 'research');
  assert.equal(beat.pid, process.pid);
  assert.equal(beat.liveAt, '2026-11-30T05:38:23.041Z');
  assert.ok(beat.lagMs >= 0);
  assert.ok(Date.parse(beat.up) <= Date.now());
  assert.equal(beat.troubles[0].message, 'bad json');
  const mine = beat.calls.find((c) => c.id === 'sha3');
  assert.equal(mine?.step, 'research');
  assert.equal(beatNow(null, () => null).liveAt, null);
  assert.ok(!halfAPair(jsonFor(beat)));
  f.end();
  clearTroubles();
});

test('within: a write as it stops can\'t hold the stop up', async () => {
  assert.equal(await within(Promise.resolve(3), 50, 'x'), 3);
  await assert.rejects(within(new Promise(() => {}), 30, 'saving the stop'), /saving the stop took over 0.03 s/);
});
