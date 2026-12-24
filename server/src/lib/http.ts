import type { Context, MiddlewareHandler } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../context.ts';
import type { Env } from '../env.ts';
import type { Redis } from './cache.ts';
import { ApiError } from './errors.ts';
import { callerOf } from './network.ts';

/**
 * The reader's address, read only from the header the proxy in front of this server writes
 * itself (CLIENT_IP_HEADER). A client can send any header it likes, so trusting another one would
 * let a script give every request a new address and walk past the rate limits.
 *   cf-connecting-ip  Cloudflare replaces whatever the client sent.
 *   x-forwarded-for   the proxy appends the address it saw, so the last entry is the real one;
 *                     entries before it are whatever the client sent.
 */
export function clientIp(c: Context, from: Env['CLIENT_IP_HEADER']): string {
  if (from === 'cf-connecting-ip') {
    const ip = c.req.header('cf-connecting-ip')?.trim();
    if (ip) return ip;
  } else if (from === 'x-forwarded-for') {
    const hops = (c.req.header('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

const RATE_LIMIT_LUA = `
local count = redis.call('INCR', KEYS[1])
local window = tonumber(ARGV[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], window)
  return { count, window }
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  ttl = window
  redis.call('PEXPIRE', KEYS[1], ttl)
end
return { count, ttl }
`;

/** At most `max` in `windowMs`, counted from a caller's first. */
export interface Limit {
  name: string;
  max: number;
  windowMs: number;
}

/** Whether this one is within the limit, and in how many seconds it opens again. */
interface Counted {
  allowed: boolean;
  retryAfter: number;
}

const counted = (limit: Limit, count: number, leftMs: number): Counted => ({
  allowed: count <= limit.max,
  retryAfter: Math.max(1, Math.ceil(leftMs / 1000)),
});

/**
 * Counts one more by a key. In Redis when configured (so clustered API copies share one count, ADR
 * 0008), falling back to process memory when Redis is unset or unreachable.
 */
export function makeCount(redis: Redis | null) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return async (limit: Limit, caller: string): Promise<Counted> => {
    const key = `rl:${limit.name}:${caller}`;
    if (redis) {
      const res = await redis.eval(RATE_LIMIT_LUA, [key], [String(limit.windowMs)]);
      if (Array.isArray(res) && res.length >= 2) return counted(limit, Number(res[0]), Number(res[1]));
    }
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    let h = hits.get(key);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + limit.windowMs };
      hits.set(key, h);
    }
    h.count += 1;
    return counted(limit, h.count, h.resetAt - now);
  };
}

/** A small fixed-window limit per caller (lib/network.ts callerOf). */
export function rateLimit(opts: Limit & { redis?: Redis | null }): MiddlewareHandler<AppEnv> {
  let count: ReturnType<typeof makeCount> | null = null;
  return async (c, next) => {
    count ??= makeCount(opts.redis !== undefined ? opts.redis : (c.var.redis ?? null));
    const { allowed, retryAfter } = await count(opts, callerOf(c.var.ip));
    if (!allowed) {
      c.header('Retry-After', String(retryAfter));
      throw new ApiError(429, 'too_many', 'Too many tries from this network. Wait a few minutes and try again.');
    }
    await next();
  };
}

/** The most a request's body may be, unless its route takes more. */
export const USUAL_BYTES = 1024 * 1024;

/** Turns away a body bigger than `maxSize`, saying `message`. */
export function atMost(maxSize: number, message: string): MiddlewareHandler {
  return bodyLimit({
    maxSize,
    onError: () => { throw new ApiError(413, 'too_large', message); },
  });
}

/** Takes in at most `max` big bodies at once, turning away the next before it's read: `refusal` says how. */
export function fewBigAtOnce(max: number, refusal: () => ApiError): MiddlewareHandler {
  let taken = 0;
  return async (c, next) => {
    // One that doesn't say its length may be any.
    const length = Number(c.req.header('content-length') ?? Infinity);
    if (length <= USUAL_BYTES) return next();
    if (taken >= max) throw refusal();
    taken += 1;
    try {
      await next();
    } finally {
      taken -= 1;
    }
  };
}

/**
 * Writes must come from the app's own pages. Browsers always send Origin on these requests, so a
 * missing or foreign Origin means another site (or a script) is trying to use the reader's cookie.
 */
export function sameOriginWrites(allowed: string[]): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.method !== 'OPTIONS') {
      const origin = c.req.header('origin');
      if (!origin || !allowed.includes(origin)) {
        throw new ApiError(403, 'bad_origin', 'This request didn’t come from Breader.');
      }
    }
    await next();
  };
}
