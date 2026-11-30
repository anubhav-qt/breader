import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepAt, LADDER, nimRung, PRIMARY, SHRINKS } from './kimi.ts';
import { chat, CallError, type Failure, type Judge, type Msg, type Reply, type TooLong } from './nim.ts';
import { callOut, current, inFlight, partOf, passOver, signalOf, stopIfStopped, took, trace, waitFor, whatOf, whilePaused } from './jobs.ts';
import { WORK } from './lib.ts';
import { fitFor, keepFit } from './fits.ts';
import { roomForText, textDone } from './memory.ts';
import { checkBackup, onBackup, startBackup } from './backup.ts';
import { answered, cool, coolingLeft, coolingOf, jitter, limitedNow, roundOf } from './cooling.ts';
import { giveNvidia, nvidiaFree, takeNvidia } from './places.ts';
import { CODEX_FIRST, proxy } from './proxy.ts';
import { pickFor, stageOf } from './stages.ts';
import { CODEX_STAGES } from '../../shared/src/admin.ts';

/*
 * A small load balancer for the marking calls, after spoin's (a ladder of models, strongest first,
 * each cooling down on its own), cut to what NVIDIA's free API actually does:
 *
 * - No published limits, no limit headers, no daily cap seen. Forums put it at 40 to 60 requests a
 *   minute per model, far more than a book needs (one call a part), so there's no minute window.
 * - The trouble is queues (minutes before the first token), "overloaded", 504s at 300 s, and
 *   outages that last hours (Kimi K3, 9 to 11 September 2026). So every failure cools its model
 *   down, doubling with each failure in a row up to a cap (15 minutes for too many requests), with
 *   random jitter, and an answer to a call asked since the last failure resets it (cooling.ts).
 * - The top model is worth waiting for. A weaker one only takes a call when the top one is cooling
 *   for longer than `waitForTopS`, or has failed `strikesToFall` times in a row, or at once when
 *   it said too many requests. Primary rungs at the top are all "the top": equals, and the one
 *   with the fewest calls in flight takes the next.
 * - A model that says it isn't open to the key (401, 403, 404) is dropped for the run. A patient
 *   run (the marker, which never ends) asks it again an hour later instead.
 * - An empty answer or a refused request (another 4xx) is about one prompt, not the model. That
 *   call alone waits and asks again, and after EMPTY_TRIES empty answers, or one refusal, it asks
 *   again smaller, when the call comes in sizes: the book cut by a fifth, then two, then three
 *   (kimi.ts, context), keeping the parts nearest the one it's about. Kimi answers a smaller call
 *   it kept refusing whole often enough that this goes before any other model. Only at the
 *   smallest does it ask the next model on the ladder, which starts at full size again. When no
 *   model is left for it, the call fails. An answer cut off at its longest goes the same way,
 *   smaller after CUT_TRIES.
 * - A model that says the call is longer than it takes is asked again with the book cut to fit:
 *   by the share its refusal names, with room left for the answer, or by half when it names none.
 *   The cut is kept for that model and book, on disk (fits.ts), so the book's next calls start at
 *   a size that fits.
 *   A call about the whole book reads its digest instead (digest.ts).
 * - Every Balancer in a process shares each model's state (calls in flight, cooldown): they all
 *   call the same model with the same key. NVIDIA takes 12 calls at once, both models together
 *   (places.ts): a call waits for a place, and a full NVIDIA never hands calls to Codex. The harness (harness.ts) shares the cooldowns too.
 * - A `low` Balancer's calls wait while Balancer.holdLow is on. The marker turns it on while a book
 *   is being marked, so a new book's marks go before anyone's notes.
 * - Inside one of the marker's jobs (jobs.ts), a call waits while the admin page has it paused, gives
 *   up the moment the book is stopped, even mid-wait, and counts as the book's while it's out.
 * - The admin page can pick another NVIDIA model for a stage (stages.ts). That one goes first for
 *   the stage's calls, the usual ones behind it.
 * - Codex (GPT-6.1 Terra at medium, through CLIProxyAPI) is the backup, after NVIDIA's first and
 *   second. Once it takes a call because both are cooling, it keeps the calls for 10 minutes, and
 *   then NVIDIA is tried again afresh (backup.ts). A call may ask for the second model or Codex
 *   first (`lead`), as casting the voices does after wrong answers (casting.ts).
 *
 * Every call is logged to ai/work/_calls.jsonl (timings and token counts, never text), which is
 * how the numbers above get checked.
 */

