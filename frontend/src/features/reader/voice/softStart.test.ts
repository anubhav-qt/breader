import { describe, expect, it } from 'vitest';
import { PHONON_RATE, QUICK_START_S, SOFT_START_S, softStart } from '@breader/shared/speech';

/*
 * Every Phonon clip starts with a small click (shared/src/speech.ts): its start is faded in,
 * so a new voice starts without a tick, and the words after it are left as they are.
 */

const FADE = Math.round(SOFT_START_S * PHONON_RATE);
const QUICK = Math.round(QUICK_START_S * PHONON_RATE);

/** A clip of one loudness all through: a voice's own quiet, or its words. */
const quiet = () => new Float32Array(FADE * 2).fill(0.005);
const words = () => new Float32Array(FADE * 2).fill(0.5);

describe('softStart', () => {
  it('starts from nothing and rises to full by the end of the fade', () => {
    const x = quiet();
    softStart(x);
    expect(x[0]).toBe(0);
    expect(x[FADE / 2]).toBeCloseTo(0.005 / 4, 5);
    expect(x[FADE - 1]).toBeCloseTo(0.005, 4);
  });

  it('leaves everything after the fade alone', () => {
    const x = quiet();
    softStart(x);
    expect(x.subarray(FADE)).toEqual(quiet().subarray(FADE));
  });

  it('leaves the first letter of a voice that speaks at once', () => {
    const x = words();
    softStart(x);
    expect(x[0]).toBe(0);
    expect(x[QUICK / 2]).toBeCloseTo(0.5 / 4, 3);
    expect(x.subarray(QUICK)).toEqual(words().subarray(QUICK));
  });

  it('quiets the click in front of a voice that speaks at once, and no more', () => {
    // As the Hindi voices give it: 0.03, 3 ms in, the voice rising from 5 ms on.
    const x = new Float32Array(PHONON_RATE);
    const click = 3 * 24;
    x[click] = 0.03;
    for (let i = 5 * 24; i < x.length; i++) {
      x[i] = Math.min(0.3, i / 1200);
    }
    softStart(x);
    expect(x[click]).toBeLessThan(0.003);
    // The voice is whole from 10 ms on.
    const whole = 10 * 24;
    expect(x[whole]).toBeCloseTo(whole / 1200, 5);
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
    expect(short[9]).toBeCloseTo((9 / 10) ** 2, 5);
    expect(() => softStart(new Float32Array(0))).not.toThrow();
  });
});
