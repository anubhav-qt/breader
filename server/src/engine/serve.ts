import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { log } from '../log.ts';
import { VOICES as BUILT_IN } from '@breader/shared/voices';
import { isSpeechModel, makeFiles, VOICES } from '../speech/files.ts';
import { frame, unframe, type Answered, type Info, type Run } from './wire.ts';
import type { Answer, Body, Reply } from './worker.ts';

/*
 * An engine (ADR 0002): a service of its own, beside the API or on another machine, that runs the
 * model jobs the API's scheduler (scheduler.ts, index.ts) hands it, each on the worker thread it
 * names. It sizes its pool from its own cores and memory, fetches the voices' files it needs, holds
 * the panel model, and cuts pages into the model's windows itself, so only a page's picture travels.
 *
 *   node dist/engine/main.js      (main.ts)
 */

const MB = 1024 * 1024;

export const EngineEnv = z.object({
  ENGINE_PORT: z.coerce.number().int().default(8790),
  /** Asked of the API when set: an engine on another machine is reached over the network. */
  ENGINE_TOKEN: z.string().min(16).optional(),
  SPEECH_DIR: z.string().default('/data/voices'),
  PANEL_MODEL: z.string().optional(),
  ENGINE_WORKERS: z.coerce.number().int().min(1).max(64).optional(),
  ENGINE_THREADS: z.coerce.number().int().min(1).max(16).optional(),
  ENGINE_MEMORY_MB: z.coerce.number().int().min(256).max(1_000_000).optional(),
  ENGINE_LOW_MB: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /** Fetches every voice's files while quiet, so no reader waits on a first download (the ThinkPad: compose.yml). */
  ENGINE_FETCH_AHEAD: z.enum(['0', '1']).default('0').transform((v) => v === '1'),
});
export type EngineEnv = z.infer<typeof EngineEnv>;

/** Physical cores: ONNX Runtime gains little from a core's second thread. Logical ones if unknown. */
export function coresOf(cpuinfo?: string): number {
  try {
    const text = cpuinfo ?? readFileSync('/proc/cpuinfo', 'utf8');
    const cores = new Set<string>();
    for (const block of text.split(/\n\s*\n/)) {
      const phys = /^physical id\s*:\s*(\d+)/m.exec(block)?.[1];
      const core = /^core id\s*:\s*(\d+)/m.exec(block)?.[1];
      if (phys !== undefined && core !== undefined) cores.add(`${phys}:${core}`);
    }
    if (cores.size) return cores.size;
  } catch {
    // Not Linux: below.
  }
  return availableParallelism();
}

export interface Size {
  workers: number;
  /** How many of them may find panels at once: each runs the panel model on `threads`. */
  panelWorkers: number;
  threads: number;
  budgetMb: number;
  lowMb: number;
}

/**
 * The pool's size. Phonon reads on one thread (ADR 0005), so a worker for each core but one, left
 * for the API and the rest of the machine; how many hold a voice at once is the memory budget's
 * call (scheduler.ts). The panel model runs on `threads` (ONNX Runtime), so panels get only the
 * workers the cores fit. Models held up to half the memory free; short of memory under a quarter
 * of that, or 1 GB if less.
 */
export function sizeOf(env: Pick<EngineEnv, 'ENGINE_WORKERS' | 'ENGINE_THREADS' | 'ENGINE_MEMORY_MB' | 'ENGINE_LOW_MB'>, cores: number, freeMb: number): Size {
  const threads = env.ENGINE_THREADS ?? Math.min(4, cores);
  const workers = env.ENGINE_WORKERS ?? Math.max(1, cores - 1);
  const panelWorkers = Math.max(1, Math.floor(cores / threads));
  const budgetMb = env.ENGINE_MEMORY_MB ?? Math.max(512, Math.floor(freeMb / 2));
  const lowMb = env.ENGINE_LOW_MB ?? Math.min(1024, Math.floor(budgetMb / 4));
  return { workers, panelWorkers, threads, budgetMb, lowMb };
}

