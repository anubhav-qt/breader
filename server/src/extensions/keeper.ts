import { FAILS_OFF, GONE_SOURCES, type ExtensionState, type TrialResult } from '@breader/shared';
import { and, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extensions, libraryExtensions } from '../db/schema.ts';
import { log } from '../log.ts';
import type { ExtensionsClient } from './client.ts';
import { DEFAULT_SOURCES } from './defaults.ts';
import { runTrial } from './trial.ts';
import { WORKED_2026_12_05 } from './worked.ts';

/*
 * Readers' own extensions, kept by home's worker (worker.ts):
 * - copyStore, once a day: the store's list into `extensions`, a new one as `new`, and each that
 *   worked in the trial of 2026-12-05 (worked.ts) and each of Breader's Default Sources (defaults.ts)
 *   approved, while still new or passed.
 * - keepInstalled, every minute: a source taken away from everyone (GONE_SOURCES, shared) is refused
 *   and goes, the core or not; Breader's Default Sources (defaults.ts) go on home's Suwayomi as
 *   the core, then every approved extension is installed ahead, so a reader's tick works at once;
 *   one no longer approved (off or refused) goes. Only those installed here for readers
 *   (`installed_at`) are ever removed: the core is the owner's choice, by hand or in defaults.ts,
 *   and marked so (`core`).
 * - keepWanted, every minute on the fallback (api.ts): Azure's Suwayomi starts with three at each
 *   wake, so it puts in Breader's Default Sources, then every approved one a library added, and
 *   removes none.
 * - tryNext, every minute on home's worker only: one queued trial, or else one daily check that's
 *   due, on the test Suwayomi. Every approved extension is checked, added by a library or not, so
 *   the picker never offers a dead one: FAILS_OFF failed checks in a row turn it off for everyone.
 *   An off one is still checked each day, and one check passed brings it back.
 */

/** How many rows go in one insert. */
const ROWS_AT_ONCE = 500;
/** How often an approved or off extension is checked. */
const CHECK_EVERY_MS = 24 * 3_600_000;

/** The states a worked one is approved from: never one the owner refused or a check turned off. */
const APPROVABLE: ExtensionState[] = ['new', 'passed'];

/** The packages of the sources taken away from everyone. */
const GONE_PKGS: readonly string[] = GONE_SOURCES.map((s) => s.pkg);

/** Approved as the store is copied: those that worked on 2026-12-05, and Breader's Default Sources. */
const APPROVED_AHEAD: readonly string[] = [...new Set([...WORKED_2026_12_05, ...DEFAULT_SOURCES])];

/**
 * Copies the store's list, and approves those that worked (worked.ts) and the defaults (defaults.ts).
 * Says how many extensions it has and how many it approved.
 */
export async function copyStore(db: Db, home: ExtensionsClient, worked: readonly string[] = APPROVED_AHEAD): Promise<{ listed: number; approved: number }> {
  const store = await home.list();
  const rows = store.map((x) => ({ pkg: x.pkgName, name: x.name, lang: x.lang, adult: x.isNsfw, listed: true }));
  for (let i = 0; i < rows.length; i += ROWS_AT_ONCE) {
    const some = rows.slice(i, i + ROWS_AT_ONCE);
    await db
      .insert(extensions)
      .values(some)
      .onConflictDoUpdate({
        target: extensions.pkg,
        set: { name: sql`excluded.name`, lang: sql`excluded.lang`, adult: sql`excluded.adult`, listed: true },
      });
  }
  // One gone from the store stays known (a library may have it), but no one new can add it.
  const pkgs = rows.map((r) => r.pkg);
  if (pkgs.length > 0) await db.update(extensions).set({ listed: false }).where(notInArray(extensions.pkg, pkgs));
  const approved = await approveWorked(db, worked);
  return { listed: rows.length, approved };
}

