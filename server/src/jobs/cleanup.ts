import type pg from 'pg';
import { CLEANUP, KEEP_WORDS, LIMITS, SYNC } from '@breader/shared';
import type { Storage } from '../lib/storage.ts';
import { log } from '../log.ts';

/*
 * Clean-up (backend design §6 and §7). The worker runs it every hour against Supabase:
 *
 *   tombstones  removed books, 30 days after removal, with their reading places; removed voices
 *               nobody keeps, likewise, and those whose library is gone
 *   files       files no book or voice needs (tombstones count), after 7 days; upload links never
 *               finished, after a day; rows of deleted files, after 30 days
 *   libraries   key libraries unused for a year, with their files
 *   logins      expired login sessions and email links
 *   offers      manga pages' panels one device sent that no other library's agreed with, after 30 days
 *
 * Each step takes a bounded bite per run, so a backlog clears over a few hours rather than in one
 * long transaction. Locks are taken in the same order a push takes them (the library, then its
 * books and files), so clean-up and pushes wait for each other instead of deadlocking.
 */

/** Voice v's model, settings or sample is file b. */
const VOICE_OF_B = '(v.file_id = b.id OR v.config_id = b.id OR v.sample_id = b.id)';
/** Some library heard enough of voice v to keep it (lib/voices.ts). */
const KEPT = `EXISTS (SELECT 1 FROM voice_uses u WHERE u.voice_id = v.id AND u.words >= ${KEEP_WORDS})`;
/**
 * Any book, removed or not, still points at file b, or a voice needs it: one its owner hasn't
 * removed, or one a reader keeps.
 */
const USED = `(EXISTS (SELECT 1 FROM library_items i WHERE i.file_id = b.id OR i.cover_id = b.id)
  OR EXISTS (SELECT 1 FROM voices v WHERE ${VOICE_OF_B} AND ((v.removed_at IS NULL AND v.library_id IS NOT NULL) OR ${KEPT})))`;
/** Any book or voice row at all names file b, so its row can't go yet. */
const NAMED = `(EXISTS (SELECT 1 FROM library_items i WHERE i.file_id = b.id OR i.cover_id = b.id)
  OR EXISTS (SELECT 1 FROM voices v WHERE ${VOICE_OF_B}))`;
/**
 * Another library needs file b: a book there points at it (a copy of a book that was on the Shared
 * Library), or it keeps a voice made from it.
 */
const COPIED = `(EXISTS (SELECT 1 FROM library_items i WHERE (i.file_id = b.id OR i.cover_id = b.id) AND i.library_id <> b.owner_library_id)
  OR EXISTS (SELECT 1 FROM voices v JOIN voice_uses u ON u.voice_id = v.id
    WHERE ${VOICE_OF_B} AND u.library_id <> b.owner_library_id AND u.words >= ${KEEP_WORDS}))`;
/** Another live row stores its file under b's key (a restore can leave two rows for one object). */
const SHARED = `EXISTS (SELECT 1 FROM blobs o WHERE o.r2_key = b.r2_key AND o.id <> b.id AND o.status <> 'deleted')`;

async function tx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Removed books past Undo's reach. A browser that last pulled before a purged tombstone never saw
 * the removal, so the library remembers the highest purged rev, and such a browser is sent the
 * whole library instead (routes/sync.ts).
 */
