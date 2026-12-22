import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Decrypter } from 'age-encryption';
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEPT } from '../src/db/kept.ts';
import * as schema from '../src/db/schema.ts';
import { backupIfDue } from '../src/jobs/backup.ts';
import { finished, primaryDump, primaryToolUrl } from '../src/jobs/pgTools.ts';
import { printsOf, restorePrimary } from '../src/jobs/restorePrimary.ts';
import { deps, env, mirror, primary, registered } from './helpers.ts';
import { inMirror } from './pg-tools.ts';

const q = (sql: string, params: unknown[] = []) => primary.pool.query(sql, params);

describe('every table', () => {
  it('is fed to the copy, dumped from Supabase itself, or made again', async () => {
    const inCode = Object.values(schema).filter((t) => is(t, PgTable)).map((t) => getTableName(t as PgTable));
    const { rows } = await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
    const inDatabase = rows.map((r) => r.tablename);
    expect(Object.keys(KEPT).sort()).toEqual(inCode.sort());
    expect(Object.keys(KEPT).sort()).toEqual(inDatabase.sort());
  });

  it('is fed when the list says so, and only then', () => {
    const fed = Object.keys(KEPT).filter((t) => KEPT[t] === 'fed');
    expect(fed.sort()).toEqual(Object.keys(schema.FED_TABLES).sort());
  });
});

describe('Supabase’s address for pg_dump', () => {
  const pooler = 'postgresql://postgres.ref:p%40ss@pooler.example:6543/postgres';

  it('is the session one, encrypted where the server’s connections are', () => {
    const session = pooler.replace('6543', '5432');
    expect(primaryToolUrl({ PRIMARY_URL: pooler, PRIMARY_SESSION_URL: session, PRIMARY_SSL: 'require' })).toBe(`${session}?sslmode=require`);
    expect(primaryToolUrl({ PRIMARY_URL: session, PRIMARY_SSL: 'off' })).toBe(session);
  });
});

