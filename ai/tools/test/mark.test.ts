import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { QueueBook } from '../lib.ts';
import { answerWith, calls } from './nvidia.ts';
import { epub, MARKS } from './lantern.ts';

/*
 * Marking and fixing (mark.ts) on The Test Lantern (lantern.ts), with NVIDIA played by the test: a
 * garbled answer is refused and asked again, a part with errors is fixed again and again while
 * each round leaves fewer, and a fix with more is let go. Each error here is a line spoken by
 * someone who isn't in the cast.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
const { Balancer } = await import('../balancer.ts');
const { castPass } = await import('../cast.ts');
const { startBook } = await import('../fetch.ts');
const { castOf, LADDER, mergeCast } = await import('../kimi.ts');
const { acceptGuesses, fixBatches, garbled, markParts, marksFile, quotesAsked, settle, withQuote } = await import('../mark.ts');
const { mend, mendPart, withoutDoubt } = await import('../marks.ts');
const { blockAt } = await import('../lib.ts');
const { validate } = await import('../validate.ts');

const CAST = `cast elena F | Elena | A traveller | 0:3 "she said"
cast marlo M | Marlo | Meets Elena at the ferry | 0:4 "He called it"
cast masked-knight M | The masked knight | A knight in a mask | 1:1, as the reader believes
cast ines F | Ines | Marlo's sister | 1:3
change masked-knight 1:3 F | Unmasked as Ines`;

const ONE_ERROR = MARKS.replace('0:2.1 marlo', '0:2.1 nobody');
const TWO_ERRORS = ONE_ERROR.replace('0:3.1 elena', '0:3.1 somebody');
const THREE_ERRORS = TWO_ERRORS.replace('1:4.1 ines', '1:4.1 anybody');
/** Nonsense in every script, the way Kimi K3 now and then answers a part. */
const GARBLED = Array.from({ length: 40 }, (_, i) => `zq${i} wv 我感到 <|im_sep|> ýŒá ハイント xo:${i} — qq vv ww ${'ab '.repeat(10)}`).join('\n');

/** What the model sends back for each mark and fix, in turn: after the marks run out, three errors. */
let marks: string[] = [];
let fixes: string[] = [];
let settles: string[] = [];
answerWith((_model, user) => {
  if (user.includes('# Fix these')) return `=== part 1 ===\n${fixes.shift()}`;
  if (user.includes('# Settle these')) return settles.shift()!;
  if (user.includes('# Mark part 1')) return marks.shift() ?? THREE_ERRORS;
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

const fixCalls = () => calls.filter((c) => c.user.includes('# Fix these')).length;
const markCalls = () => calls.filter((c) => c.user.includes('# Mark part 1')).length;

test('marks, a fix with its part headings and cast lines, and an empty answer aren’t garbled', () => {
  assert.equal(garbled(MARKS, true), null);
  assert.equal(garbled(`=== part 1 ===\n${MARKS}\ncast nobody M | Nobody | A stranger | 0:2 "he"`, true), null);
  assert.equal(garbled('', true), null);
});

test('nonsense is garbled, judged as it comes in once there’s enough of it', () => {
  assert.equal(garbled(GARBLED, true), 'a garbled answer: 0 of its 40 lines read as marks');
  assert.equal(garbled(GARBLED.slice(0, 1000), false), null, 'too little yet');
  assert.match(garbled(GARBLED.slice(0, 3000), false) ?? '', /^a garbled answer/);
  assert.equal(garbled(`${MARKS}0:9 ${'x'.repeat(400)}`, true), null, 'one long line among marks');
  assert.match(garbled(`0:1 ${'x'.repeat(400)}\n0:2 ${'x'.repeat(400)}`, true) ?? '', /^a garbled answer: 0 of its 2/, 'long lines that start like marks');
});

test('a garbled answer is refused and the part asked again, a size smaller', async () => {
  marks = [GARBLED, MARKS];
  fixes = [];
  const before = markCalls();
  const failed = await markParts(book, [1], lb);
  assert.deepEqual(failed, []);
  assert.equal(markCalls() - before, 2);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), MARKS);
});