export async function purgeTombstones(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ library_id: string }>(
    `SELECT DISTINCT library_id FROM library_items WHERE removed_at < now() - make_interval(days => $1) LIMIT 200`,
    [SYNC.tombstoneDays],
  );
  let books = 0;
  for (const { library_id } of rows) {
    books += await tx(pool, async (c) => {
      await c.query('SELECT 1 FROM libraries WHERE id = $1 FOR UPDATE', [library_id]);
      const gone = await c.query<{ book_id: string; rev: number }>(
        `DELETE FROM library_items WHERE library_id = $1 AND removed_at < now() - make_interval(days => $2) RETURNING book_id, rev`,
        [library_id, SYNC.tombstoneDays],
      );
      if (!gone.rows.length) return 0;
      const ids = gone.rows.map((g) => g.book_id);
      await c.query('DELETE FROM reading_states WHERE library_id = $1 AND book_id = ANY($2)', [library_id, ids]);
      // A discarded series' ids were kept behind its removal for Undo: gone with it now.
      await c.query('DELETE FROM tracker_series WHERE library_id = $1 AND book_id = ANY($2)', [library_id, ids]);
      const rev = gone.rows.reduce((m, g) => Math.max(m, g.rev), 0);
      await c.query('UPDATE libraries SET purged_rev = greatest(purged_rev, $2) WHERE id = $1', [library_id, rev]);
      return gone.rows.length;
    });
  }
  // Voices nobody keeps, removed a while ago or left behind by a library that's gone. Their files
  // then fall to cleanFiles.
  await pool.query(
    `DELETE FROM voices v WHERE id IN (
       SELECT id FROM voices v
       WHERE (v.removed_at < now() - make_interval(days => $1) OR v.library_id IS NULL) AND NOT ${KEPT}
       LIMIT 500
     )`,
    [SYNC.tombstoneDays],
  );
  return books;
}

/** Files nothing needs any more: deleted from R2, their quota given back. */
export async function cleanFiles(pool: pg.Pool, storage: Storage) {
  // Start the clock on files nothing needs, and stop it for ones needed again.
  await pool.query(`UPDATE blobs b SET unused_since = now() WHERE status = 'ready' AND unused_since IS NULL AND NOT ${USED}`);
  await pool.query(`UPDATE blobs b SET unused_since = NULL WHERE status = 'ready' AND unused_since IS NOT NULL AND ${USED}`);

  const stale = `((b.status = 'ready' AND b.unused_since < now() - make_interval(days => $1))
    OR (b.status = 'pending' AND b.unused_since < now() - make_interval(days => $2)))`;
  const days = [CLEANUP.unusedFileDays, CLEANUP.pendingUploadDays];
  const { rows } = await pool.query<{ id: string; owner_library_id: string | null }>(
    `SELECT id, owner_library_id FROM blobs b WHERE ${stale} LIMIT 500`,
    days,
  );
  let files = 0;
  let bytes = 0;
  for (const { id, owner_library_id } of rows) {
    await tx(pool, async (c) => {
      if (owner_library_id) await c.query('SELECT 1 FROM libraries WHERE id = $1 FOR UPDATE', [owner_library_id]);
      // Waits for a push that has just checked this file (sync/apply.ts holds a share lock on it)…
      const { rows: [b] } = await c.query<{ status: string; size: number; r2_key: string }>(
        `SELECT status, size, r2_key FROM blobs b WHERE id = $3 AND ${stale} FOR UPDATE`,
        [...days, id],
      );
      if (!b) return;
      // …then looks again, now seeing any book that push pointed at it.
      const { rows: [used] } = await c.query<{ used: boolean }>(`SELECT ${USED} AS used FROM blobs b WHERE id = $1`, [id]);
      if (used.used) {
        await c.query('UPDATE blobs SET unused_since = NULL WHERE id = $1', [id]);
        return;
      }
      // If the row can't be updated, the next run finds the file gone from R2 and tries again.
      const { rows: [shared] } = await c.query<{ shared: boolean }>(`SELECT ${SHARED} AS shared FROM blobs b WHERE id = $1`, [id]);
      if (!shared.shared) await storage.remove(b.r2_key);
      await c.query(`UPDATE blobs SET status = 'deleted', unused_since = now() WHERE id = $1`, [id]);
      if (b.status === 'ready' && owner_library_id) {
        await c.query('UPDATE libraries SET used_bytes = greatest(0, used_bytes - $2) WHERE id = $1', [owner_library_id, b.size]);
        bytes += b.size;
      }
      files++;
    });
  }

  // The laptop's copy has long since removed its own copy of these files.
  const { rowCount } = await pool.query(
    `DELETE FROM blobs b WHERE id IN (
       SELECT id FROM blobs b WHERE status = 'deleted' AND unused_since < now() - make_interval(days => $1) AND NOT ${NAMED} LIMIT 1000
     )`,
    [CLEANUP.deletedRowDays],
  );
  return { files, bytes, rows: rowCount ?? 0 };
}

