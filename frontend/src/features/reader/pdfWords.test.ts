import { describe, expect, it, vi } from 'vitest';
import type { PdfPages } from '../../books/types';

vi.mock('../../books/pdf/page', async (from) => ({ ...(await from<object>()), readPage: async (page: { read: unknown }) => page.read }));
const { boxAt, boxesOf, inkOf, pageWords, wordNear, wordsReady } = await import('./pdfWords');
type PageWords = Awaited<ReturnType<typeof pageWords>>;

/** One paragraph on two lines: "The cat sat" and "down there", ten points a letter. */
const word = (start: number, text: string, x: number, y: number) => ({ section: 0, block: 0, start, end: start + text.length, x0: x, x1: x + text.length * 10, y, size: 10, italic: false });
const PAGE: PageWords = {
  read: { turn: 0, mirrored: false, width: 400, height: 600 },
  words: [word(0, 'The', 50, 100), word(4, 'cat', 90, 100), word(8, 'sat', 130, 100), word(12, 'down', 50, 120), word(17, 'there', 100, 120)],
};

describe('words on a page', () => {
  it('are lit as one box for each line', () => {
    const boxes = boxesOf(PAGE, 0, 0, 0, 22);
    expect(boxes.map((b) => [Math.round(b.x0), Math.round(b.x1)])).toEqual([[50, 161], [50, 151]]);
    expect(boxes[0].y1).toBeLessThanOrEqual(boxes[1].y0);
  });

  it('are lit in part, up to the letter said', () => {
    const [box] = boxesOf(PAGE, 0, 0, 4, 6);
    expect(Math.round(box.x0)).toBe(90);
    expect(Math.round(box.x1)).toBe(111);
  });

  it('light nothing for a paragraph that isn’t here', () => {
    expect(boxesOf(PAGE, 0, 1, 0, 10)).toEqual([]);
    expect(boxAt(PAGE, 1, 0, 0)).toBeNull();
  });

  it('give a place its word, the next one for a space, and the last for the end', () => {
    const left = (offset: number) => Math.round(boxAt(PAGE, 0, 0, offset)!.x0);
    expect(left(5)).toBe(90);
    expect(left(7)).toBe(130);
    expect(left(22)).toBe(100);
  });

  it('are found under a tap, or near it, and never from the margins', () => {
    expect(wordNear(PAGE, 95, 97)?.at).toBe(4);
    expect(wordNear(PAGE, 127, 97)?.at).toBe(8);
    expect(wordNear(PAGE, 300, 97)).toBeNull();
    expect(wordNear(PAGE, 95, 400)).toBeNull();
  });

  it('are found by the letter under a tap: a line of Japanese is one word', () => {
    const line = (read: Partial<PageWords['read']>): PageWords => ({ read: { ...PAGE.read, ...read }, words: [word(0, '雨が窓を流れていた。家は静かだった。', 50, 100)] });
    expect(wordNear(line({}), 54, 97)?.at).toBe(0);
    expect(wordNear(line({}), 165, 97)?.at).toBe(11);
    expect(wordNear(line({}), 226, 97)?.at).toBe(17);
    expect(wordNear(line({ mirrored: true }), 235, 97)?.at).toBe(11);
  });

  it('are where they’re printed on a page read mirrored, as right to left is', () => {
    const [box] = boxesOf({ ...PAGE, read: { ...PAGE.read, mirrored: true } }, 0, 0, 0, 3);
    expect([Math.round(box.x0), Math.round(box.x1)]).toEqual([320, 351]);
  });
});

