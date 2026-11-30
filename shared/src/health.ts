/*
 * How the admin page tells whether the AI marker (ai/tools/marker.ts) works, apart from its live
 * view ('ai-marker' in job_runs), which is big and can fail to be written while the marker runs on:
 *
 * - its heartbeat ('ai-marker-beat'), small, every BEAT_S: the calls out, what keeps failing, how
 *   long its event loop was held up, and when its live view was last written;
 * - the worker's word on its process ('ai-marker-process', server/src/jobs/marker.ts), every
 *   PROCESS_S: whether the process is there at all, so a heartbeat gone quiet tells a frozen
 *   marker from a ThinkPad that's off;
 * - what it was doing when it last stopped ('ai-marker-stop'), saved as it stops.
 *
 * Counts only, never a book's words.
 */

export const MARKER_LIVE = 'ai-marker';
export const MARKER_BEAT = 'ai-marker-beat';
export const MARKER_PROCESS = 'ai-marker-process';
export const MARKER_STOP = 'ai-marker-stop';
/** The marker's rows in job_runs that aren't jobs of their own. */
export const MARKER_ROWS = [MARKER_BEAT, MARKER_PROCESS, MARKER_STOP];

export const BEAT_S = 10;
export const PROCESS_S = 30;

/** Something the marker keeps failing at, such as writing its live view, until it works again. */
export interface Trouble {
  where: string;
  message: string;
  /** The first failure in this run of them, and the latest. */
  since: string;
  at: string;
  times: number;
}

/** How full the marker's memory is, in MB: its heap, the most that may hold, and all of its memory. */
export interface HeapNow {
  usedMb: number;
  limitMb: number;
  rssMb: number;
}

/** A call out to a model. */
export interface CallNow {
  /** Its name in the marker's process, to stop it by (POST /admin/calls/stop). */
  key: string;
  /** The book's file id and title, and its task and step, when it's a book's call. */
  id: string | null;
  book: string | null;
  task: string | null;
  step: string | null;
  model: string;
  account: string;
  /** What it's for: a part, a digest's first part, or the step. */
  what: string;
  since: string;
  /** When the first and the latest streamed piece came, null before any. */
  firstAt: string | null;
  lastAt: string | null;
  chars: number;
  think: number;
  /** False when its stream isn't counted (Codex in the harness): its zeros mean nothing. */
  counted: boolean;
}

export interface MarkerBeat {
  at: string;
  pid: number;
  /** When the process started. */
  up: string;
  /** The longest the event loop was held up since the last beat, in ms. */
  lagMs: number;
  /** Left out by a marker from before it was said. */
  heap?: HeapNow;
  /** When the live view was last written, null when it hasn't been since the start. */
  liveAt: string | null;
  troubles: Trouble[];
  calls: CallNow[];
}

export interface LogLineSaved {
  at: string;
  text: string;
  bad?: boolean;
}

export interface StoppedBook {
  id: string;
  title: string;
  task: string;
  step: string;
  stepSince: string;
  /** The book's log, latest first. */
  log: LogLineSaved[];
}

export interface MarkerStop {
  at: string;
  /** SIGTERM, SIGINT, or what it crashed on. */
  why: string;
  pid: number;
  up: string;
  books: StoppedBook[];
  calls: CallNow[];
}

export interface MarkerProcess {
  at: string;
  /** Whether the marker's process is there now, its id, and since when. */
  running: boolean;
  pid: number | null;
  since: string | null;
  /** How many times the worker has started it. */
  starts: number;
  /** Why the worker last stopped it, and how it last ended. */
  stopping?: { at: string; why: string };
  /** How it last ended. */
  exit?: MarkerExit;
}

/** How the marker's process ended, and, when it crashed, what's known of it. */
export interface MarkerExit {
  at: string;
  code: number | null;
  signal: string | null;
  /** The line its error output named the crash by. */
  why?: string;
  /** The last lines it printed, oldest first. */
  last?: string[];
  /** From Node's report of a fatal error (out of memory): its heap, and the code it was in when that's known. */
  heap?: { usedMb: number; limitMb: number };
  stack?: string[];
}

export interface MarkerHealth {
  beat: MarkerBeat | null;
  process: MarkerProcess | null;
  stop: MarkerStop | null;
}