export interface Rung {
  model: string;
  /** Short name for logs and the pack's "by". */
  name: string;
  extra?: Record<string, unknown>;
  maxTokens: number;
  /** Calls at once. */
  maxInFlight: number;
  /** One of the top models, sharing the calls with the others as an equal. */
  primary?: boolean;
  /** Codex, through CLIProxyAPI (proxy.ts), not NVIDIA: the backup. */
  codex?: boolean;
}

/** Codex's longest answer. */
const CODEX_MAX_TOKENS = 64_000;

/** The backup's rung: GPT-6.1 Terra on Codex, thinking at medium. */
export const codexRung = (): Rung => ({
  model: CODEX_FIRST,
  name: CODEX_FIRST,
  maxTokens: CODEX_MAX_TOKENS,
  maxInFlight: 4,
  extra: { reasoning_effort: 'medium' },
  codex: true,
});

export interface Options {
  /** How long the top models may be cooling before a weaker one takes the call. */
  waitForTopS: number;
  /** Failures in a row before a weaker one takes the call anyway. */
  strikesToFall: number;
  /** Tries for one call before it gives up. Infinity never does. */
  maxTries: number;
  /** A run that never ends: a model that refuses the key is asked again later, not dropped. */
  patient?: boolean;
  /** Calls that wait while Balancer.holdLow is on. */
  low?: boolean;
}

/** First cooldown and cap, in seconds, per kind of failure. */
const COOL: Record<Failure, [number, number]> = {
  rate: [60, 900],
  busy: [60, 900],
  slow: [30, 600],
  empty: [0, 0],
  cut: [0, 0],
  bad: [0, 0],
  gone: [0, 0],
};

/** Empty answers one call takes from a model before it asks another, and the first wait between them. */
const EMPTY_TRIES = 3;
const CUT_TRIES = 2;
const EMPTY_WAIT_S = 20;
/** How long a patient run leaves a model that refused the key. */
const GONE_S = 3600;

interface State {
  name: string;
  inFlight: number;
  /** It refused the key: off for the run, or cooling until it's asked again when patient. */
  gone: boolean;
}

/** Times one call is cut to fit a model before that model is passed over for it. */
const FIT_TRIES = 6;
/** Of what a model says it takes, the share a cut-to-fit call fills: the rest is the answer's. */
const FIT_ROOM = 0.85;

/** How far to cut a call a model said is too long. */
function cutFor(tooLong: TooLong): number {
  if (tooLong.ratio === null) return 0.5;
  return tooLong.ratio * FIT_ROOM;
}

/** Whether a model has a place for one more call: its own, and NVIDIA's when it's NVIDIA's. */
function hasPlace(r: Rung): boolean {
  if (stateOf(r).inFlight >= r.maxInFlight) return false;
  if (r.codex) return true;
  return nvidiaFree();
}

/** Takes a place on the model, in the same tick it was seen free. */
function takePlace(r: Rung) {
  stateOf(r).inFlight++;
  if (!r.codex) takeNvidia();
}

function givePlace(r: Rung) {
  stateOf(r).inFlight--;
  if (!r.codex) giveNvidia();
}

/** Each model's state, by model, shared by every Balancer in the process. */
const STATES = new Map<string, State>();
const stateOf = (r: Rung): State => {
  let s = STATES.get(r.model);
  if (!s) {
    s = { name: r.name, inFlight: 0, gone: false };
    STATES.set(r.model, s);
  }
  return s;
};

/** Whether every NVIDIA rung is cooling or refusing the key: down, not just turning one call away. */
function nvidiaDown(ladder: Rung[], now: number): boolean {
  const nvidia = ladder.filter((r) => !r.codex);
  return nvidia.every((r) => {
    return stateOf(r).gone || coolingLeft(r.model, now) > 0;
  });
}

/** The ladder with Codex's rung last, when there's a proxy; first, as the one top rung, while it has the calls. */
export function withBackup(ladder: Rung[], now: number): Rung[] {
  if (!proxy()) return ladder;
  if (!onBackup(now)) return [...ladder, codexRung()];
  return codexAhead(ladder);
}

/** The ladder's second model at the top, alone; the first behind it, then the rest. */
export function secondAhead(ladder: Rung[]): Rung[] {
  if (ladder.length < 2) return ladder;
  const [first, second, ...rest] = ladder;
  return [{ ...second, primary: true }, { ...first, primary: false }, ...rest];
}

/** Codex at the top, the ladder's models behind it. */
function codexAhead(ladder: Rung[]): Rung[] {
  if (!proxy()) return ladder;
  return [{ ...codexRung(), primary: true }, ...ladder.map((r) => ({ ...r, primary: false }))];
}