/** The panel model and its round: beside the bundle in the image (Dockerfile), or in ai/panels from the source. */
export function panelModelOf(given?: string): { file: string; round: number } | null {
  const fromSource = import.meta.url.endsWith('.ts');
  const file = given ?? fileURLToPath(new URL(fromSource ? '../../../ai/panels/model/live.onnx' : '../../panels/live.onnx', import.meta.url));
  // Checked out without Git LFS, it's a pointer of a few lines, not the model.
  if (!existsSync(file) || statSync(file).size < 1_000_000) return null;
  let round = 0;
  try {
    round = (JSON.parse(readFileSync(file.replace(/\.onnx$/, '.json'), 'utf8')) as { round: number }).round;
  } catch {
    // Unnamed, it's still the model.
  }
  return { file, round };
}

/** How many of the latest sentences the engine's speed is from. */
const SPEED_OF = 50;

/**
 * How fast Phonon reads here: seconds of sound made for each second taken, over the latest
 * sentences, so the admin page shows the speed on this machine as it is now. Null before any.
 */
export function speedMeter(keep = SPEED_OF) {
  const said: Array<{ soundS: number; tookS: number }> = [];
  return {
    add(soundS: number, tookS: number) {
      if (!(soundS > 0) || !(tookS > 0)) return;
      said.push({ soundS, tookS });
      if (said.length > keep) said.shift();
    },
    speed(): number | null {
      if (said.length === 0) return null;
      let soundS = 0;
      let tookS = 0;
      for (const s of said) {
        soundS += s.soundS;
        tookS += s.tookS;
      }
      return soundS / tookS;
    },
  };
}

/** Worker threads, by slot, each started when first given a job. */
export interface Pool {
  run(slot: number, body: Body, transfer: ArrayBuffer[], drop: string[]): Promise<Answer>;
  stop(slot: number): void;
  close(): Promise<void>;
}

export function threadPool(threads: number, file?: URL): Pool {
  const workers = new Map<number, Worker>();
  const pending = new Map<number, { w: Worker; resolve: (a: Answer) => void; reject: (e: Error) => void }>();
  /** Workers let go of while running a job: they end once it's done. */
  const leaving = new Set<Worker>();
  let next = 1;
  let closed = false;

  // Ended mid-run, ONNX Runtime's native run calls back into a thread that's gone, and the whole
  // engine aborts (seen when the API stopped mid-job), so a worker ends idle.
  function endIfIdle(w: Worker) {
    for (const p of pending.values()) if (p.w === w) return;
    leaving.delete(w);
    void w.terminate();
  }

  /** The slot's next job starts a new worker, holding nothing; this one ends once its job is done. */
  function letGo(slot: number) {
    const w = workers.get(slot);
    if (!w) return;
    workers.delete(slot);
    log.info({ slot }, 'engine worker let go');
    leaving.add(w);
    endIfIdle(w);
  }

  function start(slot: number) {
    // Bundled, this runs from dist/engine/main.js and the worker is next door; from the source too.
    const f = file ?? new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
    const w = new Worker(f, { workerData: { threads } });
    w.on('message', (r: Reply) => {
      const p = pending.get(r.id);
      if (!p) return;
      pending.delete(r.id);
      if (r.ok) p.resolve(r.answer);
      else p.reject(new Error(r.error));
      if (leaving.has(w)) endIfIdle(w);
    });
    w.on('error', (err) => log.error({ err, slot }, 'engine worker failed'));
    w.on('exit', (code) => {
      leaving.delete(w);
      if (workers.get(slot) === w) workers.delete(slot);
      for (const [id, p] of pending) {
        if (p.w !== w) continue;
        pending.delete(id);
        p.reject(Object.assign(new Error(`The engine's worker stopped (${code}).`), { stopped: true }));
      }
    });
    workers.set(slot, w);
    log.info({ slot, threads }, 'engine worker started');
    return w;
  }

  return {
    run(slot, body, transfer, drop) {
      // Stopping: the API asks again elsewhere, or here once the engine is back.
      if (closed) return Promise.reject(Object.assign(new Error('The engine is stopping.'), { stopped: true }));
      // Phonon's WebAssembly memory never goes back to the system while its thread lives, so letting
      // go of it ends the worker. Anything else it held opens again in the new one when next wanted.
      if (drop.some(isSpeechModel)) letGo(slot);
      const w = workers.get(slot) ?? start(slot);
      const id = next++;
      return new Promise<Answer>((resolve, reject) => {
        pending.set(id, { w, resolve, reject });
        try {
          w.postMessage({ id, body, drop }, transfer);
        } catch (err) {
          // Never sent, so it isn't the worker's to answer: left waiting, the worker could never end.
          pending.delete(id);
          reject(err);
        }
      });
    },
    stop(slot) {
      letGo(slot);
    },
    /** Every worker ends once its job is done. */
    async close() {
      closed = true;
      const all = [...workers.values(), ...leaving];
      workers.clear();
      const ended = Promise.all(all.map((w) => new Promise((r) => w.once('exit', r))));
      for (const w of all) {
        leaving.add(w);
        endIfIdle(w);
      }
      await ended;
    },
  };
}

