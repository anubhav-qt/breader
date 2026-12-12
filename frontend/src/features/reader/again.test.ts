import { describe, expect, it } from 'vitest';
import { AGAIN_FIRST_MS, AGAIN_MOST_MS, againAfter } from './again';

describe('a page asked for again', () => {
  it('waits 2 seconds the first time, then twice as long each time', () => {
    expect(againAfter(0)).toBe(AGAIN_FIRST_MS);
    expect(againAfter(0)).toBe(2000);
    expect(againAfter(1)).toBe(4000);
    expect(againAfter(2)).toBe(8000);
    expect(againAfter(3)).toBe(16_000);
  });

  it('never waits longer than 30 seconds, however often it failed', () => {
    expect(againAfter(4)).toBe(AGAIN_MOST_MS);
    expect(AGAIN_MOST_MS).toBe(30_000);
    expect(againAfter(50)).toBe(30_000);
  });
});
