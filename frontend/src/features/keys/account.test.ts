import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * Keyboard shortcuts and the account: logging in takes the account's, or gives it the device's when
 * it has none; a change while logged in goes up; one that couldn't is sent before anything is taken.
 */

const KEY = 'breader.keys.v1';
const UNSENT = 'breader.keys.unsent.v1';
const ME = 'me@example.com';

function fakeStorage(start: Record<string, string> = {}) {
  const m = new Map(Object.entries(start));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

/** The account on the server: null until saved. `down` makes every call fail, as offline. */
function fakeServer(start: Record<string, string[]> | null = null) {
  const server = { keys: start, down: false, saves: [] as unknown[] };
  const api = {
    get: vi.fn(async () => {
      if (server.down) throw new Error('offline');
      return { keys: server.keys };
    }),
    post: vi.fn(async (_path: string, body: { keys: Record<string, string[]> }) => {
      if (server.down) throw new Error('offline');
      server.keys = body.keys;
      server.saves.push(body.keys);
      return { keys: body.keys };
    }),
  };
  return { server, api };
}

async function load(start: Record<string, string> = {}, keys: Record<string, string[]> | null = null) {
  vi.resetModules();
  const ls = fakeStorage(start);
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('indexedDB', undefined);
  const { server, api } = fakeServer(keys);
  vi.doMock('../../lib/api', () => ({ api }));
  const account = await import('./account.ts');
  const bindings = await import('./bindings.ts');
  const kept = () => JSON.parse(ls.getItem(KEY) ?? 'null');
  const unsent = () => JSON.parse(ls.getItem(UNSENT) ?? 'null');
  return { ...account, ...bindings, server, api, kept, unsent };
}

/** Lets the calls in flight finish. */
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../../lib/api');
});

describe('shortcuts follow the account', () => {
  it('take the account’s place on this device at login', async () => {
    const k = await load({ [KEY]: JSON.stringify({ mute: ['n'] }) }, { full: [], nextPage: ['ArrowRight', 'PageDown', ' ', 'f'] });
    k.followAccount(ME);
    await settle();
    expect(k.readBindings().mute).toEqual(['m']);
    expect(k.readBindings().nextPage).toContain('f');
    expect(k.kept()).toEqual({ nextPage: ['ArrowRight', 'PageDown', ' ', 'f'], full: [] });
    // Taking them sends nothing back.
    expect(k.api.post).not.toHaveBeenCalled();
  });

  it('give the account this device’s when it has none', async () => {
    const k = await load({ [KEY]: JSON.stringify({ mute: ['n'] }) });
    k.followAccount(ME);
    await settle();
    expect(k.server.keys).toEqual({ mute: ['n'] });
    expect(k.unsent()).toBeNull();
  });

  it('give nothing when neither has any', async () => {
    const k = await load();
    k.followAccount(ME);
    await settle();
    expect(k.api.post).not.toHaveBeenCalled();
    expect(k.server.keys).toBeNull();
  });

  it('send each change while logged in, and none once logged out', async () => {
    const k = await load({}, {});
    k.followAccount(ME);
    await settle();
    k.setKey('mute', -1, 'n');
    await settle();
    expect(k.server.keys).toEqual({ mute: ['m', 'n'] });
    k.leaveAccount();
    k.removeKey('mute', 0);
    await settle();
    expect(k.server.keys).toEqual({ mute: ['m', 'n'] });
    expect(k.kept()).toEqual({ mute: ['n'] });
  });

  it('send the latest last when changes come fast', async () => {
    const k = await load({}, {});
    k.followAccount(ME);
    await settle();
    k.setKey('mute', -1, 'n');
    k.setKey('mute', -1, 'b');
    k.setKey('mute', -1, 'v');
    await settle();
    await settle();
    expect(k.server.keys).toEqual({ mute: ['m', 'n', 'b', 'v'] });
  });

  it('keep a change made offline, and send it before taking the account’s', async () => {
    const k = await load({}, { mute: ['x'] });
    k.followAccount(ME);
    await settle();
    k.server.down = true;
    k.setKey('mute', -1, 'n');
    await settle();
    expect(k.unsent()).toBe(ME);

    // A reload while it's still unsent: this device's are the newer.
    const again = await load({ [KEY]: JSON.stringify(k.kept()), [UNSENT]: JSON.stringify(ME) }, { mute: ['x'] });
    again.followAccount(ME);
    await settle();
    expect(again.server.keys).toEqual({ mute: ['x', 'n'] });
    expect(again.readBindings().mute).toEqual(['x', 'n']);
    expect(again.unsent()).toBeNull();
    expect(again.api.get).not.toHaveBeenCalled();
  });

  it('leave this device’s as they are when the server can’t be reached', async () => {
    const k = await load({ [KEY]: JSON.stringify({ mute: ['n'] }) }, { mute: ['x'] });
    k.server.down = true;
    k.followAccount(ME);
    await settle();
    expect(k.readBindings().mute).toEqual(['n']);
  });

  it('never give one account a change another left unsent', async () => {
    const k = await load({ [KEY]: JSON.stringify({ mute: ['n'] }), [UNSENT]: JSON.stringify('other@example.com') }, { mute: ['x'] });
    k.followAccount(ME);
    await settle();
    expect(k.api.post).not.toHaveBeenCalled();
    expect(k.readBindings().mute).toEqual(['x']);
    expect(k.unsent()).toBeNull();
  });

  it('send back as they came the keys of actions this build doesn’t have', async () => {
    const k = await load({}, { mute: ['x'], fromNewerApp: ['q'] });
    k.followAccount(ME);
    await settle();
    expect(k.readBindings().mute).toEqual(['x']);
    k.setKey('mute', -1, 'n');
    await settle();
    expect(k.server.keys).toEqual({ fromNewerApp: ['q'], mute: ['x', 'n'] });
  });

  it('send nothing for a change another tab made', async () => {
    const tab = new EventTarget();
    vi.stubGlobal('window', tab);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    const k = await load({}, {});
    k.followAccount(ME);
    await settle();
    localStorage.setItem(KEY, JSON.stringify({ mute: ['n'] }));
    tab.dispatchEvent(Object.assign(new Event('storage'), { key: KEY }));
    await settle();
    expect(k.readBindings().mute).toEqual(['n']);
    expect(k.api.post).not.toHaveBeenCalled();
  });

  it('send nothing queued once logged out', async () => {
    const k = await load({}, {});
    k.followAccount(ME);
    await settle();
    k.setKey('mute', -1, 'n');
    k.setKey('mute', -1, 'b');
    k.leaveAccount();
    await settle();
    await settle();
    expect(k.api.post).toHaveBeenCalledTimes(1);
  });
});
