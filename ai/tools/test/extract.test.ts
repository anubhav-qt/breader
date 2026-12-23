import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AiFile } from '../../../shared/src/ai.ts';

/*
 * A PDF as the marker takes it (extract.ts): chapters of paragraphs and each page's first one, or a
 * paragraph a page when its words can't be read. The PDFs are the golden set's (evals/pdf/files).
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
process.env.AI_ENV_FILE = join(work, 'none.env');
const { extract, pageTexts, parse } = await import('../extract.ts');
const { openPdf } = await import('../openPdf.ts');
const { checkFile } = await import('../import.ts');
const { bookDir, OUT, readJson, writeText } = await import('../lib.ts');
const { startBook } = await import('../fetch.ts');
const { packBook } = await import('../pack.ts');
const { moved } = await import('../twins.ts');
const { READING } = await import('../../../frontend/src/books/pdf/book.ts');

const PDFS = new URL('../../../evals/pdf/files/', import.meta.url);
const read = (name: string) => new Uint8Array(readFileSync(new URL(name, PDFS)));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const letters = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A PDF's own title, and each page's text. */
async function pagesOf(bytes: Uint8Array) {
  const doc = await openPdf(bytes);
  const meta = await doc.getMetadata();
  const title = (meta.info as { Title?: string }).Title?.trim();
  const pages = await pageTexts(doc);
  await doc.destroy();
  return { title, pages };
}

/** Whether some 16 letters in a row of a paragraph are on a page, or all of a shorter one. */
function onPage(paragraph: string, page: string): boolean {
  const run = 16;
  const mine = letters(paragraph);
  const theirs = letters(page);
  for (let i = 0; i === 0 || i + run <= mine.length; i++) {
    if (theirs.includes(mine.slice(i, i + run))) return true;
  }
  return false;
}

for (const name of ['indents.pdf', 'over-page.pdf', 'chapter-number.pdf']) {
  test(`${name}: chapters of paragraphs, and each page's first one`, async () => {
    const bytes = read(name);
    const { title, pages } = await pagesOf(bytes);
    const out = await parse(bytes, 'PDF', 'A Fallback');
    assert.equal(out.kind, 'flow');
    assert.equal(out.title, title || 'A Fallback');
    assert.equal(out.pdf?.reading, READING);
    assert.equal(out.pdf.pages.length, pages.length);
    assert.ok(out.sections.length >= 1);
    assert.ok(out.sections.some((s) => s.blocks.length > 1), 'more than one paragraph in a chapter');
    let last: [number, number] = [0, 0];
    out.pdf.pages.forEach(([s, b], page) => {
      const block = out.sections[s]?.blocks[b];
      assert.ok(block, `page ${page + 1} starts at a paragraph`);
      assert.ok(onPage(block.text, pages[page]), `page ${page + 1} starts with a paragraph that is on it`);
      assert.ok(s > last[0] || (s === last[0] && b >= last[1]), `page ${page + 1} is not before the one before it`);
      last = [s, b];
    });
  });
}

test('a PDF with no words to read is a paragraph a page, with no pages of its own', async () => {
  const bytes = read('no-words.pdf');
  const { title, pages } = await pagesOf(bytes);
  const out = await parse(bytes, 'PDF', 'A Fallback');
  assert.equal(out.kind, 'pdf');
  assert.equal(out.title, title || 'A Fallback');
  assert.equal(out.pdf, undefined);
  assert.deepEqual(out.sections, pages.map((text, i) => ({ title: `Page ${i + 1}`, blocks: [{ tag: 'page', text }] })));
});

const queued = (bytes: Uint8Array, key: string) => ({
  rank: 1, key, sha256: sha(bytes), title: key, author: '', format: 'PDF' as const, size: bytes.length, r2Key: 'x',
  started: false, progress: 0, lastRead: '2026-01-01T00:00:00.000Z', added: '2026-01-01T00:00:00.000Z', readers: 1,
});

test('the book kept here and its packed file say the pages, when it has them', async () => {
  const bytes = read('over-page.pdf');
  const { book } = await startBook(queued(bytes, 'over-page'), bytes);
  assert.deepEqual(book.pdf, (await parse(bytes, 'PDF', 'x')).pdf);
  writeText(join(bookDir('over-page'), 'marks', '0001.txt'), 'narrator third\n');
  packBook(book, 'a test');
  const file = readJson<AiFile>(join(OUT, `${book.sha256}.json`));
  assert.deepEqual(file.pdf, book.pdf);
  assert.deepEqual(checkFile(`${book.sha256}.json`, file).problems, []);

  // A twin's file takes the copy's own pages, and loses them when the copy has none.
  const twin: AiFile = { ...file, pdf: { reading: 0, pages: [[0, 0]] } };
  const map = new Map(book.sections.map((_, i) => [i, i]));
  assert.deepEqual(moved(twin, book, map).pdf, book.pdf);
  const plain = { ...book };
  delete plain.pdf;
  assert.equal(moved(twin, plain, map).pdf, undefined);
});

test('a PDF with no words to read has no pages in its book or its file', async () => {
  const bytes = read('no-words.pdf');
  const book = await extract('no-words', sha(bytes), bytes, 'PDF', 'No Words');
  assert.equal(book.kind, 'pdf');
  assert.equal('pdf' in book, false);
  assert.ok(existsSync(join(bookDir('no-words'), 'book.json')));
});

test('a page’s text is joined as it was when a page was one paragraph, so those marks are found again', async () => {
  const items = [
    { str: 'A  line that ends in a hy-', hasEOL: true },
    { str: 'phen, then a name: Jean-', hasEOL: true },
    { str: 'Luc.', hasEOL: true },
    // Marked content, which has no words of its own.
    { type: 'beginMarkedContent' },
    { str: 'The', hasEOL: false },
    { str: ' end.', hasEOL: false },
  ];
  const doc = { numPages: 2, getPage: async (p: number) => ({ getTextContent: async () => ({ items: p === 1 ? items : [] }) }) };
  const out = await pageTexts(doc as unknown as Parameters<typeof pageTexts>[0]);
  assert.deepEqual(out, ['A line that ends in a hyphen, then a name: Jean- Luc. The end.', '']);
});
