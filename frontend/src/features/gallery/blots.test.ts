import { describe, expect, it } from 'vitest';
import { blotsFor, maskFor, radiiFor } from './blots';

/** The share of a w by h card the patches cover, counted on a fine grid. */
function covered(id: string, p: number, w: number, h: number): number {
  const blots = blotsFor(id);
  const radii = radiiFor(blots, p, w, h);
  let hit = 0;
  const n = 100;
  for (let gy = 0; gy < n; gy++) {
    for (let gx = 0; gx < n; gx++) {
      const px = ((gx + 0.5) / n) * w;
      const py = ((gy + 0.5) / n) * h;
      const inside = blots.some((b, i) => {
        const dx = px - b.x * w;
        const dy = py - b.y * h;
        return dx * dx + dy * dy <= radii[i] * radii[i];
      });
      if (inside) hit++;
    }
  }
  return hit / (n * n);
}

describe('blotsFor', () => {
  it('gives each book its own pattern, the same every time', () => {
    expect(blotsFor('a')).toEqual(blotsFor('a'));
    expect(blotsFor('a')).not.toEqual(blotsFor('b'));
  });

  it('keeps every patch on the card', () => {
    for (const b of blotsFor('some-book')) {
      expect(b.x).toBeGreaterThan(0);
      expect(b.x).toBeLessThan(1);
      expect(b.y).toBeGreaterThan(0);
      expect(b.y).toBeLessThan(1);
    }
  });
});

describe('radiiFor', () => {
  it('covers about as much of the card as is read', () => {
    for (const p of [0.1, 0.3, 0.5, 0.8]) {
      expect(Math.abs(covered('book-1', p, 600, 300) - p)).toBeLessThan(0.06);
    }
  });

  it('draws nothing before a book is started or before the card has a size', () => {
    const blots = blotsFor('x');
    expect(radiiFor(blots, 0, 600, 300).every((r) => r === 0)).toBe(true);
    expect(radiiFor(blots, 0.5, 0, 0).every((r) => r === 0)).toBe(true);
  });
});

describe('maskFor', () => {
  it('is one circle a patch, and clear when there are none', () => {
    const blots = blotsFor('y');
    const mask = maskFor(blots, radiiFor(blots, 0.9, 600, 300));
    expect(mask.match(/radial-gradient/g)?.length).toBeGreaterThan(0);
    expect(maskFor(blots, blots.map(() => 0))).toBe('linear-gradient(transparent, transparent)');
  });
});
