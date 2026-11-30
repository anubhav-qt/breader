import { nimAlias } from '../../shared/src/admin.ts';
import { whenBackupEnds } from './backup.ts';
import { accountOf } from './proxy.ts';

/*
 * Each model's backoff ("Exponential backoff and jitter", AWS), one for the whole process: the
 * balancer's calls (balancer.ts) and the harness's chats (harness.ts) ask the same models with the
 * same keys, so a model that says too many requests to one says it to all.
 *
 * - A failure that waits (too many requests, busy, slow) cools its model: the first wait doubling
 *   with each failure in a row, with random jitter, and never longer than the cap. The doubling
 *   stops at two thirds of the cap, so the jitter's top (one and a half times) lands on the cap.
 * - A wait the model names itself (Retry-After) is kept, with a little jitter, up to the cap.
 * - Calls out together that fail together fail for one reason: only the first counts. Each call
 *   takes the model's round as it's asked; a failure counts only in the round it was asked in, and
 *   starts the next.
 * - An answer clears the backoff only in the round it was asked in. One asked before the last
 *   failure says nothing about the model now, so the calls waiting don't all rush back.
 */

export interface Cooling {
  /** Failures in a row. */
  strikes: number;
  /** When it may be asked again. */
  until: number;
  /** Counted failures so far: what a call takes as it's asked (roundOf). */
  round: number;
  /** Its last failure was too many requests: the other model takes the calls at once. */
  limited: boolean;
}

/** By the harness's name for the model (keyOf). */
const COOLING = new Map<string, Cooling>();

/**
 * One name for a model, whoever asks it: the balancer names an NVIDIA model by its id (nvidia/…),
 * the harness by its alias (nim-…, nimAlias). Codex's are gpt-… in both.
 */
function keyOf(model: string): string {
  if (model.startsWith('nim-')) return model;
  if (accountOf(model) === 'Codex') return model;
  return nimAlias(model);
}

export function coolingOf(model: string): Cooling {
  const key = keyOf(model);
  let c = COOLING.get(key);
  if (!c) {
    c = { strikes: 0, until: 0, round: 0, limited: false };
    COOLING.set(key, c);
  }
  return c;
}

/** Half to one and a half times n. */
export const jitter = (n: number) => n * (0.5 + Math.random());

/** A wait after `strikes` failures in a row: `base` doubling with each, with jitter, never over `cap`. */
export function backoffS(strikes: number, base: number, cap: number): number {
  const middle = Math.min(cap / 1.5, base * 2 ** (strikes - 1));
  return jitter(middle);
}

/** The round a call is asked in: keep it, and hand it back with what came of the call. */
export function roundOf(model: string): number {
  return coolingOf(model).round;
}

export interface Failure {
  /** First wait and cap, in seconds. */
  base: number;
  cap: number;
  /** Too many requests. */
  limited: boolean;
  /** The wait the model named (Retry-After), in seconds: a little jitter is added. */
  retryAfterS?: number;
  /** A wait already known and jittered, in seconds: kept as it is. */
  waitS?: number;
}

/**
 * A call asked in `round` failed in a way that waits. Counted only in the round it was asked in;
 * one asked in an earlier round was out when the model first failed, and changes nothing. With no
 * round it always counts. Says whether it counted.
 */
export function cool(model: string, f: Failure, round?: number): boolean {
  const c = coolingOf(model);
  if (round !== undefined && round !== c.round) return false;
  c.round++;
  c.strikes++;
  c.limited = f.limited;
  let secs = backoffS(c.strikes, f.base, f.cap);
  if (f.retryAfterS) secs = f.retryAfterS + Math.random() * 10;
  if (f.waitS) secs = f.waitS;
  secs = Math.min(f.cap, secs);
  c.until = Date.now() + secs * 1000;
  return true;
}

/** A call asked in `round` answered: the model is well again, if nothing failed since it was asked. */
export function answered(model: string, round: number) {
  const c = coolingOf(model);
  if (round !== c.round) return;
  c.strikes = 0;
  c.until = 0;
  c.limited = false;
}

/** How long a model is still cooling, in ms: 0 when it may be asked. */
export function coolingLeft(model: string, now: number): number {
  return Math.max(0, coolingOf(model).until - now);
}

/** Whether a model is cooling because it said too many requests. */
export function limitedNow(model: string, now: number): boolean {
  const c = coolingOf(model);
  return c.limited && c.until > now;
}

/** NVIDIA's models start again afresh, as if they had never failed. */
export function forgetNvidia() {
  for (const [model, c] of COOLING) {
    if (accountOf(model) !== 'NVIDIA') continue;
    c.strikes = 0;
    c.until = 0;
    c.limited = false;
    // A new round, so what comes back from calls out before this changes nothing.
    c.round++;
  }
}

/** When Codex's window ends, NVIDIA's models are tried again afresh (backup.ts). */
whenBackupEnds(forgetNvidia);
