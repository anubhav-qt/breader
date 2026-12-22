import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type pg from 'pg';
import type { AppEnv, Deps } from '../context.ts';
import { isRedis } from '../lib/cache.ts';
import { watchHeader } from '../lib/seen.ts';
import { keptFor, within } from '../lib/within.ts';

/** How long /ready's answer stands, and how long it waits for each it asks. */
const READY_FOR = 5000;
const READY_WAIT = 2000;

/** What a database answers to a question for seconds (`s`), or that it's down. */
async function seconds(pool: pg.Pool, sql: string): Promise<{ seconds: number | null } | 'down'> {
  try {
    const { rows } = await within(pool.query<{ s: number | null }>(sql), READY_WAIT);
    return { seconds: rows[0]?.s ?? null };
  } catch {
    return 'down';
  }
}

/** Whether an ask shows the watcher's key, or there's none to show. */
function fromWatcher(given: string | undefined, key: string | undefined): boolean {
  if (!key) return true;
  const got = Buffer.from(given ?? '');
  const want = Buffer.from(key);
  return got.length === want.length && timingSafeEqual(got, want);
}

export function healthRoutes(deps: Deps) {
  const { env, pool, engine, egress, busy, seen, redis } = deps;
  const copy = deps.copy ?? deps.mirror;
  const r = new Hono<AppEnv>();

  /**
   * Liveness, with no database call: the app probes this to decide whether to fail back. On the
   * laptop, how busy its engines are (ADR 0002): engines up, workers busy of all, jobs waiting, short of memory.
   * Where set, the busy sign (lib/busy.ts) and this month's egress (lib/egress.ts): the app chooses
   * another server while either says so. And whether it sends JSON alone (JSON_ONLY).
   * The AWS watcher (infra/aws/watch.sh) asks with x-breader-watch, its misses in a row, and its
   * key (WATCH_KEY), as anyone may ask; this server notes when, for the admin page's infra map (lib/seen.ts).
   */
  r.get('/health', (c) => {
    const missed = watchHeader(c.req.header('x-breader-watch'));
    if (missed !== null && fromWatcher(c.req.header('x-breader-watch-key'), env.WATCH_KEY)) seen?.heardWatcher(missed);
    const s = engine?.stats();
    const up = s?.engines.filter((e) => e.up) ?? [];
    const engineBusy = s && {
      up: up.length,
      workers: up.reduce((n, e) => n + e.workers, 0),
      busy: up.reduce((n, e) => n + e.busy, 0),
      waiting: s.waiting.live + s.waiting.panel,
      low: !!engine?.short,
    };
    const out: Record<string, unknown> = { ok: true, role: env.ROLE, release: env.RELEASE };
    if (engineBusy) out.engine = engineBusy;
    if (busy?.()) out.busy = true;
    // JSON alone (GCP, lib/media.ts): the app asks it for no manga, voice or panels.
    if (env.JSON_ONLY) out.jsonOnly = true;
    if (egress) out.egress = { usedMb: egress.usedMb(), limitMb: egress.limitMb, near: egress.near() };
    return c.json(out);
  });

  /**
   * For monitors: whether Supabase, this server's copy and Redis answer, and how current the copy is.
   * Red only without Supabase, as readers still read without the others. Anyone may ask, so what was
   * found stands for READY_FOR.
   */
  const ready = keptFor(READY_FOR, async () => {
    const [ack, lag, redisUp] = await Promise.all([
      seconds(pool, 'SELECT extract(epoch FROM now() - ack_at)::int AS s FROM feed_state WHERE id = 1'),
      copy ? seconds(copy.pool, 'SELECT extract(epoch FROM now() - updated_at)::int AS s FROM mirror_state WHERE id = 1') : null,
      isRedis(redis) ? within(redis.up(), READY_WAIT).catch(() => false) : null,
    ]);
    const ok = ack !== 'down';
    const out: Record<string, unknown> = { ok, role: env.ROLE, release: env.RELEASE };
    if (ack === 'down') out.primary = 'down';
    else {
      out.primary = 'up';
      out.mirrorAckSecondsAgo = ack.seconds;
    }
    if (lag === 'down') out.mirror = 'down';
    else if (lag) out.mirror = { lagSeconds: lag.seconds };
    if (redisUp !== null) out.redis = redisUp ? 'up' : 'down';
    return out;
  });

  r.get('/ready', async (c) => {
    const out = await ready();
    return c.json(out, out.ok ? 200 : 503);
  });

  return r;
}