export interface Answer {
  reply: Reply;
  rung: Rung;
  tries: number;
}

/**
 * A call that comes in sizes: the share of the book it keeps, 1 for the whole of it (kimi.ts,
 * keptParts), and whether the whole book fits the model it goes to. A whole-book step reads the
 * book's digest once it doesn't (digest.ts).
 */
export type Sized = ((keep: number, fits: boolean) => Msg[] | Promise<Msg[]>) & {
  /** What a call that doesn't fit waits for before it's built: the book's digest (digest.ts, wholeBook). */
  ready?: () => Promise<void>;
};

const LOG = join(WORK, '_calls.jsonl');

export class Balancer {
  /** While on, a `low` Balancer's calls wait before asking. Calls already out finish. */
  static holdLow = false;

  constructor(
    public ladder: Rung[],
    private opts: Options = { waitForTopS: 300, strikesToFall: 3, maxTries: 12 },
  ) {}

  /**
   * The ladder for one call: as it is now (the admin page picks the first and second models,
   * kimi.ts), with the model the page picked for the call's stage first. With no pick, a stage
   * Codex leads (CODEX_STAGES) has Codex first and NVIDIA's models behind it. A label's `lead`
   * puts the ladder's second model ('second') or Codex ('codex') first instead (casting.ts).
   */
  private ladderFor(label: Record<string, unknown>): Rung[] {
    // A balancer on the first model alone marks again what the second did (marker.ts, top): no backup.
    const again = this.ladder === PRIMARY;
    const stage = stageOf(label, again);
    const pick = pickFor(stage);
    let ladder = this.ladder;
    if (pick?.model) {
      const head: Rung = { ...nimRung(pick.model), primary: true };
      // Marking again is the picked model's alone; everything else falls back to the usual ones.
      if (again) ladder = [head];
      else ladder = [head, ...LADDER.filter((r) => r.model !== head.model).map((r) => ({ ...r, primary: false }))];
    }
    if (again) return ladder;
    if (label.lead === 'codex') return codexAhead(ladder);
    if (label.lead === 'second') return withBackup(secondAhead(ladder), Date.now());
    if (!pick?.model && stage && CODEX_STAGES.includes(stage)) return codexAhead(ladder);
    return withBackup(ladder, Date.now());
  }

  /** The top rungs: the primary ones at the start of the ladder, or just the first. */
  private static top(ladder: Rung[]): Rung[] {
    const lead = ladder.findIndex((r) => !r.primary);
    return ladder.slice(0, lead < 0 ? ladder.length : Math.max(1, lead));
  }

  /** The models refusing the key, by name, until one of them answers again. */
  static refused(): string[] {
    return [...STATES.values()].filter((s) => s.gone).map((s) => s.name);
  }

  /** The rung to call now, or how long to wait before asking again. `skip`: models this call won't ask, and why. */
  private pick(ladder: Rung[], now: number, skip: Map<string, string>): Rung | number {
    const st = stateOf;
    const usable = (r: Rung) => {
      if (skip.has(r.model)) return false;
      if (st(r).gone && !this.opts.patient) return false;
      return true;
    };
    const lead = Balancer.top(ladder);
    const top = lead.filter(usable);
    const rest = ladder.slice(lead.length).filter(usable);
    if (!top.length && !rest.length) {
      const why = ladder.map((r) => skip.get(r.model) ?? `${r.name} refuses the key`);
      throw new Error(`No model left to ask: ${why.join('; ')}.`);
    }

    const open = top.filter((r) => coolingLeft(r.model, now) === 0 && hasPlace(r));
    if (open.length) return open.reduce((a, b) => (st(b).inFlight < st(a).inFlight ? b : a));
    let wait = Infinity;
    let worthWaiting = false;
    for (const r of top) {
      const cooling = coolingLeft(r.model, now);
      // Busy with other calls isn't a failure: wait for it rather than fall.
      if (!cooling) { wait = Math.min(wait, 5000); worthWaiting = true; continue; }
      wait = Math.min(wait, cooling);
      if (this.worthWaitingFor(r, cooling, now)) worthWaiting = true;
    }
    if (!worthWaiting) {
      for (const r of rest) {
        const s = st(r);
        const cooling = coolingLeft(r.model, now);
        if (!cooling && hasPlace(r)) return r;
        if (!cooling) { wait = Math.min(wait, 5000); break; }
        wait = Math.min(wait, cooling);
      }
    }
    return Math.min(wait, 60_000);
  }

