import { describe, expect, it } from 'vitest';
import { colourShare, inColour } from './pictures';

/*
 * A page in colour already (pictures.ts) is told by its share of pixels far from grey: paper that
 * has yellowed a little is still grey.
 */

/** A small picture's pixels, each one of these colours in turn. */
function pixels(...colours: [number, number, number][]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colours.length * 4);
  colours.forEach(([r, g, b], p) => {
    out.set([r, g, b, 255], p * 4);
  });
  return out;
}

describe('colourShare', () => {
  it('is nothing on a grey page, ink and paper alike', () => {
    expect(colourShare(pixels([255, 255, 255], [20, 20, 20], [128, 128, 128]))).toBe(0);
  });

  it('is nothing on paper gone yellow', () => {
    expect(colourShare(pixels([240, 228, 205], [90, 78, 62]))).toBe(0);
  });

  it('is the share of pixels in colour', () => {
    expect(colourShare(pixels([230, 60, 40], [255, 255, 255], [40, 90, 200], [20, 20, 20]))).toBe(0.5);
  });
});

describe('inColour', () => {
  it('is a page with one pixel in 20 in colour, and not one with fewer', () => {
    const page = (coloured: number) => {
      const out: [number, number, number][] = [];
      for (let p = 0; p < 100; p++) {
        if (p < coloured) out.push([230, 60, 40]);
        else out.push([128, 128, 128]);
      }
      return pixels(...out);
    };
    expect(inColour(page(5))).toBe(true);
    expect(inColour(page(4))).toBe(false);
    expect(inColour(page(0))).toBe(false);
  });
});
