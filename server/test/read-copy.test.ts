import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import { migrationsBeside } from '../src/db/migrations.ts';
import { makeReads, WROTE } from '../src/db/reads.ts';
import { loadEnv } from '../src/env.ts';
import { connectCopy, copyName, holdFeed, runCopy, type Copy } from '../src/mirror/copy.ts';
import { FED, makeFeed } from '../src/mirror/feed.ts';
import { drain } from './drain.ts';
import { book, browser, deps, primary, push, registered } from './helpers.ts';
import { testEnv } from './env.ts';

/*
 * A read copy on any Postgres, reached as a user that is no superuser (as on a hosted database):
 * its own database and role on the mirror's server.
 */
const ADMIN_URL = 'postgres://breader:breader@localhost:54333/postgres';
const COPY_URL = 'postgres://breader_copy:copy-pass@localhost:54333/breader_copy_test';
const NAME = 'test-region';

let copy: Copy;
const feeding = new AbortController();
let fed: Promise<void>;

async function asAdmin(...sqls: string[]) {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  for (const s of sqls) await admin.query(s);
  await admin.end();
}

/** Waits until `check` holds, asking every 100 ms, for up to 30 s. */
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('never happened');
}

beforeAll(async () => {
  await asAdmin(
    'DROP DATABASE IF EXISTS breader_copy_test WITH (FORCE)',
    'DROP ROLE IF EXISTS breader_copy',
    "CREATE ROLE breader_copy LOGIN PASSWORD 'copy-pass' NOSUPERUSER",
    'CREATE DATABASE breader_copy_test OWNER breader_copy',
  );
  const env = loadEnv({ ...testEnv, ROLE: 'fallback', COPY_URL, COPY_NAME: NAME, COPY_SSL: 'off' });
  copy = connectCopy(env)!;
  fed = runCopy(primary.pool, copy, migrationsBeside(new URL('../src/api.ts', import.meta.url).href), feeding.signal);
  // Migrated and loaded once its place in the feed is kept.
  await until(async () => (await primary.pool.query('SELECT 1 FROM feed_copies WHERE name = $1', [NAME])).rowCount === 1);
}, 60_000);

afterAll(async () => {
  feeding.abort();
  await fed;
  await copy.pool.end();
  await primary.pool.query('DELETE FROM feed_copies WHERE name = $1', [NAME]);
  await asAdmin('DROP DATABASE IF EXISTS breader_copy_test WITH (FORCE)', 'DROP ROLE IF EXISTS breader_copy');
}, 60_000);

describe('copy config', () => {
  it('names a copy by who, where and which database, without the password', () => {
    expect(copyName('postgres://reader.abc:s3cret@db.example.com:5432/postgres')).toBe('reader.abc@db.example.com/postgres');
    expect(copyName('postgres://u:p@h')).toBe('u@h/postgres');
    expect(copyName('postgres://us%40er:p@h/x')).toBe('us@er@h/x');
  });

  it('has a copy only when COPY_URL is set, on any kind of server', () => {
    expect(connectCopy(loadEnv({ ...testEnv }))).toBeNull();
    for (const ROLE of ['laptop', 'fallback']) {
      const c = connectCopy(loadEnv({ ...testEnv, ROLE, COPY_URL }))!;
      expect(c.name).toBe('breader_copy@localhost/breader_copy_test');
      expect(c.ssl).toBe(true);
      void c.pool.end();
    }
  });
});

