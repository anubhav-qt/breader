import type { AddressInfo } from 'node:net';
import { appendFile, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { createClient } from '@redis/client';
import { Hono } from 'hono';
import { afterAll, describe, expect, it } from 'vitest';
import { makeAuth } from '../src/auth.ts';
import type { AppEnv } from '../src/context.ts';
import { makeEngine, type Engine } from '../src/engine/index.ts';
import { makeEngineApp, type Pool } from '../src/engine/serve.ts';
import { copyRole } from '../src/env.ts';
import { connectRedis, type Redis } from '../src/lib/cache.ts';
import { onError } from '../src/lib/errors.ts';
import { rateLimit } from '../src/lib/http.ts';
import { Disk } from '../src/manga/disk.ts';
import { Busy, Gate, Pace } from '../src/manga/pace.ts';
import { makeShelf } from '../src/manga/shelf.ts';
import { readerAsked, readersQuiet, shareReaderActivity } from '../src/manga/walk.ts';
import { HOLD_MS, makeRedisSeats } from '../src/panels/seats.ts';
import { env, ORIGIN, primary } from './helpers.ts';

const REDIS_URL = process.env.TEST_REDIS_URL!;
const runId = crypto.randomUUID().slice(0, 8);

async function probeRedis(url: string): Promise<boolean> {
  const c = createClient({ url, socket: { connectTimeout: 500, reconnectStrategy: false } });
  c.on('error', () => {});
  try {
    await c.connect();
    await c.ping();
    return true;
  } catch {
    return false;
  } finally {
    if (c.isOpen) c.destroy();
  }
}

const hasRedis = await probeRedis(REDIS_URL);
// These tests may be left out on a reader's machine, never where they decide what ships (GitHub, infra/ship.sh).
if (!hasRedis && process.env.CI) throw new Error(`no Redis at ${REDIS_URL}: start the stack's`);
const createdRedis: Redis[] = [];
const dirs: string[] = [];
const servers: ServerType[] = [];
const engines: Engine[] = [];

afterAll(async () => {
  for (const e of engines) await e.close();
  for (const s of servers) s.close();
  for (const r of createdRedis) await r.close();
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  if (hasRedis) {
    const c = createClient({ url: REDIS_URL });
    c.on('error', () => {});
    try {
      await c.connect();
      const keys = await c.keys(`breader:*${runId}*`);
      if (keys.length) await c.del(keys);
    } finally {
      if (c.isOpen) c.destroy();
    }
  }
});

const deadRedis: Redis = {
  get: async () => undefined,
  set: async () => {},
  eval: async () => null,
  up: async () => false,
  close: async () => {},
};

/** Tries a password on each copy in turn, from one address, until it's told to wait; gives how many were let through. */
async function guessesOn(copies: ReadonlyArray<Redis | null>): Promise<number> {
  const apis = copies.map((redis) => makeAuth({ ...env, NODE_ENV: 'development' }, primary.db, redis));
  const part = () => Math.floor(Math.random() * 256);
  const ip = `10.${part()}.${part()}.${part()}`;
  for (let n = 0; n < 40; n++) {
    const res = await apis[n % apis.length].handler(new Request('http://localhost:8787/v1/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': ip },
      body: JSON.stringify({ email: 'nobody@example.invalid', password: `guess number ${n}` }),
    }));
    if (res.status === 429) return n;
    expect(res.status).toBe(401);
  }
  return 40;
}

const jpeg = (size: number) => {
  const b = new Uint8Array(Math.max(12, size));
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  return b;
};

describe('copyRole', () => {
  it('marks single copy as leader and unclustered, and copy 0 vs followers when clustered', () => {
    expect(copyRole({})).toEqual({ index: 0, copies: 1, leader: true, clustered: false });
    expect(copyRole({ API_COPIES: '4', COPY: '0' })).toEqual({ index: 0, copies: 4, leader: true, clustered: true });
    expect(copyRole({ API_COPIES: '4', COPY: '2' })).toEqual({ index: 2, copies: 4, leader: false, clustered: true });
  });
});

