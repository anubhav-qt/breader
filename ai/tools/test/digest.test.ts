import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Rung } from '../balancer.ts';
import type { Book } from '../lib.ts';
import { answerWith, calls } from './nvidia.ts';

/*
 * A book too long for the model, read in pieces into its digest (digest.ts), and the steps about
 * the whole book reading the digest in its place. NVIDIA is a script (nvidia.ts) that takes two
 * parts at most and refuses more as too long, by its own words for it.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { bookDir, partName, writeJson } = await import('../lib.ts');
const { Balancer } = await import('../balancer.ts');
const { context, digestFile, digestPieces, digestText } = await import('../kimi.ts');
const { makeDigest, nextParts, wholeBook } = await import('../digest.ts');

const WORDS = [100, 100, 100, 0, 100, 100];

let made = 0;
function book(): Book {
  made++;
  const parts = WORDS.map((words, i) => ({ n: i + 1, from: [i, 0] as [number, number], to: [i, 0] as [number, number], words }));
  const b = { v: 1, key: `long-book-${made}`, title: 'Long Book', parts, words: 500 } as unknown as Book;
  const dir = join(bookDir(b.key), 'text');
  mkdirSync(dir, { recursive: true });
  for (const p of parts) writeFileSync(join(dir, `${partName(p.n)}.md`), `The text of part ${p.n}.`);
  return b;
}

function rung(): Rung {
  made++;
  return { model: `test/model-${made}`, name: `model-${made}`, maxTokens: 100, maxInFlight: 2, primary: true };
}

const patient = { waitForTopS: 300, strikesToFall: 3, maxTries: Infinity, patient: true };
const TOO_LONG = { refuse: 'This model\'s maximum context length is 1000 tokens. However, your messages resulted in 2000 tokens.' };
/** The parts of the book a call has, by their text. */
const partsIn = (user: string) => [...user.matchAll(/The text of part (\d+)\./g)].map((m) => Number(m[1]));

/** Takes two parts at most; answers notes on which parts it read, or the step's answer. */
function twoPartsAtMost() {
  answerWith((_model, user) => {
    const parts = partsIn(user);
    if (parts.length > 2) return TOO_LONG;
    if (user.includes('# Your task\n\nWrite the notes')) return `notes on ${parts.join(' and ')}`;
    return 'the step’s answer';
  });
}

test('the next call takes as many parts as its share of the book, one at least', () => {
  const b = book();
  assert.deepEqual(nextParts(b, [1, 2, 3, 5, 6], 1), [1, 2, 3, 5, 6]);
  assert.deepEqual(nextParts(b, [3, 5, 6], 0.4), [3, 5]);
  assert.deepEqual(nextParts(b, [5, 6], 0.01), [5]);
});

test('a digest is read in order, as many parts as fit, each call with the notes so far', async () => {
  const b = book();
  const lb = new Balancer([rung()], patient);
  twoPartsAtMost();
  const from = calls.length;
  await makeDigest(b, lb);
  const pieces = digestPieces(b);
  assert.deepEqual(pieces.map((p) => [p.from, p.to, p.notes]), [[1, 2, 'notes on 1 and 2'], [3, 5, 'notes on 3 and 5'], [6, 6, 'notes on 6']]);
  const asked = calls.slice(from).filter((c) => partsIn(c.user).length <= 2);
  assert.match(asked[1].user, /# The notes so far\n\n## Parts 1 to 2\n\nnotes on 1 and 2/);
  assert.match(asked[0].user, /\(none: this is the start of the book\)/);
  assert.equal(digestText(b), '## Parts 1 to 2\n\nnotes on 1 and 2\n\n## Parts 3 to 5\n\nnotes on 3 and 5\n\n## Parts 6 to 6\n\nnotes on 6');
});

/** What `fn` printed with console.log, line by line, into `lines`. */
async function logged(fn: () => Promise<unknown>, lines: string[] = []): Promise<string[]> {
  const was = console.log;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.log = was;
  }
  return lines;
}

