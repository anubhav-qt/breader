import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * What each book the marker is working on is doing right now, for the admin page: the calls it has
 * out, the model and account they're on, the parts being done, and what it printed. Every call for
 * a book is made inside its job (marker.ts, start), so the balancer and the harness find it without
 * being told.
 *
 * The admin page can pause the marker, or one of its tasks: calls wait before they're asked
 * (whilePaused), and the ones out finish. It can stop a book: its job's signal aborts, so calls
 * waiting give up and calls out are cut off (Stopped).
 */

export interface LogLine {
  at: string;
  text: string;
  bad?: boolean;
}

export interface JobCtx {
  key: string;
  /** The book file's SHA-256, for the stages the admin page picked for it (stages.ts). */
  id?: string;
  title: string;
  /** Its task, which the admin page can pause by itself. */
  group: string;
  controller: AbortController;
  /** Calls out now, and how many of them for each part. */
  calls: number;
  parts: Map<number, number>;
  /** Who the last call went to. */
  model: string | null;
  account: string | null;
  /** What it printed, oldest first. */
  log: LogLine[];
}

/** How many lines of each job's log are kept. */
export const LOG_KEPT = 40;
const PAUSED_LOOK_MS = 2_000;

const store = new AsyncLocalStorage<JobCtx>();

export function newJob(key: string, title: string, group: string, id?: string): JobCtx {
  return { key, id, title, group, controller: new AbortController(), calls: 0, parts: new Map(), model: null, account: null, log: [] };
}

/** Runs `fn` as the job's: every call it makes, however deep, counts as the job's. */
export const runIn = <T>(job: JobCtx, fn: () => Promise<T>): Promise<T> => store.run(job, fn);
export const current = () => store.getStore();

/** Thrown in a job the admin page stopped. */
export class Stopped extends Error {
  constructor() {
    super('stopped from the admin page');
  }
}

/** Throws when the job this runs in was stopped. */
export function stopIfStopped() {
  if (current()?.controller.signal.aborted) throw new Stopped();
}

/** The admin page's pause: everything, or some tasks by themselves. */
export const pauses = { all: false, groups: new Set<string>() };

export function paused(group: string | undefined): boolean {
  if (pauses.all) return true;
  if (!group) return false;
  return pauses.groups.has(group);
}

/** Waits `ms`. A job stopped meanwhile gives up at once, not when the wait would have ended. */
export function waitFor(ms: number): Promise<void> {
  const signal = current()?.controller.signal;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Stopped());
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Waits while the job's task is paused, and gives up when it's stopped. */
export async function whilePaused() {
  for (;;) {
    stopIfStopped();
    if (!paused(current()?.group)) return;
    await waitFor(PAUSED_LOOK_MS);
  }
}

/**
 * A call out now, for the admin page's heartbeat (health.ts) and the marker's saved state when it
 * stops: whose, on which model, what for, since when, and how much has streamed back. Counts only,
 * never the text: a book's words stay out of every log.
 */
export interface Flight {
  /** Its own name in this process, for the admin page to stop it by. */
  key: string;
  job: JobCtx | null;
  model: string;
  account: string;
  /** What it's for: a part, a digest's first part, or the step. */
  what: string;
  since: number;
  /** When the first and the latest streamed piece came, null before any. */
  firstAt: number | null;
  lastAt: number | null;
  /** Characters of answer and of thinking so far. */
  chars: number;
  think: number;
  /** False for a call whose stream isn't counted (Codex in the harness): its zeros mean nothing. */
  counted: boolean;
  /** Aborts the call when the admin page stops it (stopCall), and why it did, null till then. */
  stopper: AbortController;
  stopped: string | null;
  /** Says it's back: the job's counts go down and it leaves `flights`. */
  end: () => void;
}

/** Every call out now. */
export const flights = new Set<Flight>();
let flightsMade = 0;

/**
 * Stops the call out named `key`, for the admin page: the call fails, its model cools a while,
 * and its step asks again, another model first when there is one. False when it's back already.
 */
export function stopCall(key: string, why: string): boolean {
  for (const f of flights) {
    if (f.key !== key) continue;
    f.stopped = why;
    f.stopper.abort();
    return true;
  }
  return false;
}

/** The signal a call is made with: its own stopper's, and the job's when there is one. */
export function signalOf(flight: Flight, job?: AbortSignal): AbortSignal {
  if (!job) return flight.stopper.signal;
  return AbortSignal.any([flight.stopper.signal, job]);
}

