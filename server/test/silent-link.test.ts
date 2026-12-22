import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newLibraryKey } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { makeAuth } from '../src/auth.ts';
import { connectMirror, connectPrimary, makePool, patient } from '../src/db/client.ts';
import { makeReads } from '../src/db/reads.ts';
import { FED, LOOK } from '../src/mirror/feed.ts';
import { book, browser, deps, env, mirror, push } from './helpers.ts';
import { linkTo, type Link } from './link.ts';

/** How long a question may wait here, instead of the server's 15 s. */
const LIMIT = 700;
/** Within this, a request has its answer: the limit, a place in the pool and some room. */
const SOON = 3000;

let link: Link;
let primary: ReturnType<typeof connectPrimary>;
let app: ReturnType<typeof makeApp>;

const through = (url: string, l: Link) => {
  const u = new URL(url);
  u.hostname = '127.0.0.1';
  u.port = String(l.port);
  return u.href;
};
const linkFor = (url: string) => linkTo(new URL(url).hostname, Number(new URL(url).port));

async function timed<T>(what: Promise<T>) {
  const from = Date.now();
  const answer = await what;
  return { answer, took: Date.now() - from };
}

async function newReader(to = app) {
  const b = browser(undefined, to);
  const r = await b.post('/v1/libraries', { libraryId: crypto.randomUUID(), key: newLibraryKey() });
  expect(r.status).toBe(201);
  return b;
}

beforeEach(async () => {
  link = await linkFor(env.PRIMARY_URL);
  primary = connectPrimary({ ...env, PRIMARY_URL: through(env.PRIMARY_URL, link) }, 3, LIMIT);
  app = makeApp({ ...deps, db: primary.db, pool: primary.pool, mirror: null, auth: makeAuth(env, primary.db) });
});

afterEach(async () => {
  await link.close();
  await primary.pool.end();
});

describe('a database that stops answering', () => {
  const asks = {
    'who is signed in': (b: Awaited<ReturnType<typeof newReader>>) => b.get('/v1/me'),
    'a pull': (b: Awaited<ReturnType<typeof newReader>>) => b.get('/v1/sync/pull?since=0'),
    'a push': (b: Awaited<ReturnType<typeof newReader>>) => b.post('/v1/sync/push', push('link', { type: 'book.put', book: book() })),
  };

  it.each(Object.entries(asks))('%s gets a 503 soon, then its answer once the link is back', async (_, ask) => {
    const b = await newReader();
    expect((await ask(b)).status).toBe(200);

    link.silence();
    const { answer, took } = await timed(ask(b));
    expect(answer.status).toBe(503);
    expect(answer.body).toEqual({ code: 'database_away', message: 'Breader’s library can’t be reached just now.' });
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(took).toBeLessThan(SOON);

    await link.back();
    expect((await ask(b)).status).toBe(200);
  });

  it.each(Object.entries(asks))('%s gets a 503 at once when it refuses, then its answer', async (_, ask) => {
    const b = await newReader();
    await link.cut();
    const { answer, took } = await timed(ask(b));
    expect(answer.status).toBe(503);
    expect(took).toBeLessThan(500);
    await link.back();
    expect((await ask(b)).status).toBe(200);
  });

  it('stays well: every place in the pool is free again after a crowd was kept waiting', async () => {
    const b = await newReader();
    link.silence();
    const crowd = await Promise.all(Array.from({ length: 12 }, () => b.get('/v1/me')));
    for (const r of crowd) expect(r.status).toBe(503);
    await link.back();
    const after = await timed(Promise.all(Array.from({ length: 12 }, () => b.get('/v1/me'))));
    for (const r of after.answer) expect(r.status).toBe(200);
    expect(after.took).toBeLessThan(SOON);
    expect(primary.pool.totalCount).toBeLessThanOrEqual(3);
  });

  it('never uses a connection again whose answer came late', async () => {
    const pool = primary.pool;
    const c = await pool.connect();
    await expect(c.query('SELECT pg_sleep(1.2), 1 AS n')).rejects.toThrow('Query read timeout');
    c.release();
    expect(pool.totalCount).toBe(0);
    const { rows } = await pool.query('SELECT 2 AS n');
    expect(rows).toEqual([{ n: 2 }]);
  });
});