  /**
   * Whether a top model cooling for `cooling` ms is worth waiting for: not when it said too many
   * requests (the next one takes the calls at once), nor for long, nor after failing again and again.
   */
  private worthWaitingFor(r: Rung, cooling: number, now: number): boolean {
    if (limitedNow(r.model, now)) return false;
    if (cooling > this.opts.waitForTopS * 1000) return false;
    return coolingOf(r.model).strikes < this.opts.strikesToFall;
  }

  /**
   * Waits for a model free for this call, and first, for a low call, until holdLow is off. The
   * call takes its place on the model as it's picked, in the same tick, so calls waiting together
   * can't all take the last free place: the caller gives it back (chat).
   */
  private async next(ladder: () => Rung[], skip: Map<string, string>, stoppedOn: Map<string, string>): Promise<Rung> {
    for (;;) {
      await whilePaused();
      if (this.opts.low && Balancer.holdLow) {
        await waitFor(jitter(10_000));
        continue;
      }
      const now = Date.now();
      checkBackup(now);
      const rungs = ladder();
      const open = rungs.filter((x) => !stateOf(x).gone).map((x) => x.model);
      const r = this.pick(rungs, now, passOver(open, skip, stoppedOn));
      if (typeof r !== 'number') {
        if (r.codex && nvidiaDown(rungs, now)) startBackup(now);
        takePlace(r);
        return r;
      }
      await waitFor(jitter(r));
    }
  }

  /** A call asked in `round` failed: its model cools, when it's a failure that waits (cooling.ts). */
  private cool(r: Rung, e: CallError, round: number) {
    if (e.kind === 'gone') {
      stateOf(r).gone = true;
      if (this.opts.patient) coolingOf(r.model).until = Date.now() + jitter(GONE_S) * 1000;
      return;
    }
    const [base, cap] = COOL[e.kind];
    if (!base) return;
    cool(r.model, { base, cap, limited: e.kind === 'rate', retryAfterS: e.retryAfterS }, round);
  }