describe('a read copy', () => {
  it('is migrated and fed by a user that is no superuser, rows exactly as the primary has them', async () => {
    const { b, libraryId } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: a }));
    const row = async (pool: pg.Pool) =>
      (await pool.query('SELECT to_jsonb(x) AS r FROM library_items x WHERE library_id = $1 AND book_id = $2', [libraryId, a.id])).rows[0]?.r;
    await until(async () => (await row(copy.pool)) !== undefined);
    expect(await row(copy.pool)).toEqual(await row(primary.pool));
  });

  it('keeps its own place in the feed, by its name, and says when it caught up', async () => {
    const { rows } = await primary.pool.query('SELECT ack_txid FROM feed_copies WHERE name = $1', [NAME]);
    expect(rows).toHaveLength(1);
    await until(async () => {
      const { rows: [s] } = await copy.pool.query('SELECT caught_up_at FROM mirror_state WHERE id = 1');
      return s?.caught_up_at instanceof Date;
    });
  });

  it('logs nothing of its own while replaying', async () => {
    const { rows: [n] } = await copy.pool.query('SELECT count(*)::int AS n FROM change_log');
    expect(n.n).toBe(0);
  });

  it('is fed by one server at a time', async () => {
    // This server feeds it, so another server sharing the copy doesn't get the lock.
    expect(await holdFeed(copy.pool)).toBeNull();
  });
});

