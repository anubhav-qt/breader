import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewMutation } from '@breader/shared/protocol';
import type { BookRecord, ReadState } from '../books/types';
import { broken, disk, fakeLocal, FULL, mend } from '../lib/fakeDisk';
import type { Library } from './useLibrary';

/*
 * A library is never lost to a browser that can't read or save for a moment, or for good: the
 * library's own code over a pretend IndexedDB that fails when told to.
 */

vi.mock('idb-keyval', async () => (await import('../lib/fakeDisk')).keyval);
// The hook, run by hand: its effects at once, and what it shows as it is now.
const memo = vi.hoisted(() => {
  let kept: { deps: unknown[]; value: unknown } | null = null;
  return (make: () => unknown, deps: unknown[]) => {
    if (!kept || kept.deps.some((d, i) => d !== deps[i])) kept = { deps, value: make() };
    return kept.value;
  };
});
vi.mock('react', () => ({
  useEffect: (run: () => void) => { run(); },
  useSyncExternalStore: (_: unknown, now: () => unknown) => now(),
  useState: (v: unknown) => [v, () => {}],
  useMemo: memo,
}));
vi.mock('../books/load', () => ({ forget: () => {} }));
vi.mock('../books/remote', () => ({ remoteOf: () => null }));
vi.mock('../lib/report', () => ({ report: () => {} }));
vi.mock('./shelf', () => ({ shelfCover: () => null, refreshLibrary: async () => {}, tokenForFile: () => null }));
vi.mock('../lib/api', () => ({
  api: { via: 'home', onVia: () => {}, get: () => Promise.reject(new Error('away')), post: () => Promise.reject(new Error('away')) },
  ApiError: class extends Error {},
  OfflineError: class extends Error {},
}));

const book = (id: string): BookRecord => ({ id, title: id, author: '', format: 'EPUB', source: 'file', shared: false, addedAt: 1, words: 0, color: 'rose', progress: 0, line: '', lastOpened: 1 });
const place = (block: number, lastOpened: number): ReadState => ({ pos: { section: 0, block, offset: 0 }, progress: block / 100, line: `line ${block}`, lastOpened, mark: { pos: { section: 0, block, offset: 0 }, progress: block / 100, line: `line ${block}` } });
const ids = (records: unknown) => (records as BookRecord[]).map((r) => r.id);
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

let notices: string[] = [];
let page: EventTarget & { location: { hash: string; reload: () => void } };
const asked = vi.fn(async () => true);

/** Opens the app in a tab: gives what it shows now, each time it's asked. */
async function openTab(): Promise<() => Library> {
  vi.resetModules();
  const { useLibrary } = await import('./useLibrary');
  const onNotice = (text: string) => { notices.push(text); };
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return () => useLibrary({ onNotice });
}