describe.runIf(hasRedis)('shared Redis coordination across two API copies', () => {
  function redisPair() {
    const a = connectRedis(REDIS_URL);
    const b = connectRedis(REDIS_URL);
    createdRedis.push(a, b);
    return [a, b] as const;
  }

  it('enforces one shared Pace limit and hold across two independent instances', async () => {
    const [r1, r2] = redisPair();
    const name = `pace-${runId}-1`;
    const p1 = new Pace(2, 300, 10, { name, redis: r1 });
    const p2 = new Pace(2, 300, 10, { name, redis: r2 });
    await p1.take();
    await p2.take();
    // Third call within 300 ms exceeds maxWait=10 ms on either copy.
    await expect(p1.take()).rejects.toBeInstanceOf(Busy);
    await expect(p2.take()).rejects.toBeInstanceOf(Busy);

    // Hold written by copy 1 blocks copy 2 too.
    const holdName = `pace-${runId}-hold`;
    const h1 = new Pace(10, 1000, 10, { name: holdName, redis: r1 });
    const h2 = new Pace(10, 1000, 10, { name: holdName, redis: r2 });
    h1.hold(Date.now() + 500);
    await new Promise((r) => setTimeout(r, 30));
    await expect(h2.take()).rejects.toBeInstanceOf(Busy);
  });

  it('enforces one shared Gate concurrency cap across two instances', async () => {
    const [r1, r2] = redisPair();
    const name = `gate-${runId}`;
    const g1 = new Gate(2, 120, { name, redis: r1 });
    const g2 = new Gate(2, 120, { name, redis: r2 });
    let releaseA!: () => void;
    let releaseB!: () => void;
    const holdA = new Promise<void>((r) => { releaseA = r; });
    const holdB = new Promise<void>((r) => { releaseB = r; });
    const a = g1.run(async () => { await holdA; });
    const b = g2.run(async () => { await holdB; });
    await new Promise((r) => setTimeout(r, 40));
    await expect(g1.run(async () => 'nope')).rejects.toBeInstanceOf(Busy);
    releaseA();
    releaseB();
    await Promise.all([a, b]);
    expect(await g2.run(async () => 'ok')).toBe('ok');
  });

  it('enforces one shared per-IP rateLimit across two Hono app instances', async () => {
    const [r1, r2] = redisPair();
    const mk = (redis: Redis) => {
      const app = new Hono<AppEnv>();
      app.use('*', async (c, next) => {
        c.set('ip', '203.0.113.7');
        c.set('redis', redis);
        await next();
      });
      app.get('/x', rateLimit({ name: `rl-${runId}`, max: 3, windowMs: 10_000 }), (c) => c.json({ ok: true }));
      app.onError(onError);
      return app;
    };
    const app1 = mk(r1);
    const app2 = mk(r2);
    expect((await app1.request('/x')).status).toBe(200);
    expect((await app2.request('/x')).status).toBe(200);
    expect((await app1.request('/x')).status).toBe(200);
    const fourth = await app2.request('/x');
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('counts password guesses once across API copies', async () => {
    expect(await guessesOn(redisPair())).toBe(10);
  });

  it('enforces one shared panel seat cap across two instances and expires idle leases', async () => {
    const [r1, r2] = redisPair();
    let now = 1_000_000;
    const prefix = `seats-${runId}`;
    const s1 = makeRedisSeats(2, r1, { prefix, now: () => now, pollMs: 50 });
    const s2 = makeRedisSeats(2, r2, { prefix, now: () => now, pollMs: 50 });
    try {
      expect(await s1.take('lib-a', 'dev-1', false)).toBe(true);
      expect(await s2.take('lib-b', 'dev-1', false)).toBe(true);
      // Third reader rejected by copy 1 even though copy 2 seated lib-b.
      expect(await s1.take('lib-c', 'dev-1', false)).toBe(false);
      // Same library on a second device still fits.
      expect(await s2.take('lib-a', 'dev-2', false)).toBe(true);
      // Owner always fits and is never counted in used.
      expect(await s1.take('lib-owner', 'dev-1', true)).toBe(true);
      expect(await s2.count()).toEqual({ used: 2, seats: 2 });
      expect(await s1.has('lib-b')).toBe(true);

      // Leave from another copy frees the seat.
      await s1.leave('lib-b', 'dev-1');
      expect(await s2.has('lib-b')).toBe(false);
      expect(await s2.count()).toEqual({ used: 1, seats: 2 });
      expect(await s2.take('lib-c', 'dev-1', false)).toBe(true);

      // Idle timeout sweeps expired devices.
      now += HOLD_MS + 1;
      expect(await s1.count()).toEqual({ used: 0, seats: 2 });
      expect(await s2.has('lib-a')).toBe(false);
    } finally {
      s1.close();
      s2.close();
    }
  });

  it('shares readerAsked timestamps via Redis so copy 0 sees activity from another copy', async () => {
    const [r1, r2] = redisPair();
    const stop1 = shareReaderActivity(r1, false);
    const future = Date.now() + 5_000;
    try {
      readerAsked(future);
      await new Promise((r) => setTimeout(r, 40));
      expect(await r2.get('walk:reader_at')).toBe(future);
      expect(readersQuiet(future + 1_000)).toBe(false);
      expect(readersQuiet(future + 25_000)).toBe(true);
    } finally {
      stop1();
      // Reset shared key so it does not linger in Redis.
      await r2.set('walk:reader_at', 0, 1);
    }
  });
});

describe('Redis-unavailable local fallback', () => {
  it('still counts password guesses, each copy its own', async () => {
    expect(await guessesOn([deadRedis])).toBe(10);
    expect(await guessesOn([null])).toBe(10);
  });

  it('falls back cleanly to memory for Pace, rateLimit, and makeRedisSeats', async () => {
    const p = new Pace(1, 500, 10, { name: `dead-${runId}`, redis: deadRedis });
    await p.take();
    await expect(p.take()).rejects.toBeInstanceOf(Busy);

    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('ip', '198.51.100.1');
      c.set('redis', deadRedis);
      await next();
    });
    app.get('/x', rateLimit({ name: `dead-rl-${runId}`, max: 1, windowMs: 5_000 }), (c) => c.json({ ok: true }));
    app.onError(onError);
    expect((await app.request('/x')).status).toBe(200);
    expect((await app.request('/x')).status).toBe(429);

    const seats = makeRedisSeats(1, deadRedis, { prefix: `dead-seats-${runId}` });
    try {
      expect(await seats.take('a', 'd1', false)).toBe(true);
      expect(await seats.take('b', 'd1', false)).toBe(false);
    } finally {
      seats.close();
    }
  });
});

