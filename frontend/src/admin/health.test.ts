import { describe, expect, it } from 'vitest';
import type { CallNow, MarkerBeat, MarkerHealth, MarkerProcess, Trouble } from '@breader/shared/health';
import { callAge, callLine, callsOut, healthLines } from './health';

/*
 * Whether the AI marker works, as the admin page's top lines say it: frozen, stopped, the
 * ThinkPad's worker silent, running but unable to report, failing at something, held up, or busy
 * in a long call.
 */

const NOW = Date.parse('2026-11-30T06:00:00.000Z');
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

function beat(more: Partial<MarkerBeat> = {}): MarkerBeat {
  return { at: ago(5), pid: 9, up: ago(3600), lagMs: 0, liveAt: ago(5), troubles: [], calls: [], ...more };
}

function proc(more: Partial<MarkerProcess> = {}): MarkerProcess {
  return { at: ago(10), running: true, pid: 9, since: ago(3600), starts: 1, ...more };
}

function call(more: Partial<CallNow> = {}): CallNow {
  return {
    key: '20.1', id: 'sha', book: 'A Book', task: 'notes', step: 'research', model: MODEL, account: 'NVIDIA', what: 'research',
    since: ago(60), firstAt: null, lastAt: null, chars: 0, think: 0, counted: true, ...more,
  };
}

function trouble(more: Partial<Trouble> = {}): Trouble {
  return { where: 'writing the live view', message: 'invalid input syntax for type json', since: ago(600), at: ago(10), times: 5, ...more };
}

const health = (more: Partial<MarkerHealth> = {}): MarkerHealth => ({ beat: beat(), process: proc(), stop: null, ...more });
const texts = (h: MarkerHealth | null, liveAt: string | null = ago(5)) => healthLines(h, liveAt, NOW).map((l) => l.text);

describe('healthLines', () => {
  it('says nothing while it beats, reports and every call answers', () => {
    expect(texts(health())).toEqual([]);
    expect(texts(health({ beat: beat({ calls: [call({ since: ago(500) })] }) }))).toEqual([]);
  });

  it('from a server before the heartbeat: only the live view\'s age', () => {
    expect(texts(null, ago(600))).toEqual(['AI marker silent for 10 min']);
    expect(texts(null, ago(60))).toEqual([]);
    expect(texts(null, null)).toEqual([]);
    expect(texts({ beat: null, process: null, stop: null }, ago(600))).toEqual(['AI marker silent for 10 min']);
  });

  it('beating with an old live view: it can\'t report, and why', () => {
    const h = health({ beat: beat({ troubles: [trouble()] }) });
    expect(texts(h, ago(1200))).toEqual(['AI marker can’t report for 20 min: invalid input syntax for type json']);
    expect(texts(health(), ago(1200))).toEqual(['AI marker can’t report for 20 min']);
    expect(texts(health(), null)).toEqual(['AI marker can’t report']);
  });

  it('a failure is said from its third time in a row, the live view\'s only with an old live view', () => {
    const other = trouble({ where: 'reading the admin page', message: 'Connection terminated', times: 2 });
    expect(texts(health({ beat: beat({ troubles: [other, trouble()] }) }))).toEqual([]);
    other.times = 3;
    expect(texts(health({ beat: beat({ troubles: [other] }) }))).toEqual(['AI marker reading the admin page failed ×3: Connection terminated']);
  });

  it('an event loop held up 10 s or more', () => {
    expect(texts(health({ beat: beat({ lagMs: 9_999 }) }))).toEqual([]);
    expect(texts(health({ beat: beat({ lagMs: 12_000 }) }))).toEqual(['AI marker held up for 12 s']);
  });

  it('a heap 80% full or more, and none from a marker from before it was said', () => {
    expect(texts(health({ beat: beat({ heap: { usedMb: 3276, limitMb: 4096, rssMb: 3000 } }) }))).toEqual([]);
    expect(texts(health({ beat: beat({ heap: { usedMb: 3277, limitMb: 4096, rssMb: 3000 } }) }))).toEqual(['AI marker memory nearly full: 3.2 of 4.0 GB']);
    expect(texts(health({ beat: beat({ heap: undefined }) }))).toEqual([]);
  });

  it('busy in a long call: no answer in 10 minutes, or silent 10 minutes after one', () => {
    const quiet = call({ since: ago(1500) });
    expect(texts(health({ beat: beat({ calls: [quiet] }) }))).toEqual(['A Book: Nemotron 3.5 Super VL (research) hasn’t answered in 25 min']);
    const stalled = call({ since: ago(1500), firstAt: ago(1400), lastAt: ago(900), chars: 40 });
    expect(texts(health({ beat: beat({ calls: [stalled] }) }))).toEqual(['A Book: Nemotron 3.5 Super VL (research) silent for 15 min']);
    const streaming = call({ since: ago(1500), firstAt: ago(1400), lastAt: ago(3), chars: 400 });
    expect(texts(health({ beat: beat({ calls: [streaming] }) }))).toEqual([]);
    const loose = call({ id: null, book: null, what: '', since: ago(700) });
    expect(texts(health({ beat: beat({ calls: [loose] }) }))).toEqual(['AI marker: Nemotron 3.5 Super VL hasn’t answered in 12 min']);
  });

  it('a call whose stream isn\'t counted is said only after 30 minutes out', () => {
    const codex = call({ model: 'gpt-6.1-terra', account: 'Codex', counted: false, since: ago(1500) });
    expect(texts(health({ beat: beat({ calls: [codex] }) }))).toEqual([]);
    codex.since = ago(1900);
    expect(texts(health({ beat: beat({ calls: [codex] }) }))).toEqual(['A Book: Gpt 6.1 Terra (research) out for 32 min']);
  });

  it('heartbeat quiet, process there: frozen', () => {
    expect(texts(health({ beat: beat({ at: ago(300) }) }))).toEqual(['AI marker frozen for 5 min']);
    expect(texts(health({ beat: null }))).toEqual(['AI marker frozen']);
  });

  it('heartbeat quiet, process ended: stopped and starting again, or off', () => {
    const ended = proc({ running: false, exit: { at: ago(20), code: 1, signal: null } });
    expect(texts(health({ beat: beat({ at: ago(300) }), process: ended }))).toEqual(['AI marker stopped, starting again']);
    const off = proc({ running: false, exit: { at: ago(20), code: 0, signal: null } });
    expect(texts(health({ beat: beat({ at: ago(300) }), process: off }))).toEqual(['AI marker off']);
  });

  it('heartbeat and process both quiet: the ThinkPad\'s worker is, since the latest of them', () => {
    expect(texts(health({ beat: beat({ at: ago(900) }), process: proc({ at: ago(600) }) }))).toEqual(['ThinkPad worker silent for 10 min']);
    expect(texts(health({ beat: beat({ at: ago(400) }), process: proc({ at: ago(600) }) }))).toEqual(['ThinkPad worker silent for 7 min']);
    expect(texts(health({ beat: beat({ at: ago(900) }), process: null }))).toEqual(['ThinkPad worker silent for 15 min']);
  });

  it('a heartbeat that comes is believed over an old word on the process', () => {
    expect(texts(health({ process: proc({ at: ago(3600), running: false }) }))).toEqual([]);
  });

  it('keys stay the same as the time goes on, so the page doesn\'t redraw them', () => {
    const h = health({ beat: beat({ calls: [call({ since: ago(1500) })] }) });
    const first = healthLines(h, ago(5), NOW)[0].key;
    const later = healthLines(h, ago(5), NOW + 20_000)[0].key;
    expect(later).toBe(first);
  });
});