beforeEach(() => {
  mend();
  notices = [];
  asked.mockClear();
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal('localStorage', fakeLocal());
  page = Object.assign(new EventTarget(), {
    location: { hash: '', reload: () => {} },
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (t: number) => clearTimeout(t),
    setInterval: () => 0,
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  // Two tabs are two loads of the app here, so their lock is shared as a browser's is.
  const queues = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', {
    onLine: false,
    storage: { persist: asked },
    locks: {
      request: (name: string, fn: () => Promise<unknown>) => {
        const run = (queues.get(name) ?? Promise.resolve()).then(fn, fn);
        queues.set(name, run.catch(() => {}));
        return run;
      },
    },
  });
  disk.set('records', [book('b1'), book('b2')]);
  disk.set('reads', { b1: place(10, 5), b2: place(20, 6) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a library that can’t be read', () => {
  it('as the app opens is not empty: it opens by itself once it can, nothing written over it', async () => {
    broken.read = true;
    const lib = await openTab();
    lib();
    await seconds(10);
    expect(lib().ready).toBe(false);
    expect(notices).toEqual(['This device can’t read your books just now. Close this page and open it again.']);
    expect(ids(disk.get('records'))).toEqual(['b1', 'b2']);
    broken.read = false;
    await seconds(20);
    expect(lib().ready).toBe(true);
    expect(ids(lib().records)).toEqual(['b1', 'b2']);
    expect(ids(disk.get('records'))).toEqual(['b1', 'b2']);
  });

  it('is never shown as ready, though a book is added meanwhile, and keeps that book', async () => {
    broken.read = ['records'];
    const lib = await openTab();
    lib();
    await seconds(1);
    const adding = lib().addBook(book('b3'), 'words');
    await seconds(5);
    expect(lib().ready).toBe(false);
    expect(ids(disk.get('records'))).toEqual(['b1', 'b2']);
    broken.read = false;
    await seconds(20);
    await adding;
    expect(lib().ready).toBe(true);
    expect(ids(disk.get('records'))).toEqual(['b3', 'b1', 'b2']);
  });

  it.each(['records', 'reads', 'edits', 'libraryKey'])('as a change is saved (%s) waits, and saves once it can', async (key) => {
    const lib = await openTab();
    lib();
    await seconds(1);
    broken.read = [key];
    void lib().addBook(book('b3'), 'words');
    lib().saveRead('b1', place(30, 9));
    await seconds(3);
    expect(ids(lib().records)).toEqual(['b3', 'b1', 'b2']);
    expect(ids(disk.get('records'))).toEqual(['b1', 'b2']);
    broken.read = false;
    await seconds(10);
    expect(ids(disk.get('records'))).toEqual(['b3', 'b1', 'b2']);
    expect(disk.get('reads')).toMatchObject({ b1: { progress: 0.3 }, b2: { progress: 0.2 } });
  });

  it('never loses what waits for the server', async () => {
    const waiting = [{ id: 1, type: 'edit.put', bookId: 'b2', edit: { title: 'Kept' } }];
    disk.set('libraryKey', 'key');
    disk.set('sync', { libraryId: 'l1', clientId: 'c1', nextId: 2, rev: 5, registered: true, needsSnapshot: false, outbox: waiting, uploads: [] });
    const lib = await openTab();
    lib();
    await seconds(1);
    broken.read = ['sync'];
    lib().saveRead('b1', place(30, 9));
    await seconds(3);
    expect(disk.get('sync')).toMatchObject({ clientId: 'c1', outbox: waiting });
    broken.read = false;
    await seconds(10);
    const sync = disk.get('sync') as { clientId: string; outbox: NewMutation[] };
    expect(sync.clientId).toBe('c1');
    expect(sync.outbox.map((m) => m.type)).toEqual(['edit.put', 'read.put']);
  });
});

describe('a full device', () => {
  it('says so once, shows the book, and saves it by itself when there is room again', async () => {
    const lib = await openTab();
    lib();
    await seconds(1);
    broken.write = FULL;
    await Promise.all([lib().addBook(book('b3'), 'words'), seconds(1)]);
    expect(notices).toEqual(['This device couldn’t keep the book: it may be full. It’s only here until this page closes.']);
    expect(ids(lib().records)).toEqual(['b3', 'b1', 'b2']);
    // Another tab takes a book out meanwhile: that stays so.
    disk.set('records', [book('b2')]);
    broken.write = null;
    await seconds(60);
    expect(ids(disk.get('records'))).toEqual(['b3', 'b2']);
    expect(ids(lib().records)).toEqual(['b3', 'b2']);
  });

  it('asks the browser to keep the library once, as its first book goes in', async () => {
    disk.clear();
    const lib = await openTab();
    lib();
    await seconds(1);
    for (const id of ['b1', 'b2']) await Promise.all([lib().addBook(book(id), 'words'), seconds(1)]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([]);
  });
});

describe('logging out', () => {
  it('leaves nothing for a save of any tab to bring back', async () => {
    const one = await openTab();
    one();
    await seconds(1);
    const two = await openTab();
    two();
    await seconds(1);
    one().saveRead('b1', place(30, 9));
    two().saveRead('b2', place(40, 9));
    const out = one().reset();
    await seconds(0);
    await out;
    page.dispatchEvent(new Event('pagehide'));
    await seconds(10);
    expect(disk.size).toBe(0);
    expect(localStorage.getItem('breader.lastPlaces.v1')).toBeNull();
  });
});

describe('a page that closes right after a turn', () => {
  /** Reads on, and the page closes with no time for IndexedDB. */
  async function closedAt(read: ReadState) {
    const lib = await openTab();
    lib();
    await seconds(1);
    lib().saveRead('b1', read);
    broken.write = new Error('closing');
    page.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    vi.clearAllTimers();
    broken.write = null;
  }

  it('opens at that place next time, and tells the server', async () => {
    disk.set('libraryKey', 'key');
    disk.set('sync', { libraryId: 'l1', clientId: 'c1', nextId: 1, rev: 5, registered: true, needsSnapshot: false, outbox: [], uploads: [] });
    await closedAt(place(30, 9));
    expect(disk.get('reads')).toMatchObject({ b1: { progress: 0.1 } });
    const lib = await openTab();
    lib();
    await seconds(2);
    expect(lib().reads.b1).toMatchObject({ progress: 0.3, mark: { progress: 0.3 } });
    expect(disk.get('reads')).toMatchObject({ b1: { progress: 0.3 }, b2: { progress: 0.2 } });
    expect((disk.get('sync') as { outbox: NewMutation[] }).outbox).toMatchObject([{ type: 'read.put', bookId: 'b1' }]);
    expect(localStorage.getItem('breader.lastPlaces.v1')).toBeNull();
  });

  it('gives way to a later place, but keeps the furthest mark', async () => {
    await closedAt(place(30, 9));
    disk.set('reads', { b1: place(15, 50), b2: place(20, 6) });
    const lib = await openTab();
    lib();
    await seconds(2);
    expect(lib().reads.b1).toMatchObject({ progress: 0.15, lastOpened: 50, mark: { progress: 0.3 } });
  });

  it('adds to the places another closed page left', async () => {
    localStorage.setItem('breader.lastPlaces.v1', JSON.stringify({ b2: place(70, 8) }));
    disk.set('libraryKey', 'key');
    const lib = await openTab();
    const { keepLeft, takeLeft } = await import('./lastPlaces');
    keepLeft([{ type: 'read.put', bookId: 'b1', read: place(30, 9) }]);
    expect(Object.keys(takeLeft())).toEqual(['b2', 'b1']);
    lib();
    await seconds(2);
    expect(lib().reads).toMatchObject({ b1: { progress: 0.3 }, b2: { progress: 0.7 } });
  });

  it('is dropped by the save that got through, not by another tab’s', async () => {
    const other = await openTab();
    other();
    await seconds(1);
    await closedAt(place(30, 9));
    other().saveRead('b2', place(50, 10));
    await seconds(2);
    expect(localStorage.getItem('breader.lastPlaces.v1')).not.toBeNull();
    const lib = await openTab();
    lib();
    await seconds(2);
    expect(lib().reads).toMatchObject({ b1: { progress: 0.3 }, b2: { progress: 0.5 } });
    expect(localStorage.getItem('breader.lastPlaces.v1')).toBeNull();
  });
});

describe('the library the app is given', () => {
  it('is the same one until something in it changes', async () => {
    const lib = await openTab();
    lib();
    await seconds(1);
    const before = lib();
    expect(lib()).toBe(before);
    before.setFinished('b1', true, { progress: 0, line: '', lastOpened: 1 });
    expect(lib()).not.toBe(before);
    expect(lib().setFinished).toBe(before.setFinished);
  });
});
