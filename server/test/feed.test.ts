import { describe, expect, it } from 'vitest';
import { FED_TABLES } from '../src/db/schema.ts';
import { pruneReadFeed, pruneStaleFeed } from '../src/jobs/chores.ts';
import { makeFeed, piecesOf, waitAfter } from '../src/mirror/feed.ts';
import { drain as drainFeed } from './drain.ts';
import { book, browser, mirror, primary, push, registered } from './helpers.ts';

const feed = makeFeed(primary.pool, mirror.pool);

const drain = () => drainFeed(feed, primary.pool);

/** Every fed table, row for row, as JSON. */
async function snapshot(pool: typeof primary.pool) {
  const out: Record<string, unknown[]> = {};
  for (const [t, pk] of Object.entries(FED_TABLES)) {
    // Byte order: the two servers' default collations sort mixed-case ids (accounts) differently.
    const order = pk.map((c) => `${c}::text COLLATE "C"`).join(', ');
    out[t] = (await pool.query(`SELECT to_jsonb(x) AS r FROM ${t} x ORDER BY ${order}`)).rows.map((r) => r.r);
  }
  return out;
}

describe('change feed', () => {
  it('copies Supabase into the laptop copy exactly, versions included', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: a }, { type: 'read.put', bookId: a.id, read: { progress: 0.4, line: 'x', lastOpened: Date.now() } }));
    await b.post('/v1/sync/push', push('c', { type: 'edit.put', bookId: a.id, edit: { color: 'moss' } }, { type: 'settings.put', prefs: { theme: 'warm' } }));
    await drain();
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('copies an account’s keyboard shortcuts', async () => {
    const b = browser();
    const address = `feed-${Math.random().toString(36).slice(2, 10)}@example.com`;
    expect((await b.post('/v1/auth/sign-up/email', { email: address, password: 'correct horse battery', name: 'feed' })).status).toBe(200);
    expect((await b.post('/v1/account/keys', { keys: { mute: ['n'] } })).status).toBe(200);
    await drain();
    const copied = await mirror.pool.query(`SELECT k.keys FROM account_keys k JOIN users u ON u.id = k.user_id WHERE u.email = $1`, [address]);
    expect(copied.rows).toEqual([{ keys: { mute: ['n'] } }]);
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('stays exact while pushes race the feed', async () => {
    const readers = await Promise.all([registered(), registered(), registered()]);
    const writes = readers.flatMap(({ b }, i) =>
      Array.from({ length: 6 }, (_, j) => {
        const a = book();
        return b.post('/v1/sync/push', push(`race-${i}-${j}`, { type: 'book.put', book: a }, { type: 'read.put', bookId: a.id, read: { progress: j / 10, line: '', lastOpened: Date.now() } }));
      }),
    );
    const stepping = (async () => { for (let k = 0; k < 20; k++) await feed.step(); })();
    await Promise.all([...writes, stepping]);
    await drain();
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('replays deletes, and a late older write can’t bring the row back', async () => {
    const { b, libraryId } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: a }));
    await drain();
    const [old] = (await primary.pool.query(`SELECT to_jsonb(x) AS r FROM library_items x WHERE library_id = $1`, [libraryId])).rows;
    await primary.pool.query('DELETE FROM library_items WHERE library_id = $1', [libraryId]);
    await drain();
    expect((await mirror.pool.query('SELECT 1 FROM library_items WHERE library_id = $1', [libraryId])).rowCount).toBe(0);

    // The old insert record shows up again (as if read out of order): the tombstone wins.
    const c = await mirror.pool.connect();
    await c.query(`INSERT INTO library_items SELECT * FROM jsonb_populate_record(NULL::library_items, $1::jsonb)
      WHERE NOT EXISTS (SELECT 1 FROM mirror_tombstones WHERE tbl = 'library_items' AND pk = $2 AND version >= $3)`,
      [old.r, { library_id: libraryId, book_id: a.id }, old.r.version]);
    c.release();
    expect((await mirror.pool.query('SELECT 1 FROM library_items WHERE library_id = $1', [libraryId])).rowCount).toBe(0);
  });

  it('reloads everything after being away longer than the feed is kept', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    await drain();
    // Records the laptop never read are pruned while it's away…
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    await primary.pool.query(`UPDATE change_log SET at = now() - interval '15 days' WHERE (txid, id) > (SELECT ack_txid, ack_id FROM feed_copies WHERE name = 'laptop')`);
    await pruneStaleFeed(primary.pool);
    expect((await primary.pool.query('SELECT lost_txid FROM feed_copies WHERE name = \'laptop\'')).rows[0].lost_txid).toBeGreaterThan(0);
    // …so on return it copies the tables afresh instead of trusting the gap.
    await drain();
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('reloads after nearly an hour away, when the other machine may have pruned what it hadn’t read', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    await drain();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    await primary.pool.query('DELETE FROM change_log');
    await mirror.pool.query(`UPDATE mirror_state SET updated_at = now() - interval '2 hours'`);
    await drain();
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('reloads rows far bigger than one piece, exactly, and hands every blob to its hook', async () => {
    const big = 'x'.repeat(700 * 1024);
    for (let i = 0; i < 3; i++) {
      const sha = `big-notes-${Math.random().toString(36).slice(2, 10)}`;
      await primary.pool.query(`INSERT INTO ai_notes (sha256, data, made, by) VALUES ($1, $2::jsonb, now(), 'test')`, [sha, JSON.stringify({ text: big, n: i })]);
    }
    const blobs: unknown[] = [];
    const watched = makeFeed(primary.pool, mirror.pool, { blob: (row) => blobs.push(row.id) });
    await watched.reload();
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
    const { rows } = await primary.pool.query<{ id: string }>('SELECT id FROM blobs ORDER BY id');
    expect([...blobs].sort()).toEqual(rows.map((r) => r.id));
  });

  it('loads afresh again after a reload that failed', async () => {
    const { b } = await registered();
    const sha256 = Math.random().toString(16).slice(2).padEnd(64, '0');
    expect((await b.post('/v1/uploads', { sha256, size: 10, mime: 'application/epub+zip', kind: 'book' })).status).toBeLessThan(300);
    await drain();
    const failing = makeFeed(primary.pool, mirror.pool, { blob: () => { throw new Error('stopped half way'); } });
    await expect(failing.reload()).rejects.toThrow('stopped half way');
    const loadedAt = async () => (await mirror.pool.query('SELECT loaded_at FROM mirror_state WHERE id = 1')).rows[0].loaded_at.getTime();
    const before = await loadedAt();
    await drain();
    expect(await loadedAt()).toBeGreaterThan(before);
    expect(await snapshot(mirror.pool)).toEqual(await snapshot(primary.pool));
  });

  it('prunes records the laptop has read once they are an hour old', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    await drain();
    await primary.pool.query(`UPDATE change_log SET at = now() - interval '2 hours'`);
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() })); // not yet read
    await pruneReadFeed(primary.pool);
    const { rows } = await primary.pool.query(`SELECT count(*)::int AS n FROM change_log WHERE (txid, id) <= (SELECT ack_txid, ack_id FROM feed_copies WHERE name = 'laptop')`);
    expect(rows[0].n).toBe(0);
    expect((await primary.pool.query('SELECT count(*)::int AS n FROM change_log')).rows[0].n).toBeGreaterThan(0);
  });
});

