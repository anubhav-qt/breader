import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowBook, LoadedBook } from '../../books/types';

const saved = new Map<string, unknown>();
vi.mock('../../lib/store', () => ({
  readLocal: (k: string, fallback: unknown) => (saved.has(k) ? saved.get(k) : fallback),
  writeLocal: (k: string, v: unknown) => saved.set(k, v),
}));
vi.mock('../../data/sync', () => ({ record: () => {} }));

const KEY = 'breader.reader.v1';
const load = async () => {
  vi.resetModules();
  return import('./settings');
};

describe('manga direction', () => {
  beforeEach(() => saved.clear());

  it('reads a new manga left to right for a new reader', async () => {
    const { loadSettings, mangaLookOf } = await load();
    const s = loadSettings();
    expect(s.mangaDir).toBe('ltr');
    expect(mangaLookOf(s, 'new', false).dir).toBe('ltr');
  });

  it('moves a reader from before to left to right, and each manga keeps its own', async () => {
    saved.set(KEY, { v: 5, mangaDir: 'rtl', mangaOwn: { one: { dir: 'rtl', layout: 'pages' } } });
    const { loadSettings, mangaLookOf } = await load();
    const s = loadSettings();
    expect(s.mangaDir).toBe('ltr');
    expect(s.v).toBe(6);
    expect(mangaLookOf(s, 'one', false).dir).toBe('rtl');
    expect(mangaLookOf(s, 'two', false).dir).toBe('ltr');
  });

  it('keeps right to left once picked after the change', async () => {
    saved.set(KEY, { v: 6, mangaDir: 'rtl' });
    const { loadSettings } = await load();
    expect(loadSettings().mangaDir).toBe('rtl');
  });
});

describe('a book that only scrolls', () => {
  beforeEach(() => saved.clear());

  it('reads in Modern, and a change there leaves the layout picked for other books', async () => {
    const { loadSettings, onlyScrolling } = await load();
    let kept = { ...loadSettings(), style: 'book' as const } as ReturnType<typeof loadSettings>;
    const [shown, update] = onlyScrolling(kept, (fn) => { kept = fn(kept); });
    expect(shown.style).toBe('modern');
    update((s) => ({ ...s, [s.style]: { ...s[s.style], size: 31 } }));
    expect(kept.style).toBe('book');
    expect(kept.modern.size).toBe(31);
    expect(kept.book.size).not.toBe(31);
  });
});

describe('how a PDF is shown', () => {
  const pdf = (plain: boolean) => ({ kind: 'flow', pdf: { kind: 'pdf', plain } }) as unknown as FlowBook;

  it('is as it reads best, until the reader picks', async () => {
    const { pdfShownAs } = await load();
    expect(pdfShownAs(pdf(true).pdf!, undefined)).toBe('text');
    expect(pdfShownAs(pdf(false).pdf!, undefined)).toBe('pages');
    expect(pdfShownAs(pdf(true).pdf!, { as: 'pages' })).toBe('pages');
    expect(pdfShownAs(pdf(false).pdf!, { as: 'text' })).toBe('text');
    expect(pdfShownAs(pdf(true).pdf!, { sharp: true })).toBe('text');
  });

  it('is its pages when it has no words, whatever’s picked, and never for another book', async () => {
    const { pagesShown } = await load();
    const wordless = { kind: 'pdf', pages: 3 } as unknown as LoadedBook;
    const scan = pdf(false);
    expect(pagesShown(wordless, { as: 'text' })).toBe(wordless);
    expect(pagesShown(scan, undefined)).toBe(scan.pdf);
    expect(pagesShown(pdf(true), undefined)).toBeNull();
    expect(pagesShown({ kind: 'flow' } as unknown as FlowBook, { as: 'pages' })).toBeNull();
  });
});
