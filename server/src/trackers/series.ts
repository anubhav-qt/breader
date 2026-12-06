import { and, eq, sql } from 'drizzle-orm';
import type { TrackerSeries } from '@breader/shared';
import type { Db } from '../db/client.ts';
import { trackerSeries } from '../db/schema.ts';

/*
 * The series a list import found and the reader's checks of them: kept the same way whether they
 * come in the sync's push (tracker.put, tracker.checked, sync/apply.ts) or the older routes
 * (routes/trackers.ts).
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Keeps an import's series and their ids; one already kept takes the new ids and is looked at afresh. */
export async function saveSeries(tx: Db | Tx, libraryId: string, series: TrackerSeries[]): Promise<void> {
  // A series named twice in one lot is kept once, as last named: Postgres refuses it twice.
  const byBook = new Map<string, TrackerSeries>();
  for (const s of series) byBook.set(s.bookId, s);
  const rows = [...byBook.values()].map((s) => ({
    libraryId,
    bookId: s.bookId,
    anilistId: s.anilist,
    malId: s.mal,
    sure: s.sure,
    listed: s.listed,
  }));
  await tx
    .insert(trackerSeries)
    .values(rows)
    .onConflictDoUpdate({
      target: [trackerSeries.libraryId, trackerSeries.bookId],
      set: {
        anilistId: sql`excluded.anilist_id`,
        malId: sql`excluded.mal_id`,
        sure: sql`excluded.sure`,
        listed: sql`excluded.listed`,
        foundAt: null,
        // New ids: MangaBaka is asked again by them.
        mangabakaId: null,
        mangabakaAt: null,
      },
    });
}

export interface Check {
  bookId: string;
  keep: boolean;
  to?: string;
}

/**
 * A series the reader checked: kept (sure now), or another picked in its place, which takes its ids
 * and is sent from the start. A discarded one is forgotten only when `forget`: the sync's push
 * leaves it behind the book's removal instead, so Undo brings it back unsure.
 */
export async function checkSeries(tx: Tx, libraryId: string, check: Check, forget: boolean): Promise<void> {
  const mine = and(eq(trackerSeries.libraryId, libraryId), eq(trackerSeries.bookId, check.bookId));
  if (check.keep) {
    await tx.update(trackerSeries).set({ sure: true }).where(mine);
    return;
  }
  if (check.to === undefined || check.to === check.bookId) {
    if (forget) await tx.delete(trackerSeries).where(mine);
    return;
  }
  await tx.delete(trackerSeries).where(and(eq(trackerSeries.libraryId, libraryId), eq(trackerSeries.bookId, check.to)));
  await tx.update(trackerSeries).set({ bookId: check.to, sure: true, foundAt: null, sent: {} }).where(mine);
}
