import { UNSET_GENRE, genreIds, genreName } from '@breader/shared/genres';
import type { ListStatus } from '@breader/shared/manga';
import type { ShelfItem } from '../../data/useLibrary';
import { monthOf } from '../../lib/format';
import { numberOf, plain, shelfName, type Series } from './series';

/*
 * Below Recent, the rest of the library in groups: by series, status, genre or date, picked from
 * the heading's dropdown (Groups.tsx). Each group is a wall of covers.
 */

export type View = 'series' | 'status' | 'genre' | 'date';

export interface ViewOption {
  id: View;
  /** In the dropdown. */
  label: string;
  /** As the heading. */
  title: string;
}

const SERIES: ViewOption = { id: 'series', label: 'Series', title: 'Series' };
const STATUS: ViewOption = { id: 'status', label: 'Status', title: 'Status' };
const GENRE: ViewOption = { id: 'genre', label: 'Genre', title: 'Genres' };
const DATE: ViewOption = { id: 'date', label: 'Date', title: 'Date' };

/** What a library can be grouped by: manga has no series of its own. */
export function viewsFor(manga: boolean): ViewOption[] {
  if (manga) return [STATUS, GENRE, DATE];
  return [SERIES, STATUS, GENRE, DATE];
}

/** The groups a library starts with: a shared one's by genre, one's own books by series, one's own manga by status. */
export function startView(manga: boolean, shared: boolean): View {
  if (shared) return 'genre';
  if (manga) return 'status';
  return 'series';
}

export const isView = (v: unknown, manga: boolean): v is View => viewsFor(manga).some((x) => x.id === v);

export interface Entry {
  key: string;
  book: ShelfItem;
  /** Its number in the series whose group it's in. */
  number?: number;
  /** A whole series as one card, standing on its next book (the public feed's shelves). */
  stack?: Series;
}

export interface Shelf {
  key: string;
  name: string;
  meta?: string;
  entries: Entry[];
  /** The series this group is, which its name opens. */
  series?: Series;
}

const bookEntry = (b: ShelfItem): Entry => ({ key: b.key ?? b.id, book: b });

/** A group of these entries, its count as its meta. */
const shelfOf = (key: string, name: string, entries: Entry[], series?: Series): Shelf => ({ key, name, meta: String(entries.length), entries, series });

/** Where a series sits on a list, by Breader's names. */
const LIST_NAMES: Record<ListStatus, string> = {
  reading: 'Reading',
  planning: 'Planning',
  completed: 'Completed',
  paused: 'Paused',
  dropped: 'Dropped',
};

/**
 * Where a book or series is: a series by the reader's list status, as sync sends it (a planned one
 * read into is being read), else by how far it's read; a book by how far it's read.
 */
export function statusOf(b: ShelfItem, manga: boolean): string {
  if (manga) {
    if (b.status === 'reading') return LIST_NAMES.reading;
    if (b.status === 'completed' || b.status === 'paused' || b.status === 'dropped') return LIST_NAMES[b.status];
    if (b.progress >= 1) return LIST_NAMES.completed;
    if (b.progress > 0) return LIST_NAMES.reading;
    return LIST_NAMES.planning;
  }
  if (b.progress >= 1) return 'Finished';
  if (b.progress > 0) return 'Reading';
  return 'Not started';
}

/** The order status groups come in. */
const STATUS_ORDER = ['Reading', 'Not started', 'Planning', 'Paused', 'Finished', 'Completed', 'Dropped'];

/** Books by where they are: reading first. Each keeps the order it came in (most recent first). */
export function byStatus(books: ShelfItem[], manga: boolean): Shelf[] {
  const groups = new Map<string, Entry[]>();
  for (const b of books) {
    const name = statusOf(b, manga);
    const list = groups.get(name) ?? [];
    list.push(bookEntry(b));
    groups.set(name, list);
  }
  return [...groups]
    .sort(([a], [b]) => STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b))
    .map(([name, entries]) => shelfOf(`status:${name}`, name, entries));
}

