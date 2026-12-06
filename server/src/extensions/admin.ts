import { asc, count, inArray, or, sql } from 'drizzle-orm';
import type { ExtensionAdminRow, ExtensionState } from '@breader/shared';
import type { Db } from '../db/client.ts';
import { extensionAsks, extensions, libraryExtensions } from '../db/schema.ts';
import { queueTrials } from './keeper.ts';

/*
 * The admin page's side of readers' sources (routes/admin.ts). An extension is approved by the
 * owner's pick, after its trial: the page shows each trial's steps and the readers' asks, and the
 * owner tries, approves or refuses some at once.
 */

/** The states a trial may be asked from: any but approved, whose daily check tries it. */
const TRIABLE: ExtensionState[] = ['new', 'passed', 'failed', 'refused', 'off'];

/**
 * The extensions worth looking at: asked for, tried, approved, refused or off. all: the whole
 * store too, those no one asked for.
 */
export async function adminRows(db: Db, all: boolean): Promise<ExtensionAdminRow[]> {
  const asked = db.select({ pkg: extensionAsks.pkg }).from(extensionAsks);
  const query = db
    .select({
      pkg: extensions.pkg,
      name: extensions.name,
      lang: extensions.lang,
      adult: extensions.adult,
      state: extensions.state,
      trial: extensions.trial,
      fails: extensions.fails,
      installedAt: extensions.installedAt,
    })
    .from(extensions)
    .orderBy(asc(extensions.name), asc(extensions.lang))
    .$dynamic();
  if (!all) query.where(or(sql`${extensions.state} <> 'new'`, inArray(extensions.pkg, asked)));
  const rows = await query;

  const libraries = new Map<string, number>();
  const used = await db.select({ pkg: libraryExtensions.pkg, n: count() }).from(libraryExtensions).groupBy(libraryExtensions.pkg);
  for (const u of used) libraries.set(u.pkg, u.n);

  const asks = new Map<string, Array<{ note: string; at: string }>>();
  const notes = await db.select({ pkg: extensionAsks.pkg, note: extensionAsks.note, at: extensionAsks.at }).from(extensionAsks).orderBy(asc(extensionAsks.at));
  for (const a of notes) {
    const list = asks.get(a.pkg) ?? [];
    list.push({ note: a.note, at: a.at.toISOString() });
    asks.set(a.pkg, list);
  }

  return rows.map((row) => ({
    pkg: row.pkg,
    name: row.name,
    lang: row.lang,
    adult: row.adult,
    state: row.state as ExtensionState,
    trial: row.trial,
    fails: row.fails,
    libraries: libraries.get(row.pkg) ?? 0,
    installed: row.installedAt !== null,
    asks: asks.get(row.pkg) ?? [],
  }));
}

/** Tries, approves or refuses some extensions. Says how many changed. */
export async function actOn(db: Db, pkgs: string[], act: 'trial' | 'approve' | 'refuse'): Promise<number> {
  if (act === 'trial') {
    return queueTrials(db, pkgs, TRIABLE);
  }
  if (act === 'approve') {
    // The owner's pick stands whatever the trial said; its failed checks start again from none.
    const changed = await db
      .update(extensions)
      .set({ state: 'approved', fails: 0 })
      .where(inArray(extensions.pkg, pkgs))
      .returning({ pkg: extensions.pkg });
    return changed.length;
  }
  // A refused one stays in the libraries that had it, but no search asks it, and the keeper
  // removes it from home's Suwayomi within a minute (keepInstalled, keeper.ts).
  const changed = await db.update(extensions).set({ state: 'refused' }).where(inArray(extensions.pkg, pkgs)).returning({ pkg: extensions.pkg });
  return changed.length;
}
