import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { QueueBook } from '../lib.ts';
import type { Job, OnServer } from '../marker.ts';

/*
 * What the marker picks next: marks before notes, notes in the order the owner asked for, and a
 * series from its earliest volume. Made-up books, no network.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { bookDir, writeJson } = await import('../lib.ts');
const { asked, byWithNotes, failures, can, firstBooks, hold, needs, notesOrder, partStates, pickFirsts, progressOf, queueOf, running, stepKey, toMark, toNote, trackStep } = await import('../marker.ts');
const { control } = await import('../control.ts');
const { queueKey } = await import('../../../shared/src/admin.ts');
const { stageOf } = await import('../mark.ts');
const { newJob } = await import('../jobs.ts');
const { Balancer } = await import('../balancer.ts');

let made = 0;
function book(title: string, more: Partial<QueueBook> = {}): QueueBook {
  made++;
  const sha256 = String(made).padStart(64, '0');
  return {
    rank: made,
    key: `${title.toLowerCase().replace(/\W+/g, '-')}-${sha256.slice(0, 8)}`,
    sha256,
    title,
    author: '',
    format: 'EPUB',
    size: 1,
    r2Key: 'x',
    started: false,
    progress: 0,
    lastRead: '2026-01-01T00:00:00.000Z',
    added: '2026-01-01T00:00:00.000Z',
    readers: 1,
    ...more,
  };
}

const marked = (notes = 0, by = 'Kimi K3 (reasoning high, NVIDIA) parts 1-3; research by Antigravity'): OnServer => ({ made: '2026-01-01T00:00:00.000Z', by, notes });
const titles = (books: QueueBook[]) => books.map((b) => b.title);

test('a book with nothing on the server needs marks; one with marks and no notes needs notes', () => {
  const b = book('B');
  assert.equal(needs(b, new Map()), 'marks');
  assert.equal(needs(b, new Map([[b.sha256, marked()]])), 'notes');
  assert.equal(needs(b, new Map([[b.sha256, marked(12)]])), null);
  // Notes written that came out empty are done, not written again and again.
  const empty = marked(0, 'Kimi K3 (reasoning high, NVIDIA) parts 1; notes by Kimi K3 (reasoning high, NVIDIA); cast by Kimi K3 (reasoning high, NVIDIA)');
  assert.equal(needs(b, new Map([[b.sha256, empty]])), null);
});

test('notes go to books being read first, the latest read at the top, then the oldest added', () => {
  const books = [
    book('Added last', { added: '2026-05-01T00:00:00.000Z' }),
    book('Read long ago', { started: true, lastRead: '2026-02-01T00:00:00.000Z' }),
    book('Added first', { added: '2025-12-01T00:00:00.000Z' }),
    book('Read today', { started: true, lastRead: '2026-10-08T00:00:00.000Z' }),
  ];
  assert.deepEqual(titles(books.slice().sort(notesOrder)), ['Read today', 'Read long ago', 'Added first', 'Added last']);
  const server = new Map(books.map((b) => [b.sha256, marked()]));
  assert.deepEqual(titles(toNote(books, server)), ['Read today', 'Read long ago', 'Added first', 'Added last']);
});

test('a series gets its notes from its earliest volume, at the place its book being read has', () => {
  const s1 = book('Saga 1', { series: 'Saga', seriesIndex: 1, added: '2026-03-01T00:00:00.000Z' });
  const s2 = book('Saga 2', { series: 'Saga', seriesIndex: 2, started: true, lastRead: '2026-10-08T00:00:00.000Z' });
  const s3 = book('Saga 3', { series: 'saga', seriesIndex: 3 });
  const other = book('Other', { started: true, lastRead: '2026-09-01T00:00:00.000Z' });
  const books = [other, s3, s2, s1];
  const server = new Map(books.map((b) => [b.sha256, marked()]));
  assert.deepEqual(titles(toNote(books, server)), ['Saga 1', 'Other']);
  // Once Saga 1 has notes, Saga 2 is next, still ahead of Other.
  server.set(s1.sha256, marked(10));
  assert.deepEqual(titles(toNote(books, server)), ['Saga 2', 'Other']);
});

test('a volume that fails keeps its place: the ones after it wait however often it fails, until it’s kept back', () => {
  const v1 = book('Epic 1', { series: 'Epic', seriesIndex: 1 });
  const v2 = book('Epic 2', { series: 'Epic', seriesIndex: 2 });
  const books = [v2, v1];
  const server = new Map(books.map((b) => [b.sha256, marked()]));
  failures.set(v1.sha256, { count: 2, next: Date.now() + 60_000 });
  assert.deepEqual(titles(toNote(books, server)), [], 'resting, and still holding up Epic 2');
  failures.set(v1.sha256, { count: 9, next: Date.now() + 60_000 });
  assert.deepEqual(titles(toNote(books, server)), [], 'still holding it up');
  failures.set(v1.sha256, { count: 9, next: 0 });
  assert.deepEqual(titles(toNote(books, server)), ['Epic 1']);
  failures.set(v1.sha256, { count: 9, next: Date.now() + 60_000 });
  control.held.push(queueKey(v1.sha256, 'notes'));
  assert.deepEqual(titles(toNote(books, server)), ['Epic 2'], 'kept back from the admin page, it lets the next go');
  control.held.length = 0;
  failures.clear();
});

test('a series goes one volume at a time, each through its notes before the next is marked', () => {
  const v1 = book('Tale 1', { series: 'Tale', seriesIndex: 1 });
  const v2 = book('Tale 2', { series: 'Tale', seriesIndex: 2 });
  const v3 = book('Tale 3', { series: 'Tale', seriesIndex: 3 });
  const lone = book('Lone');
  const books = [v3, lone, v2, v1];
  const server = new Map<string, OnServer>();
  assert.deepEqual(titles(toMark(books, server)), ['Tale 1', 'Lone']);
  assert.equal(queueOf(books, server).find((w) => w.id === v2.sha256)?.waitsFor, 'Vol. 1');
  server.set(v1.sha256, marked());
  assert.deepEqual(titles(toMark(books, server)), ['Lone'], 'Tale 2 waits for Tale 1’s notes');
  assert.deepEqual(titles(toNote(books, server)), ['Tale 1']);
  server.set(v1.sha256, marked(5));
  assert.deepEqual(titles(toMark(books, server)), ['Tale 2', 'Lone']);
});

test('first books: the page’s pick, else the reader’s, else their only book that can go, ahead of the rest', () => {
  const lib = (id: string, picked = false) => ({ id, name: `${id}@example.com`, picked });
  const rest = book('Rest', { started: true, lastRead: '2026-10-08T00:00:00.000Z', libraries: [lib('c')] });
  const rest2 = book('Rest 2', { libraries: [lib('c')] });
  const x = book('X', { libraries: [lib('a')] });
  const y = book('Y', { libraries: [lib('a', true)] });
  const only = book('Only', { libraries: [lib('b')] });
  const s1 = book('Run 1', { series: 'Run', seriesIndex: 1, libraries: [lib('d')] });
  const s2 = book('Run 2', { series: 'Run', seriesIndex: 2, libraries: [lib('d', true)] });
  const t1 = book('Trek 1', { series: 'Trek', seriesIndex: 1, libraries: [lib('e')] });
  const t2 = book('Trek 2', { series: 'Trek', seriesIndex: 2, libraries: [lib('e')] });
  const books = [rest, rest2, x, y, only, s1, s2, t1, t2];
  const server = new Map<string, OnServer>();
  const f = firstBooks(books, server);
  const firstOf = new Map([...f.firsts].map(([sha, by]) => [by[0], books.find((b) => b.sha256 === sha)!.title]));
  assert.deepEqual(Object.fromEntries(firstOf), {
    'a@example.com': 'Y',
    'b@example.com': 'Only',
    'd@example.com': 'Run 2',
    'e@example.com': 'Trek 1',
  }, 'c has two books that can go and picked neither');
  assert.deepEqual(f.readers.map((r) => [r.name, r.by]), [
    ['a@example.com', 'reader'],
    ['c@example.com', null],
    ['d@example.com', 'reader'],
    ['e@example.com', 'only'],
  ]);
  control.firstFor.a = x.sha256;
  pickFirsts(books, server);
  assert.deepEqual(titles(toMark(books, server)), ['X', 'Only', 'Run 2', 'Trek 1', 'Rest', 'Rest 2', 'Y']);
  assert.deepEqual(queueOf(books, server).find((w) => w.id === x.sha256)?.first, ['a@example.com']);
  assert.equal(queueOf(books, server).find((w) => w.id === s1.sha256)?.waitsFor, 'Vol. 2', 'the picked volume goes before the earlier one');
  server.set(s2.sha256, marked(4));
  pickFirsts(books, server);
  assert.ok(titles(toMark(books, server)).includes('Run 1'), 'then the series goes from its earliest');
  delete control.firstFor.a;
  pickFirsts([], server);
});

test('a reader’s first book gets its music beside another reader’s marks, and isn’t marked again', () => {
  const lib = (id: string) => ({ id, name: id, picked: false });
  const done = book('Done', { libraries: [lib('a')] });
  const next = book('Next', { libraries: [lib('b')] });
  const other = book('Other');
  const books = [done, next, other];
  const server = new Map([[done.sha256, marked()], [other.sha256, marked()]]);
  const music = can.music;
  can.music = true;
  const start = (b: QueueBook, phase: 'marks' | 'music') =>
    running.set(b.sha256, { b, phase, since: 0, ctx: newJob(b.key, b.title, phase, b.sha256), step: '', stepSince: 0 });
  try {
    pickFirsts(books, server);
    assert.deepEqual(titles(toMark(books, server)), ['Next'], 'what has marks on the server is never marked again');
    start(next, 'marks');
    const waitsFor = (b: QueueBook) => queueOf(books, server).find((w) => w.id === b.sha256 && w.task === 'music')!.waitsFor;
    assert.equal(waitsFor(done), undefined, 'a first book’s music starts beside the marks');
    assert.equal(waitsFor(other), 'marks', 'any other book’s waits for them');
    hold();
    assert.equal(Balancer.holdLow, true);
    start(done, 'music');
    hold();
    assert.equal(Balancer.holdLow, false, 'its calls aren’t held back for the marks');
  } finally {
    can.music = music;
    running.clear();
    hold();
    pickFirsts([], new Map());
  }
});

test('the live view: how far a book’s marks have got, from what’s on disk', () => {
  const b = book('Gauge');
  const dir = bookDir(b.key);
  const parts = [1, 2, 3, 4];
  assert.deepEqual(progressOf(b.key, 'marks', null), { step: 'Fetching the book', parts: 0, of: 0, percent: 0 });
  assert.equal(progressOf(b.key, 'marks', parts).step, 'Reading the cast from the book');
  writeJson(join(dir, 'cast-by.json'), { model: 'kimi-k3', rounds: 1, secs: 1, at: '' });
  mkdirSync(join(dir, 'marks'), { recursive: true });
  writeFileSync(join(dir, 'marks', '0001.txt'), '');
  writeFileSync(join(dir, 'marks', '0002.txt'), '');
  // The cast and two of four parts: 3 of 6 steps.
  assert.deepEqual(progressOf(b.key, 'marks', parts), { step: 'Marking who speaks, part by part', parts: 2, of: 4, percent: 50 });
  writeFileSync(join(dir, 'marks', '0003.txt'), '');
  writeFileSync(join(dir, 'marks', '0004.txt'), '');
  assert.deepEqual(progressOf(b.key, 'marks', parts), { step: 'Checking the marks', parts: 4, of: 4, percent: 83 });
  // From there, markBook says which of its last steps it's on.
  stageOf.set(b.key, 'Settling unsure lines (2 of 2)');
  assert.equal(progressOf(b.key, 'marks', parts).step, 'Settling unsure lines (2 of 2)');
  stageOf.clear();
});

test('the live view: how far a book’s notes have got', () => {
  const b = book('Ledger');
  const done = { model: 'kimi-k3', rounds: 1, secs: 1, at: '' };
  const parts = [1, 2, 3, 4];
  assert.equal(progressOf(b.key, 'notes', parts).step, 'Listing who’s who');
  writeJson(join(bookDir(b.key), 'notes-by.json'), { roster: done, parts: { 1: done } });
  // The list of who's who and one of four parts: 2 of 7 steps.
  assert.deepEqual(progressOf(b.key, 'notes', parts), { step: 'Writing notes, part by part', parts: 1, of: 4, percent: 28 });
  writeJson(join(bookDir(b.key), 'notes-by.json'), { roster: done, parts: { 1: done, 2: done, 3: done, 4: done }, fixed: done });
  assert.deepEqual(progressOf(b.key, 'notes', parts), { step: 'Reading them through as a reader would', parts: 4, of: 4, percent: 85 });
});

test('the admin page: each step by its key, and each part as it stands', () => {
  assert.equal(stepKey('marks', 'Fixing what the check found (round 2)', false), 'check');
  assert.equal(stepKey('marks', 'Marking again the 3 parts the backup model did', false), 'redo');
  assert.equal(stepKey('marks', 'Settling unsure lines (1 of 2)', false), 'settle');
  assert.equal(stepKey('music', 'Gathering the soundtrack', false), 'gather');
  assert.equal(stepKey('music', 'Getting ready', false), 'fetch');
  assert.equal(stepKey('music', 'Keeping its tracks in the file store, 2 of 5', true), 'store');
  assert.equal(stepKey('notes', 'Reading them through as a reader would', false), 'review');
  const b = book('Dots');
  const dir = bookDir(b.key);
  mkdirSync(join(dir, 'marks'), { recursive: true });
  writeFileSync(join(dir, 'marks', '0001.txt'), '');
  writeFileSync(join(dir, 'marks', '0002.txt'), '');
  const by = (model: string) => ({ model, rounds: 1, secs: 1, at: '' });
  writeJson(join(dir, 'marked-by.json'), { 1: by('kimi-k3'), 2: by('nemotron-3-ultra') });
  const ctx = newJob(b.key, b.title, 'marks');
  ctx.parts.set(3, 1);
  assert.deepEqual(partStates({ b, phase: 'marks', ctx }, [1, 2, 3, 4]), ['done', 'backup', 'now', 'wait']);
});

test('each step a book goes through is logged as it starts, and how long the last one took', () => {
  const b = book('Stepping');
  const ctx = newJob(b.key, b.title, 'marks');
  const job: Job = { b, phase: 'marks', since: Date.now(), ctx, step: '', stepSince: 0 };
  const lines: string[] = [];
  const was = console.log;
  console.log = (line: string) => lines.push(line);
  try {
    assert.equal(trackStep(job), 'fetch');
    assert.equal(trackStep(job), 'fetch');
    job.stepSince -= 65_000;
    job.parts = [1, 2];
    assert.equal(trackStep(job), 'cast');
  } finally {
    console.log = was;
  }
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Stepping: marks step fetch started$/);
  assert.match(lines[1], /Stepping: marks step fetch done in 1m 5s, step cast started$/);
  assert.deepEqual(ctx.log.map((l) => l.text), ['marks step fetch started', 'marks step fetch done in 1m 5s, step cast started']);
  assert.equal(job.step, 'cast');
});

test('a step asked to be done again is the one the book was on when asked, whatever it gets to before it ends', () => {
  const b = book('Redone');
  const ctx = newJob(b.key, b.title, 'marks');
  const job: Job = { b, phase: 'marks', since: Date.now(), ctx, step: '', stepSince: 0 };
  running.set(b.sha256, job);
  const was = console.log;
  console.log = () => {};
  try {
    asked({ id: 1, kind: 'redo', args: { id: b.sha256, task: 'marks' } } as unknown as Parameters<typeof asked>[0]);
    job.parts = [1, 2];
    trackStep(job);
  } finally {
    console.log = was;
    running.delete(b.sha256);
  }
  assert.equal(job.cut, 'redo');
  assert.equal(ctx.controller.signal.aborted, true);
  assert.equal(job.redo, 'fetch');
  assert.equal(job.step, 'cast');
});

test('the live view: the queue, marks first, then notes, with how the failed ones went', () => {
  const fresh = book('Fresh');
  const halfway = book('Halfway', { started: true, lastRead: '2026-10-08T00:00:00.000Z' });
  const done = book('Done');
  const server = new Map([[halfway.sha256, marked()], [done.sha256, marked(9)]]);
  failures.set(halfway.sha256, { count: 2, next: Date.parse('2026-10-08T12:00:00.000Z'), why: 'NVIDIA was busy' });
  assert.deepEqual(queueOf([done, halfway, fresh], server), [
    { id: fresh.sha256, title: 'Fresh', task: 'marks' },
    { id: halfway.sha256, title: 'Halfway', task: 'notes', failed: { times: 2, next: '2026-10-08T12:00:00.000Z', why: 'NVIDIA was busy' } },
  ]);
  failures.clear();
});

test('the notes go into "by" before the credit for the research, within 200 characters', () => {
  const kimi = 'Kimi K3 (reasoning high, NVIDIA)';
  assert.equal(byWithNotes(`${kimi} parts 1-19; research by Antigravity`, kimi), `${kimi} parts 1-19; notes by ${kimi}; research by Antigravity`);
  assert.equal(byWithNotes(`${kimi} parts 1-4; cast by ${kimi}`, kimi), `${kimi} parts 1-4; notes by ${kimi}; cast by ${kimi}`);
  const long = `${kimi} parts 1-3, 5-6, 8-10, 12-14, 16-19; nemotron-3-ultra parts 4, 7, 11, 15; cast by ${kimi}`;
  const by = byWithNotes(long, `${kimi} and nemotron-3-ultra`);
  assert.ok(by.length <= 200);
  assert.ok(by.includes('notes by'), 'the research credit goes, not the notes');
  assert.ok(!by.includes('cast by'));
});
