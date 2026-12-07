import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { PANEL_ROUND } from '../panels/round.ts';
import { busyError, offError, Scheduler, type Job, type Kind, type Payload, type Runner, type Stats } from './scheduler.ts';
import { frame, unframe, type Answered, type Done, type Info, type Run, type Submit } from './wire.ts';

/*
 * The API's side of the engines (ADR 0002, ADR 0008): each engine owns its own Scheduler (serve.ts),
 * so multiple API copies submit jobs over HTTP (/v1/submit) without colliding on worker slots.
 * Every 2 seconds each copy asks each engine how it is (its workers, memory, queue stats); one that
 * doesn't answer is down until it does.
 *
 * Fallback engines (ENGINE_FALLBACK_URLS, ADR 0004: Modal, which stops when nobody asks it
 * anything) are on call: a job goes to them only when every engine at ENGINE_URLS is down or
 * turns it away as busy. They're asked nothing until a job comes, and nothing again once they've
 * been quiet a while, so they can stop.
 */

export type { Job, Kind, Stats } from './scheduler.ts';
export { busyError, offError } from './scheduler.ts';

export interface Result {
  head: Done;
  bytes: Uint8Array;
}

export interface Engine {
  run(job: Job): Promise<Result>;
  waiting(kind: Kind, who?: string): number;
  /** No engine up, or every one short of memory. */
  readonly short: boolean;
  /** The panel model's round on an engine that has it, or null. */
  panels(): number | null;
  /** How much of a voice's files an engine has. */
  progress(voice: string): Promise<{ loaded: number; total: number }>;
  stats(): Stats;
  close(): Promise<void>;
}

/** How often each engine is asked how it is. */
const TICK_MS = 2_000;
/** Longer than any job: a page of a long strip, a long sentence. */
const RUN_MS = 5 * 60_000;
const ASK_MS = 1_500;

export interface HttpRunner extends Runner {
  info(h: number, waitMs?: number): Promise<Info>;
  get(h: number, path: string, waitMs?: number): Promise<unknown>;
  submit(h: number, job: Submit, bytes?: Uint8Array): Promise<Result>;
}

/** Reaches the engines over HTTP. */
export function httpRunner(urls: string[], token?: string): HttpRunner {
  const headers = (more: Record<string, string> = {}) => ({ ...more, ...(token ? { authorization: `Bearer ${token}` } : {}) });
  const base = urls.map((u) => u.replace(/\/+$/, ''));
  const get = async (h: number, path: string, waitMs = ASK_MS) => {
    const r = await fetch(`${base[h]}${path}`, { headers: headers(), signal: AbortSignal.timeout(waitMs) });
    if (!r.ok) throw new Error(`The engine answered ${r.status}.`);
    return r.json();
  };
  const send = async (h: number, path: string, body: Uint8Array<ArrayBuffer>): Promise<Result> => {
    let res: Response;
    try {
      res = await fetch(`${base[h]}${path}`, {
        method: 'POST',
        headers: headers({ 'content-type': 'application/octet-stream' }),
        body,
        signal: AbortSignal.timeout(RUN_MS),
      });
    } catch (err) {
      throw Object.assign(new Error(`The engine couldn’t be reached: ${(err as Error).message}`), { stopped: true });
    }
    if (!res.ok) throw Object.assign(new Error(`The engine answered ${res.status}.`), { stopped: res.status >= 500 });
    const { head, bytes } = unframe<Answered>(new Uint8Array(await res.arrayBuffer()));
    if (!head.ok) {
      const err = new Error(head.error);
      if (head.stopped) Object.assign(err, { stopped: true });
      if (head.busy) Object.assign(err, { busy: true });
      if (head.off) Object.assign(err, { off: true });
      throw err;
    }
    return { head, bytes } satisfies Result;
  };
  return {
    get,
    info: (h, waitMs) => get(h, '/v1/info', waitMs) as Promise<Info>,
    run(h, slot, payload, drop) {
      const p = payload as Payload & { ask: Run['ask'] };
      return send(h, '/v1/run', frame({ slot, drop, ask: p.ask } satisfies Run, p.bytes));
    },
    submit(h, job, bytes) {
      return send(h, '/v1/submit', frame(job, bytes));
    },
    stop(h, slot) {
      void fetch(`${base[h]}/v1/stop`, { method: 'POST', headers: headers({ 'content-type': 'application/json' }), body: JSON.stringify({ slot }), signal: AbortSignal.timeout(ASK_MS) }).catch(() => {});
    },
  };
}

