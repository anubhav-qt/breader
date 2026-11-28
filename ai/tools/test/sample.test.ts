import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { PASSAGE_WORDS, paragraphsOf, PLACES, passages, SKIP_WORDS } from '../sample.ts';

/*
 * The passages a book's language is told by (sample.ts): past the first pages, then a few places
 * further in, each about PASSAGE_WORDS long, in reading order.
 */

/** A paragraph of `n` words, each naming its paragraph and place: p3w0 p3w1… */
const para = (p: number, n: number) => Array.from({ length: n }, (_, w) => `p${p}w${w}`).join(' ');
const book = (paragraphs: number, words: number) => Array.from({ length: paragraphs }, (_, p) => para(p, words));
const half = () => 0.5;

test('the first passage starts past the first two pages', () => {
  const out = passages(book(100, 50), half);
  // 600 words in, at 50 a paragraph: paragraph 12.
  assert.equal(SKIP_WORDS, 600);
  assert.ok(out[0].startsWith('p12w0 '), out[0]);
});

test('each passage is about PASSAGE_WORDS long, running on into the next paragraphs', () => {
  const out = passages(book(100, 20), half);
  for (const p of out) assert.equal(p.split(' ').length, PASSAGE_WORDS);
  assert.ok(out[0].startsWith('p20w0 ') && out[0].includes('p22w0'), 'ran on past its own paragraph');
});

test('the start and PLACES more, in reading order, the same place only once', () => {
  let n = 0;
  const spread = () => [0.1, 0.5, 0.9][n++ % 3];
  const out = passages(book(1000, 10), spread);
  assert.equal(out.length, 1 + PLACES);
  const at = out.map((p) => Number(p.split('w')[0].slice(1)));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  // All on the same place, they come once.
  assert.equal(passages(book(1000, 10), half).length, 2);
});

test('the middle places stay between a quarter and most of the book', () => {
  const low = passages(book(1000, 10), () => 0);
  const high = passages(book(1000, 10), () => 0.999);
  assert.equal(Number(low[1].split('w')[0].slice(1)), 250);
  assert.ok(Number(high[1].split('w')[0].slice(1)) <= 850);
});

test('a short book skips only its first fifth', () => {
  const out = passages(book(10, 10), half);
  assert.ok(out[0].startsWith('p2w0'), out[0]);
});

test('a book with no words gives none, and blank paragraphs are left out', () => {
  assert.deepEqual(passages([]), []);
  assert.deepEqual(passages(['', '  ', '—']), []);
  const out = passages(['', 'One two three.', '   '], half);
  assert.deepEqual(out, ['One two three.']);
});

test('the words of other scripts count too', () => {
  const out = passages(['Это первая строка книги.', 'これは本です。'], half);
  assert.ok(out[0].startsWith('Это'));
});

test('a real book’s passages, parsed as the reader parses it', async () => {
  const bytes = new Uint8Array(readFileSync(new URL('../../../frontend/public/samples/alice.epub', import.meta.url)));
  const out = passages(await paragraphsOf(bytes, 'EPUB'));
  assert.equal(out.length, 1 + PLACES);
  for (const p of out) assert.equal(p.split(' ').length, PASSAGE_WORDS);
  assert.ok(!out[0].includes('Project Gutenberg'), 'skipped what comes before the story');
});
