import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PROCESS_S, type MarkerProcess } from '@breader/shared/health';
import { log } from '../log.ts';

/*
 * The AI marker (ai/tools/marker.ts): voice marks, then background music, then Revisit notes, for
 * every book whose AI switch is on, for good. The worker runs it as a process of its own, so
 * neither takes the other down, and starts it again a minute after it crashes. Only the server's
 * image has it (ai/dist/marker.js). It ends by itself when it has no NVIDIA key, as in a stack for
 * development, and then stays off until the worker starts again. Its work goes in the files
 * directory, which outlives the container. `env` is how it reaches the AI accounts' proxy
 * (jobs/cliproxy.ts), for its research and music. Stopped, it gets SIGTERM and saves what it was
 * doing before it ends; the worker waits for it (worker.ts, shutdown), within Docker's 10 s.
 */

const AGAIN_MS = 60_000;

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
    child = spawn(process.execPath, ['--enable-source-maps', script], {
      env: { ...process.env, ...o.env, AI_WORK: join(o.filesDir, 'ai/work'), AI_OUT: join(o.filesDir, 'ai/out') },
      stdio: 'inherit',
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
    child.on('exit', (code, signal) => {
      child = null;
      state.running = false;
      state.exit = { at: new Date().toISOString(), code, signal };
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