describe('longer work', () => {
  it('may wait longer, and its connection has the usual limit again after', async () => {
    const jobs = patient(primary.pool, 5000);
    await jobs.query('SELECT pg_sleep($1)', [1]);
    await jobs.query({ text: 'SELECT pg_sleep($1)', values: [1] });
    const c = await jobs.connect();
    await c.query('SELECT pg_sleep(1)');
    c.release();
    await expect(primary.pool.query('SELECT pg_sleep(2)')).rejects.toThrow('Query read timeout');
  });

  it('has an end of its own', async () => {
    await expect(patient(primary.pool, 300).query('SELECT pg_sleep(2)')).rejects.toThrow('Query read timeout');
  });

  it('has none where it is asked for', async () => {
    const pool = makePool(env.PRIMARY_URL, { name: 'no-limit', max: 1, limitMs: 0 });
    await pool.query('SELECT pg_sleep(1)');
    await pool.end();
  });
});

describe('a read copy and a database, one of them silent', () => {
  let copyLink: Link;
  let copy: NonNullable<ReturnType<typeof connectMirror>>;
  let was: { caught_up_at: Date | null; fed: string | null };

  beforeAll(async () => {
    was = (await mirror.pool.query('SELECT caught_up_at, fed FROM mirror_state WHERE id = 1')).rows[0];
  });
  beforeEach(async () => {
    copyLink = await linkFor(env.MIRROR_URL!);
    copy = connectMirror({ ...env, MIRROR_URL: through(env.MIRROR_URL!, copyLink) }, 3, 5000)!;
  });
  afterEach(async () => {
    await copyLink.close();
    await copy.pool.end();
  });
  afterAll(async () => {
    await mirror.pool.query('UPDATE mirror_state SET caught_up_at = $1, fed = $2 WHERE id = 1', [was.caught_up_at, was.fed]);
  });

  const caughtUp = (ago: string) =>
    mirror.pool.query(`UPDATE mirror_state SET caught_up_at = now() - $1::interval, fed = $2 WHERE id = 1`, [ago, FED]);
  const request = (cookie = '') => ({ req: { raw: new Request('http://x', { headers: { cookie } }) } }) as never;

  it('reads from the primary after a second when the copy is silent, and nobody waits after that', async () => {
    await caughtUp('0 s');
    const reads = makeReads(primary, copy);
    expect((await reads.pick(request())) === copy).toBe(true);
    copyLink.silence();
    await new Promise((ok) => setTimeout(ok, LOOK));
    const first = await timed(Promise.all([reads.pick(request()), reads.pick(request())]));
    expect(first.answer.map((s) => s === primary)).toEqual([true, true]);
    expect(first.took).toBeLessThan(1500);
    const next = await timed(reads.pick(request()));
    expect(next.answer === primary).toBe(true);
    expect(next.took).toBeLessThan(50);
  });

  it('goes on reading from a copy left behind while the primary is out of reach', async () => {
    await caughtUp('1 hour');
    const reads = makeReads(primary, copy);
    expect((await reads.pick(request())) === primary).toBe(true);
    const away = makeReads(primary, copy);
    link.silence();
    expect((await away.pick(request())) === copy).toBe(true);
    // But never without what this reader wrote since.
    expect((await away.pick(request(`brdr_wrote=${Date.now()}`))) === primary).toBe(true);
  });
});

describe('/ready', () => {
  const redis = { up: async () => true, eval: async () => null, get: async () => undefined, set: async () => {}, close: async () => {} };
  const made = (over: object) => makeApp({ ...deps, db: primary.db, pool: primary.pool, ...over });

  it('says what answers, and keeps to it for a few seconds', async () => {
    const to = made({ mirror, redis });
    const r = await browser(undefined, to).get('/ready');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, primary: 'up', redis: 'up' });
    expect(r.body.mirror).toHaveProperty('lagSeconds');
    await link.cut();
    expect((await browser(undefined, to).get('/ready')).status).toBe(200);
  });

  it('is red without the database, and says no more than that', async () => {
    await link.cut();
    const r = await browser(undefined, made({ mirror: null, redis: { ...redis, up: async () => false } })).get('/ready');
    expect(r.status).toBe(503);
    expect(Object.keys(r.body).sort()).toEqual(['ok', 'primary', 'redis', 'release', 'role']);
    expect(r.body).toMatchObject({ ok: false, primary: 'down', redis: 'down' });
  });

  it('stays green without Redis or the copy', async () => {
    const copyLink = await linkFor(env.MIRROR_URL!);
    await copyLink.cut();
    const gone = connectMirror({ ...env, MIRROR_URL: through(env.MIRROR_URL!, copyLink) }, 1, LIMIT)!;
    const r = await browser(undefined, made({ mirror: null, copy: gone, redis: { ...redis, up: () => new Promise(() => {}) } })).get('/ready');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, primary: 'up', mirror: 'down', redis: 'down' });
    await gone.pool.end();
  });

  it('leaves /health alone', async () => {
    await link.cut();
    const r = await browser().get('/health');
    expect(r.body).toEqual({ ok: true, role: env.ROLE, release: env.RELEASE });
  });
});
