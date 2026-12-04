import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * An import as every tab on a device sees it: one at a time, a tab gone quiet lets the next start,
 * and the series to check follow the server without losing what this device hasn't sent yet.
 */

const UNSURE = 'breader.import.unsure.v1';
const RUNNING = 'breader.import.running.v1';

function fakeStorage(start: Record<string, string> = {}) {
  const m = new Map(Object.entries(start));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    map: m,
  };
}

type Ls = ReturnType<typeof fakeStorage>;

/** A tab: its own copy of the module, over a storage the tabs share. */
async function tabOver(ls: Ls) {
  vi.resetModules();
  const heard: Record<string, (e: { key: string | null }) => void> = {};
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('window', {
    addEventListener: (name: string, f: (e: { key: string | null }) => void) => { heard[name] = f; },
    setInterval: () => 1,
    clearInterval: () => undefined,
  });
  const { importing, nothingToCheck } = await import('./importState');
  return { importing, nothingToCheck, heard };
}

const none = { found: new Set<string>(), checked: new Set<string>() };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('one import at a time on a device', () => {
  it('starts once, and not again while it runs', async () => {
    const { importing } = await tabOver(fakeStorage());
    expect(importing.start()).toBe(true);
    expect(importing.busy()).toBe(true);
    expect(importing.start()).toBe(false);
    importing.end([]);
    expect(importing.busy()).toBe(false);
    expect(importing.start()).toBe(true);
  });

  it('waits for another tab importing, and lets go when it ends', async () => {
    const ls = fakeStorage();
    const first = await tabOver(ls);
    expect(first.importing.start()).toBe(true);
    const second = await tabOver(ls);
    expect(second.importing.busy()).toBe(true);
    expect(second.importing.start()).toBe(false);
    first.importing.stopped();
    expect(ls.map.has(RUNNING)).toBe(false);
    expect(second.importing.start()).toBe(true);
  });

  it('takes over from a tab not heard from in 15 seconds', async () => {
    const ls = fakeStorage({ [RUNNING]: JSON.stringify({ tab: 'gone', at: Date.now() - 16_000 }) });
    const { importing } = await tabOver(ls);
    expect(importing.busy()).toBe(false);
    expect(importing.start()).toBe(true);
  });

  it('never lets go of another tab’s lock', async () => {
    const held = JSON.stringify({ tab: 'other', at: Date.now() });
    const ls = fakeStorage({ [RUNNING]: held });
    const { importing } = await tabOver(ls);
    importing.stopped();
    expect(ls.map.get(RUNNING)).toBe(held);
  });

  it('lets go as the tab closes', async () => {
    const ls = fakeStorage();
    const { importing, heard } = await tabOver(ls);
    importing.start();
    heard.pagehide({ key: null });
    expect(ls.map.has(RUNNING)).toBe(false);
  });
});

describe('the series to check', () => {
  it('are kept on the device, and Undo of a Discard puts one back', async () => {
    const ls = fakeStorage();
    const { importing } = await tabOver(ls);
    importing.added('a', 'Alpha');
    importing.checked('a');
    expect(importing.get().unsure).toEqual([]);
    importing.unchecked({ id: 'a', title: 'Alpha' });
    expect(importing.get().unsure).toEqual([{ id: 'a', title: 'Alpha' }]);
    expect(JSON.parse(ls.map.get(UNSURE)!)).toEqual([{ id: 'a', title: 'Alpha' }]);
  });

  it('follow the server: one checked on another device goes', async () => {
    const { importing } = await tabOver(fakeStorage());
    importing.added('a', 'Alpha');
    importing.added('b', 'Beta');
    importing.reconcile([{ id: 'b', title: 'Beta' }], none);
    expect(importing.get().unsure.map((u) => u.id)).toEqual(['b']);
  });

  it('keep one found here the server hasn’t heard of, and drop one checked here it hasn’t', async () => {
    const { importing } = await tabOver(fakeStorage());
    importing.added('new', 'New');
    importing.reconcile([{ id: 'done', title: 'Done' }], { found: new Set(['new']), checked: new Set(['done']) });
    expect(importing.get().unsure.map((u) => u.id)).toEqual(['new']);
  });

  it('are cleared for another library', async () => {
    const { importing } = await tabOver(fakeStorage());
    importing.added('a', 'Alpha');
    importing.end(['Lost']);
    importing.clear();
    expect(importing.get().unsure).toEqual([]);
    expect(importing.get().missing).toEqual([]);
  });

  it('show what another tab checked', async () => {
    const ls = fakeStorage();
    const { importing, heard } = await tabOver(ls);
    importing.added('a', 'Alpha');
    ls.map.set(UNSURE, '[]');
    heard.storage({ key: UNSURE });
    expect(importing.get().unsure).toEqual([]);
  });

  it('keep only those still in the library', async () => {
    const { importing } = await tabOver(fakeStorage());
    importing.added('a', 'Alpha');
    importing.added('b', 'Beta');
    importing.keepOnly(new Set(['b']));
    expect(importing.get().unsure.map((u) => u.id)).toEqual(['b']);
  });
});

describe('the Check message', () => {
  it('has said its piece once nothing is left: none to check and none missing', async () => {
    const { importing, nothingToCheck } = await tabOver(fakeStorage());
    expect(nothingToCheck(importing.get())).toBe(true);
    importing.added('a', 'Alpha');
    expect(nothingToCheck(importing.get())).toBe(false);
    importing.checked('a');
    expect(nothingToCheck(importing.get())).toBe(true);
    importing.end(['Lost']);
    expect(nothingToCheck(importing.get())).toBe(false);
  });
});
