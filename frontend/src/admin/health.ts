import type { CallNow, MarkerHealth, MarkerProcess } from '@breader/shared/health';
import { modelName, span } from './format';

/*
 * Whether the AI marker works, from its heartbeat, the worker's word on its process, and its live
 * view (shared/src/health.ts), as the lines at the top of the admin page:
 *
 * - heartbeat quiet, process there: frozen;
 * - heartbeat quiet, process gone: stopped, and starting again;
 * - heartbeat and process both quiet: the ThinkPad's worker is;
 * - heartbeat there, live view old: it runs but can't report, and why;
 * - a call out long with nothing streamed back: busy in a long call, on what.
 */

/** Past these, each is late: 6 heartbeats, 4 of the worker's words, the live view's 3 minutes. */
export const BEAT_LATE_S = 60;
export const PROCESS_LATE_S = 120;
export const LIVE_LATE_S = 180;
/** A call with nothing streamed back for this long is said. */
export const CALL_QUIET_S = 600;
/** A failure is said once it has happened this many times in a row: one blip isn't. */
export const TROUBLE_TIMES = 3;
/** An event loop held up this long is said. */
export const LAG_SAID_MS = 10_000;
/** A heap this full is said. */
export const HEAP_SAID = 0.8;
/** The live view's failure, as the marker names it (ai/tools/marker.ts, LIVE_WRITE). */
export const LIVE_TROUBLE = 'writing the live view';

export interface HealthLine {
  key: string;
  text: string;
}

const ageOf = (iso: string | null | undefined, now: number) => {
  if (!iso) return Infinity;
  return (now - new Date(iso).getTime()) / 1000;
};

/** A call's own line: its book, model, what for, and how long it's been quiet. */
function quietCall(c: CallNow, now: number): HealthLine | null {
  const out = ageOf(c.since, now);
  let who = modelName(c.model);
  if (c.what) who = `${who} (${c.what})`;
  let book = 'AI marker';
  if (c.book) book = c.book;
  const key = `call-${c.id ?? c.book}-${c.model}-${c.what}`;
  if (!c.counted) {
    if (out < 3 * CALL_QUIET_S) return null;
    return { key, text: `${book}: ${who} out for ${span(out)}` };
  }
  if (!c.lastAt) {
    if (out < CALL_QUIET_S) return null;
    return { key, text: `${book}: ${who} hasn’t answered in ${span(out)}` };
  }
  const quiet = ageOf(c.lastAt, now);
  if (quiet < CALL_QUIET_S) return null;
  return { key, text: `${book}: ${who} silent for ${span(quiet)}` };
}

/** How full a heap is, in GB. */
function memoryOf(heap: { usedMb: number; limitMb: number }): string {
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  return `${gb(heap.usedMb)} of ${gb(heap.limitMb)} GB`;
}

/** The lines while its heartbeat comes: a live view it can't write, failures, a held-up loop, memory nearly full, quiet calls. */
function beating(h: MarkerHealth, liveAt: string | null, now: number): HealthLine[] {
  const beat = h.beat!;
  const out: HealthLine[] = [];
  const liveTrouble = beat.troubles.find((t) => t.where === LIVE_TROUBLE);
  const liveAge = ageOf(liveAt, now);
  if (liveAge > LIVE_LATE_S) {
    let text = 'AI marker can’t report';
    if (Number.isFinite(liveAge)) text = `AI marker can’t report for ${span(liveAge)}`;
    if (liveTrouble) text = `${text}: ${liveTrouble.message}`;
    out.push({ key: 'blind', text });
  }
  for (const t of beat.troubles) {
    if (t === liveTrouble) continue;
    if (t.times < TROUBLE_TIMES) continue;
    out.push({ key: `trouble-${t.where}`, text: `AI marker ${t.where} failed ×${t.times}: ${t.message}` });
  }
  if (beat.lagMs >= LAG_SAID_MS) out.push({ key: 'lag', text: `AI marker held up for ${span(beat.lagMs / 1000)}` });
  if (beat.heap && beat.heap.usedMb >= beat.heap.limitMb * HEAP_SAID) {
    out.push({ key: 'memory', text: `AI marker memory nearly full: ${memoryOf(beat.heap)}` });
  }
  for (const c of beat.calls) {
    const line = quietCall(c, now);
    if (line) out.push(line);
  }
  return out;
}