describe('reading from a copy', () => {
  it('replicates sync_meta.timeline cleanly to the read copy', async () => {
    const readTimeline = async (pool: pg.Pool) => (await pool.query<{ timeline: string }>('SELECT timeline FROM sync_meta WHERE id = 1')).rows[0]?.timeline;
    const before = await readTimeline(primary.pool);
    expect(await readTimeline(copy.pool)).toBe(before);
    const updated = crypto.randomUUID();
    await primary.pool.query('UPDATE sync_meta SET timeline = $1 WHERE id = 1', [updated]);
    try {
      await until(async () => (await readTimeline(copy.pool)) === updated);
      expect(await readTimeline(copy.pool)).toBe(updated);
    } finally {
      if (before) await primary.pool.query('UPDATE sync_meta SET timeline = $1 WHERE id = 1', [before]);
    }
  });

  it('serves steady-state GET /v1/sync/pull from the read copy with zero primary queries', async () => {
    const { b, libraryId } = await registered();
    const a = book({ title: 'Copy Pull' });
    const pushed = await b.post('/v1/sync/push', push('cp', { type: 'book.put', book: a }));
    await until(async () => {
      const { rows } = await copy.pool.query<{ rev: number }>('SELECT rev FROM libraries WHERE id = $1', [libraryId]);
      return Number(rows[0]?.rev) === pushed.body.rev;
    });
    await until(async () => {
      const { rows: [s] } = await copy.pool.query<{ at: Date | null }>('SELECT caught_up_at AS at FROM mirror_state WHERE id = 1');
      return s?.at instanceof Date && Date.now() - s.at.getTime() < 30_000;
    });

    const copyApp = makeApp({ ...deps, reads: makeReads(primary, copy) });
    // Another device with the session cookie and no brdr_wrote cookie.
    const idle = browser(undefined, copyApp);
    const primaryQuery = vi.spyOn(primary.pool, 'query');
    const primaryConnect = vi.spyOn(primary.pool, 'connect');
    try {
      const same = await idle.get(`/v1/sync/pull?since=${pushed.body.rev}`, { cookie: b.cookie });
      expect(same.status).toBe(200);
      expect(same.body).toEqual({
        rev: pushed.body.rev,
        books: [],
        reads: [],
        settings: null,
        timeline: pushed.body.timeline,
        lapsed: [],
      });
      const initial = await idle.get('/v1/sync/pull?since=0', { cookie: b.cookie });
      expect(initial.status).toBe(200);
      expect(initial.body.books.map((x: { title: string }) => x.title)).toEqual(['Copy Pull']);
      expect(initial.body.timeline).toBe(pushed.body.timeline);
      expect(primaryQuery).not.toHaveBeenCalled();
      expect(primaryConnect).not.toHaveBeenCalled();
    } finally {
      primaryQuery.mockRestore();
      primaryConnect.mockRestore();
    }
  });

  it('sends a reader who wrote to the primary for their next reads', async () => {
    const { b } = await registered();
    expect(b.has(WROTE)).toBe(true);
  });

  it('lets the next server feed once the feeder stops', async () => {
    feeding.abort();
    await fed;
    // Postgres frees the lock a moment after its connection closes, so one ask can come too soon.
    await until(async () => {
      const next = await holdFeed(copy.pool);
      next?.release(true);
      return next !== null;
    });
  });

  it('handles brdr_wrote after push, multi-device copy lag without bogus full resync, and real backup restore', async () => {
    // Seed a library directly on writer so its cookie jar holds both brdr_session and brdr_wrote.
    const copyApp = makeApp({ ...deps, reads: makeReads(primary, copy) });
    const writer = browser(undefined, copyApp);
    const { key, libraryId } = await registered();
    const opened = await writer.post('/v1/session/key', { key });
    expect(opened.status).toBe(200);
    const a = book({ title: 'First' });
    const first = await writer.post('/v1/sync/push', push('md1', { type: 'book.put', book: a }));
    const { rows: [libRow] } = await primary.pool.query('SELECT to_jsonb(x) AS r FROM libraries x WHERE id = $1', [libraryId]);
    const { rows: [itemRow] } = await primary.pool.query('SELECT to_jsonb(x) AS r FROM library_items x WHERE library_id = $1', [libraryId]);
    const client = await copy.pool.connect();
    try {
      await client.query("SELECT set_config('breader.replay', 'on', false)");
      await client.query('INSERT INTO libraries SELECT * FROM jsonb_populate_record(NULL::libraries, $1::jsonb)', [libRow.r]);
      await client.query('INSERT INTO library_items SELECT * FROM jsonb_populate_record(NULL::library_items, $1::jsonb)', [itemRow.r]);
      await client.query('UPDATE mirror_state SET caught_up_at = now(), fed = $1 WHERE id = 1', [FED]);
    } finally {
      await client.query("SELECT set_config('breader.replay', 'off', false)").catch(() => {});
      client.release();
    }

    // Push rev=2 on primary through writer (gets brdr_wrote cookie); copy stays stuck at rev=1.
    const b2 = book({ title: 'Second' });
    const second = await writer.post('/v1/sync/push', push('md2', { type: 'book.put', book: b2 }));
    expect(second.body.rev).toBe(first.body.rev + 1);
    expect(writer.has(WROTE)).toBe(true);

    // 1. Writer pulls right after push -> brdr_wrote routes to primary and sees rev=2.
    const writerPull = await writer.get(`/v1/sync/pull?since=${first.body.rev}`);
    expect(writerPull.body.rev).toBe(second.body.rev);
    expect(writerPull.body.full).toBeUndefined();
    expect(writerPull.body.books.map((x: { title: string }) => x.title)).toEqual(['Second']);

    // 2. Second device (no brdr_wrote) already at rev=2 pulls while copy is at rev=1 -> fast-path primary fallback with no copy transaction and no full: true.
    const other = browser(undefined, copyApp);
    const copyTx = vi.spyOn(copy.db, 'transaction');
    let aheadOfCopy;
    try {
      aheadOfCopy = await other.get(`/v1/sync/pull?since=${second.body.rev}`, { cookie: writer.cookie });
      expect(copyTx).not.toHaveBeenCalled();
    } finally {
      copyTx.mockRestore();
    }
    expect(aheadOfCopy.status).toBe(200);
    expect(aheadOfCopy.body.rev).toBe(second.body.rev);
    expect(aheadOfCopy.body.full).toBeUndefined();
    expect(aheadOfCopy.body.books).toEqual([]);

    // 3. Genuine backup restore (since > primary.rev) still returns full: true with all books.
    const restored = await other.get(`/v1/sync/pull?since=${second.body.rev + 5}`, { cookie: writer.cookie });
    expect(restored.status).toBe(200);
    expect(restored.body.rev).toBe(second.body.rev);
    expect(restored.body.full).toBe(true);
    expect(restored.body.books.map((x: { title: string }) => x.title).sort()).toEqual(['First', 'Second']);

    // 4. Copy whose purged_rev would trigger full resync inside transaction falls back to primary instead of returning full: true.
    const c2 = await copy.pool.connect();
    try {
      await c2.query("SELECT set_config('breader.replay', 'on', false)");
      await c2.query('UPDATE libraries SET rev = $2, purged_rev = $2 WHERE id = $1', [libraryId, second.body.rev]);
    } finally {
      await c2.query("SELECT set_config('breader.replay', 'off', false)").catch(() => {});
      c2.release();
    }
    const purgedOnCopy = await other.get(`/v1/sync/pull?since=${first.body.rev}`, { cookie: writer.cookie });
    expect(purgedOnCopy.status).toBe(200);
    expect(purgedOnCopy.body.rev).toBe(second.body.rev);
    expect(purgedOnCopy.body.full).toBeUndefined();
    expect(purgedOnCopy.body.books.map((x: { title: string }) => x.title)).toEqual(['Second']);
  });

  it('lets a reader in whose library the copy hasn’t got yet', async () => {
    // The feed has stopped: the copy is still current (it caught up moments ago), but this
    // library reaches only the primary.
    const { b, libraryId } = await registered();
    const behind = makeApp({ ...deps, reads: makeReads(primary, copy) });
    const reader = browser(undefined, behind);
    const { rows } = await copy.pool.query('SELECT 1 FROM libraries WHERE id = $1', [libraryId]);
    expect(rows).toHaveLength(0);
    const res = await reader.get('/v1/me', { cookie: b.cookie });
    expect(res.status).toBe(200);
    // Pulling a library that has not reached the copy yet falls back to primary cleanly.
    const pullMissing = await reader.get('/v1/sync/pull?since=1', { cookie: b.cookie });
    expect(pullMissing.status).toBe(200);
    expect(pullMissing.body.rev).toBe(0);
    expect(pullMissing.body.full).toBe(true);
  });

  it('stays on primary and never serves a copy timeline while mirror_state.fed is old', async () => {
    const { b } = await registered();
    const { rows: [pMeta] } = await primary.pool.query<{ timeline: string }>('SELECT timeline FROM sync_meta WHERE id = 1');
    const { rows: [before] } = await copy.pool.query<{ fed: string | null }>('SELECT fed FROM mirror_state WHERE id = 1');
    const bogusTimeline = crypto.randomUUID();
    const oldFed = FED.split(',').filter((t) => t !== 'sync_meta').join(',');
    const client = await copy.pool.connect();
    try {
      await client.query("SELECT set_config('breader.replay', 'on', false)");
      await client.query('UPDATE sync_meta SET timeline = $1 WHERE id = 1', [bogusTimeline]);
      await client.query('UPDATE mirror_state SET caught_up_at = now(), fed = $1 WHERE id = 1', [oldFed]);
      const staleApp = makeApp({ ...deps, reads: makeReads(primary, copy) });
      const reader = browser(undefined, staleApp);
      const pulled = await reader.get('/v1/sync/pull?since=0', { cookie: b.cookie });
      expect(pulled.status).toBe(200);
      expect(pulled.body.timeline).toBe(pMeta.timeline);
      expect(pulled.body.timeline).not.toBe(bogusTimeline);
    } finally {
      await client.query('UPDATE sync_meta SET timeline = $1 WHERE id = 1', [pMeta.timeline]).catch(() => {});
      await client.query('UPDATE mirror_state SET fed = $1 WHERE id = 1', [before.fed]).catch(() => {});
      await client.query("SELECT set_config('breader.replay', 'off', false)").catch(() => {});
      client.release();
    }
  });
});

