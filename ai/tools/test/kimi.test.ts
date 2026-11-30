import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Book } from '../lib.ts';

/*
 * A call asked again smaller (balancer.ts, Sized): which parts of the book it keeps at each share,
 * and how the parts left out are said. A made-up book of five parts, a hundred words each, and
 * one empty part that never counts.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { bookDir, partName, writeJson } = await import('../lib.ts');
const { bookText, context, keepAt, keptParts, SHRINKS } = await import('../kimi.ts');

const WORDS = [100, 100, 100, 0, 100, 100];

function book(): Book {
  const sections = WORDS.map((words, i) => ({
    title: `Chapter ${i + 1}`,
    blocks: [{ tag: 'p', text: `Part ${i + 1}.`, words }],
    words,
    print: '1:00000000',
  }));
  const parts = WORDS.map((words, i) => ({ n: i + 1, from: [i, 0] as [number, number], to: [i, 0] as [number, number], words }));
  const b: Book = {
    v: 1,
    key: 'five-parts-00000001',
    sha256: '1'.padStart(64, '0'),
    title: 'Five Parts',
    author: '',
    format: 'EPUB',
    kind: 'flow',
    words: 500,
    style: 'double',
    sections,
    parts,
    segs: [],
    stray: [],
  };
  const dir = join(bookDir(b.key), 'text');
  mkdirSync(dir, { recursive: true });
  for (const p of parts) writeFileSync(join(dir, `${partName(p.n)}.md`), `The text of part ${p.n}.`);
  writeJson(join(bookDir(b.key), 'book.json'), b);
  return b;
}

const b = book();

test('a share of 1 keeps every part with words', () => {
  assert.deepEqual(keptParts(b, null, 1), [1, 2, 3, 5, 6]);
  assert.deepEqual(keptParts(b, 3, 1), [1, 2, 3, 5, 6]);
});

test('each level keeps a fifth less of the book, from the start when there is no focus', () => {
  assert.equal(SHRINKS, 3);
  assert.deepEqual([0, 1, 2, 3].map(keepAt), [1, 0.8, 0.6, 0.4]);
  assert.deepEqual(keptParts(b, null, keepAt(1)), [1, 2, 3, 5]);
  assert.deepEqual(keptParts(b, null, keepAt(2)), [1, 2, 3]);
  assert.deepEqual(keptParts(b, null, keepAt(3)), [1, 2]);
});

test('with a focus, the parts nearest it are kept, in the book’s order', () => {
  assert.deepEqual(keptParts(b, 5, 0.6), [3, 5, 6]);
  assert.deepEqual(keptParts(b, 5, 0.4), [5, 6]);
  assert.deepEqual(keptParts(b, 3, 0.4), [2, 3]);
});

test('a level past the smallest keeps as much as the smallest', () => {
  assert.equal(keepAt(9), keepAt(SHRINKS));
});

test('however small the share, the focus part stays', () => {
  assert.deepEqual(keptParts(b, 5, 0.01), [5]);
  assert.deepEqual(keptParts(b, null, 0.01), [1]);
});

test('the parts left out are said once per gap, one part or a run of them', () => {
  const text = bookText(b, [1, 5]);
  assert.equal(text, [
    'The text of part 1.',
    '(Parts 2 to 3 are left out here, to keep this call smaller.)',
    'The text of part 5.',
    '(Part 6 is left out here, to keep this call smaller.)',
  ].join('\n\n'));
});

test('a book kept whole has no line about parts left out', () => {
  assert.doesNotMatch(bookText(b, keptParts(b, null, 1)), /left out/);
});

test('a smaller call says the book is cut down, and keeps the research whole', () => {
  assert.match(context(b), /^# The whole book\n/);
  const small = context(b, 1, 0.4);
  assert.match(small, /^# The book, cut down for this call\n/);
  assert.match(small, /# Research notes\n\n\(none\)/);
  assert.match(small, /Parts 3 to 6 are left out/);
});

test('with several parts in focus, those go first, then the parts nearest any of them', () => {
  assert.deepEqual(keptParts(b, [2, 6], 0.4), [2, 6]);
  assert.deepEqual(keptParts(b, [2, 6], 0.8), [1, 2, 3, 6]);
  assert.deepEqual(keptParts(b, [6, 2], 0.01), [2]);
});

test('settling a book too long for the model takes the parts with unsure lines that fit, and leaves the rest for the next call', async () => {
  const { settleCall } = await import('../mark.ts');
  const line = (part: number) => ({ file: `marks/${part}.txt`, n: 1, part, note: '', line: `${part - 1}:1 ?` });
  const all = [line(1), line(3), line(6)];
  const whole = settleCall(b, all, 1);
  assert.deepEqual(whole.items, all, 'a book that fits settles every line in one call');
  const cut = settleCall(b, all, 0.4);
  assert.deepEqual(cut.parts, [1, 3]);
  assert.deepEqual(cut.items, [line(1), line(3)]);
  assert.deepEqual(settleCall(b, [line(6)], 0.4).items, [line(6)], 'the next call takes the rest');
});
