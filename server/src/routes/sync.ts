import { and, eq, gt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { Mutation, PushRequest, SYNC, type PullResponse, type ListStatus, type PushResponse, type ReadMark } from '@breader/shared';
import type { AppEnv, Deps } from '../context.ts';
import type { Db } from '../db/client.ts';
import { libraries, libraryItems, librarySettings, readingStates, syncClients, syncMeta } from '../db/schema.ts';
import { coverState } from '../lib/coverState.ts';
import { ApiError, parse, pgCode, readJson, signedOut } from '../lib/errors.ts';
import { checkHeld, noteLibraryActivity, requireLibrary, sessionLibrary } from '../lib/library.ts';
import { endSession, readSession } from '../lib/session.ts';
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
  libraryId: PushRequest.shape.libraryId,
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
  const { rows } = await db.execute<{ rev: number | string; timeline: string | null; lapsed: string[] }>(sql`
    SELECT l.rev,
      (SELECT m.timeline FROM sync_meta m WHERE m.id = 1) AS timeline,
      ARRAY(SELECT x.id FROM (${lapsedIn(libraryId)}) x) AS lapsed
    FROM libraries l WHERE l.id = ${libraryId}`);
  const row = rows[0];
  if (!row) return null;
  let timeline: { timeline?: string } = {};
  if (row.timeline !== null) timeline = { timeline: row.timeline };
  return { rev: Number(row.rev), timeline, lapsed: row.lapsed };
}

/** A change that gives a book its file. */
function bringsFile(m: Mutation): boolean {
  if (m.type === 'book.put') return Boolean(m.book.fileId);
  if (m.type === 'book.files') return Boolean(m.fileId);
  return false;
}

type RawMutation = { id: number; [key: string]: unknown };

interface BadNote {
  type: unknown;
  issue: string | undefined;
  path: string | undefined;
}

interface HotBatch {
  json: string;
  badNotes: Map<number, BadNote>;
}

type HotPushRow = {
  authorized: boolean;
  rev: string | number;
  last_mutation_id: string | number;
  rejected: PushResponse['rejected'];
  timeline: string | null;
};

/**
 * Formats a push batch for `sync_push_batch` when every valid change is on the hot path
 * (`read.put`, `time.put`, or `edit.put` without `ai`). Returns null when any change needs
 * the TypeScript transaction path (ADR 0007).
 */
function prepareHotBatch(rawMutations: RawMutation[], nowMs: number): HotBatch | null {
  const sorted = [...rawMutations].sort((a, b) => a.id - b.id);
  const items: Array<Record<string, unknown>> = [];
  const badNotes = new Map<number, BadNote>();

  for (const raw of sorted) {
    const checked = Mutation.safeParse(raw);
    if (!checked.success) {
      const first = checked.error.issues[0];
      const where = first?.path.length ? ` (${first.path.join('.')})` : '';
      badNotes.set(raw.id, { type: raw.type, issue: first?.message, path: first?.path.join('.') });
      items.push({
        id: raw.id,
        type: 'reject',
        code: 'bad_change',
        message: `${first?.message ?? 'The server couldn’t read this change.'}${where}`,
      });
      continue;
    }

    const m = checked.data;
    if (m.type === 'read.put') {
      items.push({
        id: m.id,
        type: m.type,
        bookId: m.bookId,
        read: m.read,
        readAtMs: Math.min(m.read.lastOpened, nowMs),
      });
      continue;
    }
    if (m.type === 'time.put') {
      items.push({
        id: m.id,
        type: m.type,
        bookId: m.bookId,
        day: m.day,
        device: m.device,
        seconds: m.seconds,
      });
      continue;
    }
    if (m.type === 'edit.put' && m.edit.ai === undefined) {
      const edit: Record<string, unknown> = { ...m.edit };
      if (m.edit.title !== undefined) {
        edit.title = m.edit.title?.trim() || null;
      }
      if (m.edit.series !== undefined) {
        edit.series = m.edit.series === null ? null : m.edit.series.trim();
      }
      items.push({
        id: m.id,
        type: m.type,
        bookId: m.bookId,
        edit,
      });
      continue;
    }
    return null;
  }

  const json = JSON.stringify(items);
  // Postgres jsonb rejects NUL bytes for the whole parameter; let TS reject only that change.
  if (json.includes('\\u0000')) return null;
  return { json, badNotes };
}

