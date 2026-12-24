// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { AiStatus, AiVoicesResponse, AiWork } from '@breader/shared/ai';
import type { AiMusicResponse } from '@breader/shared/music';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewHandle } from './FlowView';
import type { Sentence } from './narration';
import type { Marks } from './voice/two';

/*
 * What the AI makes of a book while it's open (bookAi.ts): its progress and what can be used come from
 * the same asks, what's ready is used with no reopening, and nothing changes under a reader who's
 * listening: that waits for their next play.
 */

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const get = vi.fn<(path: string) => Promise<unknown>>();
vi.mock('../../lib/api', () => ({ api: { get: (path: string) => get(path) } }));
vi.mock('../../data/sync', () => ({ hasKey: () => true, flush: async () => {} }));
vi.mock('../design/round', () => ({ useRound: () => ({ fake: 'live' }) }));
const { useBookAi, useVoiceMarks } = await import('./bookAi');
const { useMusic } = await import('./music');
const { setVoicePrefs } = await import('./voice/prefs');

const NOTHING: AiStatus = { made: null, revisit: false, voices: false, music: false, now: [] };
const work = (task: AiWork['task'], step: string, parts = 0, of = 0): AiWork => ({ task, step, skipped: [], parts, of });
const VOICES: AiVoicesResponse = { made: 'a', sections: ['p0'], narration: [], spans: [[0, 1, 0, 5, 'F']] };
const MUSIC: AiMusicResponse = { made: 'b', sections: ['p0'], tracks: [], cues: [] } as unknown as AiMusicResponse;

let status: AiStatus | 'offline' = NOTHING;
/** The parts whose fetch fails, though the server can be asked how far the book has got. */
let failing: string[] = [];
const asks = (what: string) => get.mock.calls.filter(([path]) => path === `/v1/books/b1/${what}`).length;

/** Each paragraph's print is asked for only as the music looks where the reader is. */
const print = vi.fn(async () => 'p0');
const view = { current: { listen: { print } } as unknown as ViewHandle };
const sentence = { section: 0, block: 1 } as Sentence;

interface Seen {
  ai: ReturnType<typeof useBookAi>;
  marks: Marks | null;
}
let seen: Seen;
let drawn = 0;
let root: ReturnType<typeof createRoot>;

