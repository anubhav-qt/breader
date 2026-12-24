// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { AiStatus, AiWork } from '@breader/shared/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * How often the server is asked about a book (asks.ts): every 5 s while it's being worked on, every
 * 20 s while it waits, only in a tab that shows, one ask at a time, and no more once it's all ready.
 */

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const get = vi.fn<(path: string) => Promise<AiStatus>>();
let key = true;
vi.mock('../../lib/api', () => ({ api: { get: (path: string) => get(path) } }));
vi.mock('../../data/sync', () => ({ hasKey: () => key }));
const { useAsked } = await import('./asks');
type Asked = import('./asks').Asked;

const NOTHING: AiStatus = { made: null, revisit: false, voices: false, music: false, now: [] };
const DONE: AiStatus = { made: 'c', revisit: true, voices: true, music: true, now: [] };
const at = (parts: number): AiStatus => {
  const work: AiWork = { task: 'marks', step: 'mark', skipped: [], parts, of: 24 };
  return { ...NOTHING, now: [work] };
};

let seen: Array<Asked | null> = [];
let root: ReturnType<typeof createRoot>;
const last = () => seen[seen.length - 1];

function Book({ id, on }: { id: string; on: boolean }) {
  seen.push(useAsked(id, on));
  return null;
}
const show = (id = 'b1', on = true) => act(async () => root.render(createElement(Book, { id, on })));
const after = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function tab(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
}

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset().mockResolvedValue(NOTHING);
  key = true;
  seen = [];
  root = createRoot(document.createElement('div'));
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('asking about a book', () => {
  it('asks at once, then every 20 s while it waits its turn', async () => {
    await show();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/v1/books/b1/ai');
    await after(19_000);
    expect(get).toHaveBeenCalledTimes(1);
    await after(1_000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('asks every 5 s while it is being worked on, and shows each part as it comes', async () => {
    get.mockResolvedValue(at(3));
    await show();
    get.mockResolvedValue(at(4));
    await after(4_900);
    expect(last()?.last).toEqual(at(3));
    await after(100);
    expect(get).toHaveBeenCalledTimes(2);
    expect(last()?.last).toEqual(at(4));
    expect(last()?.first).toEqual(at(3));
  });

  it('asks every 20 s of an older server, which never says what is being done', async () => {
    get.mockResolvedValue({ made: null, revisit: false, voices: false, music: false });
    await show();
    await after(19_000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('gives the same answer, and draws nothing again, until the server says something new', async () => {
    get.mockImplementation(async () => at(3));
    await show();
    const before = last();
    const drawn = seen.length;
    await after(20_000);
    expect(get).toHaveBeenCalledTimes(5);
    expect(last()).toBe(before);
    expect(seen.length).toBe(drawn);
  });

  it('never goes back while a server a few seconds behind has not heard that a task is ready', async () => {
    const scoring: AiWork = { task: 'music', step: 'save', skipped: [], parts: 0, of: 0 };
    const voices: AiStatus = { ...NOTHING, made: 'a', voices: true };
    get.mockResolvedValue({ ...voices, now: [scoring] });
    await show();
    const before = last();
    // Neither being done nor ready, and then with the next task begun.
    get.mockResolvedValue(voices);
    await after(5_000);
    get.mockResolvedValue({ ...voices, now: [{ ...scoring, task: 'notes', step: 'roster' }] });
    await after(5_000);
    expect(get).toHaveBeenCalledTimes(3);
    expect(last()).toBe(before);
    get.mockResolvedValue({ ...voices, made: 'b', music: true });
    await after(5_000);
    expect(last()?.last.music).toBe(true);
  });

  it('shows a real step back within half a minute, though nothing is being done', async () => {
    get.mockResolvedValue({ ...NOTHING, made: 'a', voices: true, music: true });
    await show();
    get.mockResolvedValue({ ...NOTHING, made: 'b', voices: true });
    await after(20_000);
    expect(last()?.last.music).toBe(true);
    await after(10_000);
    expect(last()?.last.music).toBe(false);
  });

  it('counts only answers in a row as a step back', async () => {
    get.mockResolvedValue(at(5));
    await show();
    for (const parts of [2, 2, 5, 2, 2]) {
      get.mockResolvedValue(at(parts));
      await after(5_000);
      expect(last()?.last).toEqual(at(5));
    }
    await after(5_000);
    expect(last()?.last).toEqual(at(2));
  });

  it('never asks again before a slow answer is in', async () => {
    let answer: (s: AiStatus) => void = () => {};
    get.mockImplementation(() => new Promise((r) => { answer = r; }));
    await show();
    await after(60_000);
    await tab(true);
    await tab(false);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => answer(at(1)));
    expect(last()?.last).toEqual(at(1));
    await after(5_000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('stops once everything is ready, even back from another tab', async () => {
    get.mockResolvedValue(DONE);
    await show();
    await after(120_000);
    await tab(true);
    await tab(false);
    expect(get).toHaveBeenCalledTimes(1);
    expect(last()?.last).toEqual(DONE);
  });

  it('stops once every task is done, though one made nothing', async () => {
    get.mockResolvedValue({ ...NOTHING, made: 'c', music: true, done: ['marks', 'music', 'notes'] });
    await show();
    await after(120_000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('knows a first answer that came late from one that came at once', async () => {
    get.mockResolvedValue(at(3));
    await show('b1');
    expect(last()?.late).toBe(false);
    get.mockResolvedValue(at(4));
    await after(5_000);
    expect(last()?.late).toBe(false);

    get.mockRejectedValue(new Error('offline'));
    await show('b2');
    get.mockResolvedValue(at(3));
    await after(20_000);
    expect(last()?.late).toBe(true);
  });

  it('asks nothing in a hidden tab, and at once when it is back', async () => {
    get.mockResolvedValue(at(3));
    await show();
    await tab(true);
    await after(60_000);
    expect(get).toHaveBeenCalledTimes(1);
    await tab(false);
    expect(get).toHaveBeenCalledTimes(2);
    await after(5_000);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('keeps what it knows while offline, and asks on', async () => {
    get.mockResolvedValue(at(3));
    await show();
    get.mockRejectedValue(new Error('offline'));
    await after(5_000);
    expect(last()?.last).toEqual(at(3));
    get.mockResolvedValue(at(5));
    await after(5_000);
    expect(last()?.last).toEqual(at(5));
  });

  it('starts as the switch goes on, though the reader’s key is only made then', async () => {
    key = false;
    await show('b1', false);
    await after(60_000);
    await show('b1', true);
    expect(get).toHaveBeenCalledTimes(0);
    key = true;
    await after(20_000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('never gives one book’s answer for another', async () => {
    get.mockResolvedValue(at(3));
    await show('b1');
    let answer: (s: AiStatus) => void = () => {};
    get.mockImplementation(() => new Promise((r) => { answer = r; }));
    await show('b2');
    expect(last()).toBeNull();
    expect(get).toHaveBeenLastCalledWith('/v1/books/b2/ai');
    await act(async () => answer(NOTHING));
    expect(last()?.last).toEqual(NOTHING);
  });

  it('asks no more once it is closed', async () => {
    get.mockResolvedValue(at(3));
    await show();
    await act(async () => root.render(null));
    await after(60_000);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