type Sharp = (typeof import('sharp'))['default'];
let sharp: Promise<Sharp> | null = null;

/**
 * The page's pixels, red first, as the labeller's guesser (ai/panels/model/guess.py) has them from
 * OpenCV: turned as its camera said, with no colour profile applied. The worker fits them to the
 * model (shared findPanels), off the API's thread.
 */
export async function pixelsOf(data: Uint8Array, model: string, round: number): Promise<Extract<Body, { type: 'panels' }>> {
  sharp ??= import('sharp').then((m) => m.default);
  const img = (await sharp)(data, { ignoreIcc: true, autoOrient: true });
  // What a picture leaves clear, OpenCV has as the colour under it, and a GIF's as white.
  const clear = (await img.metadata()).format === 'gif' ? img.flatten({ background: '#ffffff' }) : img.removeAlpha();
  const { data: rgb, info } = await clear.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels } = info;
  if (channels !== 3) throw new Error(`The page came out with ${channels} channels.`);
  // A copy in memory of its own, to hand to the worker whole: Node won't hand over sharp's.
  const px = new Uint8Array(rgb);
  return { type: 'panels', model, round, w, h, px };
}

export interface EngineDeps {
  pool: Pool;
  size: Size;
  cores: number;
  speechDir: string;
  panel: { file: string; round: number } | null;
  token?: string;
  free?: () => number;
  /** Opens a page; tests pass their own. */
  cut?: typeof pixelsOf;
  /** The voices' files; tests pass their own, so nothing is downloaded. */
  files?: Pick<ReturnType<typeof makeFiles>, 'ensure' | 'progress'>;
  /** Given, every voice's files are fetched while the engine is quiet, until it ends (fetchAhead). */
  ahead?: AbortSignal;
}

/** The engine is quiet once nothing has been asked of it for this long. */
export const QUIET_MS = 60_000;
/** A pass that couldn't fetch every voice tries those again this long after. */
export const AGAIN_MS = 10 * 60_000;

/** Every language's first voice, so the models come first, then the rest. */
function aheadOrder(): string[] {
  const first: string[] = [];
  const rest: string[] = [];
  const langs = new Set<string>();
  for (const v of BUILT_IN) {
    if (langs.has(v.lang)) {
      rest.push(v.key);
      continue;
    }
    langs.add(v.lang);
    first.push(v.key);
  }
  return [...first, ...rest];
}

const waitFor = (ms: number, stop: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      stop.removeEventListener('abort', done);
      resolve();
    }
    stop.addEventListener('abort', done);
  });

/**
 * Fetches every voice's files, its language's model and all, one voice at a time and only while
 * `quiet`, so the first reader of a language never waits for its model. Those that fail are tried
 * again AGAIN_MS later, until every one is here or `stop`.
 */
export async function fetchAhead(files: Pick<ReturnType<typeof makeFiles>, 'ensure'>, quiet: () => boolean, stop: AbortSignal, waitMs = QUIET_MS, againMs = AGAIN_MS) {
  let left = aheadOrder();
  while (left.length && !stop.aborted) {
    const failed: string[] = [];
    for (const key of left) {
      while (!quiet() && !stop.aborted) await waitFor(waitMs, stop);
      if (stop.aborted) return;
      try {
        await files.ensure(key);
      } catch (err) {
        failed.push(key);
        log.warn({ err, voice: key }, 'a voice wasn’t fetched ahead');
      }
    }
    left = failed;
    if (left.length) await waitFor(againMs, stop);
  }
  if (!stop.aborted) log.info('every voice is here');
}

