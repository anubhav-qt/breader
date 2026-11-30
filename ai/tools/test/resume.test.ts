import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { QueueBook } from '../lib.ts';
import { answerWith } from './nvidia.ts';
import { epub, MARKS } from './lantern.ts';

/*
 * A book that stops partway, or does a step again from the admin page, carries on from what's on
 * disk: nothing it needs is left missing, and nothing half-made is taken as done. The Test Lantern
 * (lantern.ts), NVIDIA played by the test.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
const { Balancer } = await import('../balancer.ts');
const { openBook, startBook } = await import('../fetch.ts');
const { castOf, LADDER } = await import('../kimi.ts');
const { bookDir, readJson, writeJson, writeText } = await import('../lib.ts');
const { markParts, marksFile } = await import('../mark.ts');
const { undoStep } = await import('../marker.ts');
const { newJob, runIn, Stopped } = await import('../jobs.ts');

const bytes = await epub();
const sha256 = createHash('sha256').update(bytes).digest('hex');
const b: QueueBook = {
  rank: 1,
  key: `the-test-lantern-${sha256.slice(0, 8)}`,
  sha256,
  title: 'The Test Lantern',
  author: 'A. Tester',
  format: 'EPUB',
  size: bytes.length,
  r2Key: 'x',
  started: false,
  progress: 0,
  lastRead: '2026-01-01T00:00:00.000Z',
  added: '2026-01-01T00:00:00.000Z',
  readers: 1,
};
const { book } = await startBook(b, bytes);
const dir = bookDir(b.key);
const lb = new Balancer(LADDER, { waitForTopS: 300, strikesToFall: 3, maxTries: Infinity, patient: true });

test('doing the cast step again starts a fresh cast.json, so the marks after it find one', () => {
  writeJson(join(dir, 'cast.json'), { people: [...castOf(book).people, { id: 'elena', name: 'Elena', gender: 'F' }] });
  writeJson(join(dir, 'cast-by.json'), { model: 'someone' });
  undoStep(b, 'marks', 'cast');
  assert.equal(existsSync(join(dir, 'cast-by.json')), false);
  const people = readJson<{ people: Array<{ id: string; generic?: boolean }> }>(join(dir, 'cast.json')).people;
  assert.ok(people.length > 0);
  assert.ok(people.every((p) => p.generic), 'only the generic speakers are left');
});

test('a book left with no cast.json gets one back as it is opened again', async () => {
  rmSync(join(dir, 'cast.json'));
  await openBook(b);
  assert.ok(existsSync(join(dir, 'cast.json')));
});

test('opening a book again leaves what its work made as it is', async () => {
  writeJson(join(dir, 'cast.json'), { people: [{ id: 'kept', name: 'Kept', gender: 'F' }] });
  await openBook(b);
  assert.deepEqual(readJson<{ people: Array<{ id: string }> }>(join(dir, 'cast.json')).people.map((p) => p.id), ['kept']);
});

test('doing the mark step again clears the marks, and opening the book makes their folder again', async () => {
  writeText(marksFile(book, 1), MARKS);
  writeJson(join(dir, 'marked-by.json'), { 1: 'someone' });
  undoStep(b, 'marks', 'mark');
  assert.equal(existsSync(join(dir, 'marks')), false);
  assert.equal(existsSync(join(dir, 'marked-by.json')), false);
  await openBook(b);
  assert.deepEqual(readdirSync(join(dir, 'marks')), []);
});

test('a book stopped as its marks come back is not closed in code: its slips wait for the next start', async () => {
  const job = newJob(b.key, b.title, 'marks');
  // The answer leaves one quote out, and the book is stopped as it comes back.
  const slipped = MARKS.replace('0:4.1 -\n', '');
  answerWith(() => {
    job.controller.abort();
    return slipped;
  });
  await assert.rejects(runIn(job, () => markParts(book, [1], lb)), Stopped);
  const marks = readFileSync(marksFile(book, 1), 'utf8');
  assert.doesNotMatch(marks, /0:4\.1/, 'the quote left out isn’t set to unknown');
});

test('a file cut off while it is written is left as it was', () => {
  const file = join(work, 'whole.json');
  writeText(file, 'before\n');
  // The new text can't be written beside it: as if the run were cut off there.
  mkdirSync(`${file}.new`);
  assert.throws(() => writeText(file, 'after\n'));
  assert.equal(readFileSync(file, 'utf8'), 'before\n');
  rmSync(`${file}.new`, { recursive: true });
  writeText(file, 'after\n');
  assert.equal(readFileSync(file, 'utf8'), 'after\n');
  assert.equal(existsSync(`${file}.new`), false);
});
