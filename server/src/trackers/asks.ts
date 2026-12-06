import { count, inArray, max, min, sql } from 'drizzle-orm';
import type { TrackerAskRow } from '@breader/shared';
import type { Db } from '../db/client.ts';
import { trackerAsks } from '../db/schema.ts';

/*
 * Trackers readers asked for by name (Settings, Connect Trackers; routes/trackers.ts), for the
 * admin page's Sources part: one row a name, however many libraries asked. Done clears a name.
 */

/** Every name asked for, asked most first, then the newest. */
export async function askRows(db: Db): Promise<TrackerAskRow[]> {
  const rows = await db
    .select({
      key: trackerAsks.key,
      // The name as the first library to ask typed it.
      name: sql<string>`(array_agg(${trackerAsks.name} ORDER BY ${trackerAsks.at}))[1]`,
      libraries: count(),
      first: min(trackerAsks.at),
      last: max(trackerAsks.at),
    })
    .from(trackerAsks)
    .groupBy(trackerAsks.key)
    .orderBy(sql`count(*) DESC`, sql`max(${trackerAsks.at}) DESC`);
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    libraries: row.libraries,
    first: (row.first ?? new Date(0)).toISOString(),
    last: (row.last ?? new Date(0)).toISOString(),
  }));
}

/** Clears names for every library that asked. Says how many asks went. */
export async function doneAsks(db: Db, keys: string[]): Promise<number> {
  const gone = await db.delete(trackerAsks).where(inArray(trackerAsks.key, keys)).returning({ key: trackerAsks.key });
  return gone.length;
}
