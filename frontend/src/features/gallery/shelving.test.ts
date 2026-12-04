import { describe, expect, it } from 'vitest';
import type { ListStatus } from '@breader/shared/manga';
import type { ShelfItem } from '../../data/useLibrary';
import type { Series } from './series';
import { byGenre, bySeries, byStatus, dateShelf, groupsBy, startView, statusOf, viewsFor, withTitle } from './shelving';

const item = (id: string, more: Partial<ShelfItem> = {}): ShelfItem =>
  ({ id, title: id, author: '', format: 'EPUB', source: 'file', shared: false, addedAt: 0, words: 1, color: 'ink', hasCover: true, progress: 0, line: '', lastOpened: 0, ...more }) as ShelfItem;

const names = (shelves: { name: string }[]) => shelves.map((s) => s.name);
const ids = (shelf: { entries: { book: ShelfItem }[] }) => shelf.entries.map((e) => e.book.id);

describe('dateShelf', () => {
  const now = new Date(2026, 10, 20, 12).getTime();

  it('names a month of this year by itself', () => {
    expect(dateShelf(new Date(2026, 7, 4, 12).getTime(), now)).toBe('August');
  });

  it('names a month of last year with its year', () => {
    expect(dateShelf(new Date(2025, 11, 9, 12).getTime(), now)).toBe('December 2025');
  });

  it('keeps the newest shelves by how long ago', () => {
    expect(dateShelf(now - 2 * 86_400_000, now)).toBe('This week');
    expect(dateShelf(now - 10 * 86_400_000, now)).toBe('Last week');
  });
});

describe('the dropdown', () => {
  it('offers manga no series', () => {
    expect(viewsFor(true).map((v) => v.label)).toEqual(['Status', 'Genre', 'Date']);
    expect(viewsFor(false).map((v) => v.label)).toEqual(['Series', 'Status', 'Genre', 'Date']);
  });

  it('starts own books by series, own manga by status, a shared library by genre', () => {
    expect(startView(false, false)).toBe('series');
    expect(startView(true, false)).toBe('status');
    expect(startView(false, true)).toBe('genre');
    expect(startView(true, true)).toBe('genre');
  });
});

describe('statusOf', () => {
  const series = (progress: number, status?: ListStatus) => statusOf(item('s', { progress, status }), true);

  it('goes by how far a book is read', () => {
    expect(statusOf(item('a'), false)).toBe('Not started');
    expect(statusOf(item('a', { progress: 0.3 }), false)).toBe('Reading');
    expect(statusOf(item('a', { progress: 1 }), false)).toBe('Finished');
  });

  it('goes by how far a series is read when it has no list status', () => {
    expect(series(0)).toBe('Planning');
    expect(series(0.2)).toBe('Reading');
    expect(series(1)).toBe('Completed');
  });

  it('keeps a series where the list has it', () => {
    expect(series(0.5, 'paused')).toBe('Paused');
    expect(series(0.5, 'dropped')).toBe('Dropped');
    expect(series(0.5, 'completed')).toBe('Completed');
    expect(series(0, 'reading')).toBe('Reading');
  });

  it('counts a planned series read into as reading, as sync sends it', () => {
    expect(series(0, 'planning')).toBe('Planning');
    expect(series(0.4, 'planning')).toBe('Reading');
  });
});

describe('byStatus', () => {
  it('puts reading first and keeps each group in the order the books came', () => {
    const books = [item('done', { progress: 1 }), item('b1', { progress: 0.5 }), item('new'), item('b2', { progress: 0.1 })];
    const shelves = byStatus(books, false);
    expect(names(shelves)).toEqual(['Reading', 'Not started', 'Finished']);
    expect(ids(shelves[0])).toEqual(['b1', 'b2']);
    expect(shelves[0].meta).toBe('2');
  });

  it('orders manga reading, planning, paused, completed, dropped', () => {
    const books = [
      item('d', { status: 'dropped' }),
      item('c', { progress: 1 }),
      item('p', { status: 'paused' }),
      item('l'),
      item('r', { progress: 0.5 }),
    ];
    expect(names(byStatus(books, true))).toEqual(['Reading', 'Planning', 'Paused', 'Completed', 'Dropped']);
  });

  it('makes no groups from nothing', () => {
    expect(byStatus([], true)).toEqual([]);
  });
});

describe('byGenre', () => {
  it('puts a book in each of its genres, by name, unset last', () => {
    const books = [item('a', { genre: 'romance,fantasy' }), item('b'), item('c', { genre: 'fantasy' })];
    const shelves = byGenre(books);
    expect(names(shelves)).toEqual(['Fantasy', 'Romance', 'Unset']);
    expect(ids(shelves[0])).toEqual(['a', 'c']);
    expect(ids(shelves[2])).toEqual(['b']);
  });

  it('files a genre this build lacks as unset', () => {
    expect(names(byGenre([item('a', { genre: 'not-a-genre' })]))).toEqual(['Unset']);
  });
});

describe('bySeries', () => {
  const one = item('one');
  const two = item('two', { seriesIndex: 2 });
  const zed = item('zed');
  const lone = item('lone');
  const s1: Series = { key: 'series:the alpha', name: 'The Alpha', books: [one, two] };
  const s2: Series = { key: 'series:zeta', name: 'Zeta', books: [zed] };
  const map = new Map([[one.id, s1], [two.id, s1], [zed.id, s2]]);

  it('names each series, "The" set aside, its books numbered, books in none last', () => {
    const shelves = bySeries([zed, lone, two, one], map);
    expect(names(shelves)).toEqual(['The Alpha', 'Zeta', 'Not in a Series']);
    expect(shelves[0].entries.map((e) => e.number)).toEqual([1, 2]);
    expect(shelves[0].series).toBe(s1);
    expect(ids(shelves[2])).toEqual(['lone']);
  });

  it('shows only the books it was given', () => {
    const shelves = bySeries([two], map);
    expect(names(shelves)).toEqual(['The Alpha']);
    expect(ids(shelves[0])).toEqual(['two']);
  });
});

describe('groupsBy', () => {
  it('picks the groups for the view', () => {
    const books = [item('a', { genre: 'horror', progress: 1 })];
    const opts = { manga: false, series: new Map(), now: 0 };
    expect(names(groupsBy('status', books, opts))).toEqual(['Finished']);
    expect(names(groupsBy('genre', books, opts))).toEqual(['Horror']);
    expect(names(groupsBy('series', books, opts))).toEqual(['Not in a Series']);
    expect(names(groupsBy('date', books, { ...opts, now: 1000 }))).toEqual(['This week']);
  });
});

describe('withTitle', () => {
  const books = [item('1', { title: 'Pokémon Adventures' }), item('2', { title: 'One Piece' }), item('3', { title: 'Naruto' })];
  const found = (typed: string) => withTitle(books, typed).map((b) => b.id);

  it('finds a title by any part, in any case, with or without accents', () => {
    expect(found('POKEMON')).toEqual(['1']);
    expect(found('pokémon')).toEqual(['1']);
    expect(found('piece')).toEqual(['2']);
    expect(found('o')).toEqual(['1', '2', '3']);
  });

  it('gives every book for nothing typed or only spaces', () => {
    expect(found('')).toEqual(['1', '2', '3']);
    expect(found('   ')).toEqual(['1', '2', '3']);
  });

  it('trims the ends and finds nothing for no match or odd characters', () => {
    expect(found('  naruto ')).toEqual(['3']);
    expect(found('zzz')).toEqual([]);
    expect(found('.*[')).toEqual([]);
  });
});