describe('shared direct-disk cache and shelf tailing', () => {
  it('sees files written by another copy immediately, keeps fresh .part files, and trims only on copy 0', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-shared-disk-'));
    dirs.push(dir);
    const leader = new Disk(dir, 10_000, undefined, null, { shared: true, trim: true, rescanMs: 60_000 });
    const follower = new Disk(dir, 10_000, undefined, null, { shared: true, trim: false });
    try {
      // Follower writes 6 files of 2000 B each (12 KB > 10 KB budget): follower must not trim.
      for (let i = 0; i < 6; i++) {
        await follower.put(`k-${i}`, jpeg(2_000));
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(await leader.has('k-5')).toBe(true);
      expect((await leader.get('k-5'))?.data.byteLength).toBe(2_000);
      expect((await readdir(dir)).length).toBe(6);

      // A fresh .part file being written by follower must survive leader's rescan; an old one is deleted.
      const freshPart = join(dir, 'active.1234.part');
      const stalePart = join(dir, 'crashed.5678.part');
      await writeFile(freshPart, jpeg(100));
      await writeFile(stalePart, jpeg(100));
      const oldTime = new Date(Date.now() - 10 * 60_000);
      await utimes(stalePart, oldTime, oldTime);

      await leader.rescan();
      const after = await readdir(dir);
      expect(after).toContain('active.1234.part');
      expect(after).not.toContain('crashed.5678.part');
      expect(leader.size.bytes).toBeLessThanOrEqual(9_000);
    } finally {
      leader.close();
      follower.close();
    }
  });

  it('tails newly appended complete lines from shelf.jsonl on follower copies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'breader-shared-shelf-'));
    dirs.push(dir);
    const file = join(dir, 'shelf.jsonl');
    const leader = makeShelf(file);
    const follower = makeShelf(file, { tailMs: 40 });
    try {
      await leader.add({ al: { id: 1, title: 'Yotsuba', names: [], kind: 'manga', format: 'Manga', adult: false, cover: false, year: 2003, status: 'ongoing' } });
      expect(await follower.size()).toBe(1);

      // Write a partial line first; follower must wait until newline completes it.
      const partial = JSON.stringify({ al: { id: 2, title: 'Frieren', names: [], kind: 'manga', format: 'Manga', adult: false, cover: false, year: 2020, status: 'ongoing' } });
      await appendFile(file, partial.slice(0, 20));
      await new Promise((r) => setTimeout(r, 90));
      expect(await follower.size()).toBe(1);

      await appendFile(file, `${partial.slice(20)}\n`);
      for (let i = 0; i < 30 && (await follower.size()) < 2; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(await follower.size()).toBe(2);
      const found = await follower.names({ q: 'frieren', adult: false, adultOnly: false, kinds: ['manga'] });
      expect(found.map((x) => x.title)).toEqual(['Frieren']);
    } finally {
      follower.close?.();
    }
  });
});

