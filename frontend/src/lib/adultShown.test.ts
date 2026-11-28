import { describe, expect, it } from 'vitest';
import { allHidden, readAdultShown, withoutAdult } from './adultShown';

describe('the 18+ switch', () => {
  it('is on with nothing kept, or something odd kept', () => {
    expect(readAdultShown(null)).toBe(true);
    expect(readAdultShown('')).toBe(true);
    expect(readAdultShown('true')).toBe(true);
    expect(readAdultShown('{"public":false}')).toBe(true);
    expect(readAdultShown('False')).toBe(true);
  });

  it('is off only when kept off', () => {
    expect(readAdultShown('false')).toBe(false);
  });

  it('hides 18+ manga only while off, and never one not known to be', () => {
    const items = [{ id: 'a', adult: true }, { id: 'b', adult: false }, { id: 'c' }];
    expect(withoutAdult(items, true)).toBe(items);
    expect(withoutAdult(items, false).map((i) => i.id)).toEqual(['b', 'c']);
    expect(withoutAdult([], false)).toEqual([]);
  });

  it('says a screen is all hidden only when it has some, all 18+, and the switch is off', () => {
    const adult = [{ adult: true }, { adult: true }];
    expect(allHidden(adult, false)).toBe(true);
    expect(allHidden(adult, true)).toBe(false);
    expect(allHidden([], false)).toBe(false);
    expect(allHidden([{ adult: true }, { adult: false }], false)).toBe(false);
    expect(allHidden([{ adult: true }, {}], false)).toBe(false);
  });
});
