import type { ListStatus } from '@breader/shared';
import type { Spot } from './sites.ts';

/*
 * What a series' place in My manga asks of a reader's list, worked out apart from any site so it can
 * be tried alone: how many chapters are read, where it sits, and what to write, if anything. A
 * list is never set back: a site that has more read keeps it.
 */

/** How far one list is with a series: what was last sent to it, or its own entry. */
export interface Heard {
  read: number;
  status: ListStatus;
}

/** What was last sent to one list for a series. */
export interface Sent extends Heard {
  /** The Sync now it was last looked at for: its link's asked_at, in milliseconds. */
  asked?: number;
}

/** How far the list itself says the reader is, for a list nothing was sent to yet; null when the series isn't on it. */
export function heardOn(spot: Spot): Heard | null {
  if (spot.entry === null) return null;
  return { read: spot.entry.progress, status: spot.entry.status };
}

/**
 * Where the series sits for the list: the reader's own pick (an import's, or theirs), else reading
 * once a chapter is read. A paused or dropped series read further since the list last heard is
 * being read again.
 */
export function statusOf(edit: ListStatus | null, read: number, last: Heard | null): ListStatus {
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
