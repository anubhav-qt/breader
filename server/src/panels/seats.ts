import type { Redis } from '../lib/cache.ts';

/*
 * Seats at the panel model: how many readers it finds panels for at once. A reader's library takes
 * one when one of its devices opens a manga from Japan with server panels on, and keeps it while
 * that device says it's still reading, every half a minute. A seat no device has kept for a while
 * is free again. The owner's accounts (SPEECH_EMAILS) always have one and aren't counted.
 *
 * When Redis is configured across clustered API copies (ADR 0008), leases live in Redis via atomic
 * Lua scripts so every copy enforces one global cap, falling back to local memory if Redis is away.
 */

/** A seat kept this long without a word from its devices is given up. */
export const HOLD_MS = 75_000;

export interface SeatCount {
  used: number;
  seats: number;
}

export interface Seats {
  readonly most: number;
  /** Takes the library a seat for this device, or keeps the one it has. False when they're all taken. */
  take(library: string, device: string, owner: boolean): boolean | Promise<boolean>;
  /** The device is done; the seat goes once the library's last device is. */
  leave(library: string, device: string): void | Promise<void>;
  has(library: string): boolean | Promise<boolean>;
  count(): SeatCount | Promise<SeatCount>;
  /** Hears the count each time it changes. */
  watch(fn: (c: SeatCount) => void): () => void;
  close(): void;
}

export interface SyncSeats extends Seats {
  take(library: string, device: string, owner: boolean): boolean;
  leave(library: string, device: string): void;
  has(library: string): boolean;
  count(): SeatCount;
}

