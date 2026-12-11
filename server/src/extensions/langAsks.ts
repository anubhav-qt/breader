import { count, inArray, max, min, sql } from 'drizzle-orm';
import type { LanguageAskRow } from '@breader/shared';
import type { Db } from '../db/client.ts';
import { languageAsks } from '../db/schema.ts';

/*
 * Languages readers asked for by name (Browse's Sources window, Request a Language;
 * routes/extensions.ts), for the admin page's Sources part: one row a name, however many libraries
 * asked. Done clears a name.
 */

/** Every name asked for, asked most first, then the newest. */
export async function languageAskRows(db: Db): Promise<LanguageAskRow[]> {
  const rows = await db
    .select({
      key: languageAsks.key,
      // The name as the first library to ask typed it.
      name: sql<string>`(array_agg(${languageAsks.name} ORDER BY ${languageAsks.at}))[1]`,
      libraries: count(),
      first: min(languageAsks.at),
      last: max(languageAsks.at),
    })
    .from(languageAsks)
    .groupBy(languageAsks.key)
    .orderBy(sql`count(*) DESC`, sql`max(${languageAsks.at}) DESC`);
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    libraries: row.libraries,
    first: (row.first ?? new Date(0)).toISOString(),
    last: (row.last ?? new Date(0)).toISOString(),
  }));
}

/** Clears names for every library that asked. Says how many asks went. */
export async function doneLanguageAsks(db: Db, keys: string[]): Promise<number> {
  const gone = await db.delete(languageAsks).where(inArray(languageAsks.key, keys)).returning({ key: languageAsks.key });
  return gone.length;
}
