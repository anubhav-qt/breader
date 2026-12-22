import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * Shared stays on the library it shows through a reload. A new tab, or a list that lost that
 * library meanwhile, opens at the reader's default.
 */

let settings: Record<string, unknown> = {};
let tab: Map<string, string>;

vi.mock('../lib/api', () => ({
  ApiError: class ApiError extends Error {},
  OfflineError: class OfflineError extends Error {},
  api: {
    post: async (path: string) => {
      if (path === '/v1/shared/create') return { token: 'clib.sig3', key: 'BRDR-CCCC', name: 'Made' };
      return { books: [], name: null, public: false, access: 'key', mayPublish: false, mayName: false };
    },
  },
}));
vi.mock('../lib/store', () => ({ store: { find: async () => undefined, set: async () => {} } }));
vi.mock('./sync', () => ({ signedIn: <T>(fn: () => Promise<T>) => fn() }));
vi.mock('../features/reader/settings', () => ({
  readSetting: (name: string) => settings[name],
  writeSetting: (name: string, value: unknown) => { settings[name] = value; },
}));

const FIRST = { token: 'alib.sig1', n: 1, at: 1 };
const SECOND = { token: 'blib.sig2', n: 2, at: 2 };

/** The page loaded afresh, in the same tab. */
async function reload() {
  vi.resetModules();
  return import('./shelf');
}

beforeEach(() => {
  settings = { sharedLibraries: [FIRST, SECOND] };
  tab = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => tab.get(k) ?? null,
    setItem: (k: string, v: string) => { tab.set(k, v); },
    removeItem: (k: string) => { tab.delete(k); },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the library Shared shows', () => {
  it('stays through a reload', async () => {
    const shelf = await reload();
    expect(shelf.sharedNow().showing).toBe('alib.sig1');
    shelf.showLibrary('blib.sig2');
    expect((await reload()).sharedNow().showing).toBe('blib.sig2');
  });

  it('stays on the reader’s own', async () => {
    (await reload()).showLibrary('own');
    expect((await reload()).sharedNow().showing).toBe('own');
  });

  it('is found again by its new token', async () => {
    (await reload()).showLibrary('blib.sig2');
    settings.sharedLibraries = [FIRST, { ...SECOND, token: 'blib.sig9' }];
    expect((await reload()).sharedNow().showing).toBe('blib.sig9');
  });

  it('is the default in a new tab', async () => {
    (await reload()).showLibrary('blib.sig2');
    tab.clear();
    expect((await reload()).sharedNow().showing).toBe('alib.sig1');
  });

  it('is the default once the one shown has left the list', async () => {
    (await reload()).showLibrary('blib.sig2');
    settings.sharedLibraries = [FIRST];
    expect((await reload()).sharedNow().showing).toBe('alib.sig1');
  });

  it('follows a new default while the tab is at the default', async () => {
    const shelf = await reload();
    shelf.showLibrary('blib.sig2');
    shelf.showLibrary('alib.sig1');
    expect((await reload()).sharedNow().showing).toBe('alib.sig1');
    settings.sharedDefault = 'blib';
    expect((await reload()).sharedNow().showing).toBe('blib.sig2');
  });

  it('stays when the reader makes another one the default', async () => {
    const shelf = await reload();
    shelf.setDefaultLibrary('blib.sig2');
    expect(shelf.sharedNow().showing).toBe('alib.sig1');
    expect((await reload()).sharedNow().showing).toBe('alib.sig1');
  });

  it('stays when a library made meanwhile becomes the first in the list', async () => {
    settings.sharedLibraries = [];
    const shelf = await reload();
    expect(shelf.sharedNow().showing).toBe('own');
    await shelf.createLibrary('Made');
    expect(shelf.sharedNow().showing).toBe('own');
    expect((await reload()).sharedNow().showing).toBe('own');
  });

  it('never keeps a token', async () => {
    (await reload()).showLibrary('blib.sig2');
    expect([...tab.values()].join()).not.toContain('sig2');
  });

  it('opens at the default in a browser that keeps nothing', async () => {
    vi.stubGlobal('sessionStorage', undefined);
    const shelf = await reload();
    shelf.showLibrary('blib.sig2');
    expect(shelf.sharedNow().showing).toBe('blib.sig2');
    expect((await reload()).sharedNow().showing).toBe('alib.sig1');
  });
});
