import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * A library's first key: two tabs of one browser, each with no key yet, both make one at once.
 * Only one key may be kept and shown, or the key the other tab showed opens nothing.
 */

/** This browser's IndexedDB, shared by every tab. */
const disk = new Map<string, unknown>();
/** The data lock, shared by every tab, as Web Locks are. */
let lock: Promise<unknown> = Promise.resolve();
const adopted = vi.fn();

vi.mock('../lib/store', () => ({
  store: {
    get: async (k: string) => disk.get(k),
    set: async (k: string, v: unknown) => { disk.set(k, v); return true; },
    save: async (all: Record<string, unknown>) => { for (const [k, v] of Object.entries(all)) disk.set(k, v); },
    del: async (k: string) => { disk.delete(k); },
  },
  Cleared: class extends Error {},
}));
vi.mock('../lib/tabs', () => ({
  withData: <T>(fn: () => Promise<T>) => {
    const run = lock.then(fn, fn);
    lock = run.catch(() => {});
    return run;
  },
  tell: () => {},
  onNews: () => () => {},
}));
vi.mock('./sync', () => ({
  adopt: async () => { await adopted(); },
  queueLocked: async () => {},
  enterAccount: async () => ({}),
  startSync: async () => {},
  toWire: (r: unknown) => r,
  fromWire: (r: unknown) => r,
  editFromWire: (e: unknown) => e,
}));
vi.mock('../books/load', () => ({ forget: () => {} }));
vi.mock('../books/remote', () => ({ remoteOf: () => null }));
vi.mock('../books/mark', () => ({ laterMark: () => {} }));
vi.mock('../lib/report', () => ({ report: () => {} }));
vi.mock('./sharedAdds', () => ({ queueSharedAdd: async () => {}, sendSharedAdds: async () => {} }));
vi.mock('./shelf', () => ({ shelfCover: () => null }));

/** A tab: its own copy of the library module, over the shared disk and lock. */
async function tab() {
  vi.resetModules();
  return import('./useLibrary');
}

beforeEach(() => {
  disk.clear();
  adopted.mockClear();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('a library’s first key', () => {
  it('is made once when two tabs ask at the same moment, and only the tab that made it shows it', async () => {
    const a = await tab();
    const b = await tab();
    const [fromA, fromB] = await Promise.all([a.makeKey(), b.makeKey()]);
    const shown = [fromA, fromB].filter((k) => k !== null);
    expect(shown).toHaveLength(1);
    expect(disk.get('libraryKey')).toBe(shown[0]);
    expect(adopted).toHaveBeenCalledTimes(1);
  });

  it('is made once when one tab asks twice at once, and both asks wait until it is set up', async () => {
    let settle = () => {};
    adopted.mockImplementationOnce(() => new Promise<void>((done) => { settle = done; }));
    const a = await tab();
    let secondDone = false;
    const first = a.makeKey();
    const second = a.makeKey().then((k) => {
      secondDone = true;
      return k;
    });
    await vi.waitFor(() => expect(adopted).toHaveBeenCalledTimes(1));
    expect(secondDone).toBe(false);
    settle();
    const [k1, k2] = await Promise.all([first, second]);
    expect(k1).not.toBeNull();
    expect(k2).toBe(k1);
    expect(adopted).toHaveBeenCalledTimes(1);
  });

  it('keeps a key another tab saved earlier, and shows none', async () => {
    disk.set('libraryKey', 'BRDR-AAAA-BBBB-CCCC-DDDD-EEEE');
    const a = await tab();
    expect(await a.makeKey()).toBeNull();
    expect(disk.get('libraryKey')).toBe('BRDR-AAAA-BBBB-CCCC-DDDD-EEEE');
    expect(adopted).not.toHaveBeenCalled();
  });
});