function Book({ on, playing }: { on: boolean; playing: boolean }) {
  drawn++;
  const ai = useBookAi('b1', on);
  const marks = useVoiceMarks('b1', ai);
  useMusic(view, 'b1', ai, true, { playing, current: () => sentence }, { running: false, current: () => null });
  seen = { ai, marks };
  return null;
}
const show = ({ on = true, playing = false } = {}) => act(async () => root.render(createElement(Book, { on, playing })));
const after = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const keptNow = () => localStorage.getItem('breader.ai.status.v1') ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  setVoicePrefs({ music: true });
  status = NOTHING;
  failing = [];
  drawn = 0;
  print.mockClear();
  get.mockReset().mockImplementation(async (path) => {
    if (status === 'offline') throw new Error('offline');
    if (failing.some((part) => path.endsWith(`/${part}`))) throw new Error('dropped');
    if (path.endsWith('/voices')) return { ...VOICES, made: status.made };
    if (path.endsWith('/music')) return { ...MUSIC, made: status.made };
    return { ...status };
  });
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('an open book', () => {
  it('has each part to use as it is ready, from the same asks as its progress', async () => {
    status = { ...NOTHING, now: [work('marks', 'mark', 3, 24)] };
    await show();
    expect(seen.ai.progress.stage).toBe('working');
    expect(seen.marks).toBeNull();
    expect(asks('ai')).toBe(1);

    status = { ...NOTHING, made: 'a', voices: true, now: [work('music', 'gather')] };
    await after(5_000);
    expect(asks('ai')).toBe(2);
    expect(seen.ai.status.voices).toBe(true);
    expect(seen.ai.progress.features.cast).toBe('ready');
    expect(seen.marks?.linesIn(0, 1)).toHaveLength(1);

    status = { made: 'c', voices: true, music: true, revisit: true, now: [] };
    await after(5_000);
    expect(seen.ai.status.revisit).toBe(true);
    expect(seen.ai.progress.stage).toBe('done');
    await after(60_000);
    expect(asks('ai')).toBe(3);
  });

  it('draws nothing again while nothing is new', async () => {
    status = { ...NOTHING, made: 'a', voices: true, now: [work('music', 'score', 1, 7)] };
    await show();
    const before = { ...seen };
    const times = drawn;
    await after(20_000);
    expect(asks('ai')).toBe(5);
    expect(drawn).toBe(times);
    expect(seen.ai.status).toBe(before.ai.status);
    expect(seen.ai.progress).toBe(before.ai.progress);
  });

  it('keeps the same marks when only the music or the notes are new', async () => {
    status = { ...NOTHING, made: 'a', voices: true, now: [work('music', 'score', 1, 7)] };
    await show();
    const { marks } = seen;
    expect(marks).not.toBeNull();
    status = { ...status, made: 'b', music: true };
    await after(5_000);
    expect(asks('voices')).toBe(2);
    expect(seen.marks).toBe(marks);
  });

  it('keeps what is ready for offline, and not what was being done', async () => {
    status = { ...NOTHING, made: 'a', voices: true, now: [work('music', 'score', 1, 7)] };
    await show();
    expect(keptNow()).toContain('"voices":true');
    expect(keptNow()).not.toContain('now');

    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    status = 'offline';
    await show();
    expect(seen.ai.status.voices).toBe(true);
    expect(seen.marks).not.toBeNull();
    expect(seen.ai.progress.stage).toBe('queued');
    expect(seen.ai.progress.phases.marks).toBe(1);
    expect(seen.ai.progress.known).toBe(false);
  });

  it('has nothing new when it opened offline and the server says what was kept', async () => {
    status = { ...NOTHING, made: 'a', voices: true, music: true };
    await show();
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    status = 'offline';
    await show();
    status = { ...NOTHING, made: 'a', voices: true, music: true };
    await after(20_000);
    expect(seen.ai.progress.known).toBe(true);
    expect(seen.ai.since).toBe(false);
  });

  it('knows what is new when it opened offline, by what was kept', async () => {
    status = 'offline';
    await show();
    status = { ...NOTHING, made: 'a', voices: true };
    await after(20_000);
    expect(seen.ai.since).toBe(true);
    expect(seen.marks?.since).toBe(true);
  });

  it('says nothing is being done of an answer kept with what was', async () => {
    const old = { ...NOTHING, made: 'a', voices: true, now: [work('music', 'score', 1, 7)] };
    localStorage.setItem('breader.ai.status.v1', JSON.stringify({ b1: { at: Date.now(), v: old } }));
    status = 'offline';
    await show();
    expect(seen.ai.status.voices).toBe(true);
    expect(seen.ai.progress.stage).toBe('queued');
  });

  it('fetches the marks again by itself when the connection dropped', async () => {
    status = { ...NOTHING, made: 'a', voices: true };
    failing = ['voices'];
    await show();
    expect(seen.marks).toBeNull();
    failing = [];
    await after(20_000);
    expect(seen.marks?.linesIn(0, 1)).toHaveLength(1);
    // Someone may have begun listening without them.
    expect(seen.marks?.since).toBe(true);
    await after(60_000);
    expect(asks('voices')).toBe(2);
  });

  it('asks for nothing more once it is closed', async () => {
    status = { ...NOTHING, made: 'a', voices: true };
    failing = ['voices'];
    await show();
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    await after(60_000);
    expect(asks('voices')).toBe(1);
  });

  it('draws nothing again while newer music can’t be fetched', async () => {
    status = { ...NOTHING, made: 'a', voices: true, music: true };
    await show();
    status = { ...status, made: 'b' };
    failing = ['music'];
    await after(20_000);
    const times = drawn;
    await after(60_000);
    expect(asks('music')).toBeGreaterThan(3);
    expect(drawn).toBe(times);
  });

  it('keeps that a task is done though it made nothing', async () => {
    status = { ...NOTHING, made: 'a', music: true, done: ['marks', 'music', 'notes'] };
    await show();
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    status = 'offline';
    await show();
    expect(seen.ai.progress.stage).toBe('done');
  });

  it('is content with marks newer than it was told of', async () => {
    status = { ...NOTHING, made: 'a', voices: true };
    const answer = get.getMockImplementation()!;
    get.mockImplementation(async (path) => {
      if (path.endsWith('/voices')) return { ...VOICES, made: 'b' };
      return answer(path);
    });
    await show();
    await after(60_000);
    expect(asks('voices')).toBe(1);
  });

  it('asks from the moment its switch goes on', async () => {
    status = { ...NOTHING, now: [work('marks', 'cast')] };
    await show({ on: false });
    await after(60_000);
    expect(asks('ai')).toBe(0);
    expect(seen.ai.progress.stage).toBe('off');
    await show({ on: true });
    expect(asks('ai')).toBe(1);
    expect(seen.ai.progress.stage).toBe('working');
  });
});

describe('music made while a book is open', () => {
  const ready: AiStatus = { ...NOTHING, made: 'b', voices: true, music: true };

  it('waits for the next play when it comes under a voice', async () => {
    await show({ playing: true });
    status = ready;
    await after(25_000);
    expect(asks('music')).toBe(1);
    expect(print).not.toHaveBeenCalled();
    await show({ playing: false });
    expect(print).not.toHaveBeenCalled();
    await show({ playing: true });
    expect(print).toHaveBeenCalled();
  });

  it('comes in as the reader turns it off and on', async () => {
    await show({ playing: true });
    status = ready;
    await after(25_000);
    act(() => setVoicePrefs({ music: false }));
    expect(print).not.toHaveBeenCalled();
    await act(async () => setVoicePrefs({ music: true }));
    expect(print).toHaveBeenCalled();
  });

  it('waits for the next play when the book opened offline', async () => {
    status = 'offline';
    await show({ playing: true });
    status = ready;
    await after(20_000);
    expect(asks('music')).toBe(1);
    expect(print).not.toHaveBeenCalled();
    await show({ playing: false });
    await show({ playing: true });
    expect(print).toHaveBeenCalled();
  });

  it('is fetched again by itself when the connection dropped, and waits for the next play', async () => {
    status = ready;
    failing = ['music'];
    await show({ playing: true });
    failing = [];
    await after(20_000);
    expect(asks('music')).toBe(2);
    expect(print).not.toHaveBeenCalled();
    await show({ playing: false });
    await show({ playing: true });
    expect(print).toHaveBeenCalled();
    await after(60_000);
    expect(asks('music')).toBe(2);
  });

  it('plays as ever when it was there as the book opened', async () => {
    status = ready;
    await show({ playing: true });
    expect(print).toHaveBeenCalled();
  });
});