/** A crash this recent is said, whatever the marker does now. */
export const CRASH_SHOWN_S = 15 * 60;

/** Its last crash, when it's recent: not a stop the worker asked for, nor its ending by itself. */
function crashed(p: MarkerProcess | null, now: number): HealthLine | null {
  const exit = p?.exit;
  if (!exit?.why) return null;
  if (exit.code === 0) return null;
  if (exit.signal === 'SIGTERM' || exit.code === 143) return null;
  const age = ageOf(exit.at, now);
  if (age > CRASH_SHOWN_S) return null;
  let how = `code ${exit.code}`;
  if (exit.signal) how = exit.signal;
  let text = `AI marker crashed ${span(age)} ago (${how}): ${exit.why}`;
  if (exit.heap) text = `${text} (memory ${memoryOf(exit.heap)})`;
  return { key: 'crash', text };
}

/** What needs looking at about the marker, worst first; nothing while it works. */
export function healthLines(h: MarkerHealth | null | undefined, liveAt: string | null, now: number): HealthLine[] {
  const lines = stateLines(h, liveAt, now);
  const crash = crashed(h?.process ?? null, now);
  if (crash) lines.push(crash);
  return lines;
}

function stateLines(h: MarkerHealth | null | undefined, liveAt: string | null, now: number): HealthLine[] {
  const liveAge = ageOf(liveAt, now);
  // From a server or marker from before the heartbeat: the live view's age is all there is.
  if (!h || (!h.beat && !h.process)) {
    if (liveAt && liveAge > LIVE_LATE_S) return [{ key: 'quiet', text: `AI marker silent for ${span(liveAge)}` }];
    return [];
  }
  const beatAge = ageOf(h.beat?.at, now);
  if (beatAge <= BEAT_LATE_S) return beating(h, liveAt, now);
  const processAge = ageOf(h.process?.at, now);
  const quiet = span(beatAge);
  if (processAge > PROCESS_LATE_S) {
    let since = beatAge;
    if (processAge < since) since = processAge;
    if (!Number.isFinite(since)) return [{ key: 'down', text: 'ThinkPad worker silent' }];
    return [{ key: 'down', text: `ThinkPad worker silent for ${span(since)}` }];
  }
  const p = h.process!;
  if (p.running) {
    if (!Number.isFinite(beatAge)) return [{ key: 'frozen', text: 'AI marker frozen' }];
    return [{ key: 'frozen', text: `AI marker frozen for ${quiet}` }];
  }
  if (p.exit?.code === 0) return [{ key: 'off', text: 'AI marker off' }];
  return [{ key: 'restarting', text: 'AI marker stopped, starting again' }];
}

/** The calls out now, while the heartbeat is fresh: an old one's calls may be long gone. */
export function callsOut(h: MarkerHealth | null | undefined, now: number): CallNow[] {
  if (!h?.beat) return [];
  if (ageOf(h.beat.at, now) > BEAT_LATE_S) return [];
  return h.beat.calls;
}

/** How long a call has been out, or was when its time was taken. */
export function callAge(c: CallNow, now: number): string {
  return span(ageOf(c.since, now));
}

/** A call's line: model, what for, and what came back. */
export function callLine(c: CallNow): string {
  const parts = [modelName(c.model)];
  if (c.what) parts.push(c.what);
  if (!c.counted) return parts.join(' · ');
  if (c.chars === 0 && c.think === 0) {
    parts.push('no answer yet');
    return parts.join(' · ');
  }
  parts.push(`${c.chars.toLocaleString('en')} characters`);
  if (c.think) parts.push(`${c.think.toLocaleString('en')} thinking`);
  return parts.join(' · ');
}