describe('words in italics on a page', () => {
  const lean = (at: { start: number; end: number }) => ({ ...PAGE, words: PAGE.words.map((w) => ({ ...w, italic: w.start >= at.start && w.end <= at.end })) });
  const rounded = (boxes: ReturnType<typeof inkOf>) => boxes.map((b) => [b.x0, b.x1, b.y0, b.y1].map((n) => Math.round(n * 10) / 10));
  const LINE = [89.5, 120.5, 91, 103];

  it('are lit past their end above, and before their start below', () => {
    const page = lean({ start: 4, end: 7 });
    expect(rounded(inkOf(page, 0, 0, 4, 7))).toEqual([LINE, [120.5, 122.5, 91, 96.5], [87.5, 89.5, 100, 103]]);
    // A find's paper stays an even strip.
    expect(rounded(boxesOf(page, 0, 0, 4, 7))).toEqual([LINE]);
  });

  it('are lit past an end only where the word there leans', () => {
    const last = inkOf(lean({ start: 8, end: 11 }), 0, 0, 0, 11);
    expect(rounded(last).slice(1)).toEqual([[160.5, 162.5, 91, 96.5]]);
    const first = inkOf(lean({ start: 0, end: 3 }), 0, 0, 0, 11);
    expect(rounded(first).slice(1)).toEqual([[47.5, 49.5, 100, 103]]);
    const middle = inkOf(lean({ start: 4, end: 7 }), 0, 0, 0, 11);
    expect(middle).toHaveLength(1);
  });

  it('never lie over the next line, however close', () => {
    const words = [{ ...word(0, 'The', 50, 100), italic: true }, { ...word(4, 'cat', 50, 108), italic: true }];
    const boxes = inkOf({ ...PAGE, words }, 0, 0, 0, 7);
    // The first line has no room under it, so nothing leans there.
    expect(boxes).toHaveLength(5);
    const second = boxes[1];
    const above = boxes.filter((b) => b.y0 < second.y0);
    expect(above).toHaveLength(2);
    for (const box of above) expect(box.y1).toBeLessThanOrEqual(second.y0);
  });

  it('lean up the page when it was printed on its side', () => {
    const boxes = inkOf({ ...lean({ start: 4, end: 7 }), read: { ...PAGE.read, turn: 1 } }, 0, 0, 4, 7);
    const [line, over, under] = boxes;
    expect([over.x0 >= line.x0, over.x1 <= line.x1]).toEqual([true, true]);
    expect([under.x0 >= line.x0, under.x1 <= line.x1]).toEqual([true, true]);
    expect(over.y1 === line.y0 || over.y0 === line.y1).toBe(true);
    expect(under.y1 === line.y0 || under.y0 === line.y1).toBe(true);
  });

  it('are lit as plain words are, right to left', () => {
    const page = lean({ start: 0, end: 22 });
    expect(inkOf({ ...page, read: { ...PAGE.read, mirrored: true } }, 0, 0, 0, 11)).toHaveLength(1);
  });
});

describe('a page’s words', () => {
  /** "It was a rain-" at the foot of page 1, "storm now." at the top of page 2. */
  const on = (text: string, glued = false) => ({ text, glued, x0: 0, x1: 10, y: 10, size: 10, italic: text === 'storm' });
  const pages = [[on('It'), on('was'), on('a'), on('rain-')], [on('storm'), on('now'), on('.', true)]];
  const cleanup = vi.fn();
  const pdf = {
    doc: { getPage: async (n: number) => ({ read: { turn: 0, mirrored: false, width: 400, height: 600, words: pages[n - 1] }, cleanup }) },
    places: [[{ page: 0, words: 5, length: 23, pieces: [{ start: 0, page: 0, first: 0, count: 4 }, { start: 13, page: 1, first: 0, count: 3 }] }]],
  } as unknown as PdfPages;
  const text = 'It was a rainstorm now.';
  const saidOn = async (page: number) => (await pageWords(pdf, page)).words.map((w) => text.slice(w.start, w.end));

  it('have their places in the text, over a page’s end and a word broken there', async () => {
    expect(await saidOn(0)).toEqual(['It', 'was', 'a', 'rain']);
    expect(await saidOn(1)).toEqual(['storm', 'now', '.']);
    expect((await pageWords(pdf, 1)).words.map((w) => w.italic)).toEqual([true, false, false]);
  });

  it('are read once, there at once from then on, and the page is let go of', async () => {
    cleanup.mockClear();
    const other = { ...pdf };
    expect(wordsReady(other, 0)).toBeNull();
    const [one, two] = await Promise.all([pageWords(other, 0), pageWords(other, 0)]);
    expect(one).toBe(two);
    expect(wordsReady(other, 0)).toBe(one);
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
