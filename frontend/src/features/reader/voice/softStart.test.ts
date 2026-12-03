import { describe, expect, it } from 'vitest';
import { PHONON_RATE, SOFT_START_S, softStart } from '@breader/shared/speech';

/*
 * Every Phonon clip starts with a small click (shared/src/speech.ts): its start is faded in,
 * so a new voice starts without a tick, and the words after it are left as they are.
 */

const FADE = Math.round(SOFT_START_S * PHONON_RATE);

describe('softStart', () => {
  it('starts from nothing and rises to full by the end of the fade', () => {
    const x = new Float32Array(FADE * 2).fill(0.5);
    softStart(x);
    expect(x[0]).toBe(0);
    expect(x[FADE / 2]).toBeCloseTo(0.25, 3);
    expect(x[FADE - 1]).toBeCloseTo(0.5, 2);
  });

  it('leaves everything after the fade alone', () => {
    const x = new Float32Array(FADE * 2).fill(0.5);
    softStart(x);
    for (let i = FADE; i < x.length; i++) {
      expect(x[i]).toBe(0.5);
    }
  });

  it('quiets a click like the one Phonon starts with', () => {
    // About what Phonon gives: a 1 ms dip to 0.01, falling away over 12 ms.
    const x = new Float32Array(PHONON_RATE);
    for (let i = 0; i < 12 * 24; i++) {
      x[i] = -0.01 * Math.exp(-i / 48);
    }
    softStart(x);
    let peak = 0;
    for (let i = 0; i < FADE; i++) {
      peak = Math.max(peak, Math.abs(x[i]));
    }
    expect(peak).toBeLessThan(0.002);
  });

  it('takes a clip shorter than the fade, and an empty one', () => {
    const short = new Float32Array(10).fill(1);
    softStart(short);
    expect(short[0]).toBe(0);
    expect(short[9]).toBeCloseTo(9 / 10, 5);
    expect(() => softStart(new Float32Array(0))).not.toThrow();
  });
});
