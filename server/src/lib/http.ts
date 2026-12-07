import type { Context, MiddlewareHandler } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { AppEnv } from '../context.ts';
import type { Env } from '../env.ts';
import type { Redis } from './cache.ts';
import { ApiError } from './errors.ts';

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

/**
 * A small fixed-window limit per address. Backed by Redis when configured (so clustered API copies
 * share one count, ADR 0008), falling back to process memory when Redis is unset or unreachable.
 */
export function rateLimit(opts: { name: string; max: number; windowMs: number; redis?: Redis | null }): MiddlewareHandler<AppEnv> {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return async (c, next) => {
    const key = c.var.ip;
    const redis = opts.redis !== undefined ? opts.redis : (c.var.redis ?? null);
    if (redis) {
      const res = await redis.eval(RATE_LIMIT_LUA, [`rl:${opts.name}:${key}`], [String(opts.windowMs)]);
      if (Array.isArray(res) && res.length >= 2) {
        const count = Number(res[0]);
        const ttl = Number(res[1]);
        if (count > opts.max) {
          c.header('Retry-After', String(Math.max(1, Math.ceil(ttl / 1000))));
          throw new ApiError(429, 'too_many', 'Too many tries from this network. Wait a few minutes and try again.');
        }
        await next();
        return;
      }
    }
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    let h = hits.get(key);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + opts.windowMs };
      hits.set(key, h);
    }
    if (++h.count > opts.max) {
      c.header('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      throw new ApiError(429, 'too_many', 'Too many tries from this network. Wait a few minutes and try again.');
    }
    await next();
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
