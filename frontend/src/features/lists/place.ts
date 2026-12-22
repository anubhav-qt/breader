import { PLACE_PER, placeChapter, placeKey, type ListEntry, type ListStatus, type MangaLink, type Tracker } from '@breader/shared/manga';
import { chaptersRead, type MarkLike } from '@breader/shared/marks';
import type { SyncTracker } from '@breader/shared/trackers';
import type { ReadState } from '../../books/types';

/*
 * A series brought in from a reader's AniList or MyAnimeList list: where it opens, and whether the
 * series found on a site is surely the one on their list.
 */

/**
 * Past any series' last page: a place whose chapter isn't out yet opens at the end of what is
 * (books/remote.ts locate), and at that chapter once it comes.
 */
const PAST_THE_END = 1_000_000;

/** The place at the start of chapter n, found again on any site by its number. */
function chapterStart(n: number) {
  return { section: PAST_THE_END, block: (placeKey(n) + 1) * PLACE_PER, offset: 0 };
}

/**
 * Where a series opens, by the chapters read on the list: at the next one, or finished when the
 * list says completed, last read when the list last changed. Null for one not started, which stays New.
 */
export function readOf(entry: Pick<ListEntry, 'status' | 'chapters' | 'of' | 'at'>, now: number): ReadState | null {
  const read = entry.chapters;
  // Last read when the list last changed, so the one read last leads My manga; never later than now.
  let lastOpened = now;
  if (entry.at !== null && entry.at < now) lastOpened = entry.at;
  if (entry.status === 'completed') {
    let line = '';
    if (read > 0) line = `Ch. ${read}`;
    // None read is chapter 0's place: it opens at the first chapter there is, and counts none read.
    const pos = chapterStart(Math.max(0, read));
    return { pos, progress: 1, line, lastOpened, mark: { pos, progress: 1, line } };
  }
  if (read <= 0) return null;
  const next = read + 1;
  const pos = chapterStart(next);
  const line = `Ch. ${next}`;
  let progress = 0;
  // Never 1 for a series still being read: only completed is finished.
  if (entry.of) progress = Math.min(0.99, read / entry.of);
  return { pos, progress, line, lastOpened, mark: { pos, progress, line } };
}

/** The address a tracker's page for the series has, as a site links it (server manga/mangadex.ts). */
function trackerPage(tracker: Tracker, id: number): string {
  if (tracker === 'anilist') return `https://anilist.co/manga/${id}`;
  return `https://myanimelist.net/manga/${id}`;
}

/**
 * Whether a site's series is surely the list's: its page links the same series on AniList (by
 * AniList's card) or on MyAnimeList (by the list's own id). Found by its name alone, it may not be.
 * No site links MangaBaka: a MangaBaka list's series goes by AniList's card alone.
 */
export function linksTo(links: MangaLink[], tracker: SyncTracker, listId: number, cardId: number | null): boolean {
  const pages: string[] = [];
  if (tracker !== 'mangabaka') pages.push(trackerPage(tracker, listId));
  if (cardId !== null) pages.push(trackerPage('anilist', cardId));
  return links.some((l) => pages.includes(l.url.replace(/\/+$/, '')));
}

/** How far a read got: finished first, then the chapter its mark is at, then how far through. */
function reach(read: ReadState): [finished: number, chapter: number, progress: number] {
  const mark = read.mark ?? read;
  let finished = 0;
  if (mark.progress >= 1) finished = 1;
  const chapter = placeChapter(mark.pos ?? read.pos) ?? 0;
  return [finished, chapter, mark.progress];
}

/** The further of two reads of one series (Check's Not it, picking one already in My manga). */
export function furtherOf(a: ReadState | undefined, b: ReadState | undefined): ReadState | undefined {
  if (!a || !b) return a ?? b;
  const ra = reach(a);
  const rb = reach(b);
  for (let i = 0; i < ra.length; i += 1) {
    if (ra[i] !== rb[i]) {
      if (rb[i] > ra[i]) return b;
      return a;
    }
  }
  return a;
}

/**
 * A series marked finished is completed on the reader's lists, even when its site doesn't say how
 * many chapters it has; taken back, it's no longer completed. Null: its status stays as it is.
 */
export function finishedStatus(status: ListStatus | undefined, finished: boolean): { status: ListStatus | undefined } | null {
  if (finished) {
    if (status === 'completed') return null;
    return { status: 'completed' };
  }
  if (status === 'completed') return { status: undefined };
  return null;
}

/** Where a series sits while it isn't being read. */
const PUT_ASIDE: ReadonlySet<ListStatus> = new Set<ListStatus>(['planning', 'paused', 'dropped']);

/**
 * A series put aside (paused, dropped or planned) and read on is being read: once the mark has
 * finished a chapter more than it had, as the lists count them. Null: its status stays as it is.
 */
export function readOnStatus(status: ListStatus | undefined, was: MarkLike | undefined, now: MarkLike | undefined): { status: ListStatus } | null {
  if (status === undefined || !PUT_ASIDE.has(status)) return null;
  if (chaptersRead(now) <= chaptersRead(was)) return null;
  return { status: 'reading' };
}