/** Approves each one that worked, still new or passed. Says how many. */
async function approveWorked(db: Db, worked: readonly string[]): Promise<number> {
  if (worked.length === 0) return 0;
  const changed = await db
    .update(extensions)
    .set({ state: 'approved', fails: 0 })
    .where(and(inArray(extensions.pkg, [...worked]), inArray(extensions.state, APPROVABLE)))
    .returning({ pkg: extensions.pkg });
  return changed.length;
}

/**
 * What the fallback's Suwayomi needs, each approved: Breader's Default Sources first, in their
 * order, then those a library added, A to Z.
 */
async function fallbackPkgs(db: Db, defaults: readonly string[]): Promise<string[]> {
  const approved = await db
    .select({ pkg: extensions.pkg })
    .from(extensions)
    .where(eq(extensions.state, 'approved'));
  const isApproved = new Set(approved.map((r) => r.pkg));
  const firsts = defaults.filter((pkg) => isApproved.has(pkg));
  const added = await db
    .selectDistinct({ pkg: libraryExtensions.pkg })
    .from(libraryExtensions)
    .orderBy(libraryExtensions.pkg);
  const rest = added.map((r) => r.pkg).filter((pkg) => isApproved.has(pkg) && !firsts.includes(pkg));
  return [...firsts, ...rest];
}

/** The approved extensions, but the core: each one a reader may add. */
async function approvedPkgs(db: Db): Promise<Set<string>> {
  const rows = await db
    .select({ pkg: extensions.pkg })
    .from(extensions)
    .where(and(eq(extensions.state, 'approved'), eq(extensions.core, false)));
  return new Set(rows.map((r) => r.pkg));
}

/**
 * Installs Breader's Default Sources and every approved extension, and removes those installed for
 * readers no longer approved. Says what changed.
 */
export async function keepInstalled(
  db: Db,
  home: ExtensionsClient,
  now = new Date(),
  defaults: readonly string[] = DEFAULT_SOURCES,
  gone: readonly string[] = GONE_PKGS,
): Promise<{ installed: string[]; removed: string[] }> {
  const store = await home.list();
  const onHome = new Set(store.filter((x) => x.isInstalled).map((x) => x.pkgName));
  const removed = await dropGone(db, home, onHome, gone);
  const installed = await keepDefaults(db, home, onHome, defaults);
  await markCore(db, onHome);
  const approved = await approvedPkgs(db);
  const ours = await db.select({ pkg: extensions.pkg }).from(extensions).where(isNotNull(extensions.installedAt));

  for (const pkg of approved) {
    // There already: installed here before, or one of the core.
    if (onHome.has(pkg)) continue;
    // A default that failed to go on: keepDefaults tries it again next run.
    if (defaults.includes(pkg)) continue;
    // Marked first, so one put on before a crash is never taken for the core.
    await db.update(extensions).set({ installedAt: now }).where(eq(extensions.pkg, pkg));
    try {
      await home.install(pkg);
      installed.push(pkg);
    } catch (err) {
      await db.update(extensions).set({ installedAt: null }).where(eq(extensions.pkg, pkg));
      log.warn({ err, pkg }, 'a reader’s extension couldn’t be installed');
    }
  }

  for (const row of ours) {
    if (approved.has(row.pkg)) continue;
    try {
      if (onHome.has(row.pkg)) await home.uninstall(row.pkg);
      await db.update(extensions).set({ installedAt: null }).where(eq(extensions.pkg, row.pkg));
      removed.push(row.pkg);
    } catch (err) {
      log.warn({ err, pkg: row.pkg }, 'an extension no longer approved couldn’t be removed');
    }
  }
  if (installed.length > 0 || removed.length > 0) log.info({ installed: installed.length, removed }, 'readers’ extensions changed');
  return { installed, removed };
}

/**
 * Refuses each source taken away from everyone, so no search asks it, and takes it off home's
 * Suwayomi and out of onHome. One that couldn't be taken off is tried again next run. Says which went.
 */