describe('a copy loading afresh', () => {
  it('keeps no reader waiting: those sent to it are answered, then the rest read from the primary', async () => {
    const { b, libraryId } = await registered();
    const pushed = await b.post('/v1/sync/push', push('fresh', { type: 'book.put', book: book({ title: 'During' }) }));
    const feed = makeFeed(primary.pool, copy.pool, { name: NAME });
    await drain(feed, primary.pool);
    const onCopy = async () => (await copy.pool.query('SELECT 1 FROM libraries WHERE id = $1', [libraryId])).rowCount;
    expect(await onCopy()).toBe(1);

    const reader = browser(undefined, makeApp({ ...deps, reads: makeReads(primary, copy) }));
    const askedCopy = vi.spyOn(copy.db, 'transaction');
    const pull = async () => {
      const began = Date.now();
      const r = await reader.get('/v1/sync/pull?since=0', { cookie: b.cookie });
      expect(r.status).toBe(200);
      expect(r.body.rev).toBe(pushed.body.rev);
      expect(r.body.books.map((x: { title: string }) => x.title)).toEqual(['During']);
      return Date.now() - began;
    };
    await pull();
    expect(askedCopy).toHaveBeenCalledTimes(1);

    // Its last table can't be read yet, so the reload stops there, with every table emptied and locked.
    const last = FED.split(',').at(-1);
    const holder = await primary.pool.connect();
    let loading: Promise<void> | null = null;
    try {
      await holder.query('BEGIN');
      await holder.query(`LOCK TABLE ${last} IN ACCESS EXCLUSIVE MODE`);
      let loaded = false;
      loading = feed.reload().then(() => { loaded = true; });
      let slowest = 0;
      for (const until = Date.now() + 5000; Date.now() < until;) {
        slowest = Math.max(slowest, await Promise.race([pull(), new Promise<number>((ok) => setTimeout(() => ok(Infinity), 2000))]));
        expect(slowest).toBeLessThan(2000);
        await new Promise((ok) => setTimeout(ok, 50));
      }
      expect(loaded).toBe(false);
      askedCopy.mockClear();
      await pull();
      expect(askedCopy).not.toHaveBeenCalled();
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
      await loading;
    }

    // Loaded, it's read from again.
    await new Promise((ok) => setTimeout(ok, 2100));
    await pull();
    expect(askedCopy).toHaveBeenCalledTimes(1);
    askedCopy.mockRestore();
  }, 30_000);
});

