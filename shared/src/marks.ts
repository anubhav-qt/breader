import { PLACE_PER, placeChapter, placeKey } from './manga.ts';

/*
 * A reader's mark: how far they've really read, which only goes forward (protocol.ts ReadMark). A
 * book's goes by how far through it is. A manga series' goes by its chapter: chapters are added to a
 * series, and one copy has more than another, so the same place is a smaller share of it later. The
 * server's rule is the same one in SQL: mark_later, server/drizzle/0056_series_marks.sql.
 */

/** A mark as far as its order goes, from the app or as Postgres kept it. */
export interface MarkLike {
  pos?: { block?: number } | null;
  progress?: number;
  /** The times it's been read again. */
  n?: number;
  /** In a chapter with no number (an extra): the numbered chapters read before it. */
  chapters?: number;
}

/** The last page a place can be at in its chapter. */
const LAST_PAGE = PLACE_PER - 1;

/** The place at the end of chapter `n`, past any page of it. */
const endOf = (n: number) => (placeKey(n) + 1) * PLACE_PER + LAST_PAGE;

/** The chapters an extra's mark says were read before it; 0 when it says none. */
function readBefore(m: MarkLike): number {
  const n = m.chapters;
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

/**
 * Where a series' mark is, in the order its chapters are read: by chapter, then by page. A finished
 * one has read its chapter to the end. Extras come after the numbered chapters out at the time, so
 * before the next one. Null when it says nothing of its chapter.
 */
export function placeInSeries(mark: MarkLike): number | null {
  const block = mark.pos?.block;
  const chapter = typeof block === 'number' ? placeChapter({ block }) : null;
  if (chapter !== null) {
    if ((mark.progress ?? 0) >= 1) return endOf(chapter);
    return block!;
  }
  if (typeof mark.chapters === 'number') return endOf(readBefore(mark) + 0.99);
  return null;
}

/** Whether mark `a` is later than mark `b` of the same book: a later reading of it, or further into the same one. */
export function isLater(a: MarkLike, b: MarkLike, series: boolean): boolean {
  const na = a.n ?? 0;
  const nb = b.n ?? 0;
  if (na !== nb) return na > nb;
  if (series) {
    const pa = placeInSeries(a);
    const pb = placeInSeries(b);
    if (pa !== null && pb !== null && pa !== pb) return pa > pb;
  }
  return (a.progress ?? 0) > (b.progress ?? 0);
}

/** The later of two marks of a book. `series`: a manga series read from a catalogue. */
export function laterMark<T extends MarkLike>(a: T | undefined, b: T | undefined, series: boolean): T | undefined {
  if (!a || !b) return a ?? b;
  if (isLater(b, a, series)) return b;
  return a;
}

/**
 * Chapters read, by the mark: those before the one it's in, or that one too once the series is read
 * to its end (progress 1). Chapter 10.5 counts 10 read. A chapter with no number (an extra) counts
 * the numbered ones read before it, as the app says in the mark; 0 when there's no mark.
 */
export function chaptersRead(mark: unknown): number {
  if (!mark || typeof mark !== 'object') return 0;
  const m = mark as MarkLike;
  const block = m.pos?.block;
  if (typeof block !== 'number') return readBefore(m);
  const chapter = placeChapter({ block });
  if (chapter === null) return readBefore(m);
  let read = Math.ceil(chapter) - 1;
  if ((m.progress ?? 0) >= 1) read = Math.floor(chapter);
  return Math.max(0, read);
}