describe('feed waits', () => {
  it('looks again at once after a full batch, as more are waiting', () => {
    expect(waitAfter(500, 2000)).toBe(0);
    expect(waitAfter(500, 30_000)).toBe(0);
  });

  it('looks again in 2 s after a few records', () => {
    expect(waitAfter(1, 0)).toBe(2000);
    expect(waitAfter(499, 30_000)).toBe(2000);
  });

  it('waits twice as long each quiet step, up to 30 s', () => {
    const waits: number[] = [];
    let wait = 2000;
    for (let i = 0; i < 6; i++) {
      wait = waitAfter(0, wait);
      waits.push(wait);
    }
    expect(waits).toEqual([4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });

  it('never stops waiting once quiet, even straight after a full batch', () => {
    const afterBatch = waitAfter(500, 2000);
    expect(waitAfter(0, afterBatch)).toBe(4000);
  });
});

describe('reload pieces', () => {
  it('keeps rows in order and each piece within the limit', () => {
    expect(piecesOf(['aa', 'bb', 'cc', 'dd'], 4)).toEqual([['aa', 'bb'], ['cc', 'dd']]);
    expect(piecesOf(['aa', 'bbb'], 4)).toEqual([['aa'], ['bbb']]);
  });

  it('sends a row longer than the limit alone', () => {
    expect(piecesOf(['a', 'long row', 'b'], 4)).toEqual([['a'], ['long row'], ['b']]);
  });

  it('counts bytes, not letters', () => {
    expect(piecesOf(['éé', 'é'], 4)).toEqual([['éé'], ['é']]);
  });

  it('has no pieces for no rows', () => {
    expect(piecesOf([], 4)).toEqual([]);
  });
});
