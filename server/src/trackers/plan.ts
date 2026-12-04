import { placeChapter, type ListStatus } from '@breader/shared';
import type { Spot } from './sites.ts';

/*
 * What a series' place in My manga asks of a reader's list, worked out apart from any site so it can
 * be tried alone: how many chapters are read, where it sits, and what to write, if anything. A
 * list is never set back: a site that has more read keeps it.
 */

/** A reading state's mark as it's kept: {pos, progress}, and chapters read when it's in an extra. */
interface Mark {
  pos?: { block?: number } | null;
  progress?: number;
  chapters?: number;
}

/** The chapters an extra's mark says were read before it; 0 when it says none. */
function readBefore(m: Mark): number {
  const n = m.chapters;
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

/**
 * Chapters read, by the mark: those before the one it's in, or that one too once the series is read
 * to its end (progress 1). Chapter 10.5 counts 10 read. A chapter with no number (an extra) counts
 * the numbered ones read before it, as the app says in the mark; 0 when there's no mark.
 */
export function chaptersRead(mark: unknown): number {
  if (!mark || typeof mark !== 'object') return 0;
  const m = mark as Mark;
  const block = m.pos?.block;
  if (typeof block !== 'number') return readBefore(m);
  const chapter = placeChapter({ block });
  if (chapter === null) return readBefore(m);
  let read = Math.ceil(chapter) - 1;
  if ((m.progress ?? 0) >= 1) read = Math.floor(chapter);
  return Math.max(0, read);
}

/** What was last sent to one list for a series. */
export interface Sent {
  read: number;
  status: ListStatus;
}

/**
 * Where the series sits for the list: the reader's own pick (an import's, or theirs), else reading
 * once a chapter is read. A paused or dropped series read further since the list last heard is
 * being read again.
 */
export function statusOf(edit: ListStatus | null, read: number, last: Sent | null): ListStatus {
  if (edit === 'completed') return 'completed';
  if (read === 0) return edit ?? 'planning';
  if (edit === null || edit === 'planning' || edit === 'reading') return 'reading';
  if (last !== null && read > last.read) return 'reading';
  return edit;
}

/** What to write to the list. */
export interface Write {
  progress: number;
  status: ListStatus;
  rereading: boolean;
}

/**
 * What to write, or null to leave the list as it is: a series not on it is added only when `add`
 * (Sync all); a series read to its chapter count is completed. A list Breader hasn't read past is
 * left as it is (reading, paused, dropped, a reread), unless the reader marked the series completed:
 * then it's completed, at the list's own chapter if that's further.
 */
export function writeFor(read: number, status: ListStatus, spot: Spot, add: boolean): Write | null {
  let wanted = status;
  if (spot.of !== null && read >= spot.of) wanted = 'completed';
  const entry = spot.entry;
  if (entry === null) {
    if (!add) return null;
    return { progress: read, status: wanted, rereading: false };
  }
  if (entry.progress >= read) {
    if (status !== 'completed' || entry.status === 'completed') return null;
    return { progress: entry.progress, status: 'completed', rereading: false };
  }
  // A reread on the list stays one while it's read on; finished, it's completed again.
  let rereading = false;
  if (entry.rereading && wanted === 'reading') rereading = true;
  return { progress: read, status: wanted, rereading };
}