describe('a copy that can’t be migrated at first', () => {
  const LATE_URL = 'postgres://breader_copy:copy-pass@localhost:54333/breader_copy_late';
  const LATE = 'test-late';
  const folder = migrationsBeside(new URL('../src/api.ts', import.meta.url).href);
  const lateCopy = () => connectCopy(loadEnv({ ...testEnv, ROLE: 'fallback', COPY_URL: LATE_URL, COPY_NAME: LATE, COPY_SSL: 'off' }))!;

  it('is tried again until it can be, then fed', async () => {
    await asAdmin('DROP DATABASE IF EXISTS breader_copy_late WITH (FORCE)');
    const late = lateCopy();
    const stop = new AbortController();
    // Its database isn't there yet, so the first tries fail.
    const run = runCopy(primary.pool, late, folder, stop.signal, 200);
    await new Promise((ok) => setTimeout(ok, 600));
    await asAdmin('CREATE DATABASE breader_copy_late OWNER breader_copy');
    try {
      await until(async () => (await primary.pool.query('SELECT 1 FROM feed_copies WHERE name = $1', [LATE])).rowCount === 1);
    } finally {
      stop.abort();
      await run;
      await late.pool.end();
      await primary.pool.query('DELETE FROM feed_copies WHERE name = $1', [LATE]);
      await asAdmin('DROP DATABASE IF EXISTS breader_copy_late WITH (FORCE)');
    }
  }, 60_000);

  it('stops trying at once when told to stop', async () => {
    const late = lateCopy();
    const stop = new AbortController();
    const run = runCopy(primary.pool, late, folder, stop.signal, 60_000);
    await new Promise((ok) => setTimeout(ok, 300));
    stop.abort();
    await run;
    await late.pool.end();
  });
});
