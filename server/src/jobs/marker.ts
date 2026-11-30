import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PROCESS_S, type MarkerExit, type MarkerProcess } from '@breader/shared/health';
import { log } from '../log.ts';
import { makeReports, takeReport } from './markerReport.ts';

/*
 * The AI marker (ai/tools/marker.ts): voice marks, then background music, then Revisit notes, for
 * every book whose AI switch is on, for good. The worker runs it as a process of its own, so
 * neither takes the other down, and starts it again a minute after it crashes. Only the server's
 * image has it (ai/dist/marker.js). It ends by itself when it has no NVIDIA key, as in a stack for
 * development, and then stays off until the worker starts again. Its work goes in the files
 * directory, which outlives the container. `env` is how it reaches the AI accounts' proxy
 * (jobs/cliproxy.ts), for its research and music. Stopped, it gets SIGTERM and saves what it was
 * doing before it ends; the worker waits for it (worker.ts, shutdown), within Docker's 10 s.
 *
 * A crash is kept with what's known of it (MarkerExit): the line that names it, the last lines it
 * printed, and Node's report when it was a fatal error, such as out of memory (markerReport.ts).
 */

const AGAIN_MS = 60_000;
/** How much of its latest error output is kept, to name a crash by. */
const TAIL_KEPT = 8000;
/** How long a crash's line may be. */
const WHY_KEPT = 500;
/** How many of the last lines it printed are kept with a crash, and how long each may be. */
const LAST_KEPT = 20;
const LAST_LINE_KEPT = 300;

/** The lines that aren't empty, trimmed. */
function linesOf(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

/** The last lines of what it printed. */
export function lastLines(tail: string): string[] {
  return linesOf(tail).slice(-LAST_KEPT).map((line) => line.slice(0, LAST_LINE_KEPT));
}

/** Whether it crashed: it didn't end by itself, nor because it was asked to. */
export function isCrash(code: number | null, signal: string | null): boolean {
  if (code === 0 || code === 143) return false;
  return signal !== 'SIGTERM';
}

/** A line of V8's native stack, "12: 0x10031c1a8 node::OOMErrorHandler(...)": where it was, not what it was. */
const FRAME = /^\d+: 0x/;

/**
 * The line a crash is named by, from the end of its error output: the latest that says it's an
 * error (V8's "FATAL ERROR: ... heap out of memory", a thrown Error), else the last line there is.
 */
export function crashLine(tail: string): string {
  const lines = linesOf(tail);
  let why = '';
  for (const line of lines) {
    if (FRAME.test(line)) continue;
    if (/FATAL ERROR|error|out of memory|Aborted/i.test(line)) why = line;
  }
  if (!why && lines.length) why = lines[lines.length - 1];
  return why.slice(0, WHY_KEPT);
}

export interface MarkerOptions {
  filesDir: string;
  signal: AbortSignal;
  script?: string;
  againMs?: number;
  env?: Record<string, string>;
  /**
   * Says how the marker's process is, for the admin page (shared/src/health.ts, MARKER_PROCESS):
   * every PROCESS_S, and as it starts, is stopped and ends. A heartbeat gone quiet while this says
   * it's there is a frozen marker.
   */
  report?: (p: MarkerProcess) => Promise<void>;
  everyMs?: number;
}

export interface MarkerHandle {
  /** Why it's about to be stopped, said before the signal aborts. */
  because: (why: string) => void;
  /** Done once its process has ended (it saves what it was doing first) and that's been said. */
  exited: () => Promise<void>;
}

const NONE: MarkerHandle = { because: () => {}, exited: () => Promise.resolve() };

export function startMarker(o: MarkerOptions): MarkerHandle {
  const script = o.script ?? join(process.cwd(), 'ai/dist/marker.js');
  const againMs = o.againMs ?? AGAIN_MS;
  if (!existsSync(script)) {
    log.info('no AI marker in this build');
    return NONE;
  }
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | undefined;
  let why = 'the worker stopped it';
  let gone: () => void = () => {};
  let ended: Promise<void> = Promise.resolve();
  const reports = join(o.filesDir, 'ai/work/reports');
  const state: MarkerProcess = { at: '', running: false, pid: null, since: null, starts: 0 };
  let lastWarning = '';

  const say = async () => {
    if (!o.report) return;
    state.at = new Date().toISOString();
    try {
      await o.report({ ...state });
      lastWarning = '';
    } catch (err) {
      // Said once for each reason, not every PROCESS_S.
      const text = err instanceof Error ? err.message : String(err);
      if (text !== lastWarning) log.warn({ err }, 'could not say how the AI marker is');
      lastWarning = text;
    }
  };

  const run = () => {
    const env = { ...process.env, ...o.env, AI_WORK: join(o.filesDir, 'ai/work'), AI_OUT: join(o.filesDir, 'ai/out') };
    makeReports(reports);
    const report = ['--report-on-fatalerror', '--report-exclude-env', '--report-compact', `--report-directory=${reports}`];
    child = spawn(process.execPath, ['--enable-source-maps', ...report, script], {
      env,
      // Its output still goes to the worker's, and its end is kept, to say what a crash was and what it was doing.
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let printed = '';
    let tail = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      process.stdout.write(chunk);
      printed = (printed + chunk).slice(-TAIL_KEPT);
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      process.stderr.write(chunk);
      tail = (tail + chunk).slice(-TAIL_KEPT);
    });
    ended = new Promise((resolve) => {
      gone = resolve;
    });
    state.running = true;
    state.pid = child.pid ?? null;
    state.since = new Date().toISOString();
    state.starts++;
    void say();
    child.on('error', (err) => log.warn({ err }, 'the AI marker could not start'));
    // 'close', not 'exit': its error output has all come in by then.
    child.on('close', (code, signal) => {
      child = null;
      state.running = false;
      const exit: MarkerExit = { at: new Date().toISOString(), code, signal };
      if (code !== 0) exit.why = crashLine(tail);
      if (isCrash(code, signal)) {
        exit.last = lastLines(printed);
        Object.assign(exit, takeReport(reports));
      }
      state.exit = exit;
      const said = say();
      void said.finally(gone);
      if (o.signal.aborted) return;
      if (code === 0) {
        log.info('the AI marker is off');
        return;
      }
      log.warn({ code, signal }, 'the AI marker stopped, starting it again in a minute');
      timer = setTimeout(run, againMs);
    });
  };

  const beat = setInterval(() => void say(), o.everyMs ?? PROCESS_S * 1000);
  beat.unref();

  o.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    clearInterval(beat);
    state.stopping = { at: new Date().toISOString(), why };
    void say();
    // It saves what it was doing, then ends (ai/tools/marker.ts, stopFor).
    child?.kill('SIGTERM');
  });
  run();
  return {
    because: (text) => {
      why = text;
    },
    exited: () => ended,
  };
}