async function dropGone(db: Db, home: ExtensionsClient, onHome: Set<string>, gone: readonly string[]): Promise<string[]> {
  if (gone.length === 0) return [];
  await db
    .update(extensions)
    .set({ state: 'refused', installedAt: null })
    .where(and(inArray(extensions.pkg, [...gone]), or(ne(extensions.state, 'refused'), isNotNull(extensions.installedAt))));
  const removed: string[] = [];
  for (const pkg of gone) {
    if (!onHome.delete(pkg)) continue;
    try {
      await home.uninstall(pkg);
      removed.push(pkg);
    } catch (err) {
      log.warn({ err, pkg }, 'a source taken away couldn’t be taken off');
    }
  }
  return removed;
}

/**
 * Puts each of Breader's Default Sources that's approved on home's Suwayomi, and takes one there for
 * readers as the core (`installed_at` cleared), so markCore marks it. Adds each it put on to onHome.
 * One that fails stays as it was and is tried again next run. Says which it put on.
 */
async function keepDefaults(db: Db, home: ExtensionsClient, onHome: Set<string>, defaults: readonly string[]): Promise<string[]> {
  if (defaults.length === 0) return [];
  const rows = await db
    .select({ pkg: extensions.pkg, installedAt: extensions.installedAt })
    .from(extensions)
    .where(and(inArray(extensions.pkg, [...defaults]), eq(extensions.state, 'approved')));
  const installed: string[] = [];
  for (const row of rows) {
    if (!onHome.has(row.pkg)) {
      try {
        await home.install(row.pkg);
      } catch (err) {
        log.warn({ err, pkg: row.pkg }, 'a default source couldn’t be installed');
        continue;
      }
      onHome.add(row.pkg);
      installed.push(row.pkg);
    }
    // On home as the core: one put on for readers before is theirs no more.
    if (row.installedAt) await db.update(extensions).set({ installedAt: null }).where(eq(extensions.pkg, row.pkg));
  }
  return installed;
}

/**
 * Marks the core: what's on home's Suwayomi that wasn't installed for readers. Every reader's search
 * asks the core (sources.ts); a reader's own only for them.
 */
async function markCore(db: Db, onHome: Set<string>) {
  const pkgs = [...onHome];
  if (pkgs.length > 0) {
    await db
      .update(extensions)
      .set({ core: true })
      .where(and(inArray(extensions.pkg, pkgs), isNull(extensions.installedAt), eq(extensions.core, false)));
    await db
      .update(extensions)
      .set({ core: false })
      .where(and(eq(extensions.core, true), or(notInArray(extensions.pkg, pkgs), isNotNull(extensions.installedAt))));
    return;
  }
  await db.update(extensions).set({ core: false }).where(eq(extensions.core, true));
}

/**
 * Puts Breader's Default Sources and every approved one a library added on this Suwayomi: the
 * fallback's. Says which.
 */
export async function keepWanted(db: Db, here: ExtensionsClient, defaults: readonly string[] = DEFAULT_SOURCES): Promise<string[]> {
  const wanted = await fallbackPkgs(db, defaults);
  if (wanted.length === 0) return [];
  const store = await here.list();
  const listed = new Set(store.map((x) => x.pkgName));
  const there = new Set(store.filter((x) => x.isInstalled).map((x) => x.pkgName));
  const installed: string[] = [];
  for (const pkg of wanted) {
    // Gone from the store: home keeps its copy, but there's none to put on here.
    if (!listed.has(pkg)) continue;
    if (there.has(pkg)) continue;
    try {
      await here.install(pkg);
      installed.push(pkg);
    } catch (err) {
      log.warn({ err, pkg }, 'a source couldn’t be put on this Suwayomi');
    }
  }
  if (installed.length > 0) log.info({ installed }, 'sources put on this Suwayomi');
  return installed;
}

/** The states a daily check tries: approved, to catch one gone dead, and off, to bring one back. */
const CHECKED: ExtensionState[] = ['approved', 'off'];