export interface EngineTimes {
  /** How often an engine is asked how it is. */
  tickMs?: number;
  /** A fallback engine quiet this long, nothing running or waiting, is asked nothing more. */
  restAfterMs?: number;
  /** How long a fallback engine may take to start and answer. */
  wakeMs?: number;
  /** After a fallback engine didn't wake, jobs are turned away this long before it's tried again. */
  retryMs?: number;
}

/** A fallback engine rests after this long quiet: Modal stops its container a little after (infra/modal). */
const REST_AFTER_MS = 2 * 60_000;
/** Modal starting a container, and the engine in it loading. */
const WAKE_MS = 90_000;
const RETRY_MS = 60_000;

/** Whether a job was turned away for want of an engine, rather than failing on one. */
export function turnedAway(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { off?: boolean; busy?: boolean };
  if (e.off) return true;
  if (e.busy) return true;
  return false;
}

/** The engines at `urls`. On call: asked only while jobs come, woken by the first. */
function engineAt(urls: string[], token: string | undefined, onCall: boolean, times: EngineTimes): Engine {
  const tickMs = times.tickMs ?? TICK_MS;
  const restAfterMs = times.restAfterMs ?? REST_AFTER_MS;
  const wakeMs = times.wakeMs ?? WAKE_MS;
  const retryMs = times.retryMs ?? RETRY_MS;
  const runner = httpRunner(urls, token);

  const infos: Array<Info | null> = urls.map(() => null);
  const legacy: Array<Scheduler | null> = urls.map(() => null);
  const up: boolean[] = urls.map(() => false);
  const inFlight: number[] = urls.map(() => 0);
  // What each engine last said of the panel model. An engine on call that hasn't said yet is taken
  // to have the round this release ships, as its image is this release's (infra/modal).
  const rounds: Array<number | null> = urls.map(() => (onCall ? PANEL_ROUND : null));
  const localLines: Record<Kind, Map<string, number>> = { live: new Map(), panel: new Map() };
  let timer: NodeJS.Timeout | null = null;
  let awake = false;
  let waking: Promise<void> | null = null;
  let lastUsed = 0;
  let failedAt = -Infinity;
  let running = 0;

  function bumpLine(kind: Kind, who: string, delta: number) {
    const map = localLines[kind];
    const next = (map.get(who) ?? 0) + delta;
    if (next <= 0) map.delete(who);
    else map.set(who, next);
  }

  function isLow(info: Info): boolean {
    if (info.scheduler) return info.scheduler.low;
    return info.freeMb < info.lowMb;
  }

  function legacyFor(h: number): Scheduler {
    let sc = legacy[h];
    if (!sc) {
      sc = new Scheduler(
        {
          run: (_host, slot, payload, drop) => runner.run(h, slot, payload, drop),
          stop: (_host, slot) => runner.stop(h, slot),
        },
        {
          hosts: 1,
          onLow: (_host, low, free) => {
            if (low) log.warn({ engine: urls[h], freeMb: Math.round(free) }, 'engine short of memory: only live reading starts there');
            else log.info({ engine: urls[h], freeMb: Math.round(free) }, 'engine has memory again');
          },
        },
      );
      legacy[h] = sc;
    }
    return sc;
  }

  function loadOf(h: number): number {
    const sc = infos[h]?.scheduler;
    if (sc) return sc.busy + sc.waiting.live + sc.waiting.panel + inFlight[h];
    const old = legacy[h];
    if (old) {
      const st = old.stats();
      return (st.engines[0]?.busy ?? 0) + st.waiting.live + st.waiting.panel;
    }
    return inFlight[h];
  }

  async function ask(h: number, waitMs?: number) {
    try {
      const info = await runner.info(h, waitMs);
      if (!up[h]) log.info({ engine: urls[h], workers: info.workers, panelWorkers: info.panelWorkers, threads: info.threads, budgetMb: info.budgetMb, panels: info.panels }, 'engine up');
      up[h] = true;
      infos[h] = info;
      rounds[h] = info.panels;
      if (info.scheduler) {
        // Upgraded to an engine with its own /v1/submit scheduler; stop using the local fallback.
        if (legacy[h]) {
          legacy[h]!.host(0, null);
          legacy[h] = null;
        }
      } else {
        // Older engine (e.g. Modal before redeploy): keep scheduling locally over /v1/run.
        legacyFor(h).host(0, info);
      }
    } catch (err) {
      if (up[h]) log.warn({ engine: urls[h], err: (err as Error).message }, 'engine down');
      up[h] = false;
      infos[h] = null;
      legacy[h]?.host(0, null);
      if (!onCall) rounds[h] = null;
    }
  }
  const askAll = (waitMs?: number) => Promise.all(urls.map((_, h) => ask(h, waitMs)));

  function waitingTotal(kind: Kind): number {
    let total = 0;
    for (let h = 0; h < urls.length; h++) {
      const sc = infos[h]?.scheduler;
      if (sc) total += sc.waiting[kind];
      else if (legacy[h]) total += legacy[h]!.waiting(kind);
    }
    return total;
  }

  function quiet(): boolean {
    if (running > 0) return false;
    if (waitingTotal('live') > 0) return false;
    if (waitingTotal('panel') > 0) return false;
    return Date.now() - lastUsed >= restAfterMs;
  }

  /** Asked nothing more: its engines are taken as down, and it may stop. */
  function rest() {
    if (timer) clearInterval(timer);
    timer = null;
    awake = false;
    for (const [h] of urls.entries()) {
      up[h] = false;
      infos[h] = null;
      legacy[h]?.host(0, null);
    }
    log.info({ engines: urls.length }, 'fallback engines resting');
  }

  async function tick() {
    await askAll();
    if (onCall && awake && quiet()) rest();
  }

  function watch() {
    timer = setInterval(() => void tick(), tickMs);
    timer.unref();
  }

  async function wakeUp() {
    log.info({ engines: urls.length }, 'waking the fallback engines');
    await askAll(wakeMs);
    if (!up.some(Boolean)) {
      failedAt = Date.now();
      log.warn({ engines: urls.length }, 'the fallback engines didn’t wake');
      return;
    }
    awake = true;
    watch();
  }

  /** Woken, unless it failed to wake a moment ago. */
  async function wake() {
    if (awake) return;
    if (Date.now() - failedAt < retryMs) return;
    // Jobs that come while it wakes wait on the same waking.
    if (!waking) waking = wakeUp();
    try {
      await waking;
    } finally {
      waking = null;
    }
  }

  if (!onCall) {
    void askAll();
    watch();
  }

  function candidatesFor(kind: Kind): number[] {
    const alive: number[] = [];
    for (let h = 0; h < urls.length; h++) {
      if (up[h] && infos[h]) alive.push(h);
    }
    if (!alive.length) return [];
    let pool = alive;
    if (kind === 'panel') {
      const withPanels = alive.filter((h) => infos[h]!.panels !== null);
      if (withPanels.length) pool = withPanels;
      pool = pool.filter((h) => !isLow(infos[h]!));
    }
    return pool.sort((a, b) => loadOf(a) - loadOf(b));
  }

  async function run(job: Job): Promise<Result> {
    lastUsed = Date.now();
    if (onCall) await wake();
    if (!up.some(Boolean)) throw offError('No engine is running just now.');
    const order = candidatesFor(job.kind);
    if (!order.length) throw busyError('The server is short of memory.');

    running += 1;
    bumpLine(job.kind, job.who, 1);
    try {
      const payload = (await job.body()) as Payload & { ask: Submit['ask'] };
      const head: Submit = { kind: job.kind, who: job.who, model: job.model, ask: payload.ask };
      let lastTurnedAway: unknown = null;
      for (const h of order) {
        const info = infos[h];
        if (!info) continue;
        inFlight[h] += 1;
        try {
          if (info.scheduler) {
            return await runner.submit(h, head, payload.bytes);
          }
          return (await legacyFor(h).run({ kind: job.kind, who: job.who, model: job.model, body: () => payload })) as Result;
        } catch (err) {
          if (turnedAway(err)) {
            lastTurnedAway = err;
            continue;
          }
          throw err;
        } finally {
          inFlight[h] -= 1;
        }
      }
      throw lastTurnedAway ?? busyError('The engine is busy.');
    } finally {
      bumpLine(job.kind, job.who, -1);
      running -= 1;
      lastUsed = Date.now();
    }
  }

  return {
    run,
    waiting(kind, who) {
      if (who !== undefined) return localLines[kind].get(who) ?? 0;
      return waitingTotal(kind);
    },
    get short() {
      // Resting, it isn't short: a job wakes it.
      if (onCall && !awake) return false;
      const alive = infos.filter((i): i is Info => i !== null);
      return alive.every(isLow);
    },
    panels: () => rounds.find((r) => r !== null) ?? null,
    async progress(voice) {
      const h = up.findIndex(Boolean);
      if (h < 0) return { loaded: 0, total: 0 };
      return (await runner.get(h, `/v1/progress?voice=${encodeURIComponent(voice)}`)) as { loaded: number; total: number };
    },
    stats() {
      let waitLive = 0;
      let waitPanel = 0;
      let doneLive = 0;
      let donePanel = 0;
      const engines = infos.map((info, h) => {
        const sc = info?.scheduler;
        if (sc) {
          waitLive += sc.waiting.live;
          waitPanel += sc.waiting.panel;
          doneLive += sc.done.live;
          donePanel += sc.done.panel;
          return {
            up: true,
            workers: info.workers,
            started: sc.started,
            busy: sc.busy,
            heldMb: sc.heldMb,
            budgetMb: info.budgetMb,
            freeMb: Math.round(info.freeMb),
            low: sc.low,
            speed: info.speed ?? null,
            models: sc.models,
          };
        }
        const old = legacy[h]?.stats();
        const oe = old?.engines[0];
        if (old) {
          waitLive += old.waiting.live;
          waitPanel += old.waiting.panel;
          doneLive += old.done.live;
          donePanel += old.done.panel;
        }
        return {
          up: info !== null,
          workers: info?.workers ?? 0,
          started: oe?.started ?? 0,
          busy: oe?.busy ?? 0,
          heldMb: oe?.heldMb ?? 0,
          budgetMb: info?.budgetMb ?? 0,
          freeMb: Math.round(info?.freeMb ?? 0),
          low: info ? isLow(info) : false,
          speed: info?.speed ?? null,
          models: oe?.models ?? [],
        };
      });
      return {
        engines,
        waiting: { live: waitLive, panel: waitPanel },
        done: { live: doneLive, panel: donePanel },
      };
    },
    async close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/** Jobs to `primary`, and to `fallback` only when every primary engine is down or turns them away. */
export function withFallback(primary: Engine, fallback: Engine): Engine {
  function primaryUp(): boolean {
    return primary.stats().engines.some((e) => e.up);
  }

  return {
    async run(job) {
      try {
        return await primary.run(job);
      } catch (err) {
        if (!turnedAway(err)) throw err;
        log.debug({ kind: job.kind, err: (err as Error).message }, 'a job goes to the fallback engines');
        return fallback.run(job);
      }
    },
    waiting: (kind, who) => primary.waiting(kind, who) + fallback.waiting(kind, who),
    get short() {
      if (!primary.short) return false;
      return fallback.short;
    },
    panels() {
      const round = primary.panels();
      if (round !== null) return round;
      return fallback.panels();
    },
    progress(voice) {
      if (primaryUp()) return primary.progress(voice);
      return fallback.progress(voice);
    },
    stats() {
      const a = primary.stats();
      const b = fallback.stats();
      return {
        engines: [...a.engines, ...b.engines],
        waiting: { live: a.waiting.live + b.waiting.live, panel: a.waiting.panel + b.waiting.panel },
        done: { live: a.done.live + b.done.live, panel: a.done.panel + b.done.panel },
      };
    },
    async close() {
      await primary.close();
      await fallback.close();
    },
  };
}

/** The engines at ENGINE_URLS, with those at ENGINE_FALLBACK_URLS on call behind them; null with neither. */
export function makeEngine(env: Pick<Env, 'ENGINE_URLS' | 'ENGINE_FALLBACK_URLS' | 'ENGINE_TOKEN'>, times: EngineTimes = {}): Engine | null {
  let primary: Engine | null = null;
  if (env.ENGINE_URLS.length) primary = engineAt(env.ENGINE_URLS, env.ENGINE_TOKEN, false, times);
  let fallback: Engine | null = null;
  if (env.ENGINE_FALLBACK_URLS.length) fallback = engineAt(env.ENGINE_FALLBACK_URLS, env.ENGINE_TOKEN, true, times);
  if (!fallback) return primary;
  if (!primary) return fallback;
  return withFallback(primary, fallback);
}
