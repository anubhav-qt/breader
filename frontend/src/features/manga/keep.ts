import type { Keeping, Kept } from '../../books/kept';
import type { RemoteChapter } from '../../books/types';

/*
 * A series' page downloads chapters one at a time or picked together (MangaPage.tsx). What each
 * row's button shows, which rows a Shift-click picks, and what the picked ones need. Chapters are
 * named by their ids, so a list that changes (another language) never mixes them up.
 */

/** A chapter's download: none, waiting its turn, coming (share: how much is in, 0 to 1), kept, or not come. */
export type KeepState =
  | { state: 'idle' }
  | { state: 'waiting' }
  | { state: 'going'; share: number }
  | { state: 'done' }
  | { state: 'failed' };

/** What keeping says of a series, as useKept gives it. */
export interface KeepView {
  kept: Kept;
  now: Keeping | null;
  waiting: ReadonlySet<string>;
  missed: ReadonlySet<string>;
}

/** One chapter's download: the one under way first, then waiting, kept, and not come. */
export function keepStateOf(id: string, view: KeepView): KeepState {
  if (view.now && view.now.chapter === id) {
    let share = 0;
    if (view.now.of > 0) share = view.now.done / view.now.of;
    return { state: 'going', share };
  }
  if (view.waiting.has(id)) return { state: 'waiting' };
  if (view.kept[id]?.done) return { state: 'done' };
  if (view.missed.has(id)) return { state: 'failed' };
  return { state: 'idle' };
}

/**
 * A chapter that can be kept here: not one read on its publisher's site, and one whose pages are
 * known or counted by its source (`sw:`), as keepChapters asks (books/kept.ts).
 */
export function keepable(c: Pick<RemoteChapter, 'id' | 'pages' | 'external'>): boolean {
  if (c.external) return false;
  if (c.pages > 0) return true;
  return c.id.startsWith('sw:');
}

/**
 * The chapters picked after a Shift-click from `from` to `to`: every one between them as the list
 * shows them (`order`, their ids), added to those picked already. With no `from` on the list, `to` alone.
 */
export function pickRun(picked: ReadonlySet<string>, order: string[], from: string | null, to: string): Set<string> {
  const next = new Set(picked);
  const a = from === null ? -1 : order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) {
    next.add(to);
    return next;
  }
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  for (let k = start; k <= end; k++) next.add(order[k]);
  return next;
}

/**
 * Of the chapters picked, in reading order (as `chapters` has them): those to download (not kept,
 * waiting or coming) and those to remove (kept).
 */
export function pickedWork(picked: ReadonlySet<string>, chapters: RemoteChapter[], view: KeepView): { get: RemoteChapter[]; drop: RemoteChapter[] } {
  const get: RemoteChapter[] = [];
  const drop: RemoteChapter[] = [];
  for (const c of chapters) {
    if (!picked.has(c.id) || !keepable(c)) continue;
    const s = keepStateOf(c.id, view).state;
    if (s === 'idle' || s === 'failed') get.push(c);
    if (s === 'done') drop.push(c);
  }
  return { get, drop };
}