test('a part is fixed again and again while each round leaves fewer errors', async () => {
  fixes = [TWO_ERRORS, ONE_ERROR, MARKS];
  const before = fixCalls();
  const failed = await markParts(book, [1], lb);
  assert.deepEqual(failed, []);
  assert.equal(fixCalls() - before, 3);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), MARKS);
});

test('a fix with more errors is let go, fixing stops, and the part is closed in code', async () => {
  fixes = [ONE_ERROR, THREE_ERRORS, MARKS];
  const before = fixCalls();
  const failed = await markParts(book, [1], lb);
  assert.deepEqual(failed, [], 'no slip of a model fails a part');
  assert.equal(fixCalls() - before, 2);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), ONE_ERROR);
  const nobody = validate(book, false).cast!.people.find((p) => p.id === 'nobody')!;
  assert.deepEqual([nobody.name, nobody.gender, nobody.minor], ['Nobody', 'N', true], 'in the narrator’s voice');
});

test('a part is closed with nothing made up: bad lines go, and quotes with no one are unknown', async () => {
  const slips = MARKS.replace('0:2.1 marlo\n', '').replace(/$/, '0:5.9 elena\n0:4 "words that aren’t there" marlo\nwhat is this\n');
  marks = [slips];
  fixes = ['', ''];
  assert.deepEqual(await markParts(book, [1], lb), []);
  const lines = readFileSync(marksFile(book, 1), 'utf8').trim().split('\n').sort();
  assert.deepEqual(lines, MARKS.trim().replace('0:2.1 marlo', '0:2.1 unknown ?').split('\n').sort());
});

test('a fix answers with only what’s missing, and a line it has takes the old one’s place', async () => {
  marks = [MARKS.replace('0:2.1 marlo\n', '').replace('0:3.1 elena', '0:3.1 marlo')];
  fixes = ['0:2.1 marlo\n0:3.1 elena\n0:77.1 elena'];
  assert.deepEqual(await markParts(book, [1], lb), []);
  const lines = readFileSync(marksFile(book, 1), 'utf8').trim().split('\n').sort();
  assert.deepEqual(lines, MARKS.trim().split('\n').sort());
  const asked = calls.filter((c) => c.user.includes('# Fix these')).at(-1)!.user;
  assert.match(asked, /Quotes with no mark\. Each needs a line:\n0:2\.1 is “[^”]+”\n {2}in \[0:2\] \S+/, 'with the paragraph beside it');
});

test('a part is asked for with every quote’s number, or told it has none', () => {
  const asked = calls.filter((c) => c.user.includes('# Mark part 1')).at(-1)!.user;
  for (const g of book.segs) assert.ok(asked.includes(`${g.s}:${g.b}.${g.n}`));
  assert.match(quotesAsked(['0:2.1', '0:3.1']), /has 2 numbered quotes, and no others[\s\S]*0:2\.1, 0:3\.1$/);
  assert.match(quotesAsked([]), /no numbered quotes/);
});

test('a marks file that doesn’t start with its narrator gets one', () => {
  assert.equal(mendPart(book, 1, '0:2.1 marlo'), 'narrator third\n0:2.1 marlo');
  assert.equal(mendPart(book, 1, 'narrator elena\n0:2.1 marlo'), 'narrator elena\n0:2.1 marlo');
  const { from } = book.parts[0];
  assert.equal(mendPart(book, 1, `# a note\n${from[0]}:${from[1]} narrator third pov elena`), '# a note\nnarrator third pov elena');
  assert.equal(mendPart(book, 1, ''), 'narrator third\n');
});

test('a fix call takes 8 parts at most, neighbours together, every part once', () => {
  const ns = Array.from({ length: 20 }, (_, i) => i * 3 + 1);
  const calls = fixBatches(ns);
  assert.deepEqual(calls.map((c) => c.length), [8, 8, 4]);
  assert.deepEqual(calls.flat(), ns);
  assert.deepEqual(fixBatches([]), []);
});

