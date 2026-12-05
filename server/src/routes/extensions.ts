import { and, asc, count, eq, notInArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { ExtensionAsk, ExtensionPick, MOST_EXTENSIONS, type ExtensionCard, type ExtensionsAnswer, type ExtensionStore } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import { extensionAsks, extensions, libraryExtensions } from '../db/schema.ts';
import { queueTrials } from '../extensions/keeper.ts';
import { ApiError, parse, readJson } from '../lib/errors.ts';
import { rateLimit } from '../lib/http.ts';
import { requireLibrary } from '../lib/library.ts';

/*
 * A reader's own manga sources (shared extensions.ts): the approved extensions they may add, the
 * ones their library added, and asking the owner for another. Adding one only writes it down: home's
 * worker installs it (extensions/keeper.ts), and the app sends the library's list with each search.
 */

const notApproved = () => new ApiError(409, 'extension_not_approved', 'That source isn’t approved yet. Ask for it instead.');
const unknown = () => new ApiError(404, 'extension_not_found', 'No such source.');
const tooMany = () => new ApiError(409, 'extension_too_many', `A library has at most ${MOST_EXTENSIONS} sources of its own.`);
const refused = () => new ApiError(409, 'extension_refused', 'That source can’t be added.');
const everyones = () => new ApiError(409, 'extension_core', 'That source is everyone’s already.');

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

  r.get('/extensions', async (c) => {
    const lib = c.var.library;
    c.header('Cache-Control', 'private, no-store');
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
    return c.json<ExtensionsAnswer>({ approved: approved.map(card), mine: mine.map((m) => m.pkg), asked: asked.map(card) });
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
    const [row] = await db.select({ state: extensions.state, listed: extensions.listed, core: extensions.core }).from(extensions).where(eq(extensions.pkg, pkg));
    if (!row) throw unknown();
    if (row.core) throw everyones();
    if (row.state !== 'approved' || !row.listed) throw notApproved();
    const already = await db
      .select({ pkg: libraryExtensions.pkg })
      .from(libraryExtensions)
      .where(and(eq(libraryExtensions.libraryId, lib.id), eq(libraryExtensions.pkg, pkg)));
    if (already.length > 0) return c.json({ ok: true });
    const [had] = await db.select({ n: count() }).from(libraryExtensions).where(eq(libraryExtensions.libraryId, lib.id));
    if (had.n >= MOST_EXTENSIONS) throw tooMany();
    await db.insert(libraryExtensions).values({ libraryId: lib.id, pkg }).onConflictDoNothing();
    return c.json({ ok: true });
  });

  r.post('/extensions/remove', async (c) => {
    const lib = c.var.library;
    const { pkg } = parse(ExtensionPick, await readJson(c));
    await db.delete(libraryExtensions).where(and(eq(libraryExtensions.libraryId, lib.id), eq(libraryExtensions.pkg, pkg)));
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

  return r;
}