/**
 * Key libraries unused for a year (their key's lifetime, §4): not in Public, and opened by no one,
 * readers of its shared books included (routes/shelf.ts). The library is retired first, which signs
 * every browser out of it at once; then its rows go; then its files leave R2, so no library ever
 * lists a book whose file is gone. A run that stops halfway picks the retired library up again next
 * time, and a file left behind falls to cleanFiles. Files that copies of its shared books in other
 * libraries still read, or voices other readers keep, stay, owned by no library, until nothing needs
 * them.
 */
export async function expireLibraries(pool: pg.Pool, storage: Storage): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE libraries SET retired_at = now()
     WHERE id IN (
       SELECT id FROM libraries
       WHERE owner_account_id IS NULL AND retired_at IS NULL AND public_at IS NULL AND last_active_at < now() - make_interval(days => $1)
       LIMIT 50
     ) AND public_at IS NULL AND last_active_at < now() - make_interval(days => $1)
     RETURNING id`,
    [LIMITS.key.idleDays],
  );
  const retired = await pool.query<{ id: string }>(`SELECT id FROM libraries WHERE owner_account_id IS NULL AND retired_at IS NOT NULL LIMIT 50`);
  let done = 0;
  for (const { id } of retired.rows) {
    const files = await tx(pool, async (c) => {
      await c.query('SELECT 1 FROM libraries WHERE id = $1 FOR UPDATE', [id]);
      // Unused for long already: cleanFiles takes any this run doesn't get to.
      const { rows: unused } = await c.query<{ id: string; r2_key: string; shared: boolean }>(
        `UPDATE blobs b SET unused_since = now() - interval '1 year'
         WHERE owner_library_id = $1 AND status <> 'deleted' AND NOT ${COPIED}
         RETURNING id, r2_key, ${SHARED} AS shared`,
        [id],
      );
      // Books, reading places, settings and sync clients go with it (ON DELETE CASCADE).
      await c.query('DELETE FROM libraries WHERE id = $1', [id]);
      return unused;
    });
    for (const file of files) {
      if (!file.shared) await storage.remove(file.r2_key);
      await pool.query(`UPDATE blobs SET status = 'deleted', unused_since = now() WHERE id = $1`, [file.id]);
    }
    done++;
  }
  if (rows.length) log.info({ retired: rows.length }, 'retired key libraries unused for a year');
  return done;
}

/** Logins and email links a day past their expiry. Better Auth only removes one when it's next used. */
export async function purgeLogins(pool: pg.Pool): Promise<number> {
  const sessions = await pool.query(`DELETE FROM auth_sessions WHERE expires_at < now() - interval '1 day'`);
  const links = await pool.query(`DELETE FROM verifications WHERE expires_at < now() - interval '1 day'`);
  return (sessions.rowCount ?? 0) + (links.rowCount ?? 0);
}

/** Panels a device found for a page that no other library's agreed with in 30 days (panels/kept.ts). */
export async function purgeOffers(pool: pg.Pool): Promise<number> {
  const r = await pool.query(`DELETE FROM page_panel_offers WHERE (chapter, n, library_id) IN (
    SELECT chapter, n, library_id FROM page_panel_offers WHERE at < now() - interval '30 days' LIMIT 5000)`);
  return r.rowCount ?? 0;
}

/** How long the answers of writes sent once are kept, far longer than the app goes on sending one again. */
export const DONE_KEEP_DAYS = 3;

/** Writes done once (lib/once.ts) the app no longer sends again. */
export async function purgeDone(pool: pg.Pool): Promise<number> {
  const r = await pool.query('DELETE FROM done_once WHERE at < now() - make_interval(days => $1)', [DONE_KEEP_DAYS]);
  return r.rowCount ?? 0;
}

export async function cleanUp(pool: pg.Pool, storage: Storage) {
  const tombstones = await purgeTombstones(pool);
  const files = await cleanFiles(pool, storage);
  const libraries = await expireLibraries(pool, storage);
  const logins = await purgeLogins(pool);
  const offers = await purgeOffers(pool);
  const done = await purgeDone(pool);
  const detail = { tombstones, ...files, libraries, logins, offers, done };
  if (tombstones || files.files || files.rows || libraries || logins || offers || done) log.info(detail, 'cleaned up');
  return detail;
}
