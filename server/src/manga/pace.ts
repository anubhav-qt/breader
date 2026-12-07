import { randomBytes } from 'node:crypto';
import type { Redis } from '../lib/cache.ts';

/*
 * Keeping to site rate limits from one address however many readers or API copies ask at once:
 * calls wait their turn in order, and a turn too far off is refused instead, so the queue can't
 * grow without end. When Redis is shared across API copies (ADR 0008), turns and holds live in
 * Redis via atomic Lua scripts, falling back to local memory if Redis is absent or unreachable.
 */

export class Busy extends Error {
  constructor() {
    super('MangaDex is busy');
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

let sharedRedis: Redis | null = null;
let sharedCopies = 1;

/** Shares named Pace and Gate instances through Redis across clustered API copies. */
export function sharePace(redis: Redis | null, copies = 1): void {
  sharedRedis = redis;
  sharedCopies = Math.max(1, copies);
}

const PACE_TAKE_LUA = `
local starts_key = KEYS[1]
local until_key = KEYS[2]
local seq_key = KEYS[3]
local now = tonumber(ARGV[1])
local count = tonumber(ARGV[2])
local per = tonumber(ARGV[3])
local max_wait = tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE', starts_key, '-inf', now - per)
local hold = tonumber(redis.call('GET', until_key) or '0')
local n = redis.call('ZCARD', starts_key)
local at = now
if hold > at then
  at = hold
end
if n >= count then
  local idx = n - count
  local oldest = redis.call('ZRANGE', starts_key, idx, idx, 'WITHSCORES')
  local next_at = tonumber(oldest[2]) + per
  if next_at > at then
    at = next_at
  end
end
if at - now > max_wait then
  return -1
end
local seq = redis.call('INCR', seq_key)
redis.call('ZADD', starts_key, at, tostring(at) .. ':' .. tostring(seq))
local ttl = (at - now) + per + 1000
redis.call('PEXPIRE', starts_key, ttl)
redis.call('PEXPIRE', seq_key, ttl)
return at - now
`;

const PACE_HOLD_LUA = `
local until_key = KEYS[1]
local target = tonumber(ARGV[1])
local now = tonumber(ARGV[2])
local cur = tonumber(redis.call('GET', until_key) or '0')
if target > cur then
  local ttl = (target - now) + 1000
  if ttl > 0 then
    redis.call('SET', until_key, tostring(target), 'PX', ttl)
  end
end
return 1
`;

const GATE_ACQUIRE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local max_slots = tonumber(ARGV[2])
local lease_ms = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
if redis.call('ZCARD', key) >= max_slots then
  return 0
end
redis.call('ZADD', key, now + lease_ms, member)
redis.call('PEXPIRE', key, lease_ms + 5000)
return 1
`;

const GATE_RELEASE_LUA = `
redis.call('ZREM', KEYS[1], ARGV[1])
return 1
`;

const GATE_LEASE_MS = 60_000;
const GATE_POLL_MS = 40;

export interface SharedOptions {
  /** Stable key shared across API copies when Redis is active. */
  name?: string;
  /** Explicit Redis instance (overrides the process default set by sharePace). */
  redis?: Redis | null;
}

/** At most `count` calls starting in any `per` ms. */
export class Pace {
  private starts: number[] = [];
  private until = 0;
  private readonly count: number;
  private readonly per: number;
  private readonly maxWait: number;
  private readonly name: string | undefined;
  private readonly explicitRedis: Redis | null | undefined;
  constructor(count: number, per: number, maxWait: number, opts?: SharedOptions) {
    this.count = count;
    this.per = per;
    this.maxWait = maxWait;
    this.name = opts?.name;
    this.explicitRedis = opts?.redis;
  }

  private get redis(): Redis | null {
    if (!this.name) return null;
    if (this.explicitRedis !== undefined) return this.explicitRedis;
    return sharedRedis;
  }

  /** Local fallback keeps per-copy count safe if Redis drops while clustered. */
  private localCount(): number {
    if (!this.name || this.explicitRedis !== undefined) return this.count;
    return Math.max(1, Math.floor(this.count / sharedCopies));
  }

  /** Waits for a turn, or throws Busy when it's further off than maxWait. */
  async take(): Promise<void> {
    const now = Date.now();
    const r = this.redis;
    if (r && this.name) {
      const wait = await r.eval(
        PACE_TAKE_LUA,
        [`pace:${this.name}:starts`, `pace:${this.name}:until`, `pace:${this.name}:seq`],
        [String(now), String(this.count), String(this.per), String(this.maxWait)],
      );
      if (wait !== null) {
        const waitMs = Number(wait);
        if (waitMs < 0) throw new Busy();
        if (waitMs > 0) await sleep(waitMs);
        return;
      }
    }
    const count = r ? this.localCount() : this.count;
    // Starts older than the window can't hold up one from now on.
    while (this.starts.length && this.starts[0] <= now - this.per) this.starts.shift();
    const n = this.starts.length;
    const at = Math.max(now, this.until, n >= count ? this.starts[n - count] + this.per : now);
    if (at - now > this.maxWait) throw new Busy();
    this.starts.push(at);
    if (at > now) await sleep(at - now);
  }

  /** MangaDex said to stop until then (429): nothing starts before it. */
  hold(until: number) {
    this.until = Math.max(this.until, until);
    const r = this.redis;
    if (r && this.name) {
      void r.eval(PACE_HOLD_LUA, [`pace:${this.name}:until`], [String(until), String(Date.now())]);
    }
  }
}

/** At most `max` at once; the rest wait, up to maxWait. */
export class Gate {
  private running = 0;
  private waiting: Array<() => void> = [];
  private readonly max: number;
  private readonly maxWait: number;
  private readonly name: string | undefined;
  private readonly explicitRedis: Redis | null | undefined;
  constructor(max: number, maxWait: number, opts?: SharedOptions) {
    this.max = max;
    this.maxWait = maxWait;
    this.name = opts?.name;
    this.explicitRedis = opts?.redis;
  }

  private get redis(): Redis | null {
    if (!this.name) return null;
    if (this.explicitRedis !== undefined) return this.explicitRedis;
    return sharedRedis;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.redis;
    if (r && this.name) {
      const key = `gate:${this.name}`;
      const member = `${process.pid}:${Date.now()}:${randomBytes(6).toString('hex')}`;
      const deadline = Date.now() + this.maxWait;
      let acquired = false;
      let redisDown = false;
      for (;;) {
        const now = Date.now();
        const res = await r.eval(GATE_ACQUIRE_LUA, [key], [String(now), String(this.max), String(GATE_LEASE_MS), member]);
        if (res === null) {
          redisDown = true;
          break;
        }
        if (Number(res) === 1) {
          acquired = true;
          break;
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Busy();
        await sleep(Math.min(GATE_POLL_MS, left));
      }
      if (acquired) {
        try {
          return await fn();
        } finally {
          void r.eval(GATE_RELEASE_LUA, [key], [member]);
        }
      }
      if (!redisDown) throw new Busy();
    }

    const limit = r && this.explicitRedis === undefined ? Math.max(1, Math.floor(this.max / sharedCopies)) : this.max;
    if (this.running >= limit) {
      await new Promise<void>((go, fail) => {
        const t = setTimeout(() => {
          this.waiting = this.waiting.filter((w) => w !== turn);
          fail(new Busy());
        }, this.maxWait);
        const turn = () => {
          clearTimeout(t);
          go();
        };
        this.waiting.push(turn);
      });
    } else {
      this.running++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      // The slot passes straight to the next in line.
      if (next) next();
      else this.running--;
    }
  }
}
