import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, OfflineError } from '../lib/api';
import { canComeBack, keepOpening, waitAfter } from './keepOpening';

vi.mock('../lib/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, _code: string, message: string) {
      super(message);
      this.status = status;
    }
  }
  return { ApiError, OfflineError: class extends Error {} };
});

/* A book opened by its address: tried again by itself while the server is away, never for a broken one. */

const away = () => new OfflineError();
const broken = () => new Error('This EPUB has no package document.');

describe('what can come back', () => {
  it('is no answer, a server’s own trouble, and a piece of the app that didn’t come', () => {
    expect(canComeBack(new OfflineError())).toBe(true);
    expect(canComeBack(new ApiError(503, 'laptop_off', 'Away'))).toBe(true);
    expect(canComeBack(new ApiError(500, 'error', 'Oops'))).toBe(true);
    expect(canComeBack(new ApiError(429, 'slow_down', 'Too many'))).toBe(true);
    expect(canComeBack(new TypeError('Failed to fetch'))).toBe(true);
    expect(canComeBack(new TypeError('Load failed'))).toBe(true);
    expect(canComeBack(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(canComeBack(new TypeError('Importing a module script failed.'))).toBe(true);
  });

  it('is never a book that’s broken or gone', () => {
    expect(canComeBack(new Error('This EPUB has no package document.'))).toBe(false);
    expect(canComeBack(new ApiError(404, 'not_found', 'Gone'))).toBe(false);
    expect(canComeBack(new ApiError(403, 'forbidden', 'No'))).toBe(false);
    expect(canComeBack(new TypeError('undefined is not an object'))).toBe(false);
    expect(canComeBack('Failed to fetch')).toBe(false);
  });
});

describe('keeping on opening a book', () => {
  const page = new EventTarget();
  let stop = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', page);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Starts on a book whose tries go as `tries` says, the last one for good. */
  function start(tries: Array<() => unknown>) {
    const open = vi.fn(async () => {
      const at = Math.min(open.mock.calls.length, tries.length) - 1;
      const went = tries[at]();
      if (went instanceof Error) throw went;
    });
    const onWait = vi.fn();
    const onBroken = vi.fn();
    stop = keepOpening({ open, onWait, onBroken });
    return { open, onWait, onBroken };
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const online = () => page.dispatchEvent(new Event('online'));

  it('opens it once when it opens', async () => {
    const { open, onWait, onBroken } = start([() => null]);
    await pass(600_000);
    online();
    await pass(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(onWait).not.toHaveBeenCalled();
    expect(onBroken).not.toHaveBeenCalled();
  });

  it('tries a broken book once, and says so once', async () => {
    const { open, onWait, onBroken } = start([broken]);
    await pass(600_000);
    online();
    await pass(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(onBroken).toHaveBeenCalledTimes(1);
    expect(onWait).not.toHaveBeenCalled();
  });

  it('waits longer each time the server is away, 30 seconds at most, and says so once', async () => {
    expect([1, 2, 3, 4, 5, 6, 60].map(waitAfter)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    const { open, onWait } = start([away]);
    await pass(0);
    expect(open).toHaveBeenCalledTimes(1);
    await pass(1_999);
    expect(open).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(open).toHaveBeenCalledTimes(2);
    await pass(3_999);
    expect(open).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(open).toHaveBeenCalledTimes(3);
    await pass(300_000);
    expect(open.mock.calls.length).toBeLessThan(16);
    expect(onWait).toHaveBeenCalledTimes(1);
  });

  it('opens it as the server answers again, and then stops', async () => {
    const { open } = start([away, away, () => null]);
    await pass(600_000);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('tries at once as the browser comes back online, one try at a time', async () => {
    const { open, onWait } = start([away]);
    await pass(100_000);
    const before = open.mock.calls.length;
    online();
    online();
    await pass(0);
    expect(open).toHaveBeenCalledTimes(before + 1);
    // Away still: the wait grows from the start again.
    await pass(2_000);
    expect(open).toHaveBeenCalledTimes(before + 2);
    expect(onWait).toHaveBeenCalledTimes(1);
  });

  it('gives up on a book found broken once the server answers', async () => {
    const { open, onBroken } = start([away, broken]);
    await pass(600_000);
    expect(open).toHaveBeenCalledTimes(2);
    expect(onBroken).toHaveBeenCalledTimes(1);
  });

  it('never tries or says anything once stopped, even with a try still out', async () => {
    let fail = () => {};
    const open = vi.fn(() => new Promise<void>((_, no) => { fail = () => no(away()); }));
    const onWait = vi.fn();
    stop = keepOpening({ open, onWait, onBroken: vi.fn() });
    stop();
    fail();
    await pass(600_000);
    online();
    await pass(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(onWait).not.toHaveBeenCalled();
  });
});
