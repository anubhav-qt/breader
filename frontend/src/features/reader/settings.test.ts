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

describe('how wide the text is', () => {
  /** Narrow, medium and wide margins, as `[page, narrow, medium, wide]`. */
  const WIDTHS = [
    [200, 200, 200, 200],
    [280, 256, 232, 200],
    [320, 296, 272, 240],
    [360, 336, 312, 280],
    [390, 366, 342, 310],
    [412, 388, 364, 332],
    [600, 576, 552, 520],
    [639, 615, 591, 540],
    [640, 544, 512, 480],
    [700, 604, 572, 540],
    [768, 672, 620, 540],
    [820, 720, 620, 540],
    [1024, 720, 620, 540],
    [1280, 720, 620, 540],
    [1920, 720, 620, 540],
  ];

  it.each(WIDTHS)('on a page %i wide, each margin leaves it a width of its own', async (page, ...widths) => {
    const { DEFAULTS, MEASURES, textWidth } = await load();
    for (const small of [true, false]) {
      const got = MEASURES.map((m) => textWidth({ ...DEFAULTS.book, measure: m.v }, small, page));
      expect(got).toEqual(widths);
    }
  });

  /** What the text was before each margin had a least edge of its own: auto still is. */
  const wasOnAuto = (page: number, heldUp: boolean) => {
    const measure = heldUp && page <= 899 ? 720 : 620;
    const edges = page < 640 ? 24 : 96;
    return Math.max(260, Math.min(measure, page - edges));
  };

  it('is what it always was on auto, on a screen of any width, held up or on its side', async () => {
    const { DEFAULTS, textWidth } = await load();
    for (let page = 284; page <= 2000; page += 1) {
      // SMALL_SCREEN, asked here as a browser would.
      const onItsSide = page <= 716;
      const heldUp = page <= 899;
      expect(textWidth(DEFAULTS.book, onItsSide, page), `${page} on its side`).toBe(wasOnAuto(page, false));
      expect(textWidth(DEFAULTS.book, heldUp, page), `${page} held up`).toBe(wasOnAuto(page, true));
    }
  });

  it('shows auto as the margins it is: the narrowest where medium’s text has no room', async () => {
    const { DEFAULTS, SMALL_SCREEN, measureOf } = await load();
    expect(SMALL_SCREEN).toBe('(max-width: 899px) and (orientation: portrait), (max-width: 716px)');
    expect(measureOf(DEFAULTS.book, true)).toBe(720);
    expect(measureOf(DEFAULTS.book, false)).toBe(620);
    expect(measureOf({ ...DEFAULTS.book, measure: 540 }, true)).toBe(540);
  });

  it('keeps the narrowest margins clear for a width no longer offered', async () => {
    const { DEFAULTS, textWidth } = await load();
    expect(textWidth({ ...DEFAULTS.book, measure: 680 }, true, 360)).toBe(336);
    expect(textWidth({ ...DEFAULTS.book, measure: 680 }, false, 1280)).toBe(680);
  });
});
