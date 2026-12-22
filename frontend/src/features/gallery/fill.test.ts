import { describe, expect, it } from 'vitest';
import type { ShelfItem } from '../../data/useLibrary';
import { fillGaps, genreFor } from './fill';

const item = (id: string, title: string, more: Partial<ShelfItem> = {}): ShelfItem =>
  ({ id, title, author: '', format: 'EPUB', source: 'file', shared: false, addedAt: 0, words: 1, color: 'ink', progress: 0, line: '', lastOpened: 0, ...more }) as ShelfItem;

const LIBRARY = [
  item('m1', 'The Final Empire (Mistborn #1)', { author: 'Brandon Sanderson', genre: 'fantasy' }),
  item('m2', 'The Well of Ascension', { author: 'Brandon Sanderson', series: 'mistborn', seriesIndex: 2 }),
  item('m3', 'The Hero of Ages (Mistborn #3)', { author: 'Brandon Sanderson', series: 'Mistborn', own: { series: true, genre: false } }),
  item('e1', 'Elantris', { author: 'Brandon Sanderson' }),
  item('a1', 'Mahouka Koukou no Rettousei, Vol. 1: Enrollment', { author: 'Satou Tsutomu', genre: 'scifi' }),
  item('a2', 'The Irregular at Magic High School, Vol. 2 (light novel): Enrollment Arc', { author: 'Tsutomu Sato, Kana Ishida' }),
  item('d1', 'Discworld 05 - Sourcery', { author: 'Terry Pratchett' }),
  item('d2', 'Mort', { author: 'Terry Pratchett', series: 'Discworld', genre: 'humour,fantasy' }),
  item('d3', 'Eric', { author: 'Terry Pratchett', genre: 'humour' }),
  item('o1', 'Good Omens', { author: 'Neil Gaiman & Terry Pratchett' }),
  item('n1', 'No Genre Please', { author: 'Terry Pratchett', own: { series: false, genre: true } }),
  item('x1', 'Alone', { author: 'Nobody Else' }),
];

const filledIn = (books: ShelfItem[]) => Object.fromEntries(fillGaps(books).map((b) => [b.id, [b.series, b.seriesIndex, b.genre, b.guessed]]));

describe('what a card leaves blank', () => {
  it('is filled in from its title, its series and its author', () => {
    expect(filledIn(LIBRARY)).toEqual({
      m1: ['Mistborn', 1, 'fantasy', { series: true, index: true }],
      m2: ['Mistborn', 2, 'fantasy', { genre: true }],
      m3: ['Mistborn', 3, 'fantasy', { index: true, genre: true }],
      e1: [undefined, undefined, 'fantasy', { genre: true }],
      // One series under two names: the same author and story, never the same number.
      a1: ['Mahouka Koukou no Rettousei', 1, 'scifi', { series: true, index: true }],
      a2: ['Mahouka Koukou no Rettousei', 2, 'scifi', { series: true, index: true, genre: true }],
      d1: ['Discworld', 5, 'fantasy,humour', { series: true, index: true, genre: true }],
      d2: ['Discworld', undefined, 'humour,fantasy', undefined],
      d3: [undefined, undefined, 'humour', undefined],
      o1: [undefined, undefined, undefined, undefined],
      n1: [undefined, undefined, undefined, undefined],
      x1: [undefined, undefined, undefined, undefined],
    });
  });

  it('is filled in again when a name or a genre changes, and only then', () => {
    const before = fillGaps(LIBRARY);
    // A page turned: the same guesses, over how far it's read now.
    const read = fillGaps(LIBRARY.map((b) => (b.id === 'm2' ? { ...b, progress: 0.4, line: 'Chapter 3' } : { ...b })));
    expect(read.map((b) => [b.series, b.genre])).toEqual(before.map((b) => [b.series, b.genre]));
    expect(read[1]).toMatchObject({ progress: 0.4, line: 'Chapter 3', series: 'Mistborn', genre: 'fantasy' });

    // Each from the library as it was, so nothing but the one change can be what's noticed.
    const change = (id: string, patch: Partial<ShelfItem>) => {
      fillGaps(LIBRARY);
      return filledIn(LIBRARY.map((b) => (b.id === id ? { ...b, ...patch } : b)));
    };
    expect(change('m1', { genre: 'horror' }).m2[2]).toBe('horror');
    expect(change('m1', { title: 'The Final Empire' }).m1.slice(0, 2)).toEqual([undefined, undefined]);
    expect(change('e1', { author: 'Terry Pratchett' }).e1[2]).toBe('fantasy,humour');
    expect(change('m2', { series: 'Elantris' }).m2[0]).toBe('Elantris');
    expect(change('m2', { seriesIndex: 9 }).m2[1]).toBe(9);
    expect(change('m3', { own: { series: true, genre: true } }).m3[2]).toBeUndefined();

    // Its author's only genre goes with the last book.
    const [mistborn, ...rest] = LIBRARY;
    fillGaps([...rest, mistborn]);
    expect(filledIn(rest).e1[2]).toBeUndefined();
  });
});

describe('a book being added', () => {
  it('takes its series’ genres, else its author’s, else what its file says', () => {
    expect(genreFor(LIBRARY, { author: 'Someone', series: 'The Discworld Series' })).toBe('fantasy,humour');
    expect(genreFor(LIBRARY, { author: 'Pratchett, Terry' })).toBe('fantasy,humour');
    expect(genreFor(LIBRARY, { author: 'Someone', subjects: ['Fiction / Horror / General'] })).toBe('horror');
  });

  it('counts a copy and the book it came from once', () => {
    const books = [
      item('a', 'A', { author: 'Ann', genre: 'horror' }),
      item('b', 'B', { author: 'Ann', genre: 'romance' }),
      item('c', 'C', { author: 'Ann', genre: 'romance', origin: 'b' }),
    ];
    expect(genreFor(books, { author: 'Ann' })).toBe('horror,romance');
  });
});
