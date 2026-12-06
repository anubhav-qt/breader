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

/** Nothing more is sent until the reader connects again. */
export async function breakLink(pool: pg.Pool, link: Pick<Link, 'libraryId' | 'tracker'>): Promise<void> {
  await pool.query('UPDATE tracker_links SET broken_at = now() WHERE library_id = $1 AND tracker = $2', [link.libraryId, link.tracker]);
}

/**
 * The link's access token, renewed first when it's about to run out. Throws TokenGone when the site
 * won't take it any more, or it can't be opened (KEY_PEPPER changed).
 */
export async function accessFor(pool: pg.Pool, pepper: string, link: Link, site: Site, now: number): Promise<string> {
  const access = unseal(link.accessSealed, pepper);
  if (access === null) throw new TokenGone(link.tracker);
  const due = link.expiresAt !== null && link.expiresAt.getTime() - EARLY_MS <= now;
  if (!due) return access;
  return renewLink(pool, pepper, link, site);
}

/** New tokens for the link now, however long its own has left. Throws TokenGone as accessFor does. */
export async function renewLink(pool: pg.Pool, pepper: string, link: Link, site: Site): Promise<string> {
  const refresh = unseal(link.refreshSealed, pepper);
  if (refresh === null) throw new TokenGone(link.tracker);
  const tokens = await site.renew(refresh);
  if (tokens === null) throw new TokenGone(link.tracker);
  const accessSealed = seal(tokens.access, pepper);
  let refreshSealed = link.refreshSealed;
  if (tokens.refresh !== null) refreshSealed = seal(tokens.refresh, pepper);
  await pool.query(
    'UPDATE tracker_links SET access_sealed = $3, refresh_sealed = $4, expires_at = $5 WHERE library_id = $1 AND tracker = $2',
    [link.libraryId, link.tracker, accessSealed, refreshSealed, tokens.expiresAt],
  );
  link.accessSealed = accessSealed;
  link.refreshSealed = refreshSealed;
  link.expiresAt = tokens.expiresAt;
  return tokens.access;
}