describe('the nightly backups', () => {
  const night = new Date(2026, 0, 14, 3, 30);
  const COPY = 'breader-2026-01-14.dump.age';
  const PRIMARY = 'breader-primary-2026-01-14.dump.age';
  let dir: string;
  let recipient: string;
  let identity: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'breader-backups-'));
    const key = await readFile(new URL('../../infra/dev-backup.agekey', import.meta.url), 'utf8');
    recipient = /public key: (age1\S+)/.exec(key)![1];
    identity = /^AGE-SECRET-KEY-\S+/m.exec(key)![0];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const run = (now = night, force = false, tools = inMirror) =>
    backupIfDue({ ...env, BACKUP_DIR: dir, BACKUP_RECIPIENT: recipient }, deps.storage, now, force, tools);

  /** A backup as it is in R2, opened with the key. */
  async function opened(name: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of await deps.storage.get(`daily/${name}`, env.S3_BACKUP_BUCKET)) chunks.push(Buffer.from(chunk));
    const sealed = Buffer.concat(chunks);
    expect(sealed.subarray(0, 21).toString()).toBe('age-encryption.org/v1');
    const age = new Decrypter();
    age.addIdentity(identity);
    return Buffer.from(await age.decrypt(sealed));
  }

  it('make the copy’s and Supabase’s own, after 03:00, once a night', async () => {
    expect(await run(new Date(2026, 0, 14, 2, 59))).toEqual([]);
    expect((await run()).map((b) => b.name)).toEqual([COPY, PRIMARY]);
    expect(await run()).toEqual([]);
    expect((await run(night, true)).map((b) => b.name)).toEqual([COPY, PRIMARY]);
  }, 60_000);

  it('keep the last 14 nights of each', async () => {
    const days = Array.from({ length: 16 }, (_, i) => `2025-12-${String(i + 10)}`);
    for (const day of days) {
      await writeFile(join(dir, `breader-${day}.dump.age`), 'old');
      await writeFile(join(dir, `breader-primary-${day}.dump.age`), 'old');
    }
    await run();
    const left = (await readdir(dir)).sort();
    const nights = [...days.slice(-13), '2026-01-14'];
    expect(left).toEqual([...nights.map((d) => `breader-${d}.dump.age`), ...nights.map((d) => `breader-primary-${d}.dump.age`)].sort());
  }, 60_000);

  it('don’t stop each other: the one that failed is made at the next call', async () => {
    const down = { ...inMirror, url: (u: string) => inMirror.url(u).replace('localhost:5432', 'localhost:1') };
    await expect(run(night, false, down)).rejects.toThrow(/pg_dump exited 1/);
    expect(await readdir(dir)).toEqual([PRIMARY]);
    expect((await run()).map((b) => b.name)).toEqual([COPY]);
  }, 60_000);

  it('say so when pg_dump can’t even start', async () => {
    const none = { ...inMirror, spawn: () => spawn('no-such-pg_dump') };
    await expect(run(night, false, none)).rejects.toThrow(/ENOENT/);
    expect(await readdir(dir)).toEqual([]);
  });

  it('fail when a table they should hold isn’t there', async () => {
    const url = new URL(env.MIRROR_URL!);
    const name = `${url.pathname.slice(1)}_short`;
    url.pathname = `/${name}`;
    await mirror.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await mirror.pool.query(`CREATE DATABASE "${name}"`);
    const short = new pg.Client({ connectionString: url.href });
    try {
      await short.connect();
      await short.query('CREATE TABLE feedback (id int)');
      const dump = inMirror.spawn('pg_dump', primaryDump(inMirror.url(url.href)));
      dump.stdout!.resume();
      await expect(finished(dump, 'pg_dump')).rejects.toThrow(/no matching tables were found for pattern/);
    } finally {
      await short.end();
      await mirror.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  }, 60_000);

  it('bring everything back into an empty database, opened with the key', async () => {
    const kept = await registered();
    const gone = await registered();
    const [a, b] = [kept.libraryId, gone.libraryId];
    // The copy has one library and never heard of the other, as when it goes between the two dumps.
    const { rows: [{ row }] } = await q('SELECT to_jsonb(l) AS row FROM libraries l WHERE id = $1', [a]);
    await mirror.pool.query('INSERT INTO libraries SELECT * FROM jsonb_populate_record(NULL::libraries, $1::jsonb)', [row]);
    const { rows: [{ key_hash }] } = await q('SELECT key_hash FROM libraries WHERE id = $1', [a]);
    const pkg = `test.${a}`;
    const trial = { ok: true, steps: [{ name: 'Search “Yuuna”', ms: 12 }] };
    await q(`INSERT INTO extensions (pkg, name, lang, state, trial) VALUES ($1, 'Tést', 'en', 'approved', $2)`, [pkg, JSON.stringify(trial)]);
    for (const id of [a, b]) {
      await q('INSERT INTO library_extensions (library_id, pkg) VALUES ($1, $2)', [id, pkg]);
      await q('INSERT INTO library_sources_off (library_id, pkg) VALUES ($1, $2)', [id, 'mangadex']);
      await q(`INSERT INTO feedback (kind, body, library_id) VALUES ('request', $1, $2)`, [`Line one\nline "two"\t${id}`, id]);
    }
    await q(`INSERT INTO library_grants (id, library_id, copy_id, state) VALUES ($1, $2, $2, 'given')`, [crypto.randomUUID(), a]);
    await q('INSERT INTO panel_votes (chapter, n, quad, w, h, round, good, library_id) VALUES ($1, 1, $2, 800, 1200, 22, true, $3)', [`md:${a}`, JSON.stringify([[0, 0], [1.5, 2]]), b]);
    await run();

    const name = `${new URL(env.MIRROR_URL!).pathname.slice(1)}_restored`;
    const url = new URL(env.MIRROR_URL!);
    url.pathname = `/${name}`;
    await mirror.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await mirror.pool.query(`CREATE DATABASE "${name}"`);
    const back = new pg.Client({ connectionString: url.href });
    try {
      const restore = inMirror.spawn('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--dbname', inMirror.url(url.href)]);
      Readable.from([await opened(COPY)]).pipe(restore.stdin!);
      await finished(restore, 'pg_restore');
      await back.connect();
      const links = `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'f' ORDER BY conrelid::regclass::text, conname`;
      const linksBefore = (await back.query(links)).rows;
      const sealed = await opened(PRIMARY);

      // Cut short, nothing of it goes in, and it can be tried again.
      await expect(restorePrimary(back, url.href, Readable.from([sealed.subarray(0, sealed.length - 60)]), inMirror)).rejects.toThrow(/pg_restore exited/);
      const none = await printsOf((sql) => back.query(sql));
      expect(Object.keys(none).filter((t) => none[t].rows > 0)).toEqual([]);
      expect((await back.query(links)).rows).toEqual(linksBefore);

      const { loaded, gone } = await restorePrimary(back, url.href, Readable.from([sealed]), inMirror);
      const client = await primary.pool.connect();
      try {
        await client.query(`SET timezone TO 'UTC'`);
        expect(loaded).toEqual(await printsOf((sql) => client.query(sql)));
      } finally {
        client.release(true);
      }
      expect(gone).toBeGreaterThanOrEqual(2);
      expect((await back.query(links)).rows).toEqual(linksBefore);

      const one = async (sql: string, params: unknown[]) => (await back.query(sql, params)).rows;
      expect((await one('SELECT key_hash FROM libraries WHERE id = $1', [a]))[0].key_hash).toEqual(key_hash);
      expect(await one('SELECT name, state, trial FROM extensions WHERE pkg = $1', [pkg])).toEqual([{ name: 'Tést', state: 'approved', trial }]);
      expect(await one('SELECT library_id FROM library_extensions WHERE pkg = $1', [pkg])).toEqual([{ library_id: a }]);
      expect(await one('SELECT library_id FROM library_sources_off WHERE library_id = ANY($1)', [[a, b]])).toEqual([{ library_id: a }]);
      expect(await one('SELECT state FROM library_grants WHERE library_id = $1', [a])).toEqual([{ state: 'given' }]);
      // Votes and feedback outlive their library, as they do on Supabase.
      expect(await one('SELECT quad, library_id FROM panel_votes WHERE chapter = $1', [`md:${a}`])).toEqual([{ quad: [[0, 0], [1.5, 2]], library_id: null }]);
      const said = `SELECT body, library_id FROM feedback WHERE body LIKE '%' || $1`;
      expect(await one(said, [a])).toEqual([{ body: `Line one\nline "two"\t${a}`, library_id: a }]);
      expect(await one(said, [b])).toEqual([{ body: `Line one\nline "two"\t${b}`, library_id: null }]);
      // New feedback is numbered after what came back.
      const { rows: [{ last }] } = await back.query('SELECT max(id) AS last FROM feedback');
      const { rows: [{ id }] } = await back.query(`INSERT INTO feedback (kind, body) VALUES ('request', 'next') RETURNING id`);
      expect(id).toBe(last + 1);
    } finally {
      await back.end();
      await mirror.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await mirror.pool.query('DELETE FROM libraries WHERE id = $1', [a]);
    }
  }, 60_000);
});
