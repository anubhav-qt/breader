import type pg from 'pg';
import type { makeFeed } from '../src/mirror/feed.ts';

/** How long the writes still open on the server may take to end. */
const WRITES_END = 30_000;

/**
 * Steps a feed until the copy holds all that was written to `source` before the call. The feed stops
 * at the oldest write still open anywhere on the server, another test database's too, so those end first.
 */
export async function drain(feed: ReturnType<typeof makeFeed>, source: pg.Pool) {
  const { rows } = await source.query<{ next: string }>('SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS next');
  const ended = 'SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint >= $1::bigint AS ended';
  const giveUp = Date.now() + WRITES_END;
  while (!(await source.query<{ ended: boolean }>(ended, [rows[0].next])).rows[0].ended) {
    if (Date.now() > giveUp) throw new Error('a write on the server never ended');
    await new Promise((ok) => setTimeout(ok, 20));
  }
  for (let i = 0; i < 50; i++) {
    if ((await feed.step()) === 0) return;
  }
  throw new Error('feed did not settle');
}
