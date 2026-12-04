import { and, eq, gt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { Mutation, PushRequest, SYNC, type PullResponse, type ListStatus, type PushResponse, type ReadMark } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import type { Db } from '../db/client.ts';
import { libraries, libraryItems, librarySettings, readingStates, syncClients, syncMeta } from '../db/schema.ts';
import { coverState } from '../lib/coverState.ts';
import { ApiError, parse, pgCode, readJson } from '../lib/errors.ts';
import { requireLibrary } from '../lib/library.ts';
import { log } from '../log.ts';
import { lapsedIn } from '../lib/shelf.ts';
import { aiElsewhere, spreadAi } from '../sync/ai.ts';
import { applyMutation, type Tx } from '../sync/apply.ts';

const Since = z.coerce.number().int().min(0).default(0);

/**
 * A push as it arrives. Each change is checked on its own as it's applied, so one the server can't
 * read is rejected alone, instead of turning back the whole batch on every retry, which would stop
 * that browser syncing for good.
 */
const PushBatch = z.object({
  clientId: PushRequest.shape.clientId,
  mutations: z.array(z.looseObject({ id: z.number().int().positive() })).min(1).max(SYNC.maxMutations),
});
const ms = (d: Date | null) => (d ? d.getTime() : null);

/** Errors that will happen again on every retry: reject the change instead of failing the push. */
const permanent = (e: unknown) => e instanceof ApiError || /^2[23]/.test(pgCode(e) ?? '');

/** This database's sync timeline (see syncMeta). */
async function timeline(tx: Tx): Promise<{ timeline?: string }> {
  const [meta] = await tx.select({ timeline: syncMeta.timeline }).from(syncMeta).where(eq(syncMeta.id, 1));
  return meta ? { timeline: meta.timeline } : {};
}

/**
 * Where a library stands, read in one statement (so from one snapshot): its revision, the
 * timeline, and its copies that have lapsed.
 */
async function standing(db: Db, libraryId: string) {
  const { rows } = await db.execute<{ rev: number; timeline: string | null; lapsed: string[] }>(sql`
    SELECT l.rev,
      (SELECT m.timeline FROM sync_meta m WHERE m.id = 1) AS timeline,
      ARRAY(SELECT x.id FROM (${lapsedIn(libraryId)}) x) AS lapsed
    FROM libraries l WHERE l.id = ${libraryId}`);
  const row = rows[0];
  let timeline = {};
  if (row.timeline !== null) timeline = { timeline: row.timeline };
  return { rev: row.rev, timeline, lapsed: row.lapsed };
}

/** A change that gives a book its file. */
function bringsFile(m: Mutation): boolean {
  if (m.type === 'book.put') return Boolean(m.book.fileId);
  if (m.type === 'book.files') return Boolean(m.fileId);
  return false;
}

export function syncRoutes(deps: Deps) {
  const { db } = deps;
  const r = new Hono<AppEnv>();
  r.use('/sync/*', requireLibrary(deps));

  /*
   * Apply a batch from a browser's outbox in one transaction. The library row is locked for the
   * whole batch, so revisions rise in the order batches commit and a pull can never skip one.
   * Mutation ids already applied for this client are ignored, which makes retries harmless.
   */
  r.post('/sync/push', async (c) => {
    const body = parse(PushBatch, await readJson(c));
    const libraryId = c.var.library.id;
    // Files whose AI switch is on in this push, to turn on in the other libraries holding them.
    const ai = new Set<string>();
    // A book's file came in: its language and whether it's 18+ are asked soon (jobs/langs.ts, jobs/adultBooks.ts).
    let fileCame = false;

    const result = await db.transaction(async (tx): Promise<PushResponse> => {
      const [lib] = await tx.select({ rev: libraries.rev }).from(libraries).where(eq(libraries.id, libraryId)).for('update');
      await tx.insert(syncClients).values({ libraryId, clientId: body.clientId }).onConflictDoNothing();
      const [client] = await tx
        .select()
        .from(syncClients)
        .where(and(eq(syncClients.libraryId, libraryId), eq(syncClients.clientId, body.clientId)));

      const fresh = body.mutations.filter((m) => m.id > client.lastMutationId).sort((a, b) => a.id - b.id);
      if (!fresh.length) return { rev: lib.rev, lastMutationId: client.lastMutationId, rejected: [], ...(await timeline(tx)) };

      const rev = lib.rev + 1;
      const rejected: PushResponse['rejected'] = [];
      for (const raw of fresh) {
        const checked = Mutation.safeParse(raw);
        if (!checked.success) {
          const first = checked.error.issues[0];
          const where = first?.path.length ? ` (${first.path.join('.')})` : '';
          log.warn({ type: raw.type, issue: first?.message, path: first?.path.join('.') }, 'mutation unreadable');
          rejected.push({ id: raw.id, code: 'bad_change', message: `${first?.message ?? 'The server couldn’t read this change.'}${where}` });
          continue;
        }
        const m = checked.data;
        try {
          // A savepoint per change, so one bad change doesn't undo the rest of the batch.
          const mine = new Set<string>();
          await tx.transaction((sp) => applyMutation(sp, libraryId, rev, m, mine));
          for (const sha of mine) ai.add(sha);
          if (bringsFile(m)) fileCame = true;
        } catch (e) {
          if (!permanent(e)) throw e;
          const err = e instanceof ApiError ? e : new ApiError(400, 'rejected', 'The server couldn’t save this change.');
          if (!(e instanceof ApiError)) log.warn({ err: e, type: m.type }, 'mutation rejected');
          rejected.push({ id: m.id, code: err.code, message: err.message });
        }
      }
      const applied = fresh.length > rejected.length;
      const lastMutationId = fresh[fresh.length - 1].id;
      if (applied) await tx.update(libraries).set({ rev }).where(eq(libraries.id, libraryId));
      await tx
        .update(syncClients)
        .set({ lastMutationId, lastSeenAt: new Date() })
        .where(and(eq(syncClients.libraryId, libraryId), eq(syncClients.clientId, body.clientId)));
      return { rev: applied ? rev : lib.rev, lastMutationId, rejected, ...(await timeline(tx)) };
    });
    await spreadAi(db, ai);
    if (fileCame) deps.bookFiles?.poke();
    return c.json(result);
  });

  /**
   * Everything that changed after `since`, tombstones included, read from one snapshot. When the
   * browser is further back than tombstones that have been purged, or ahead of the server (a
   * restore from backup), it gets the whole library instead, marked `full`.
   */
  r.get('/sync/pull', async (c) => {
    const since = parse(Since, c.req.query('since'));
    const libraryId = c.var.library.id;

    // Most pulls (every two minutes, on focus) find the library as the browser left it. Those are
    // answered from one statement: one trip to the database, and no connection held for a
    // transaction, which a slow link to Supabase would make long.
    if (since > 0) {
      const now = await standing(db, libraryId);
      if (since === now.rev) {
        const out: PullResponse = { rev: now.rev, books: [], reads: [], settings: null, ...now.timeline, lapsed: now.lapsed };
        return c.json(out);
      }
    }

    const out = await db.transaction(
      async (tx): Promise<PullResponse> => {
        const [lib] = await tx.select({ rev: libraries.rev, purgedRev: libraries.purgedRev }).from(libraries).where(eq(libraries.id, libraryId));
        const full = since > 0 && (since < lib.purgedRev || since > lib.rev);
        const from = full ? 0 : since;
        const items = await tx.select().from(libraryItems).where(and(eq(libraryItems.libraryId, libraryId), gt(libraryItems.rev, from)));
        const reads = await tx.select().from(readingStates).where(and(eq(readingStates.libraryId, libraryId), gt(readingStates.rev, from)));
        const lapsed = (await tx.execute<{ id: string }>(lapsedIn(libraryId))).rows.map((r) => r.id);
        const elsewhere = await aiElsewhere(tx, libraryId, from);
        const [settings] = await tx
          .select({ prefs: librarySettings.prefs })
          .from(librarySettings)
          .where(and(eq(librarySettings.libraryId, libraryId), gt(librarySettings.rev, from)));
        return {
          rev: lib.rev,
          books: items.map((i) => ({
            id: i.bookId,
            title: i.title,
            author: i.author,
            format: i.format as PullResponse['books'][number]['format'],
            source: i.source as PullResponse['books'][number]['source'],
            ...(i.url ? { url: i.url } : {}),
            shared: i.shared,
            ...(i.sharedOnly ? { sharedOnly: true } : {}),
            addedAt: i.addedAt.getTime(),
            words: i.words,
            color: i.color,
            hasCover: i.hasCover,
            progress: i.progress,
            line: i.line,
            lastOpened: i.lastOpened.getTime(),
            fileId: i.fileId,
            coverId: i.coverId,
            ...coverState(i),
            ...(i.lang ? { lang: i.lang } : {}),
            ...(i.origin ? { origin: i.origin } : {}),
            ...(i.series ? { series: i.series } : {}),
            ...(i.seriesIndex !== null ? { seriesIndex: i.seriesIndex } : {}),
            ...(i.genre ? { genre: i.genre } : {}),
            ...(i.adult !== null ? { adult: i.adult } : {}),
            edit: {
              title: i.editTitle,
              color: i.editColor,
              favorite: i.favorite,
              series: i.editSeries,
              seriesIndex: i.editSeriesIndex,
              genre: i.editGenre,
              ai: i.ai,
              ...(i.editAdult !== null ? { adult: i.editAdult } : {}),
              ...(i.editStatus !== null ? { status: i.editStatus as ListStatus } : {}),
              ...(i.editTrack !== null ? { track: i.editTrack } : {}),
              ...(elsewhere.has(i.bookId) ? { aiElsewhere: true } : {}),
            },
            removedAt: ms(i.removedAt),
          })),
          reads: reads.map((s) => ({
            bookId: s.bookId,
            read: {
              ...(s.position ? { pos: s.position as { section: number; block: number; offset: number } } : {}),
              progress: s.progress,
              line: s.line,
              lastOpened: s.readAt.getTime(),
              ...(s.words !== null ? { words: s.words } : {}),
              ...(s.wordsRead ? { wordsRead: s.wordsRead } : {}),
              ...(s.mark ? { mark: s.mark as ReadMark } : {}),
            },
          })),
          settings: (settings?.prefs as Record<string, unknown> | undefined) ?? null,
          ...(await timeline(tx)),
          ...(full ? { full } : {}),
          lapsed,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return c.json(out);
  });

  return r;
}
