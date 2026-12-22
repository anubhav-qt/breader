import { genreIds, joinGenres, type GenreId } from '@breader/shared/genres';
import type { ShelfItem } from '../../data/useLibrary';
import { cardAuthors, cardTitle } from './names';
import { detectSeries, plain, seriesKey, seriesNames, tidySeries } from './series';

/*
 * What a book's card leaves blank, filled in from its title and the books like it: a series and its
 * number from the title, and genres from the rest of its series or its author's other books. It's
 * worked out as the library is shown and never saved, so the reader's own picks always win and the
 * guesses get better as the library grows. And a series goes by one name, however its books spell
 * it, set by hand or not.
 */

const words = (s: string) => plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A person however a file names them: "Satou Tsutomu" is "Tsutomu Sato". */
const person = (name: string) => words(name.replace(/ou|oo/gi, 'o').replace(/uu/gi, 'u')).sort().join(' ');

const peopleOf = (b: ShelfItem) => cardAuthors(b.author).map(person).filter(Boolean);

/** Words in a title that say which story it is, besides its series' name and its number. */
const COMMON = new Set(['the', 'and', 'with', 'from', 'into', 'that', 'this', 'vol', 'volume', 'book', 'part', 'chapter', 'arc', 'novel', 'light', 'edition', 'series', 'story', 'stories', 'tale', 'tales', 'collection', 'complete', 'omnibus', 'special', 'side', 'short']);
function storyWords(title: string, series: string) {
  const own = new Set(words(series));
  return words(title).filter((w) => w.length >= 4 && !/^\d+$|^[ivxlc]+$/.test(w) && !COMMON.has(w) && !own.has(w));
}

/** The genres at least half of `lists` have, or else the one most of them have. */
function shared(lists: GenreId[][]): GenreId[] {
  const counts = new Map<GenreId, number>();
  for (const l of lists) for (const g of l) counts.set(g, (counts.get(g) ?? 0) + 1);
  const half = [...counts].filter(([, n]) => n * 2 >= lists.length).map(([g]) => g);
  if (half.length) return half;
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  return top ? [top[0]] : [];
}

/** One book once: a copy of a shared book and the book it came from count as one. */
const same = (b: ShelfItem) => b.origin ?? b.id;

/** The genres someone picked, by the series and by each person of the books they're on. Guesses don't count. */
interface Picked {
  bySeries: Map<string, GenreId[][]>;
  byPerson: Map<string, GenreId[][]>;
}

function pickedGenres(pool: Array<[ShelfItem, string | undefined]>): Picked {
  const picked: Picked = { bySeries: new Map(), byPerson: new Map() };
  /** Each book already counted under a name. */
  const counted = new Map<GenreId[][], Set<string>>();
  const add = (under: Map<string, GenreId[][]>, name: string, b: ShelfItem, ids: GenreId[]) => {
    let lists = under.get(name);
    if (!lists) {
      lists = [];
      under.set(name, lists);
      counted.set(lists, new Set());
    }
    const seen = counted.get(lists)!;
    if (seen.has(same(b))) return;
    seen.add(same(b));
    lists.push(ids);
  };
  for (const [b, series] of pool) {
    if (b.guessed?.genre) continue;
    const ids = genreIds(b.genre);
    if (!ids.length) continue;
    if (series) add(picked.bySeries, seriesKey(series), b, ids);
    for (const p of peopleOf(b)) add(picked.byPerson, p, b, ids);
  }
  return picked;
}

/**
 * The genres books like this one are filed under: the rest of its series, or else its first
 * author's other books, wherever else they're credited.
 */
function genresLike(picked: Picked, series: string | undefined, author: string | undefined): GenreId[] {
  if (series) {
    const inSeries = picked.bySeries.get(seriesKey(series));
    if (inSeries) return shared(inSeries);
  }
  if (!author) return [];
  return shared(picked.byPerson.get(author) ?? []);
}

