import { and, asc, count, eq, notInArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { ExtensionAsk, ExtensionPick, LanguageAsk, languageAskKey, MANGADEX_CARD, MANGADEX_SOURCE, MOST_EXTENSIONS, type ExtensionCard, type ExtensionsAnswer, type ExtensionStore } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import type { Db } from '../db/client.ts';
import { extensionAsks, extensions, languageAsks, libraries, libraryExtensions, librarySourcesOff } from '../db/schema.ts';
import { queueTrials } from '../extensions/keeper.ts';
import { ApiError, parse, readJson } from '../lib/errors.ts';
import { rateLimit } from '../lib/http.ts';
import { requireLibrary } from '../lib/library.ts';

/*
 * A reader's manga sources (shared extensions.ts): Breader's Default Sources (MangaDex and the core),
 * each on until the library turns it off; the approved extensions they may add, the ones their
 * library added, and asking the owner for another. Adding one only writes it down: home's worker
 * installs it (extensions/keeper.ts), and the app sends the library's picks with each search.
 * A library keeps at least one source on.
 * A default the library turned off stays off if it leaves the defaults and comes back, unless the
 * library added it as its own meanwhile: the last choice wins.
 */

/** The database, or a transaction in it. */
type Reader = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

const notApproved = () => new ApiError(409, 'extension_not_approved', 'That source isn’t approved yet. Ask for it instead.');
const unknown = () => new ApiError(404, 'extension_not_found', 'No such source.');
const tooMany = () => new ApiError(409, 'extension_too_many', `A library has at most ${MOST_EXTENSIONS} sources of its own.`);
const refused = () => new ApiError(409, 'extension_refused', 'That source can’t be added.');
const lastOne = () => new ApiError(409, 'extension_last', 'At least one source must be selected.');

const card = (row: { pkg: string; name: string; lang: string; adult: boolean }): ExtensionCard => ({ pkg: row.pkg, name: row.name, lang: row.lang, adult: row.adult });

export function extensionRoutes(deps: Deps) {
  const { db } = deps;
  const r = new Hono<AppEnv>();
  const limit = rateLimit({ name: 'extensions', max: 120, windowMs: 60_000 });
  r.use('/extensions/*', limit, requireLibrary(deps));
  // Hono's /extensions/* doesn't take /extensions itself here: its own use.
  r.use('/extensions', limit, requireLibrary(deps));
  // Asks reach the owner: fewer.
  const asks = rateLimit({ name: 'extensions-ask', max: 10, windowMs: 60_000 });

  const columns = { pkg: extensions.pkg, name: extensions.name, lang: extensions.lang, adult: extensions.adult };

  /** Breader's Default Sources: MangaDex, then the core A to Z. */
  async function defaults(from: Reader = db): Promise<ExtensionCard[]> {
    const core = await from.select(columns).from(extensions).where(eq(extensions.core, true)).orderBy(asc(extensions.name), asc(extensions.lang));
    return [MANGADEX_CARD, ...core.map(card)];
  }

  /** Of the defaults, those the library turned off. */
  async function offOf(libraryId: string, core: ExtensionCard[], from: Reader = db): Promise<string[]> {
    const rows = await from.select({ pkg: librarySourcesOff.pkg }).from(librarySourcesOff).where(eq(librarySourcesOff.libraryId, libraryId));
    const known = new Set(core.map((c) => c.pkg));
    return rows.map((r) => r.pkg).filter((pkg) => known.has(pkg));
  }

  /**
   * The sources the library has on, for keeping one on: the defaults it hasn't turned off and its own
   * approved ones, 18+ ones too (only their 18+ series hide with 18+ off).
   */
  async function onOf(from: Reader, libraryId: string): Promise<Set<string>> {
    const core = await defaults(from);
    const off = new Set(await offOf(libraryId, core, from));
    const on = new Set<string>();
    for (const c of core) {
      if (off.has(c.pkg)) continue;
      on.add(c.pkg);
    }
    const own = await from
      .select({ pkg: libraryExtensions.pkg })
      .from(libraryExtensions)
      .innerJoin(extensions, eq(extensions.pkg, libraryExtensions.pkg))
      .where(
        and(
          eq(libraryExtensions.libraryId, libraryId),
          eq(extensions.state, 'approved'),
          eq(extensions.listed, true),
          eq(extensions.core, false),
        ),
      );
    for (const o of own) on.add(o.pkg);
    return on;
  }

  /** One of Breader's Default Sources: MangaDex, or one of the core. */
  async function isDefault(pkg: string, from: Reader = db): Promise<boolean> {
    if (pkg === MANGADEX_SOURCE) return true;
    const [row] = await from.select({ core: extensions.core }).from(extensions).where(eq(extensions.pkg, pkg));
    if (!row) return false;
    return row.core;
  }

  r.get('/extensions', async (c) => {
    const lib = c.var.library;
    c.header('Cache-Control', 'private, no-store');
    const core = await defaults();
    const off = await offOf(lib.id, core);
    const approved = await db
      .select(columns)
      .from(extensions)
      .where(and(eq(extensions.state, 'approved'), eq(extensions.listed, true), eq(extensions.core, false)))
      .orderBy(asc(extensions.name), asc(extensions.lang));
    const mine = await db.select({ pkg: libraryExtensions.pkg }).from(libraryExtensions).where(eq(libraryExtensions.libraryId, lib.id));
    const asked = await db
      .select(columns)
      .from(extensionAsks)
      .innerJoin(extensions, eq(extensions.pkg, extensionAsks.pkg))
      .where(and(eq(extensionAsks.libraryId, lib.id), notInArray(extensions.state, ['approved', 'refused'])))
      .orderBy(asc(extensions.name), asc(extensions.lang));
    const langs = await db.select({ name: languageAsks.name }).from(languageAsks).where(eq(languageAsks.libraryId, lib.id)).orderBy(asc(languageAsks.at));
    const askedLangs = langs.map((row) => row.name);
    return c.json<ExtensionsAnswer>({ core, off, approved: approved.map(card), mine: mine.map((m) => m.pkg), asked: asked.map(card), askedLangs });
  });

  // Every other extension in the store, for asking: none approved, refused or off.
  r.get('/extensions/store', async (c) => {
    c.header('Cache-Control', 'private, max-age=3600');
    const rows = await db
      .select(columns)
      .from(extensions)
      .where(and(eq(extensions.listed, true), notInArray(extensions.state, ['approved', 'refused', 'off'])))
      .orderBy(asc(extensions.name), asc(extensions.lang));
    return c.json<ExtensionStore>({ items: rows.map(card) });
  });

  r.post('/extensions/add', async (c) => {
    const lib = c.var.library;
    const { pkg } = parse(ExtensionPick, await readJson(c));
    // One of the defaults: on again.
    if (await isDefault(pkg)) {
      await db.delete(librarySourcesOff).where(and(eq(librarySourcesOff.libraryId, lib.id), eq(librarySourcesOff.pkg, pkg)));
      return c.json({ ok: true });
    }
    const [row] = await db.select({ state: extensions.state, listed: extensions.listed }).from(extensions).where(eq(extensions.pkg, pkg));
    if (!row) throw unknown();
    if (row.state !== 'approved' || !row.listed) throw notApproved();
    const already = await db
      .select({ pkg: libraryExtensions.pkg })
      .from(libraryExtensions)
      .where(and(eq(libraryExtensions.libraryId, lib.id), eq(libraryExtensions.pkg, pkg)));
    if (already.length === 0) {
      const [had] = await db.select({ n: count() }).from(libraryExtensions).where(eq(libraryExtensions.libraryId, lib.id));
      if (had.n >= MOST_EXTENSIONS) throw tooMany();
      await db.insert(libraryExtensions).values({ libraryId: lib.id, pkg }).onConflictDoNothing();
    }
    // Turned off while it was a default: added now, so it's on if it's a default again.
    await db.delete(librarySourcesOff).where(and(eq(librarySourcesOff.libraryId, lib.id), eq(librarySourcesOff.pkg, pkg)));
    return c.json({ ok: true });
  });

  r.post('/extensions/remove', async (c) => {
    const lib = c.var.library;
    const { pkg } = parse(ExtensionPick, await readJson(c));
    await db.transaction(async (tx) => {
      // One remove at a time for a library: two at once can't both see another one still on.
      await tx.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, lib.id)).for('update');
      const on = await onOf(tx, lib.id);
      if (on.has(pkg) && on.size === 1) throw lastOne();
      // One of the defaults: off for this library.
      if (await isDefault(pkg, tx)) {
        await tx.insert(librarySourcesOff).values({ libraryId: lib.id, pkg }).onConflictDoNothing();
        return;
      }
      await tx.delete(libraryExtensions).where(and(eq(libraryExtensions.libraryId, lib.id), eq(libraryExtensions.pkg, pkg)));
    });
    return c.json({ ok: true });
  });

  // An ask, with a note: it shows on the admin page, and a new one is tried at once (keeper.ts).
  r.post('/extensions/ask', asks, async (c) => {
    const lib = c.var.library;
    const { pkg, note } = parse(ExtensionAsk, await readJson(c));
    const [row] = await db.select({ state: extensions.state, listed: extensions.listed }).from(extensions).where(eq(extensions.pkg, pkg));
    if (!row || !row.listed) throw unknown();
    if (row.state === 'approved') throw new ApiError(409, 'extension_approved', 'That source is approved already. Add it instead.');
    if (row.state === 'refused' || row.state === 'off') throw refused();
    await db
      .insert(extensionAsks)
      .values({ libraryId: lib.id, pkg, note })
      .onConflictDoUpdate({ target: [extensionAsks.libraryId, extensionAsks.pkg], set: { note } });
    await queueTrials(db, [pkg], ['new']);
    return c.json({ ok: true });
  });

  // A language by any name (Request a Language): it shows on the admin page's Sources part. Asked again, it stays as first typed.
  r.post('/extensions/ask-language', asks, async (c) => {
    const { name } = parse(LanguageAsk, await readJson(c));
    await db.insert(languageAsks).values({ libraryId: c.var.library.id, key: languageAskKey(name), name }).onConflictDoNothing();
    return c.json({ ok: true });
  });

  return r;
}