describe('a crash', () => {
  const crash = (more: Partial<NonNullable<MarkerProcess['exit']>>) =>
    proc({ running: false, exit: { at: ago(120), code: null, signal: 'SIGABRT', why: 'FATAL ERROR: heap out of memory', ...more } });

  it('is said for 15 minutes, by its error line, whatever the marker does now', () => {
    expect(texts(health({ process: crash({}) }))).toEqual(['AI marker crashed 2 min ago (SIGABRT): FATAL ERROR: heap out of memory']);
    const beatLate = health({ beat: beat({ at: ago(300) }), process: crash({ code: 1, signal: null }) });
    expect(texts(beatLate)).toEqual(['AI marker stopped, starting again', 'AI marker crashed 2 min ago (code 1): FATAL ERROR: heap out of memory']);
    expect(texts(health({ process: crash({ at: ago(1000) }) }))).toEqual([]);
  });

  it('says how full its memory was, when Node’s report says', () => {
    expect(texts(health({ process: crash({ heap: { usedMb: 4250, limitMb: 4288 } }) }))).toEqual([
      'AI marker crashed 2 min ago (SIGABRT): FATAL ERROR: heap out of memory (memory 4.2 of 4.2 GB)',
    ]);
  });

  it('a stop the worker asked for, its ending by itself, or one with no error line, is no crash', () => {
    expect(texts(health({ process: crash({ signal: 'SIGTERM' }) }))).toEqual([]);
    expect(texts(health({ process: crash({ signal: null, code: 143 }) }))).toEqual([]);
    expect(texts(health({ process: crash({ signal: null, code: 0 }) }))).toEqual([]);
    expect(texts(health({ process: crash({ why: undefined }) }))).toEqual([]);
  });
});

describe('the calls out', () => {
  it('shows them only while the heartbeat is fresh', () => {
    const calls = [call()];
    expect(callsOut(health({ beat: beat({ calls }) }), NOW)).toEqual(calls);
    expect(callsOut(health({ beat: beat({ calls, at: ago(120) }) }), NOW)).toEqual([]);
    expect(callsOut(null, NOW)).toEqual([]);
  });

  it('a call\'s line: model, what for, what came back', () => {
    expect(callLine(call())).toBe('Nemotron 3.5 Super VL · research · no answer yet');
    expect(callLine(call({ chars: 12_345, think: 800 }))).toBe('Nemotron 3.5 Super VL · research · 12,345 characters · 800 thinking');
    expect(callLine(call({ chars: 0, think: 50 }))).toBe('Nemotron 3.5 Super VL · research · 0 characters · 50 thinking');
    expect(callLine(call({ what: '', counted: false, model: 'gpt-6.1-terra' }))).toBe('Gpt 6.1 Terra');
    expect(callAge(call({ since: ago(1500) }), NOW)).toBe('25 min');
  });
});