  /**
   * One chat call on the best model free, retried across the ladder until it answers. A call
   * given in sizes is asked again smaller when a model keeps refusing it. `judge` checks the
   * answer as it comes in (nim.ts): one it finds no good counts as a refusal.
   */
  async chat(request: Msg[] | Sized, label: Record<string, unknown>, judge?: Judge): Promise<Answer> {
    let sized: Sized;
    if (typeof request === 'function') sized = request;
    else sized = () => request;
    const smallest = typeof request === 'function' ? SHRINKS : 0;
    const cuts = new Map<string, number>();
    const skip = new Map<string, string>();
    // The models the admin page stopped this call on: another is asked first (passOver).
    const stoppedOn = new Map<string, string>();
    const empties = new Map<string, number>();
    // How small each model is asked: each starts at full size.
    const levels = new Map<string, number>();
    // How much of the book fits each model, kept across calls when the call names its book.
    const fits = new Map<string, number>();
    const cutsToFit = new Map<string, number>();
    const book = label.book;
    let ready = false;
    for (let tries = 1; ; tries++) {
      // Holds one of the model's places from here (next): each way out below gives it back.
      const r = await this.next(() => this.ladderFor(label), skip, stoppedOn);
      const s = stateOf(r);
      const asked = roundOf(r.model);
      const level = levels.get(r.model) ?? 0;
      let fit = fits.get(r.model);
      if (fit === undefined && book !== undefined) fit = fitFor(r.model, book);
      if (fit === undefined) fit = 1;
      const keep = keepAt(level) * fit;
      if (fit < 1 && sized.ready && !ready) {
        // The book's digest is many calls of its own: it's waited for without holding a place.
        givePlace(r);
        await sized.ready();
        ready = true;
        tries--;
        continue;
      }
      await roomForText();
      let messages: Msg[];
      try {
        // Stopped while it waited for memory: its place and room go back before any text is built.
        stopIfStopped();
        messages = await sized(keep, fit >= 1);
      } catch (e) {
        textDone();
        givePlace(r);
        throw e;
      }
      const flight = callOut(r.name, r.codex ? 'Codex' : 'NVIDIA', partOf(label), whatOf(label));
      const at = new Date().toISOString();
      const call = callName(r.name, flight.what, tries);
      trace(`${call}: asked, ${percent(keep)} of the book`);
      let pause = 0;
      try {
        const signal = signalOf(flight, current()?.controller.signal);
        const reply = await inFlight(flight, () => chat(r.model, messages, { maxTokens: r.maxTokens, extra: r.extra, judge, signal, endpoint: endpointOf(r) }));
        trace(`${call}: answered in ${took(reply.secs * 1000)}, ${reply.text.length} characters`);
        answered(r.model, asked);
        s.gone = false;
        log({ at, ...label, model: r.name, ok: true, level, keep: round(keep), secs: round(reply.secs), firstS: round(reply.firstS), promptTokens: reply.promptTokens, outTokens: reply.outTokens, thinkChars: reply.thinkChars });
        return { reply, rung: r, tries };
      } catch (e) {
        if (flight.stopped && !current()?.controller.signal.aborted) {
          // Stopped from the admin page: it cools as a slow one does, and another model is asked.
          trace(`${call}: ${flight.stopped} after ${took(Date.now() - flight.since)}`);
          this.cool(r, new CallError('slow', flight.stopped), asked);
          stoppedOn.set(r.model, `${r.name} was ${flight.stopped}`);
          continue;
        }
        trace(`${call}: failed in ${took(Date.now() - flight.since)}: ${e instanceof Error ? e.message : String(e)}`);
        if (!(e instanceof CallError)) throw e;
        log({ at, ...label, model: r.name, ok: false, level, keep: round(keep), kind: e.kind, why: e.message, secs: round((Date.now() - Date.parse(at)) / 1000) });
        console.log(`    ${r.name}: ${e.kind} (${e.message.slice(0, 90)})`);
        const fitted = cutsToFit.get(r.model) ?? 0;
        if (e.tooLong && smallest > 0 && fitted < FIT_TRIES) {
          const smaller = fit * cutFor(e.tooLong);
          fits.set(r.model, smaller);
          if (book !== undefined) keepFit(r.model, book, smaller);
          cutsToFit.set(r.model, fitted + 1);
          console.log(`    ${r.name}: too long for it, asking again with ${percent(keepAt(level) * smaller)} of the book`);
        } else if (e.tooLong && smallest > 0) {
          skip.set(r.model, `${r.name} couldn't take even ${percent(keep)} of the book (${e.message.slice(0, 120)})`);
        } else if (e.kind === 'bad' || e.kind === 'empty' || e.kind === 'cut') {
          let why = `${r.name} refused it (${e.message.slice(0, 120)})`;
          let refused = true;
          if (e.kind === 'empty') {
            const n = (empties.get(r.model) ?? 0) + 1;
            empties.set(r.model, n);
            why = `${r.name} answered it empty ${n} times`;
            if (n < EMPTY_TRIES) {
              refused = false;
              pause = jitter(EMPTY_WAIT_S * 2 ** (n - 1)) * 1000;
            }
          }
          if (e.kind === 'cut') {
            const n = (cuts.get(r.model) ?? 0) + 1;
            cuts.set(r.model, n);
            why = `${r.name} ran out of room ${n} times (${e.message.slice(0, 120)})`;
            if (n < CUT_TRIES) refused = false;
          }
          if (refused && level < smallest) {
            levels.set(r.model, level + 1);
            empties.delete(r.model);
            cuts.delete(r.model);
            console.log(`    ${r.name}: asking again a size smaller (${level + 1} of ${smallest})`);
          } else if (refused) {
            skip.set(r.model, why);
          }
        } else {
          this.cool(r, e, asked);
        }
        if (tries >= this.opts.maxTries) throw new Error(`No answer after ${tries} tries; the last: ${r.name} ${e.message}`);
      } finally {
        textDone();
        givePlace(r);
        flight.end();
      }
      if (pause) await waitFor(pause);
    }
  }
}

/** Where a rung's calls go: CLIProxyAPI for Codex, NVIDIA otherwise. */
function endpointOf(r: Rung): { url: string; key: string } | undefined {
  if (!r.codex) return undefined;
  const p = proxy();
  if (!p) throw new CallError('gone', 'there’s no CLIProxyAPI for Codex');
  return { url: `${p.url}/v1/chat/completions`, key: p.apiKey };
}

/** A call as the worker's log names it: its book's title when it's a book's, the model, what for, and which try. */
function callName(model: string, what: string, tries: number): string {
  const parts: string[] = [];
  const title = current()?.title;
  if (title) parts.push(`${title}:`);
  parts.push(`call to ${model}`);
  if (what) parts.push(`(${what})`);
  if (tries > 1) parts.push(`try ${tries}`);
  return parts.join(' ');
}

const round = (n: number) => Math.round(n * 10) / 10;
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;
/** One line in the call log: timings and token counts, never text. */
export function log(entry: Record<string, unknown>) {
  try { appendFileSync(LOG, `${JSON.stringify(entry)}\n`); } catch { /* logging never stops a run */ }
}
