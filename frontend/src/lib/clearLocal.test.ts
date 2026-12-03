import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearLocal } from './store';

/* Log out empties this device's storage, but keeps what belongs to the device (data/useLibrary.ts reset). */

function fakeStorage(start: Record<string, string>) {
  const m = new Map(Object.entries(start));
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    clear: () => m.clear(),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('clearLocal', () => {
  it('empties it all but the keys it keeps', () => {
    const ls = fakeStorage({ 'breader.keys.v1': '{"mute":["n"]}', 'breader.reader.v1': '{}', other: 'x' });
    vi.stubGlobal('localStorage', ls);
    clearLocal(['breader.keys.v1', 'not-there']);
    expect(Object.fromEntries(ls.m)).toEqual({ 'breader.keys.v1': '{"mute":["n"]}' });
  });

  it('empties it all when it keeps nothing, and lets blocked storage be', () => {
    const ls = fakeStorage({ a: '1' });
    vi.stubGlobal('localStorage', ls);
    clearLocal();
    expect(ls.m.size).toBe(0);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    expect(() => clearLocal(['a'])).not.toThrow();
  });
});