export function syncRoutes(deps: Deps) {
  const { db } = deps;
  const r = new Hono<AppEnv>();

  /*
   * Apply a batch from a browser's outbox in one transaction. The library row is locked for the
   * whole batch, so revisions rise in the order batches commit and a pull can never skip one.
   * Mutation ids already applied for this client are ignored, which makes retries harmless.
   * Hot-path batches run in one Postgres call (`sync_push_batch`) with session validation folded in.
   */
  r.post('/sync/push', async (c) => {
    const session = readSession(c, deps.env);
    if (!session || !Number.isInteger(session.epoch)) {
      if (session) endSession(c, deps.env);
      throw signedOut();
    }

    const body = parse(PushBatch, await readJson(c));
    checkHeld(body.libraryId, session.libraryId);
    const hot = prepareHotBatch(body.mutations, Date.now());
    if (hot) {
      const { rows } = await db.execute<HotPushRow>(sql`
        SELECT authorized, rev, last_mutation_id, rejected, timeline
          FROM sync_push_batch(${session.libraryId}, ${session.epoch}::integer, ${body.clientId}, ${hot.json}::jsonb)
      `);
      const row = rows[0];
      if (!row?.authorized) {
        endSession(c, deps.env);
        throw signedOut();
      }
      const rejected = Array.isArray(row.rejected) ? row.rejected : [];
      for (const item of rejected) {
        const note = hot.badNotes.get(item.id);
        if (note) log.warn(note, 'mutation unreadable');
      }
      const result: PushResponse = {
        rev: Number(row.rev),
        lastMutationId: Number(row.last_mutation_id),
        rejected,
      };
      if (row.timeline !== null) result.timeline = row.timeline;
      return c.json(result);
    }

    const lib = await sessionLibrary(c, deps);
    if (!lib) throw signedOut();
    noteLibraryActivity(deps, lib);
    const libraryId = lib.id;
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

  async function pullFrom(source: Db, libraryId: string, since: number, allowFallback: boolean): Promise<PullResponse | null> {
    // Most pulls (every two minutes, on focus) find the library as the browser left it. Those are
    // answered from one statement: one trip to the database, and no connection held for a
    // transaction, which a slow link to Supabase would make long.
    if (since > 0) {
      const now = await standing(source, libraryId);
      if (!now) {
        if (allowFallback) return null;
        throw signedOut();
      }
      // Copy lag behind another device's recent push must fall back to primary, never trigger full resync.
      if (allowFallback && since > now.rev) return null;
      if (since === now.rev) {
        return { rev: now.rev, books: [], reads: [], settings: null, ...now.timeline, lapsed: now.lapsed };
      }
    }

    return source.transaction(
      async (tx): Promise<PullResponse | null> => {
        const [lib] = await tx.select({ rev: libraries.rev, purgedRev: libraries.purgedRev }).from(libraries).where(eq(libraries.id, libraryId));
        if (!lib) {
          if (allowFallback) return null;
          throw signedOut();
        }
        const needsFull = since > 0 && (since < lib.purgedRev || since > lib.rev);
        if (allowFallback && needsFull) return null;
        const full = needsFull;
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
  }

  /**
   * Everything that changed after `since`, tombstones included, read from one snapshot. Reads from
   * the local copy (`c.var.read`) when current, falling back to the primary if the library isn't on
   * the copy yet or the browser appears ahead/behind a purge (so only primary confirms `full`).
   */
  r.get('/sync/pull', requireLibrary(deps), async (c) => {
    const since = parse(Since, c.req.query('since'));
    const libraryId = c.var.library.id;
    checkHeld(c.req.query('library'), libraryId);
    const readDb = c.var.read?.db ?? db;
    const fromCopy = readDb !== db;
    let out = await pullFrom(readDb, libraryId, since, fromCopy);
    if (out === null) {
      out = await pullFrom(db, libraryId, since, false);
    }
    return c.json(out!);
  });

  return r;
}
