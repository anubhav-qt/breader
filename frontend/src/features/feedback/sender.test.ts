import { afterEach, describe, expect, it, vi } from 'vitest';
import { feedbackSender } from './sender';

function fakeStorage(start: Record<string, string> = {}) {
  const kept: Record<string, string> = { ...start };
  return {
    kept,
    getItem: (k: string) => kept[k] ?? null,
    setItem: (k: string, v: string) => { kept[k] = v; },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('feedbackSender', () => {
  it('makes one id and gives the same back after', () => {
    const storage = fakeStorage();
    vi.stubGlobal('localStorage', storage);
    const first = feedbackSender();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(feedbackSender()).toBe(first);
    expect(Object.values(storage.kept)).toEqual([first]);
  });

  it('makes a new one in place of a kept value that isn’t an id', () => {
    vi.stubGlobal('localStorage', fakeStorage({ 'breader.feedbackSender.v1': 'bad id!' }));
    const made = feedbackSender();
    expect(made).not.toBe('bad id!');
    expect(made).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it('gives none where storage is blocked', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => {} });
    expect(feedbackSender()).toBeUndefined();
  });
});
