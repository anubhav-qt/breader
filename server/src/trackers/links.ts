import type pg from 'pg';
import type { SyncTracker } from '@breader/shared';
import { seal, unseal } from '../lib/seal.ts';
import type { Site, Tokens } from './sites.ts';
import { TokenGone } from './sites.ts';

/*
 * A library's connected sites, their tokens sealed with KEY_PEPPER (lib/seal.ts) so a copy of the
 * database alone can't use them. A token is renewed a few minutes before it runs out when it's used,
 * and a MyAnimeList login in its last days whatever its use (run.ts), so its refresh token never runs out.
 */

/** A connected site as kept. */
export interface Link {
  libraryId: string;
  tracker: SyncTracker;
  accessSealed: string;
  refreshSealed: string | null;
  expiresAt: Date | null;
  askedAt: Date | null;
}

/** Renewed this long before it runs out. */
const EARLY_MS = 5 * 60_000;

/** Whether a token that runs out then is due to be renewed by now; one with no end never is. */
function runsOut(expiresAt: Date | null, now: number): boolean {
  if (expiresAt === null) return false;
  return expiresAt.getTime() - EARLY_MS <= now;
}

/** Keeps a login's tokens for a library: a new connection, or the same site connected again. */
export async function keepLink(pool: pg.Pool, pepper: string, libraryId: string, tracker: SyncTracker, user: string, tokens: Tokens): Promise<void> {
  let refresh: string | null = null;
  if (tokens.refresh !== null) refresh = seal(tokens.refresh, pepper);
  // What was sent was sent to another list (another account, or one disconnected since): all goes again.
  await pool.query(
    `UPDATE tracker_series SET sent = sent - $2::text
      WHERE library_id = $1 AND NOT EXISTS (
        SELECT 1 FROM tracker_links WHERE library_id = $1 AND tracker = $2 AND user_name = $3)`,
    [libraryId, tracker, user],
  );
  await pool.query(
    `INSERT INTO tracker_links (library_id, tracker, user_name, access_sealed, refresh_sealed, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (library_id, tracker) DO UPDATE SET
       user_name = EXCLUDED.user_name, access_sealed = EXCLUDED.access_sealed,
       refresh_sealed = EXCLUDED.refresh_sealed, expires_at = EXCLUDED.expires_at,
       broken_at = NULL, created_at = now()`,
    [libraryId, tracker, user, seal(tokens.access, pepper), refresh, tokens.expiresAt],
  );
}

/** A library's working login to a site; null when there's none, or it's broken. */
export async function workingLink(pool: pg.Pool, libraryId: string, tracker: SyncTracker): Promise<Link | null> {
  type Row = { access_sealed: string; refresh_sealed: string | null; expires_at: Date | null; asked_at: Date | null };
  const { rows } = await pool.query<Row>(
    `SELECT access_sealed, refresh_sealed, expires_at, asked_at FROM tracker_links
      WHERE library_id = $1 AND tracker = $2 AND broken_at IS NULL`,
    [libraryId, tracker],
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    libraryId,
    tracker,
    accessSealed: row.access_sealed,
    refreshSealed: row.refresh_sealed,
    expiresAt: row.expires_at,
    askedAt: row.asked_at,
  };
}

/** Forgets a library's login to a site; its refresh token, for the site to end it too, else null. */
export async function dropLink(pool: pg.Pool, pepper: string, libraryId: string, tracker: SyncTracker): Promise<string | null> {
  const { rows } = await pool.query<{ refresh_sealed: string | null }>(
    'DELETE FROM tracker_links WHERE library_id = $1 AND tracker = $2 RETURNING refresh_sealed',
    [libraryId, tracker],
  );
  if (rows.length === 0) return null;
  return unseal(rows[0].refresh_sealed, pepper);
}

/** Nothing more is sent until the reader connects again. A login connected anew since this link was read isn't the one refused: it stays. */
export async function breakLink(pool: pg.Pool, link: Pick<Link, 'libraryId' | 'tracker' | 'accessSealed'>): Promise<void> {
  await pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1 AND tracker = $2 AND access_sealed = $3', [
    link.libraryId,
    link.tracker,
    link.accessSealed,
  ]);
}

/**
 * The link's access token, renewed first when it's about to run out. Throws TokenGone when the site
 * won't take it any more, or it can't be opened (KEY_PEPPER changed).
 */
export async function accessFor(pool: pg.Pool, pepper: string, link: Link, site: Site, now: number): Promise<string> {
  const access = unseal(link.accessSealed, pepper);
  if (access === null) throw new TokenGone(link.tracker);
  if (!runsOut(link.expiresAt, now)) return access;
  return renewLink(pool, pepper, link, site);
}

/**
 * New tokens for the link now, however long its own has left. Throws TokenGone as accessFor does, and
 * when the link was broken or disconnected meanwhile.
 *
 * MangaBaka's refresh token works once, so a renewal holds the link's row (FOR UPDATE) until its new
 * tokens are kept: a second renewal at once (Import list's read and the sync) waits, then finds the
 * row renewed and takes its tokens rather than spend the used refresh token.
 */
export async function renewLink(pool: pg.Pool, pepper: string, link: Link, site: Site): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const access = await renewHeld(client, pepper, link, site);
    await client.query('COMMIT');
    return access;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** renewLink's work, inside its transaction. */
async function renewHeld(client: pg.PoolClient, pepper: string, link: Link, site: Site): Promise<string> {
  type Row = { access_sealed: string; refresh_sealed: string | null; expires_at: Date | null };
  const { rows } = await client.query<Row>(
    `SELECT access_sealed, refresh_sealed, expires_at FROM tracker_links
      WHERE library_id = $1 AND tracker = $2 AND broken_at IS NULL FOR UPDATE`,
    [link.libraryId, link.tracker],
  );
  if (rows.length === 0) throw new TokenGone(link.tracker);
  const row = rows[0];
  const renewedSince = row.refresh_sealed !== link.refreshSealed;
  if (renewedSince && !runsOut(row.expires_at, Date.now())) {
    // Renewed by another since this link was read: its tokens are the new ones.
    const renewed = unseal(row.access_sealed, pepper);
    if (renewed === null) throw new TokenGone(link.tracker);
    link.accessSealed = row.access_sealed;
    link.refreshSealed = row.refresh_sealed;
    link.expiresAt = row.expires_at;
    return renewed;
  }
  const refresh = unseal(row.refresh_sealed, pepper);
  if (refresh === null) throw new TokenGone(link.tracker);
  const tokens = await site.renew(refresh);
  if (tokens === null) throw new TokenGone(link.tracker);
  const accessSealed = seal(tokens.access, pepper);
  let refreshSealed = row.refresh_sealed;
  if (tokens.refresh !== null) refreshSealed = seal(tokens.refresh, pepper);
  await client.query(
    'UPDATE tracker_links SET access_sealed = $3, refresh_sealed = $4, expires_at = $5 WHERE library_id = $1 AND tracker = $2',
    [link.libraryId, link.tracker, accessSealed, refreshSealed, tokens.expiresAt],
  );
  link.accessSealed = accessSealed;
  link.refreshSealed = refreshSealed;
  link.expiresAt = tokens.expiresAt;
  return tokens.access;
}