/** What a file's subjects say about its genres: "Fiction / Fantasy / Epic" is Fantasy. */
const SUBJECTS: Array<[RegExp, GenreId]> = [
  [/fantasy/i, 'fantasy'],
  [/science[ -]?fiction|\bsci-?fi\b/i, 'scifi'],
  [/myster|detective/i, 'mystery'],
  [/\bcrime\b/i, 'crime'],
  [/thriller|suspense/i, 'thriller'],
  [/horror/i, 'horror'],
  [/romance/i, 'romance'],
  [/historical/i, 'historical'],
  [/literary/i, 'literary'],
  [/adventure/i, 'adventure'],
  [/humou?r|comedy/i, 'humour'],
  [/classic/i, 'classics'],
  [/young adult|\bteen/i, 'young'],
  [/juvenile|children/i, 'children'],
  [/light novel/i, 'lightnovel'],
  [/poetry/i, 'poetry'],
  [/biography|memoir/i, 'biography'],
  [/^history\b|\/\s*history\b/i, 'history'],
  [/^science\b(?! ?fiction)|\/\s*science\b(?! ?fiction)/i, 'science'],
  [/philosoph/i, 'philosophy'],
];

/** The genres for a book being added: its series', its author's, or else what its file says. */
export function genreFor(books: ShelfItem[], book: { author: string; series?: string; subjects?: string[] }): string {
  const like = genresLike(pickedGenres(books.map((b) => [b, b.series])), book.series, cardAuthors(book.author).map(person)[0]);
  if (like.length) return joinGenres(like);
  const found = new Set<GenreId>();
  for (const s of book.subjects ?? []) for (const [re, g] of SUBJECTS) if (re.test(s)) found.add(g);
  // A long list of subjects is a shop's shelving; the first few say the most.
  return joinGenres([...found].slice(0, 3));
}

interface Draft {
  b: ShelfItem;
  name?: string;
  index?: number;
  guessed: NonNullable<ShelfItem['guessed']>;
}

/** What a book's blanks are filled with. */
type Filled = Pick<ShelfItem, 'series' | 'seriesIndex' | 'genre' | 'guessed'>;