/** An approved or off extension whose daily check is due, if any: the one checked longest ago. */
async function dueCheck(db: Db, now: Date): Promise<string | null> {
  const since = new Date(now.getTime() - CHECK_EVERY_MS);
  const rows = await db
    .select({ pkg: extensions.pkg })
    .from(extensions)
    .where(and(inArray(extensions.state, CHECKED), or(isNull(extensions.checkedAt), lt(extensions.checkedAt, since))))
    .orderBy(sql`${extensions.checkedAt} NULLS FIRST`)
    .limit(1);
  return rows[0]?.pkg ?? null;
}

/** The queued extension asked for first, if any: one a reader asked for before the rest. */
async function nextQueued(db: Db): Promise<string | null> {
  const asked = await db.execute<{ pkg: string }>(sql`
    SELECT e.pkg FROM extensions e
    LEFT JOIN extension_asks a ON a.pkg = e.pkg
    WHERE e.state = 'queued'
    GROUP BY e.pkg
    ORDER BY min(a.at) NULLS LAST, e.pkg
    LIMIT 1`);
  return asked.rows[0]?.pkg ?? null;
}

/**
 * Records a daily check: fails counted, and the extension off after FAILS_OFF in a row. A pass
 * brings an off one back. Only if it's still approved or off: the owner may have refused it meanwhile.
 */
async function recordCheck(db: Db, pkg: string, trial: TrialResult, now: Date) {
  const stillChecked = and(eq(extensions.pkg, pkg), inArray(extensions.state, CHECKED));
  if (trial.ok) {
    const [row] = await db
      .update(extensions)
      .set({ trial, fails: 0, checkedAt: now, state: 'approved' })
      .where(stillChecked)
      .returning({ state: extensions.state });
    if (row) log.info({ pkg }, 'a reader’s extension passed its check');
    return;
  }
  const [row] = await db
    .update(extensions)
    .set({ trial, fails: sql`${extensions.fails} + 1`, checkedAt: now })
    .where(stillChecked)
    .returning({ fails: extensions.fails });
  if (row && row.fails >= FAILS_OFF) {
    await db.update(extensions).set({ state: 'off' }).where(and(eq(extensions.pkg, pkg), eq(extensions.state, 'approved')));
    log.warn({ pkg, fails: row.fails }, 'a reader’s extension failed its checks, so it’s off');
  }
}

/**
 * Runs one queued trial, or else one due daily check. Says which ran, or null when none was waiting
 * or the test Suwayomi didn't answer. A reader's ask goes first: asks are few, and daily checks may be hundreds.
 */
export async function tryNext(db: Db, test: ExtensionsClient, now = new Date(), stepMs?: number): Promise<{ pkg: string; kind: 'check' | 'trial'; ok: boolean } | null> {
  // A test Suwayomi that's down or still starting would fail whatever it tried: nothing is tried
  // until it answers, so no source fails for its sake.
  if (!(await test.answers())) {
    log.warn('the test Suwayomi isn’t answering, so no source is tried this minute');
    return null;
  }
  const queued = await nextQueued(db);
  if (queued) {
    const trial = await runTrial(test, queued, stepMs);
    let state = 'failed';
    if (trial.ok) state = 'passed';
    // Only if it's still queued: the owner may have approved or refused it meanwhile.
    await db.update(extensions).set({ state, trial }).where(and(eq(extensions.pkg, queued), eq(extensions.state, 'queued')));
    return { pkg: queued, kind: 'trial', ok: trial.ok };
  }
  const check = await dueCheck(db, now);
  if (!check) return null;
  const trial = await runTrial(test, check, stepMs);
  await recordCheck(db, check, trial, now);
  return { pkg: check, kind: 'check', ok: trial.ok };
}

/**
 * Queues some extensions for a trial, those standing in one of these states: a reader's ask queues
 * only a new one, the admin page any but an approved one (its daily check tries it). Says how many.
 */
export async function queueTrials(db: Db, pkgs: string[], from: ExtensionState[]): Promise<number> {
  if (pkgs.length === 0) return 0;
  const queued = await db
    .update(extensions)
    .set({ state: 'queued' })
    .where(and(inArray(extensions.pkg, pkgs), inArray(extensions.state, from)))
    .returning({ pkg: extensions.pkg });
  return queued.length;
}