test('a line is mended only when what it means is plain', () => {
  assert.equal(mend(book, 1, '0:2.1 marlo M'), '0:2.1 marlo', 'the gender goes');
  assert.equal(mend(book, 1, '0:2.1 marlo M minor ?'), '0:2.1 marlo ?', 'and the flags stay');
  assert.equal(mend(book, 1, '0:5 elena'), '0:5.1 elena', 'the paragraph’s only quote');
  assert.equal(mend(book, 1, '0:5 -'), '0:5.1 -');
  assert.equal(mend(book, 1, '0:2.1 Marlo'), '0:2.1 marlo', 'no id has capitals');
  assert.equal(mend(book, 1, '0:2.1 narrator'), '0:2.1 -', 'the narrator’s quote isn’t speech');
  assert.equal(mend(book, 1, '0:2.1 - think'), '0:2.1 -');
  const text = (at: [number, number]) => blockAt(book, at)!.text.trim().replace(/\s+/g, ' ');
  assert.equal(mend(book, 1, '0:4 whole marlo think'), `0:4 "${text([0, 4])}" marlo think`, 'a whole paragraph has its words');
  const bare = text([0, 4]).replace(/[^\p{L}\p{N} ]/gu, '');
  assert.match(mend(book, 1, `0:4 "${bare}" marlo`), /^0:4 "[^]+" marlo$/);
  assert.notEqual(mend(book, 1, `0:4 "${bare}" marlo`), `0:4 "${bare}" marlo`, 'words copied without their punctuation');
  assert.equal(mend(book, 1, `0:4.1 "${text([0, 4])}" marlo`), `0:4 "${text([0, 4])}" marlo`, 'words take no number');
  assert.equal(mend(book, 1, '0:4 "words that are nowhere" marlo'), '0:4 "words that are nowhere" marlo');
  assert.equal(mend(book, 1, '0:2 marlo'), '0:2 marlo', 'one of two quotes: which isn’t known');
  for (const line of ['0:2.1 marlo', '0:2.1 marlo think', '0:2 "Over here" marlo', '0:2 narrator marlo', 'rest -', 'narrator third', '9:9 marlo', '# 0:2 marlo']) {
    assert.equal(mend(book, 1, line), line);
  }
});

test('checking one part finds the errors the whole check finds in it', async () => {
  writeFileSync(marksFile(book, 1), THREE_ERRORS.replaceAll('body', 'person'));
  const inPart = (errors: string[]) => errors.filter((e) => e.includes('marks/0001.txt')).sort();
  const whole = inPart(validate(book, false).errors);
  assert.equal(whole.length, 3);
  assert.deepEqual(inPart(validate(book, false, [1]).errors), whole);
});

test('settling asks about a quote closed as unknown, and takes the answer', async () => {
  writeFileSync(marksFile(book, 1), MARKS.replace('0:2.1 marlo', '0:2.1 unknown ?'));
  settles = ['U1 0:2.1 Marlo'];
  await settle(book, lb);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), MARKS);
  const asked = calls.filter((c) => c.user.includes('# Settle these')).at(-1)!.user;
  assert.match(asked, /U1 0:2\.1 unknown \?/);
});