test('each digest piece is logged as it starts, what it asks for, and how long it took', async () => {
  const b = book();
  const lb = new Balancer([rung()], patient);
  twoPartsAtMost();
  const lines = (await logged(() => makeDigest(b, lb))).filter((l) => l.startsWith('Long Book: digest'));
  assert.equal(lines[0], 'Long Book: digest from part 1 of 6 started');
  assert.ok(lines.includes('Long Book: digest asks for parts 1 to 2 of 6'), lines.join('\n'));
  assert.ok(lines.some((l) => /^Long Book: digest of parts 1 to 2 of 6 by model-\d+, in \d+s$/.test(l)), lines.join('\n'));
  assert.ok(lines.includes('Long Book: digest from part 6 of 6 started'));
});

test('a digest piece that fails says after how long, and why', async () => {
  const b = book();
  const lb = new Balancer([rung()], { waitForTopS: 300, strikesToFall: 3, maxTries: 1 });
  answerWith(() => ({ refuse: 'not today' }));
  const lines: string[] = [];
  await assert.rejects(logged(() => makeDigest(b, lb), lines));
  assert.ok(lines.some((l) => /^Long Book: digest from part 1 failed after \d+s: .*not today/.test(l)), lines.join('\n'));
});

test('a stopped digest carries on from the next part, and a done one asks nothing', async () => {
  const b = book();
  writeJson(digestFile(b), [{ from: 1, to: 2, notes: 'kept from before', by: 'earlier' }]);
  const lb = new Balancer([rung()], patient);
  twoPartsAtMost();
  const from = calls.length;
  await makeDigest(b, lb);
  assert.ok(calls.slice(from).every((c) => !partsIn(c.user).includes(1)), 'parts 1 and 2 are not read again');
  assert.equal(digestPieces(b)[0].notes, 'kept from before');
  const done = calls.length;
  await makeDigest(b, lb);
  assert.equal(calls.length, done);
});

test('two steps that need the digest at once share one', async () => {
  const b = book();
  const lb = new Balancer([rung()], patient);
  twoPartsAtMost();
  await Promise.all([makeDigest(b, lb), makeDigest(b, lb)]);
  assert.equal(digestPieces(b).length, 3);
});

test('a whole-book step reads the book while it fits, and the digest once it doesn’t', async () => {
  const b = book();
  const lb = new Balancer([rung()], patient);
  twoPartsAtMost();
  const from = calls.length;
  const sized = wholeBook(b, lb, (keep, fits) => [{ role: 'user', content: `${context(b, null, keep, fits)}\n\n# Settle it` }]);
  const r = await lb.chat(sized, { book: b.key, cast: 'pass' });
  assert.equal(r.reply.text, 'the step’s answer');
  const last = calls[calls.length - 1].user;
  assert.match(last, /^# The book, in notes: it's too long to send whole\n\n## Parts 1 to 2/);
  assert.deepEqual(partsIn(last), [], 'the step reads the notes, not the book');
  assert.deepEqual(partsIn(calls[from].user), [1, 2, 3, 5, 6], 'it tried the whole book first');
});

test('a whole-book step on a book that fits makes no digest', async () => {
  const b = book();
  const lb = new Balancer([rung()], patient);
  answerWith(() => 'the step’s answer');
  const sized = wholeBook(b, lb, (keep, fits) => [{ role: 'user', content: context(b, null, keep, fits) }]);
  await lb.chat(sized, { book: b.key, cast: 'pass' });
  assert.deepEqual(digestPieces(b), []);
  assert.match(calls[calls.length - 1].user, /^# The whole book\n/);
});

test('a call about one part, cut to fit, keeps the parts nearest it, not the digest', () => {
  const b = book();
  assert.match(context(b, 5, 0.4, false), /^# The book, cut down for this call\n/);
});

test('a whole-book step with no digest made says so, instead of reading a cut book', () => {
  const b = book();
  assert.throws(() => context(b, null, 0.4, false), /its digest isn’t made yet/);
});
