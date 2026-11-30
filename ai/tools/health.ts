import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { CallNow, MarkerBeat, MarkerStop, StoppedBook, Trouble } from '../../shared/src/health.ts';
import { cut, flights, type Flight, type JobCtx } from './jobs.ts';
import { memory } from './memory.ts';

/*
 * The marker's own health, for the admin page (shared/src/health.ts): what keeps failing, the
 * calls out now, how long the event loop was held up, and what it was doing when it stopped.
 * A failure is said in the worker's log when it starts, when its reason changes, every
 * REMIND_MS while it goes on, and when it works again; never quietly dropped.
 */

/** How often a failure that goes on is said again in the worker's log. */
const REMIND_MS = 5 * 60_000;
/** How long a failure's reason may be. */
const WHY_KEPT = 500;

interface Kept extends Trouble {
  /** When it was last said in the log. */
  said: number;
}

const troubles = new Map<string, Kept>();

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

/** `where` failed: kept for the heartbeat, and said in the worker's log. */
export function failed(where: string, e: unknown) {
  const message = cut(messageOf(e), WHY_KEPT);
  const now = Date.now();
  const at = new Date(now).toISOString();
  const was = troubles.get(where);
  if (!was) {
    troubles.set(where, { where, message, since: at, at, times: 1, said: now });
    console.error(`${stamp()} ${where} failed: ${message}`);
    return;
  }
  was.times++;
  was.at = at;
  if (was.message !== message) {
    was.message = message;
    was.said = now;
    console.error(`${stamp()} ${where} failed (${was.times} in a row): ${message}`);
    return;
  }
  if (now - was.said >= REMIND_MS) {
    was.said = now;
    console.error(`${stamp()} ${where} still failing (${was.times} in a row): ${message}`);
  }
}

/** `where` worked: a failure it had is over. */
export function worked(where: string) {
  const was = troubles.get(where);
  if (!was) return;
  troubles.delete(where);
  console.error(`${stamp()} ${where} works again, after ${was.times} failures`);
}

/** What keeps failing now, the oldest first. */
export function troublesNow(): Trouble[] {
  const out: Trouble[] = [];
  for (const t of troubles.values()) {
    out.push({ where: t.where, message: t.message, since: t.since, at: t.at, times: t.times });
  }
  return out;
}

/** For tests: forgets every failure. */
export function clearTroubles() {
  troubles.clear();
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** A call out as the admin page sees it. `stepOf` gives a book's step now. */
export function callView(f: Flight, stepOf: (job: JobCtx) => string | null): CallNow {
  let step: string | null = null;
  if (f.job) step = stepOf(f.job);
  return {
    key: f.key,
    id: f.job?.id ?? null,
    book: f.job?.title ?? null,
    task: f.job?.group ?? null,
    step,
    model: f.model,
    account: f.account,
    what: f.what,
    since: new Date(f.since).toISOString(),
    firstAt: iso(f.firstAt),
    lastAt: iso(f.lastAt),
    chars: f.chars,
    think: f.think,
    counted: f.counted,
  };
}

/** Every call out now, the oldest first. */
export function callsNow(stepOf: (job: JobCtx) => string | null): CallNow[] {
  return [...flights].sort((a, b) => a.since - b.since).map((f) => callView(f, stepOf));
}

/** When this process started. */
const UP = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();

/** The event loop's delays, read and reset at each beat. */
const delays = monitorEventLoopDelay({ resolution: 20 });
delays.enable();

/** The longest the event loop was held up since the last time this was asked, in ms. */
export function lagMs(): number {
  const max = delays.max;
  delays.reset();
  // Before any delay is measured, max is a huge placeholder.
  if (!Number.isFinite(max) || max > 1e15) return 0;
  return Math.round(max / 1e6);
}

/** The heartbeat now. `liveAt` is when the live view was last written. */
export function beatNow(liveAt: number | null, stepOf: (job: JobCtx) => string | null): MarkerBeat {
  return {
    at: new Date().toISOString(),
    pid: process.pid,
    up: UP,
    lagMs: lagMs(),
    heap: memory.now(),
    liveAt: iso(liveAt),
    troubles: troublesNow(),
    calls: callsNow(stepOf),
  };
}

/** What it was doing as it stops: each book's step and log, and every call out. */
export function stopNow(why: string, books: StoppedBook[], stepOf: (job: JobCtx) => string | null): MarkerStop {
  return { at: new Date().toISOString(), why: cut(why, WHY_KEPT), pid: process.pid, up: UP, books, calls: callsNow(stepOf) };
}

/** Waits for `p`, or fails after `ms`: a write as it stops can't hold the stop up. */
export function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Keeps a stop: on disk first, then through `write` (job_runs) within `ms`, and off the disk once
 * it's there. Says whether `write` took it; one it didn't is left on disk for resendStop.
 */
export async function saveStop(stop: MarkerStop, file: string, write: (stop: MarkerStop) => Promise<unknown>, ms: number): Promise<boolean> {
  try {
    writeFileSync(file, JSON.stringify(stop));
  } catch (e) {
    console.error(`${stamp()} Couldn't keep the stop on disk: ${messageOf(e)}`);
  }
  try {
    await within(write(stop), ms, 'saving the stop');
  } catch (e) {
    console.error(`${stamp()} Couldn't save the stop in job_runs, so the next start does: ${messageOf(e)}`);
    return false;
  }
  rmSync(file, { force: true });
  return true;
}

/** A stop the last run kept on disk but couldn't write, written now; null when there was none. */
export async function resendStop(file: string, write: (stop: MarkerStop) => Promise<unknown>): Promise<MarkerStop | null> {
  if (!existsSync(file)) return null;
  const stop = JSON.parse(readFileSync(file, 'utf8')) as MarkerStop;
  await write(stop);
  rmSync(file, { force: true });
  return stop;
}