/**
 * The models a call passes over, and why: `skip`, and those it was stopped on, while any of `ids`
 * is left to ask. A call stopped on the last one left asks it again.
 */
export function passOver(ids: string[], skip: Map<string, string>, stoppedOn: Map<string, string>): Map<string, string> {
  const both = new Map([...skip, ...stoppedOn]);
  if (ids.some((id) => !both.has(id))) return both;
  return skip;
}

const flightStore = new AsyncLocalStorage<Flight>();

/** Runs `fn` as the flight's call, so the stream it reads counts into it (streamed). */
export const inFlight = <T>(flight: Flight, fn: () => T): T => flightStore.run(flight, fn);

/** Counts a streamed piece into the call this runs in, if any. */
export function streamed(chars: number, think: number) {
  const flight = flightStore.getStore();
  if (!flight) return;
  if (!chars && !think) return;
  const now = Date.now();
  if (flight.firstAt === null) flight.firstAt = now;
  flight.lastAt = now;
  flight.chars += chars;
  flight.think += think;
}

/**
 * Counts a call out, for the job it runs in when there is one (for part `part` when it's one
 * part's), and gives back its flight: `end()` says it's back.
 */
export function callOut(model: string, account: string, part: number | null, what = '', counted = true): Flight {
  const job = current() ?? null;
  flightsMade++;
  const flight: Flight = {
    key: `${process.pid}.${flightsMade}`,
    job,
    model,
    account,
    what,
    since: Date.now(),
    firstAt: null,
    lastAt: null,
    chars: 0,
    think: 0,
    counted,
    stopper: new AbortController(),
    stopped: null,
    end: () => {},
  };
  flights.add(flight);
  if (job) {
    job.calls++;
    job.model = model;
    job.account = account;
    if (part !== null) job.parts.set(part, (job.parts.get(part) ?? 0) + 1);
  }
  let ended = false;
  flight.end = () => {
    if (ended) return;
    ended = true;
    flights.delete(flight);
    if (!job) return;
    job.calls--;
    if (part === null) return;
    const n = (job.parts.get(part) ?? 1) - 1;
    if (n > 0) job.parts.set(part, n);
    else job.parts.delete(part);
  };
  return flight;
}

/** What a call is for, from its label, for the logs: "part 12", "digest from part 40", or "". */
export function whatOf(label: Record<string, unknown>): string {
  for (const k of ['part', 'digest', 'music', 'notes']) {
    const v = label[k];
    if (typeof v !== 'number') continue;
    if (k === 'part') return `part ${v}`;
    if (k === 'digest') return `digest from part ${v}`;
    return `${k} ${v}`;
  }
  return '';
}

/** The part a call is about, from its label (mark.ts part, music.ts music, notes.ts notes), or null. */
export function partOf(label: Record<string, unknown>): number | null {
  for (const k of ['part', 'music', 'notes']) {
    const v = label[k];
    if (typeof v === 'number') return v;
  }
  return null;
}

const TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} /;
const BAD = /fail|no answer|refus|error|couldn|can’t|can't|stopped|garbled|out of room/i;

/** Text cut to at most `n` characters without splitting an emoji in two. */
export function cut(text: string, n: number): string {
  if (text.length <= n) return text;
  let end = n;
  const last = text.charCodeAt(end - 1);
  // The first half of a pair: the pair goes whole or not at all.
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end);
}

/** A time as the logs say it: 45s, 2m 10s, 1h 3m. */
export function took(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

/**
 * A line for the worker's log alone (docker compose logs worker), not the book's log on the admin
 * page: each call's start and end, which would bury the steps there.
 */
export function trace(line: string) {
  const at = new Date().toISOString().slice(0, 19).replace('T', ' ');
  process.stdout.write(`${at} ${line}\n`);
}

/** A line printed while a job runs, into its log: without the time and the book's title, which the page shows already. */
export function note(job: JobCtx, line: string) {
  let text = line.replace(TIME, '').trim();
  if (text.startsWith(`${job.title}: `)) text = text.slice(job.title.length + 2);
  if (!text) return;
  const entry: LogLine = { at: new Date().toISOString(), text: cut(text, 300) };
  if (BAD.test(text)) entry.bad = true;
  job.log.push(entry);
  if (job.log.length > LOG_KEPT) job.log.splice(0, job.log.length - LOG_KEPT);
}