/** The engine's HTTP side. */
export function makeEngineApp(d: EngineDeps) {
  const files = d.files ?? makeFiles(d.speechDir);
  const free = d.free ?? (() => process.availableMemory() / MB);
  const cut = d.cut ?? pixelsOf;
  const boot = crypto.randomUUID();
  const meter = speedMeter();
  const token = d.token ? Buffer.from(d.token) : null;
  const app = new Hono();
  // Asked of lately, or still at it: fetching ahead waits.
  let running = 0;
  let askedAt = Date.now();
  const quiet = () => running === 0 && Date.now() - askedAt >= QUIET_MS;
  if (d.ahead) void fetchAhead(files, quiet, d.ahead);

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('/v1/*', async (c, next) => {
    if (token) {
      const given = Buffer.from((c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, ''));
      if (given.length !== token.length || !timingSafeEqual(given, token)) return c.json({ error: 'That isn’t the engine’s token.' }, 401);
    }
    await next();
  });

  app.get('/v1/info', (c) =>
    c.json({ boot, cores: d.cores, ...d.size, freeMb: Math.round(free()), panels: d.panel?.round ?? null, speed: meter.speed() } satisfies Info),
  );

  app.get('/v1/progress', async (c) => {
    const voice = c.req.query('voice') ?? '';
    if (!VOICES.includes(voice)) return c.json({ error: 'No such voice.' }, 400);
    return c.json(await files.progress(voice));
  });

  app.post('/v1/stop', async (c) => {
    const { slot } = (await c.req.json()) as { slot: number };
    if (Number.isInteger(slot) && slot >= 0 && slot < d.size.workers) d.pool.stop(slot);
    return c.json({ ok: true });
  });

  app.post('/v1/run', async (c) => {
    let run: Run;
    let bytes: Uint8Array;
    try {
      ({ head: run, bytes } = unframe<Run>(new Uint8Array(await c.req.arrayBuffer())));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    running += 1;
    askedAt = Date.now();
    try {
      return await runOne(c, run, bytes);
    } finally {
      running -= 1;
      askedAt = Date.now();
    }
  });

  /** One job on the worker it names, from the API's scheduler. */
  async function runOne(c: Context, run: Run, bytes: Uint8Array) {
    const { slot, drop, ask } = run;
    if (!Number.isInteger(slot) || slot < 0 || slot >= d.size.workers || !Array.isArray(drop)) return c.json({ error: 'No such worker.' }, 400);
    const answer = (head: Answered, out?: Uint8Array) => c.body(frame(head, out), 200, { 'content-type': 'application/octet-stream' });
    try {
      let body: Body;
      let transfer: ArrayBuffer[] = [];
      if (ask.type === 'load' || ask.type === 'say') {
        const f = await files.ensure(ask.voice);
        if (ask.type === 'load') body = { type: 'load', voice: ask.voice, files: f };
        else body = { type: 'say', voice: ask.voice, files: f, text: ask.text };
      } else if (ask.type === 'panels') {
        if (!d.panel) return answer({ ok: false, error: 'This engine hasn’t the panel model.' });
        body = await cut(bytes, d.panel.file, d.panel.round);
        transfer = [body.px.buffer as ArrayBuffer];
      } else {
        return c.json({ error: 'No such job.' }, 400);
      }
      const r = await d.pool.run(slot, body, transfer, drop);
      if (ask.type === 'say') {
        if (r.samples && r.rate && r.ms) meter.add(r.samples / r.rate, r.ms / 1000);
        return answer({ ok: true, samples: r.samples, rate: r.rate }, r.mp3);
      }
      if (ask.type === 'panels') return answer({ ok: true, panels: r.panels, sure: r.sure, w: r.w, h: r.h });
      return answer({ ok: true });
    } catch (err) {
      return answer({ ok: false, error: err instanceof Error ? err.message : String(err), stopped: (err as { stopped?: boolean }).stopped });
    }
  }

  return app;
}
