import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from './sync';

/** A comic kept off the file store is asked for until it's back (server lib/away.ts). */

const h = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message = '') {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return { ApiError, get: vi.fn(), post: vi.fn(), token: null as string | null };
});
vi.mock('../lib/api', () => ({ api: { get: h.get, post: h.post, onVia: () => {} }, ApiError: h.ApiError, OfflineError: class OfflineError extends Error {} }));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} }, readLocal: () => undefined }));
vi.mock('./shelf', () => ({ tokenForFile: () => h.token }));

const coming = () => new h.ApiError(409, 'coming_back', 'On its way.');
/** What the reader's shared library is opened with. */
const SHELF = 'shelf';
const LINK = { url: 'https://files.example/comic' };

beforeEach(() => {
  vi.useFakeTimers();
  h.get.mockReset();
  h.post.mockReset();
  h.token = null;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('pages')));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What a download ends in, its waits passed. */
async function ending(download: Promise<Blob>, ms: number) {
  const end = download.then((b) => b.text(), (e: Error) => e);
  await vi.advanceTimersByTimeAsync(ms);
  return end;
}

describe('a comic on its way back', () => {
  it('is asked for every 2 seconds until its link comes', async () => {
    h.get.mockRejectedValueOnce(coming()).mockRejectedValueOnce(coming()).mockResolvedValue(LINK);
    const end = ending(downloadFile('f1'), 4_000);
    expect(await end).toBe('pages');
    expect(h.get).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(LINK.url);
  });

  it('is waited for through a shared library too, which is asked each time', async () => {
    h.token = SHELF;
    h.post.mockRejectedValueOnce(coming()).mockResolvedValue(LINK);
    expect(await ending(downloadFile('f1', true), 2_000)).toBe('pages');
    expect(h.post).toHaveBeenCalledTimes(2);
    expect(h.get).not.toHaveBeenCalled();
  });

  it('is given up on after 5 minutes', async () => {
    h.get.mockImplementation(async () => { throw coming(); });
    const end = await ending(downloadFile('f1'), 5 * 60_000);
    expect(end).toMatchObject({ code: 'coming_back' });
    expect(h.get).toHaveBeenCalledTimes(151);
  });

  it('isn’t waited for when the ThinkPad can’t be reached', async () => {
    h.get.mockRejectedValue(new h.ApiError(409, 'home_away', 'Can’t be reached.'));
    expect(await ending(downloadFile('f1'), 0)).toMatchObject({ message: 'Can’t be reached.' });
    expect(h.get).toHaveBeenCalledTimes(1);
  });

  it('is fetched at once when it’s there', async () => {
    h.get.mockResolvedValue(LINK);
    expect(await ending(downloadFile('f1'), 0)).toBe('pages');
  });
});
