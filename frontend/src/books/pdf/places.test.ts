import { describe, expect, it } from 'vitest';
import type { FlowBook, LoadedBook, ReadState } from '../types';
import { asKept, asOpen } from './kept';
import { firstOnPages, fromPage, onPages, pageAt, placeAt, progressAt, toPage, wordsBefore, type BlockPlace, type Places } from './places';

/** A block by the pages it's on: [page, the character it starts at there]. */
const block = (length: number, ...on: Array<[number, number]>): BlockPlace => ({
  page: on[0][0],
  length,
  words: length / 10,
  pieces: on.map(([page, start]) => ({ page, start, first: 0, count: 1 })),
});
/** A figure with no words. */
const figure = (page: number): BlockPlace => ({ page, pieces: [], words: 0, length: 0 });

/*
 * Two chapters over five pages. Page 0 is the cover, with nothing to read. The second chapter's
 * first paragraph runs on from page 2 to page 3, and page 4 is a plate.
 */
const PLACES: Places = [
  [block(20, [1, 0]), block(100, [1, 0])],
  [block(20, [2, 0]), block(200, [2, 0], [3, 80]), figure(3), block(60, [3, 0])],
];

describe('a PDF’s places', () => {
  it('knows what’s on each page', () => {
    expect(onPages(PLACES).map((page) => page.length)).toEqual([0, 2, 2, 3]);
    expect(onPages(PLACES)[3]).toEqual([
      { section: 1, block: 1, start: 80 },
      { section: 1, block: 2, start: 0 },
      { section: 1, block: 3, start: 0 },
    ]);
  });

  it('counts a paragraph once on a page, though it’s in two columns there', () => {
    expect(onPages([[block(200, [0, 0], [0, 90], [1, 150]), block(20, [1, 0])]]).map((page) => page.length)).toEqual([1, 2]);
  });

  it('starts code at its first space, though its first word is further in', () => {
    const code: Places = [[block(40, [0, 4])]];
    expect(toPage(code, { section: 0, block: 0, offset: 6 })).toEqual({ section: 0, block: 0, offset: 6 });
  });

  it('keeps a place by its page, and finds it again', () => {
    const over = { section: 1, block: 1, offset: 120 };
    expect(toPage(PLACES, over)).toEqual({ section: 3, block: 0, offset: 40 });
    for (const pos of [over, { section: 0, block: 1, offset: 7 }, { section: 1, block: 1, offset: 79 }, { section: 1, block: 2, offset: 0 }, { section: 1, block: 3, offset: 59 }]) {
      expect(fromPage(PLACES, toPage(PLACES, pos))).toEqual(pos);
    }
  });

  it('takes a page with no words for the next that has some, and one past the end for the last', () => {
    expect(fromPage(PLACES, { section: 0, block: 0, offset: 0 })).toEqual({ section: 0, block: 0, offset: 0 });
    expect(fromPage(PLACES, { section: 9, block: 0, offset: 0 })).toEqual({ section: 1, block: 3, offset: 0 });
  });

  it('takes a paragraph a page hasn’t got for the page’s first', () => {
    expect(fromPage(PLACES, { section: 3, block: 7, offset: 5 })).toEqual({ section: 1, block: 1, offset: 80 });
  });

  it('knows the page of a character in a paragraph that runs over', () => {
    expect(pageAt(PLACES, { section: 1, block: 1, offset: 79 })).toBe(2);
    expect(pageAt(PLACES, { section: 1, block: 1, offset: 80 })).toBe(3);
  });

  it('counts how far through a place is by words', () => {
    expect(wordsBefore(PLACES, { section: 1, block: 1, offset: 100 })).toBe(24);
    expect(progressAt(PLACES, { section: 1, block: 1, offset: 100 })).toBe(24 / 40);
    expect(placeAt(PLACES, 0)).toEqual({ section: 0, block: 0, offset: 0 });
    expect(placeAt(PLACES, 0.5)).toEqual({ section: 1, block: 1, offset: 0 });
  });

  it('names each page’s first paragraph, for a mark the server cuts at', () => {
    expect(firstOnPages(PLACES)).toEqual([[0, 0], [0, 0], [1, 0], [1, 1]]);
    expect(firstOnPages([[block(10, [0, 0]), figure(2)]])).toEqual([[0, 0], [0, 1], [0, 1]]);
  });
});

describe('what’s kept of a PDF', () => {
  const book = { kind: 'flow', pdf: { places: PLACES } } as unknown as FlowBook;
  const at = (section: number, block: number, offset = 0) => ({ section, block, offset });
  const read = (pos: ReadState['pos'], progress: number, mark?: ReadState['mark']) => ({ pos, progress, mark }) as ReadState;

  it('opens an older app’s place, a page alone, at that page’s first words', () => {
    const open = asOpen(book, read(at(3, 0), 0.6))!;
    expect(open.pos).toEqual(at(1, 1, 80));
    expect(open.progress).toBeCloseTo(progressAt(PLACES, at(1, 1, 80)));
  });

  it('goes back as it came, the mark too', () => {
    const mark = { pos: at(2, 1, 5), progress: 0.4 } as ReadState['mark'];
    const open = asOpen(book, read(at(3, 1), 0.7, mark))!;
    expect(open.mark?.pos).toEqual(at(1, 1, 5));
    const kept = asKept(book, open);
    expect(kept.pos).toEqual(at(3, 1));
    expect(kept.mark?.pos).toEqual(at(2, 1, 5));
  });

  it('keeps a finished book finished', () => {
    expect(asOpen(book, read(at(3, 0), 1))?.progress).toBe(1);
  });

  it('leaves any other book’s places alone', () => {
    const epub = { kind: 'flow' } as LoadedBook;
    const state = read(at(3, 2, 9), 0.5);
    expect(asOpen(epub, state)).toBe(state);
    expect(asKept(epub, state)).toBe(state);
    expect(asOpen(book, undefined)).toBeUndefined();
  });
});
