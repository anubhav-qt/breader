import { describe, expect, it } from 'vitest';
import { CIRCLE, cruiseEase, finishFrame, finishFrom, finishMs, hermite01, PITCH, ringAt, SHIFT, spinFrame, spinHead, stillFrame, WORD_DOTS } from './dots';

/*
 * The loader’s dots: a true circle that spins, a finish that leaves it
 * at the speed it had and lands every dot on "breader", whole and centred, with nothing jumping.
 */

const TWO_PI = Math.PI * 2;
const TIMES = [0, 0.07, 0.4, 1.3, 2.71, 9.9];

/** How fast the light's head moves at the start of the finish begun t seconds in, in radians a second. */
function finishSpeed(t: number): number {
  const f = finishFrom(t);
  return ((f.endHead - f.startHead) * f.m0) / (f.circleMs / 1000);
}

describe('the ring', () => {
  it('is ten dots on a true circle, the first at its left', () => {
    expect(CIRCLE).toHaveLength(10);
    for (const d of CIRCLE) expect(Math.hypot(d.cx - 8.5, d.cy - 15.5)).toBeCloseTo(7, 9);
    expect(CIRCLE[0].ang).toBeCloseTo(Math.PI, 9);
  });

  it('lights a comet going round, never all alike', () => {
    for (const t of TIMES) {
      const lit = ringAt(t, false).map((d) => d.opacity);
      expect(Math.max(...lit)).toBeGreaterThan(0.6);
      expect(Math.min(...lit)).toBeLessThan(0.3);
    }
  });

  it('stands still and half lit for less motion, the same at any time', () => {
    expect(ringAt(3.3, true)).toEqual(ringAt(0, true));
    const lit = new Set(ringAt(0, true).map((d) => d.opacity));
    expect(lit.size).toBe(1);
  });
});

describe('the finish', () => {
  it('ends where the bowl starts, after at least one more turn', () => {
    for (const t of TIMES) {
      const f = finishFrom(t);
      expect(f.endHead - f.startHead).toBeGreaterThanOrEqual(TWO_PI);
      const left = (((f.endHead - Math.PI) % TWO_PI) + TWO_PI) % TWO_PI;
      expect(Math.min(left, TWO_PI - left)).toBeCloseTo(0, 9);
    }
  });

  it('leaves the spin at the speed the light had, or a touch faster, never slower', () => {
    for (const t of TIMES) {
      const spin = (spinHead(t + 0.0005) - spinHead(t - 0.0005)) / 0.001;
      const ratio = finishSpeed(t) / spin;
      expect(ratio).toBeGreaterThan(0.999);
      expect(ratio).toBeLessThan(1.2);
      // Only where the start speed is held at its least does it go any faster.
      if (finishFrom(t).m0 > 0.351) expect(ratio).toBeCloseTo(1, 6);
    }
  });

  it('takes the spin’s place with nothing jumping', () => {
    for (const t of TIMES) {
      const before = spinFrame(t).dots;
      const after = finishFrame(finishFrom(t), 0).dots;
      for (let i = 0; i < CIRCLE.length; i += 1) {
        expect(after[i].cx).toBeCloseTo(before[i].cx, 9);
        expect(after[i].cy).toBeCloseTo(before[i].cy, 9);
        expect(Math.abs(after[i].opacity - before[i].opacity)).toBeLessThan(0.1);
      }
      expect(finishFrame(finishFrom(t), 0).shift).toBe(SHIFT);
    }
  });

  it('settles the circle dots onto the bowl one by one, in its order, within the last turn', () => {
    for (const t of TIMES) {
      const f = finishFrom(t);
      for (let i = 0; i < f.lockMs.length; i += 1) {
        expect(f.lockMs[i]).toBeGreaterThanOrEqual(0);
        expect(f.lockMs[i]).toBeLessThanOrEqual(f.circleMs);
        if (i > 0) expect(f.lockMs[i]).toBeGreaterThan(f.lockMs[i - 1]);
      }
    }
  });

  it('ends with the whole word on its own dots, centred where it belongs', () => {
    const f = finishFrom(1.3);
    const end = finishFrame(f, finishMs(f) + 200);
    expect(end.dots).toHaveLength(WORD_DOTS);
    expect(end.shift).toBe(0);
    const places = new Set<string>();
    for (const d of end.dots) {
      expect(d.scale).toBeCloseTo(1, 6);
      expect(d.opacity).toBeCloseTo(1, 6);
      // On the grid: every dot sits on a Doto cell.
      expect(((d.cx - 1.5) / PITCH) % 1).toBeCloseTo(0, 6);
      places.add(`${d.cx.toFixed(3)},${d.cy.toFixed(3)}`);
    }
    // No two dots on one cell.
    expect(places.size).toBe(WORD_DOTS);
  });

  it('ends with the b of the logo, and six letters after it, five dots wide and one apart', () => {
    const f = finishFrom(0.4);
    const cells = finishFrame(f, finishMs(f)).dots.map((d) => [Math.round((d.cx - 1.5) / PITCH), Math.round((d.cy - 1.5) / PITCH)]);
    const logoB = [
      [0, 0], [0, 1], [0, 2], [2, 2], [3, 2], [0, 3], [1, 3], [4, 3],
      [0, 4], [4, 4], [0, 5], [1, 5], [4, 5], [0, 6], [2, 6], [3, 6],
    ].map(([c, r]) => `${c},${r}`).sort();
    const b = cells.filter(([c]) => c < 5).map(([c, r]) => `${c},${r}`).sort();
    expect(b).toEqual(logoB);
    const cols = cells.map(([c]) => c);
    expect(Math.max(...cols)).toBe(6 * 6 + 4);
    for (const c of cols) expect(c % 6).not.toBe(5);
  });

  it('draws as many dots in every frame as the word has', () => {
    const f = finishFrom(0.4);
    for (const ms of [0, 100, f.circleMs, f.circleMs + 80, finishMs(f)]) expect(finishFrame(f, ms).dots).toHaveLength(WORD_DOTS);
    expect(spinFrame(0.4).dots).toHaveLength(WORD_DOTS);
    expect(stillFrame().dots).toHaveLength(WORD_DOTS);
  });
});

describe('the easings', () => {
  it('go from 0 to 1, always on', () => {
    expect(hermite01(0, 1.2, 1.15)).toBe(0);
    expect(hermite01(1, 1.2, 1.15)).toBeCloseTo(1, 9);
    expect(cruiseEase(0)).toBe(0);
    expect(cruiseEase(1)).toBe(1);
    let last = 0;
    for (let i = 1; i <= 100; i += 1) {
      const v = cruiseEase(i / 100);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });

  it('glide with no jolt where the cruise begins and ends', () => {
    for (const at of [0.14, 0.86]) expect(cruiseEase(at + 1e-7) - cruiseEase(at - 1e-7)).toBeLessThan(1e-5);
  });
});