/** Every genre with a book in it, by name, unset last. A book is in each of its genres. */
export function byGenre(books: ShelfItem[]): Shelf[] {
  const groups = new Map<string, Entry[]>();
  for (const b of books) {
    let ids: string[] = genreIds(b.genre);
    if (!ids.length) ids = [''];
    for (const id of ids) {
      const list = groups.get(id) ?? [];
      list.push(bookEntry(b));
      groups.set(id, list);
    }
  }
  const named = [...groups].map(([id, entries]) => ({ id, name: genreName(id) ?? UNSET_GENRE, entries }));
  named.sort((a, b) => {
    const unset = Number(a.id === '') - Number(b.id === '');
    if (unset !== 0) return unset;
    return a.name.localeCompare(b.name);
  });
  return named.map((g) => shelfOf(`genre:${g.id}`, g.name, g.entries));
}

/** Every series, by name ("The" and "A" set aside), its books in order; books in none last. */
export function bySeries(books: ShelfItem[], series: Map<string, Series>): Shelf[] {
  const all = new Set<Series>();
  const alone: Entry[] = [];
  for (const b of books) {
    const s = series.get(b.id);
    if (s) all.add(s);
    else alone.push(bookEntry(b));
  }
  const shown = new Set(books);
  const shelves = [...all]
    .sort((a, b) => shelfName(a.name).localeCompare(shelfName(b.name), undefined, { sensitivity: 'base', numeric: true }))
    .map((s) => {
      const entries = s.books.filter((b) => shown.has(b)).map((b) => ({ ...bookEntry(b), number: numberOf(s, b) }));
      return shelfOf(s.key, s.name, entries, s);
    });
  if (alone.length) shelves.push(shelfOf('series:', 'Not in a Series', alone));
  return shelves;
}

const DAY = 86_400_000;

/** When a book was last opened, as a group: this week, last week, a month of the last year, then a year. */
export function dateShelf(t: number, now: number): string {
  const d = new Date(t);
  const n = new Date(now);
  const days = (now - t) / DAY;
  if (days < 7) return 'This week';
  if (days < 14) return 'Last week';
  const months = (n.getFullYear() - d.getFullYear()) * 12 + n.getMonth() - d.getMonth();
  if (months <= 0) return 'Earlier this month';
  if (months < 12) {
    const month = monthOf(t);
    return d.getFullYear() === n.getFullYear() ? month : `${month} ${d.getFullYear()}`;
  }
  // Last year's later months have their own groups (until December, when this year's fill them).
  const y = d.getFullYear();
  return y === n.getFullYear() - 1 && n.getMonth() < 11 ? `Earlier in ${y}` : String(y);
}

/** Books by when they were last opened, most recent first. */
export function byDate(books: ShelfItem[], now: number): Shelf[] {
  const groups = new Map<string, Entry[]>();
  for (const b of books) {
    const name = dateShelf(b.lastOpened, now);
    const list = groups.get(name) ?? [];
    list.push(bookEntry(b));
    groups.set(name, list);
  }
  return [...groups].map(([name, entries]) => shelfOf(`date:${name}`, name, entries));
}

/** The groups for a view. */
export function groupsBy(view: View, books: ShelfItem[], opts: { manga: boolean; series: Map<string, Series>; now: number }): Shelf[] {
  if (view === 'series') return bySeries(books, opts.series);
  if (view === 'status') return byStatus(books, opts.manga);
  if (view === 'genre') return byGenre(books);
  return byDate(books, opts.now);
}

/** The books whose title has what's typed, in any case and with or without accents; all when nothing is. */
export function withTitle(books: ShelfItem[], typed: string): ShelfItem[] {
  const wanted = plain(typed.trim());
  if (!wanted) return books;
  return books.filter((b) => plain(b.title).includes(wanted));
}