export function makeSeats(most: number, now = () => Date.now()): SyncSeats {
  const held = new Map<string, { owner: boolean; devices: Map<string, number> }>();
  const watchers = new Set<(c: SeatCount) => void>();
  const used = () => [...held.values()].filter((s) => !s.owner).length;
  const count = () => ({ used: used(), seats: most });
  let last = 0;
  const tell = () => {
    const c = count();
    if (c.used === last) return;
    last = c.used;
    for (const w of watchers) w(c);
  };

  /** Seats whose devices have all gone quiet. */
  const sweep = () => {
    const t = now();
    for (const [library, s] of held) {
      for (const [device, until] of s.devices) if (until <= t) s.devices.delete(device);
      if (!s.devices.size) held.delete(library);
    }
    tell();
  };
  const timer = setInterval(sweep, 10_000);
  timer.unref();

  return {
    most,
    take(library, device, owner) {
      sweep();
      let s = held.get(library);
      if (!s) {
        if (!owner && used() >= most) return false;
        s = { owner, devices: new Map() };
        held.set(library, s);
      }
      s.owner ||= owner;
      s.devices.set(device, now() + HOLD_MS);
      tell();
      return true;
    },
    leave(library, device) {
      const s = held.get(library);
      if (!s) return;
      s.devices.delete(device);
      if (!s.devices.size) held.delete(library);
      tell();
    },
    has(library) {
      const s = held.get(library);
      return !!s && [...s.devices.values()].some((until) => until > now());
    },
    count,
    watch(fn) {
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
    close() {
      clearInterval(timer);
      watchers.clear();
    },
  };
}

const SEP = '\x1f';

const SEATS_SWEEP_HELPERS = `
local function active_libs(devs_key, owners_key, now, sep)
  redis.call('ZREMRANGEBYSCORE', devs_key, '-inf', now)
  local members = redis.call('ZRANGE', devs_key, 0, -1)
  local libs = {}
  for _, m in ipairs(members) do
    local pos = string.find(m, sep, 1, true)
    if pos then
      local lib = string.sub(m, 1, pos - 1)
      libs[lib] = true
    end
  end
  local owners = redis.call('SMEMBERS', owners_key)
  local owner_set = {}
  for _, lib in ipairs(owners) do
    if libs[lib] then
      owner_set[lib] = true
    else
      redis.call('SREM', owners_key, lib)
    end
  end
  local used = 0
  for lib, _ in pairs(libs) do
    if not owner_set[lib] then
      used = used + 1
    end
  end
  return libs, owner_set, used
end
`;

const SEATS_TAKE_LUA = SEATS_SWEEP_HELPERS + `
local devs_key = KEYS[1]
local owners_key = KEYS[2]
local now = tonumber(ARGV[1])
local hold_ms = tonumber(ARGV[2])
local most = tonumber(ARGV[3])
local lib = ARGV[4]
local dev = ARGV[5]
local is_owner = ARGV[6] == '1'
local sep = ARGV[7]
local libs, owner_set, used = active_libs(devs_key, owners_key, now, sep)
if not libs[lib] then
  if (not is_owner) and used >= most then
    return { 0, used }
  end
  if not is_owner then
    used = used + 1
  end
elseif is_owner and not owner_set[lib] then
  used = used - 1
end
if is_owner then
  redis.call('SADD', owners_key, lib)
  redis.call('PEXPIRE', owners_key, hold_ms * 2)
end
redis.call('ZADD', devs_key, now + hold_ms, lib .. sep .. dev)
redis.call('PEXPIRE', devs_key, hold_ms * 2)
return { 1, used }
`;

const SEATS_LEAVE_LUA = SEATS_SWEEP_HELPERS + `
local devs_key = KEYS[1]
local owners_key = KEYS[2]
local now = tonumber(ARGV[1])
local lib = ARGV[2]
local dev = ARGV[3]
local sep = ARGV[4]
redis.call('ZREM', devs_key, lib .. sep .. dev)
local _, _, used = active_libs(devs_key, owners_key, now, sep)
return used
`;

const SEATS_HAS_LUA = SEATS_SWEEP_HELPERS + `
local devs_key = KEYS[1]
local owners_key = KEYS[2]
local now = tonumber(ARGV[1])
local lib = ARGV[2]
local sep = ARGV[3]
local libs = active_libs(devs_key, owners_key, now, sep)
if libs[lib] then return 1 end
return 0
`;

const SEATS_COUNT_LUA = SEATS_SWEEP_HELPERS + `
local devs_key = KEYS[1]
local owners_key = KEYS[2]
local now = tonumber(ARGV[1])
local sep = ARGV[2]
local _, _, used = active_libs(devs_key, owners_key, now, sep)
return used
`;

/** Global panel seats shared in Redis across API copies, with local fallback if Redis drops. */
export function makeRedisSeats(most: number, redis: Redis, opts: { prefix?: string; now?: () => number; pollMs?: number } = {}): Seats {
  const now = opts.now ?? (() => Date.now());
  const prefix = opts.prefix ?? 'panels:seats';
  const keys = [`${prefix}:devs`, `${prefix}:owners`];
  const fallback = makeSeats(most, now);
  const watchers = new Set<(c: SeatCount) => void>();
  let last = 0;
  let poll: NodeJS.Timeout | null = null;
  const pollMs = opts.pollMs ?? 1_500;

  const tell = (used: number) => {
    if (used === last) return;
    last = used;
    const c = { used, seats: most };
    for (const w of watchers) w(c);
  };

  const count = async (): Promise<SeatCount> => {
    const res = await redis.eval(SEATS_COUNT_LUA, keys, [String(now()), SEP]);
    if (res === null) return fallback.count();
    const used = Number(res);
    tell(used);
    return { used, seats: most };
  };

  const stopPoll = () => {
    if (poll && watchers.size === 0) {
      clearInterval(poll);
      poll = null;
    }
  };

  return {
    most,
    async take(library, device, owner) {
      const res = await redis.eval(
        SEATS_TAKE_LUA,
        keys,
        [String(now()), String(HOLD_MS), String(most), library, device, owner ? '1' : '0', SEP],
      );
      if (!Array.isArray(res) || res.length < 2) return fallback.take(library, device, owner);
      const seated = Number(res[0]) === 1;
      tell(Number(res[1]));
      return seated;
    },
    async leave(library, device) {
      const res = await redis.eval(SEATS_LEAVE_LUA, keys, [String(now()), library, device, SEP]);
      if (res === null) {
        fallback.leave(library, device);
        return;
      }
      tell(Number(res));
    },
    async has(library) {
      const res = await redis.eval(SEATS_HAS_LUA, keys, [String(now()), library, SEP]);
      if (res === null) return fallback.has(library);
      return Number(res) === 1;
    },
    count,
    watch(fn) {
      watchers.add(fn);
      const unsubFallback = fallback.watch(fn);
      if (!poll) {
        poll = setInterval(() => void count().catch(() => {}), pollMs);
        poll.unref();
      }
      return () => {
        watchers.delete(fn);
        unsubFallback();
        stopPoll();
      };
    },
    close() {
      if (poll) clearInterval(poll);
      poll = null;
      watchers.clear();
      fallback.close();
    },
  };
}