test('a settle answer with only the speaker is for the line it numbers', async () => {
  writeFileSync(marksFile(book, 1), MARKS.replace('0:2.1 marlo', '0:2.1 unknown ?'));
  settles = ['U1 Marlo'];
  await settle(book, lb);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), MARKS);
  assert.equal(withQuote('0:2.1 unknown ?', '-'), '0:2.1 -');
  assert.equal(withQuote('0:2.1 unknown ?', '0:2.1 ines think'), '0:2.1 ines think');
  assert.equal(withQuote('0:4 "Over here" marlo ?', 'marlo'), '0:4 "Over here" marlo');
  assert.equal(withQuote('0:4@2 "Over" marlo ?', '0:4 unknown ?'), '0:4@2 "Over" unknown ?');
  assert.equal(withQuote('0:4 "Over" marlo ?', '0:4 "Over here" ines think ?'), '0:4 "Over here" ines think ?');
  assert.equal(withQuote('0:4 "Over here" marlo ?', '-'), '-');
  assert.equal(withQuote('0:2.1 marlo ?', '0:3.1 ines'), '0:3.1 ines', 'about another quote: left to be skipped');
  assert.equal(withQuote('0:2.1 marlo ?', 'nobody knows who said it'), 'nobody knows who said it');
});

test('a settle answer that breaks a part leaves the part as it was', async () => {
  const unsure = MARKS.replace('0:2.1 marlo', '0:2.1 unknown ?');
  writeFileSync(marksFile(book, 1), unsure);
  settles = ['U1 0:2.1 no-one-in-the-cast\ncast newcomer F | Newcomer | Someone | 0:2 "she"'];
  await settle(book, lb);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), unsure);
  acceptGuesses(book);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), unsure.replace('unknown ?', 'unknown'), 'for good, once nothing settles it');
});

test('after settling, every line still unsure keeps its best guess, so a book can pack', async () => {
  // Freaks: one line in the whole book, added by its words, given to no one and kept unsure by every
  // settle answer, was 100% unsure on every try and never packed.
  const unsure = MARKS.replace('0:2.1 marlo', '0:2.1 unknown ?')
    .replace('0:2.2 marlo', '0:2.2 marlo?')
    .replace('0:3.1 elena', '0:3.1 elena think ?')
    .replace('0:7 "I should never have come back" elena think', '0:7 "I should never have come back" unknown ?');
  writeFileSync(marksFile(book, 1), unsure);
  // The answer Freaks got each time: its marks file again, with no U numbers.
  settles = [unsure, unsure];
  await settle(book, lb);
  await settle(book, lb);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), unsure, 'nothing settled');
  acceptGuesses(book);
  const sure = MARKS.replace('0:2.1 marlo', '0:2.1 unknown')
    .replace('0:3.1 elena', '0:3.1 elena think')
    .replace('0:7 "I should never have come back" elena think', '0:7 "I should never have come back" unknown');
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), sure);
  assert.equal(validate(book, true).marks.spans.filter((s) => s.unsure).length, 0);
});

test('lines already sure are neither counted nor written again', () => {
  const spaced = MARKS.replace('come back" elena think', 'come back" elena  think');
  assert.notEqual(spaced, MARKS);
  writeFileSync(marksFile(book, 1), spaced);
  assert.equal(acceptGuesses(book), 0);
  assert.equal(readFileSync(marksFile(book, 1), 'utf8'), spaced);
});

test('a line keeps its words when its unsure mark goes', () => {
  assert.equal(withoutDoubt('0:0 "What was even that?" unknown ?'), '0:0 "What was even that?" unknown');
  assert.equal(withoutDoubt('0:4@2 "Who? Me?" marlo? think'), '0:4@2 "Who? Me?" marlo think');
  assert.equal(withoutDoubt('12:3.1 ines ? think'), '12:3.1 ines think');
  assert.equal(withoutDoubt('12:3.1 - '), '12:3.1 - ');
  assert.equal(withoutDoubt('narrator third'), 'narrator third');
  assert.equal(withoutDoubt('12:3.1 ines  think'), '12:3.1 ines  think', 'a sure line keeps its spacing');
});

test('a change of voice at a paragraph with no text is left out of the cast', () => {
  const changes = () => castOf(book).people.find((p) => p.id === 'ines')!.changes ?? [];
  const before = changes().length;
  mergeCast(book, ['change ines 9:99 M | Nowhere'], 'test');
  assert.equal(changes().length, before);
  mergeCast(book, ['change ines 1:4 M | Somewhere'], 'test');
  assert.equal(changes().length, before + 1);
});