describe('engine-owned Scheduler across two API clients', () => {
  it('never runs two jobs at once on the same worker slot when two API copies submit together', async () => {
    let activeOnSlot0 = 0;
    let maxOverlap = 0;
    const pool: Pool = {
      async run(slot, body) {
        if (slot === 0) {
          activeOnSlot0 += 1;
          if (activeOnSlot0 > maxOverlap) maxOverlap = activeOnSlot0;
        }
        await new Promise((r) => setTimeout(r, 50));
        if (slot === 0) activeOnSlot0 -= 1;
        if (body.type === 'say') return { mp3: new Uint8Array([0xff, 0xfb]), samples: 10, rate: 24_000, ms: 50 };
        return {};
      },
      stop: () => {},
      close: async () => {},
    };
    const app = makeEngineApp({
      pool,
      size: { workers: 1, panelWorkers: 1, threads: 1, budgetMb: 4_000, lowMb: 200 },
      cores: 2,
      speechDir: '/nowhere',
      panel: null,
      files: {
        ensure: async () => ({ wasm: '/m/p.wasm', model: '/m/p.gguf', tokenizer: '/m/t.json', config: '/m/c.json', voice: '/m/v.safetensors', lang: 'en' as const }),
        progress: async () => ({ loaded: 1, total: 1 }),
      },
    });
    const server = await new Promise<ServerType>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
    });
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const apiCopy0 = makeEngine({ ENGINE_URLS: [url], ENGINE_FALLBACK_URLS: [], ENGINE_TOKEN: undefined }, { tickMs: 25 })!;
    const apiCopy1 = makeEngine({ ENGINE_URLS: [url], ENGINE_FALLBACK_URLS: [], ENGINE_TOKEN: undefined }, { tickMs: 25 })!;
    engines.push(apiCopy0, apiCopy1);
    for (let i = 0; i < 100 && (!apiCopy0.stats().engines[0].up || !apiCopy1.stats().engines[0].up); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }

    const say = (who: string, text: string) => ({
      kind: 'live' as const,
      who,
      model: { key: 'phonon:en', mb: 400 },
      body: () => ({ ask: { type: 'say' as const, voice: 'phonon:everly', text } }),
    });
    await Promise.all([
      apiCopy0.run(say('r1', 'One')),
      apiCopy1.run(say('r2', 'Two')),
      apiCopy0.run(say('r3', 'Three')),
      apiCopy1.run(say('r4', 'Four')),
    ]);
    expect(maxOverlap).toBe(1);
    await new Promise((r) => setTimeout(r, 40));
    expect(apiCopy0.stats().done.live).toBe(4);
    expect(apiCopy1.stats().done.live).toBe(4);
  });

  it('propagates busy error from engine Scheduler over /v1/submit when memory drops after /v1/info', async () => {
    let freeMb = 2_000;
    const pool: Pool = {
      async run() { return { panels: [], sure: [], w: 1, h: 1 }; },
      stop: () => {},
      close: async () => {},
    };
    const app = makeEngineApp({
      pool,
      size: { workers: 2, panelWorkers: 1, threads: 1, budgetMb: 2_000, lowMb: 500 },
      cores: 2,
      speechDir: '/nowhere',
      panel: { file: '/m/live.onnx', round: 9 },
      free: () => freeMb,
      cut: async (data, model, round) => ({ type: 'panels', model, round, w: 1, h: 1, px: new Uint8Array(data.length) }),
    });
    const server = await new Promise<ServerType>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
    });
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Long tickMs ensures client keeps its healthy /v1/info snapshot and actually calls /v1/submit.
    const client = makeEngine({ ENGINE_URLS: [url], ENGINE_FALLBACK_URLS: [], ENGINE_TOKEN: undefined }, { tickMs: 60_000 })!;
    engines.push(client);
    for (let i = 0; i < 100 && !client.stats().engines[0].up; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    freeMb = 100;
    await expect(
      client.run({ kind: 'panel', who: 'lib', model: { key: 'panels', mb: 500 }, body: () => ({ ask: { type: 'panels' }, bytes: new Uint8Array(1) }) }),
    ).rejects.toMatchObject({ busy: true });
    freeMb = 2_000;
    const ok = await client.run({ kind: 'panel', who: 'lib', model: { key: 'panels', mb: 500 }, body: () => ({ ask: { type: 'panels' }, bytes: new Uint8Array(1) }) });
    expect(ok.head.ok).toBe(true);
  });

  it('falls back to /v1/run for older engines without info.scheduler and upgrades to /v1/submit once present', async () => {
    let active = 0;
    let peak = 0;
    let runHits = 0;
    let submitHits = 0;
    let upgraded = false;
    const pool: Pool = {
      async run() {
        active += 1;
        if (active > peak) peak = active;
        await new Promise((r) => setTimeout(r, 40));
        active -= 1;
        return { panels: [], sure: [], w: 1, h: 1 };
      },
      stop: () => {},
      close: async () => {},
    };
    const inner = makeEngineApp({
      pool,
      size: { workers: 1, panelWorkers: 1, threads: 1, budgetMb: 2_000, lowMb: 200 },
      cores: 1,
      speechDir: '/nowhere',
      panel: { file: '/m/live.onnx', round: 9 },
      free: () => 2_000,
      cut: async (data, model, round) => ({ type: 'panels', model, round, w: 1, h: 1, px: new Uint8Array(data.length) }),
    });
    const proxy = new Hono();
    proxy.get('/v1/info', async (c) => {
      const res = await inner.fetch(c.req.raw);
      const data = (await res.json()) as Record<string, unknown>;
      if (!upgraded) delete data.scheduler;
      return c.json(data);
    });
    proxy.post('/v1/submit', async (c) => {
      if (!upgraded) return c.text('Not Found', 404);
      submitHits += 1;
      return inner.fetch(c.req.raw);
    });
    proxy.post('/v1/run', async (c) => {
      runHits += 1;
      return inner.fetch(c.req.raw);
    });
    proxy.all('*', (c) => inner.fetch(c.req.raw));

    const server = await new Promise<ServerType>((resolve) => {
      const s = serve({ fetch: proxy.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
    });
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = makeEngine({ ENGINE_URLS: [url], ENGINE_FALLBACK_URLS: [], ENGINE_TOKEN: undefined }, { tickMs: 25 })!;
    engines.push(client);
    for (let i = 0; i < 100 && !client.stats().engines[0].up; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }

    const job = () => ({ kind: 'panel' as const, who: 'lib', model: { key: 'panels', mb: 400 }, body: () => ({ ask: { type: 'panels' as const }, bytes: new Uint8Array(1) }) });
    const [a, b] = await Promise.all([client.run(job()), client.run(job())]);
    expect(a.head.ok).toBe(true);
    expect(b.head.ok).toBe(true);
    expect(peak).toBe(1);
    expect(runHits).toBe(2);
    expect(submitHits).toBe(0);

    // Once the engine upgrades and includes scheduler in /v1/info, new jobs use /v1/submit.
    upgraded = true;
    await new Promise((r) => setTimeout(r, 80));
    const cRes = await client.run(job());
    expect(cRes.head.ok).toBe(true);
    expect(submitHits).toBe(1);
    expect(runHits).toBe(2);
  });
});
