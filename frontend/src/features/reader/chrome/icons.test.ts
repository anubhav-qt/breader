import { describe, expect, it } from 'vitest';
import { dotClass, SWATCHES } from './icons';

describe('a dot icon', () => {
  it('gives a plain dot no class', () => {
    expect(dotClass('x', false)).toBeUndefined();
  });

  it('names a dot by its letter, so it can take a colour of its own', () => {
    expect(dotClass('a', false)).toBe('dot-a');
  });

  it('keeps a lit dot lit, with its letter or without', () => {
    expect(dotClass('x', true)).toBe('is-lit');
    expect(dotClass('b', true)).toBe('dot-b is-lit');
  });
});

describe('the Coloured swatches', () => {
  it('are four squares of nine dots, each its own letter', () => {
    const counts = new Map<string, number>();
    for (const row of SWATCHES) {
      for (const mark of row) {
        if (mark === '.') continue;
        counts.set(mark, (counts.get(mark) ?? 0) + 1);
      }
    }
    expect(Object.fromEntries(counts)).toEqual({ a: 9, b: 9, c: 9, d: 9 });
  });
});
