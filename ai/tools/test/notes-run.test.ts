import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Notes } from '../validate.ts';
import type { QueueBook } from '../lib.ts';
import { answerWith, calls } from './nvidia.ts';
import { epub } from './lantern.ts';

/*
 * A whole Revisit run (notes.ts) on The Test Lantern (lantern.ts), with NVIDIA played by the test:
 * the model's lines are wrong, its fixes are no help and its read-through breaks entries, and the
 * notes still come out with every good line and no errors.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
const { Balancer } = await import('../balancer.ts');
const { castPass } = await import('../cast.ts');
const { startBook } = await import('../fetch.ts');
const { LADDER } = await import('../kimi.ts');
const { bookDir, QUEUE, readJson, writeJson } = await import('../lib.ts');
const { writeNotes } = await import('../notes.ts');
const { validate } = await import('../validate.ts');

const CAST = `cast elena F | Elena | A traveller | 0:3 "she said"
cast marlo M | Marlo | Meets Elena at the ferry | 0:4 "He called it"
cast masked-knight M | The masked knight | A knight in a mask | 1:1, as the reader believes
cast ines F | Ines | Marlo's sister | 1:3
change masked-knight 1:3 F | Unmasked as Ines`;


const LONG = `${'Elena walks on and on through the long wet night. '.repeat(10)}`;
/** Good lines among bad ones: a spot the book doesn't have, a text too long to keep whole, an entry with no about. */
const PART = `about elena 0:2 | a traveller — at the ferry
event elena 0:3 | Elena speaks.
about elena 1:4 | ${LONG}
about marlo 0:3 | Marlo waits (at the ferry).
merge masked-knight 1:3 nobody-at-all
entry person stranger
name stranger 0:2 | The stranger
about stranger 0:2 | Someone who isn't in the cast.`;
const ROSTER = `entry person elena
name elena 0:2 | Elena
entry person marlo
name marlo 0:2 | Marlo
entry person ines
name ines 1:3 | Ines`;

answerWith((_model, user) => {
  if (user.includes('# Your task: the entries') || user.includes('# Fix it')) return ROSTER;
  if (user.includes('# Fix these')) return 'entry person elena\nname elena 0:2 | Elena\ndrop marlo-not-asked\ndrop elena2';
  if (user.includes('# Your task: read them')) return 'drop elena\ndrop marlo\ndrop ines\ndrop masked-knight\nabout elena 0:3 | She said so.\nabout marlo 0:9999 | Nowhere.';
  if (user.includes('# Your task: part')) return PART;
  return CAST;
});

const lb = new Balancer(LADDER, { waitForTopS: 300, strikesToFall: 3, maxTries: Infinity, patient: true });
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
await castPass(book, lb);


writeJson(QUEUE, { made: b.added, books: [b], skipped: [] });

test('wrong lines, useless fixes and a bad read-through still leave every good note and no errors', async () => {
  await writeNotes(b.key, lb, lb, { 'no-pack': true });
  const notes = readJson<Notes>(join(bookDir(book.key), 'notes.json'));
  const errors = validate(book, false).errors.filter((e) => e.startsWith('notes.json'));
  assert.deepEqual(errors, []);
  assert.deepEqual(notes.people.map((p) => p.id), ['elena', 'marlo'], 'four drops of three entries aren’t believed; ines has no about, so there’s nothing to keep');
  const elena = notes.people.find((p) => p.id === 'elena')!;
  assert.deepEqual(elena.about.map((a) => a.text), ['A traveller, at the ferry.', 'She said so.', LONG.slice(0, 299)]);
  assert.deepEqual(elena.events?.map((e) => e.text), ['Elena speaks.']);
  const marlo = notes.people.find((p) => p.id === 'marlo')!;
  assert.deepEqual(marlo.names.map((n) => n.at), ['0:3'], 'its name waits for its first about');
  assert.deepEqual(marlo.about.map((a) => a.text), ['Marlo waits, at the ferry.']);
  assert.ok(calls.filter((c) => c.user.includes('# Fix these')).length <= 4);
});