/** What's filled in for each book that has something to fill, by its id. */
function gapsOf(books: ShelfItem[]): Map<string, Filled> {
  const known = seriesNames(books);
  const drafts = new Map<string, Draft>();
  for (const b of books) {
    if (drafts.has(b.id)) continue;
    const d: Draft = { b, name: b.series?.trim() ? tidySeries(b.series) : undefined, index: b.seriesIndex, guessed: {} };
    if (!d.name && !b.own?.series) {
      const found = detectSeries(b.title, undefined, undefined, known);
      if (found) {
        d.name = found.name;
        d.index = found.index;
        d.guessed = { series: true, ...(found.index !== undefined ? { index: true } : {}) };
      }
    } else if (d.name && d.index === undefined) {
      const found = detectSeries(b.title, undefined, undefined, [{ name: d.name, count: 1 }]);
      const n = found && seriesKey(found.name) === seriesKey(d.name) ? found.index : cardTitle(b.title).vol;
      if (n !== undefined) { d.index = n; d.guessed.index = true; }
    }
    drafts.set(b.id, d);
  }

  // Series that go by different names but are one: "Mahouka Koukou no Rettousei" and "The Irregular
  // at Magic High School". Their books share an author and a story ("Enrollment"), and never a number.
  interface Group { keys: Set<string>; people: Set<string>; firsts: Set<string>; numbers: Set<number>; words: Set<string> }
  const groups = new Map<string, Group>();
  for (const d of drafts.values()) {
    if (!d.name) continue;
    const key = seriesKey(d.name);
    const g = groups.get(key) ?? { keys: new Set([key]), people: new Set(), firsts: new Set(), numbers: new Set(), words: new Set() };
    const people = peopleOf(d.b);
    people.forEach((p) => g.people.add(p));
    if (people[0]) g.firsts.add(people[0]);
    if (d.index !== undefined) g.numbers.add(d.index);
    storyWords(d.b.title, d.name).forEach((w) => g.words.add(w));
    groups.set(key, g);
  }
  const meets = <T,>(a: Set<T>, b: Set<T>) => {
    for (const x of a) if (b.has(x)) return true;
    return false;
  };
  const one = [...new Set(groups.values())];
  for (let i = 0; i < one.length; i++) {
    for (let j = i + 1; j < one.length; j++) {
      const [a, b] = [one[i], one[j]];
      if (a === b) continue;
      const author = meets(a.firsts, b.people) || meets(b.firsts, a.people);
      if (!author || meets(a.numbers, b.numbers) || !meets(a.words, b.words)) continue;
      for (const k of b.keys) a.keys.add(k);
      b.people.forEach((p) => a.people.add(p));
      b.firsts.forEach((p) => a.firsts.add(p));
      b.numbers.forEach((n) => a.numbers.add(n));
      b.words.forEach((w) => a.words.add(w));
      for (const k of b.keys) groups.set(k, a);
      one[j] = a;
    }
  }

  // Each goes by the name the reader gave it, or else the one most of its books give, or else its
  // first book's; a name typed all in lower case gives way to one with capitals.
  const groupOf = (d: Draft) => d.name && groups.get(seriesKey(d.name));
  const members = new Map<Group, Draft[]>();
  for (const d of drafts.values()) {
    const g = groupOf(d);
    if (!g) continue;
    const list = members.get(g);
    if (list) list.push(d);
    else members.set(g, [d]);
  }
  const names = new Map<Group, string>();
  for (const [g, list] of members) {
    const votes = new Map<string, { hand: number; count: number; first: number }>();
    const seen = new Set<string>();
    for (const d of list) {
      if (!d.name || seen.has(same(d.b))) continue;
      seen.add(same(d.b));
      const v = votes.get(d.name) ?? { hand: 0, count: 0, first: Infinity };
      if (d.b.own?.series) v.hand++;
      v.count++;
      v.first = Math.min(v.first, d.index ?? Infinity);
      votes.set(d.name, v);
    }
    const capped = (name: string) => Number(name !== name.toLowerCase());
    const [best] = [...votes].sort(([x, a], [y, b]) => capped(y) - capped(x) || b.hand - a.hand || b.count - a.count || a.first - b.first)[0];
    names.set(g, best);
  }

  const final = [...drafts.values()].map((d): [ShelfItem, string | undefined] => {
    const g = groupOf(d);
    return [d.b, g ? names.get(g) : undefined];
  });
  const picked = pickedGenres(final);
  const gaps = new Map<string, Filled>();
  for (const [b, series] of final) {
    const d = drafts.get(b.id)!;
    let { guessed } = d;
    let genre = b.genre;
    if (!genreIds(b.genre).length && !b.own?.genre) {
      const like = genresLike(picked, series, peopleOf(b)[0]);
      if (like.length) { genre = joinGenres(like); guessed = { ...guessed, genre: true }; }
    }
    if (series !== b.series || d.index !== b.seriesIndex || genre !== b.genre) {
      gaps.set(b.id, { series, seriesIndex: series ? d.index : undefined, genre, guessed });
    }
  }
  return gaps;
}

/** Whether two books read the same to `gapsOf`: how far they're read is nothing to it. */
function sameToFill(a: ShelfItem, b: ShelfItem): boolean {
  return a.id === b.id && a.origin === b.origin && a.title === b.title && a.author === b.author
    && a.series === b.series && a.seriesIndex === b.seriesIndex && a.genre === b.genre
    && a.own?.series === b.own?.series && a.own?.genre === b.own?.genre
    && a.guessed === b.guessed;
}

/** The last books filled in, kept: each place saved asks again, with nothing changed but how far one's read. */
let last: { books: ShelfItem[]; gaps: Map<string, Filled> } | null = null;

/** Every book with its blanks filled in, in the same order. */
export function fillGaps(books: ShelfItem[]): ShelfItem[] {
  const kept = last;
  if (!kept || kept.books.length !== books.length || !books.every((b, i) => sameToFill(b, kept.books[i]))) {
    last = { books, gaps: gapsOf(books) };
  }
  const { gaps } = last!;
  return books.map((b) => {
    const filled = gaps.get(b.id);
    if (!filled) return b;
    return { ...b, ...filled };
  });
}
