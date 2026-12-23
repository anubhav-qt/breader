import { describe, expect, it } from 'vitest';
import { onCanvas, paperIn } from './pictures';

/** A picture of 100 dots: so many of each colour. */
function dots(...colours: Array<[number, number[]]>): Uint8ClampedArray {
  const all = colours.flatMap(([count, rgb]) => Array.from({ length: count }, () => [...rgb, 255]));
  return new Uint8ClampedArray(all.flat());
}

const CREAM = [252, 236, 205];
const INK = [60, 45, 30];

describe('a page’s paper', () => {
  it('is told whatever its colour, under its print', () => {
    expect(paperIn(dots([80, CREAM], [20, INK]))).toEqual(CREAM);
    expect(paperIn(dots([100, [255, 255, 255]]))).toEqual([255, 255, 255]);
  });

  it('is still paper when it’s uneven', () => {
    expect(paperIn(dots([40, CREAM], [40, [240, 222, 188]], [20, INK]))).not.toBeNull();
  });

  it('is none in a photo or on a dark cover', () => {
    expect(paperIn(dots([30, [240, 60, 40]], [30, [60, 200, 90]], [40, [30, 60, 220]]))).toBeNull();
    expect(paperIn(dots([95, INK], [5, CREAM]))).toBeNull();
  });
});

describe('a page’s pictures', () => {
  it('are only what’s on the page as it’s trimmed, so a scan is seen whole', () => {
    expect(onCanvas([[-20, -30, 560, 760]], 496, 588)).toEqual([[0, 0, 496, 588]]);
    expect(onCanvas([[500, 0, 560, 80], [490, 0, 560, 80], [10, 10, 60, 60]], 496, 588)).toEqual([[10, 10, 60, 60]]);
  });
});
