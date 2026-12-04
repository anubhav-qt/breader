import { describe, expect, it } from 'vitest';
import { edgeColour, inkFor } from './coverColour';
import { heroesFor } from './recent';

type Paint = (x: number, y: number) => [number, number, number];

/** A w by h cover, each pixel as paint says. */
function cover(w: number, h: number, paint: Paint): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b] = paint(x, y);
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
  }
  return px;
}

const RED: [number, number, number] = [200, 30, 30];
const BLUE: [number, number, number] = [30, 60, 200];
const WHITE: [number, number, number] = [250, 250, 250];
const BLACK: [number, number, number] = [10, 10, 10];

describe('edgeColour', () => {
  it('gives a plain cover its own colour', () => {
    expect(edgeColour(cover(40, 56, () => RED), 40, 56)).toEqual(RED);
  });

  it('lets the edge win over a middle of the same size', () => {
    // A frame 6 wide around a middle: about as many pixels each, but the frame touches the card.
    const framed = cover(40, 56, (x, y) => {
      const edge = x < 6 || y < 6 || x > 33 || y > 49;
      if (edge) return BLUE;
      return RED;
    });
    expect(edgeColour(framed, 40, 56)).toEqual(BLUE);
  });

  it('picks a colour over white paper when there is a fair share of it', () => {
    const splash = cover(40, 56, (x) => {
      if (x < 16) return RED;
      return WHITE;
    });
    expect(edgeColour(splash, 40, 56)).toEqual(RED);
  });

  it('gives a mostly black cover black', () => {
    const dark = cover(40, 56, (x, y) => {
      if (x === 20 && y === 28) return RED;
      return BLACK;
    });
    expect(edgeColour(dark, 40, 56)).toEqual(BLACK);
  });

  it('gives nothing for an empty cover', () => {
    expect(edgeColour(new Uint8ClampedArray(0), 0, 0)).toBeNull();
  });
});

describe('inkFor', () => {
  it('writes dark on light and white on dark', () => {
    expect(inkFor(WHITE)).toBe('#141414');
    expect(inkFor([240, 200, 60])).toBe('#141414');
    expect(inkFor(BLACK)).toBe('#FFFFFF');
    expect(inkFor(BLUE)).toBe('#FFFFFF');
  });
});

describe('heroesFor', () => {
  it('shows 1 on phones, 2 at medium widths, 3 wide', () => {
    expect(heroesFor(0)).toBe(1);
    expect(heroesFor(375)).toBe(1);
    expect(heroesFor(719)).toBe(1);
    expect(heroesFor(720)).toBe(2);
    expect(heroesFor(1179)).toBe(2);
    expect(heroesFor(1180)).toBe(3);
    expect(heroesFor(2560)).toBe(3);
  });
});
