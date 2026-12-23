import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

/** A PDF of one line a page. */
function pdfOf(pages: string[]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (const line of pages) {
    const drawn = `BT /F1 11 Tf 50 700 Td (${line}) Tj ET`;
    objects.push(`<< /Length ${drawn.length} >>\nstream\n${drawn}\nendstream`);
    const contents = objects.length;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const table = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/** The sampler as the server runs it (server/src/jobs/langs.ts): the book on stdin, in an image with no canvas package. */
function sampled(book: Buffer, format: string) {
  const noCanvas = new URL('./no-canvas.mjs', import.meta.url).href;
  const cli = fileURLToPath(new URL('../cli/sample.ts', import.meta.url));
  return spawnSync(process.execPath, ['--import', 'tsx', '--import', noCanvas, cli, format], { input: book, encoding: 'utf8' });
}

test('a PDF’s passages are all the sampler says on stdout, its warnings kept off it', () => {
  const run = sampled(pdfOf(['La vieille maison dormait.', 'La pluie tombait sur la ville.']), 'PDF');
  assert.equal(run.status, 0, run.stderr);
  const { passages: out } = JSON.parse(run.stdout) as { passages: string[] };
  assert.ok(out.join(' ').includes('La pluie tombait sur la ville.'), run.stdout);
  // pdf.js did warn, as it does in the image: they can still be read there.
  assert.match(run.stderr, /Warning: .*canvas/);
});

test('a book the sampler can’t read fails, with why on stderr and nothing on stdout', () => {
  const run = sampled(Buffer.from('not a pdf'), 'PDF');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /Invalid PDF/);
});

test('a passage of a Japanese book is a few lines, never pages: it has no spaces to count words by', () => {
  const paragraphs = Array.from({ length: 400 }, () => '雨が窓を流れていた。家は静かだった。');
  const out = passages(paragraphs, half);
  assert.equal(out.length, 2);
  for (const p of out) assert.ok(p.length > 100 && p.length < 160, `${p.length} letters`);
});
