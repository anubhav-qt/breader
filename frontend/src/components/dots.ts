/*
 * Breader's loader, drawn in Doto's square dots (the same grid as Logo.tsx): ten dots on a circle
 * with a light going round, and, as a book opens, the circle closing into the b of the logo and
 * "reader" written after it one letter at a time. Only the numbers live here, so they can be tested;
 * Ring.tsx and Reveal.tsx draw them.
 */

export const PITCH = 3.5;
export const DOT = 3;

/** One dot to draw: its centre, its size against a whole dot, and how strong it is. */
export interface DotAt {
  cx: number;
  cy: number;
  scale: number;
  opacity: number;
}

type Cell = readonly [col: number, row: number];
/** A glyph's dot, with how far along the pen's path it is (0 to 1). */
type Traced = readonly [col: number, row: number, at: number];

/** The b's bowl, going round from its left: the circle's dots land on these. */
const BOWL: readonly Cell[] = [[0, 4], [1, 3], [2, 2], [3, 2], [4, 3], [4, 4], [4, 5], [3, 6], [2, 6], [1, 5]];
/** The b's stem above the bowl, from the bowl up. */
const STEM_UP: readonly Cell[] = [[0, 3], [0, 2], [0, 1], [0, 0]];
/** The b's stem below the bowl. */
const STEM_DOWN: readonly Cell[] = [[0, 5], [0, 6]];

/** r, e, a and d as a hand writes them, each dot where the pen passes it. */
const GLYPHS: Record<'r' | 'e' | 'a' | 'd', readonly Traced[]> = {
  r: [[0, 6, 0], [0, 5, 0.14], [0, 4, 0.28], [0, 3, 0.42], [0, 2, 0.54], [1, 3, 0.58], [2, 2, 0.72], [3, 2, 0.86], [4, 3, 1]],
  e: [
    [0, 4, 0], [1, 4, 0.08], [2, 4, 0.16], [3, 4, 0.24], [4, 4, 0.32], [4, 3, 0.4], [3, 2, 0.48],
    [2, 2, 0.56], [1, 2, 0.64], [0, 3, 0.72], [0, 5, 0.8], [1, 6, 0.87], [2, 6, 0.94], [3, 6, 1],
  ],
  a: [
    [1, 2, 0], [2, 2, 0.09], [3, 2, 0.18], [4, 3, 0.27], [4, 4, 0.36], [3, 4, 0.44], [2, 4, 0.52],
    [1, 4, 0.6], [0, 5, 0.68], [1, 6, 0.76], [2, 6, 0.84], [3, 6, 0.92], [4, 5, 0.88], [4, 6, 1],
  ],
  d: [
    [4, 4, 0], [3, 3, 0.07], [2, 2, 0.14], [1, 2, 0.21], [0, 3, 0.28], [0, 4, 0.35], [0, 5, 0.42], [1, 6, 0.49],
    [2, 6, 0.56], [3, 5, 0.63], [4, 5, 0.65], [4, 6, 0.73], [4, 3, 0.7], [4, 2, 0.8], [4, 1, 0.9], [4, 0, 1],
  ],
};
const TAIL = ['r', 'e', 'a', 'd', 'e', 'r'] as const;

const TWO_PI = Math.PI * 2;
/** Where the light starts: the circle's left, the bowl's first dot. */
const START = Math.PI;
/** The circle's centre: the b's bowl's. */
const CX = 8.5;
const CY = 15.5;
const RADIUS = 7;
/** The word's middle: the circle starts here and the word glides back to the left as it grows. */
const WORD_MIDDLE = 71.5;
export const SHIFT = WORD_MIDDLE - CX;

/** The ring's box (viewBox), with the circle in its middle. */
export const RING_BOX = '0 7 17 17';
/** The whole word's box (viewBox). */
export const WORD_BOX = '-4 -3 151 31';

/** Writing "reader", all six letters. */
const READER_MS = 440;
/** Drawing the b's stem, after the circle closes. */
const STEM_MS = 155;
const STEM_BLOOM_MS = 85;
/** A circle dot sliding onto the bowl. */
const SETTLE_MS = 130;
/** The word shown whole before it goes. */
export const HOLD_MS = 340;
/** The trail behind the pen, in parts of a letter's path. */
const TRACE_TAIL = 0.22;

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

function easeInOutCubic(t: number): number {
  if (t < 0.5) return 4 * t * t * t;
  return 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Speeds up, glides at one speed, slows down: the word's move to the left. */
export function cruiseEase(t: number, ramp = 0.14): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (t < ramp) return (t * t) / (2 * ramp * (1 - ramp));
  if (t > 1 - ramp) return 1 - ((1 - t) * (1 - t)) / (2 * ramp * (1 - ramp));
  return (t - ramp * 0.5) / (1 - ramp);
}

/** How lit a dot at angle `ang` is, the light's head at `head` with a tail `tail` long. */
export function cometAt(ang: number, head: number, tail: number): number {
  let diff = (head - ang) % TWO_PI;
  if (diff < 0) diff += TWO_PI;
  // Just ahead of the head, a dot already starts to light.
  if (diff > TWO_PI - 0.52) return easeInOutCubic((diff - (TWO_PI - 0.52)) / 0.52);
  if (diff <= tail) return Math.pow(1 - diff / tail, 1.45);
  return 0;
}

/** Where the light's head is, `t` seconds in: about one turn a second, breathing a little. */
export const spinHead = (t: number) => t * 6.2 + 0.18 * Math.sin(t * 3.1);
const spinSpeed = (t: number) => 6.2 + 0.18 * 3.1 * Math.cos(t * 3.1);
const tailAt = (t: number) => 2.9 + 0.5 * Math.sin(t * 3.1);

/** A curve from 0 to 1 that leaves at speed m0 and arrives at speed m1: no jolt either end. */
export function hermite01(t: number, m0: number, m1: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) + (t3 - t2) * m1;
}

/** When hermite01 reaches y. */
function solveHermite(y: number, m0: number, m1: number): number {
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 14; k += 1) {
    const mid = (lo + hi) * 0.5;
    if (hermite01(mid, m0, m1) < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) * 0.5;
}

const center = (col: number, row: number) => ({ cx: col * PITCH + DOT / 2, cy: row * PITCH + DOT / 2 });

/** Each of the circle's dots: its angle, its place on the circle, and the bowl's dot it lands on. */
export const CIRCLE = BOWL.map(([col, row], i) => {
  const ang = (START + (i * TWO_PI) / BOWL.length) % TWO_PI;
  const bowl = center(col, row);
  return { ang, cx: CX + Math.cos(ang) * RADIUS, cy: CY + Math.sin(ang) * RADIUS, bowlCx: bowl.cx, bowlCy: bowl.cy };
});

/** The ring's dots, `t` seconds in; still (all half lit) when motion is to be kept down. */
export function ringAt(t: number, still: boolean): DotAt[] {
  const head = spinHead(t);
  const tail = tailAt(t);
  return CIRCLE.map((d) => {
    let lit = cometAt(d.ang, head, tail);
    if (still) lit = 0.5;
    return { cx: d.cx, cy: d.cy, scale: lerp(0.38, 1, lit), opacity: lerp(0.16, 1, lit) };
  });
}

interface Letter {
  start: number;
  ms: number;
  dots: { cx: number; cy: number; at: number }[];
}

const allTail = TAIL.reduce((sum, ch) => sum + GLYPHS[ch].length, 0);
/** Each letter of "reader" after the b: its dots, and when it's written, at one pen speed. */
const LETTERS: Letter[] = (() => {
  const out: Letter[] = [];
  let start = 0;
  TAIL.forEach((ch, i) => {
    const glyph = GLYPHS[ch];
    const ms = (glyph.length / allTail) * READER_MS;
    const shift = (i + 1) * 6;
    out.push({ start, ms, dots: glyph.map(([col, row, at]) => ({ ...center(shift + col, row), at })) });
    start += ms;
  });
  return out;
})();
const STEM_UP_AT = STEM_UP.map(([col, row]) => center(col, row));
const STEM_DOWN_AT = STEM_DOWN.map(([col, row]) => center(col, row));

/** The word's every dot, in the order Reveal.tsx keeps them: circle, stem, then each letter's. */
export const WORD_DOTS = CIRCLE.length + STEM_UP.length + STEM_DOWN.length + LETTERS.reduce((sum, l) => sum + l.dots.length, 0);

/** How the finish goes: fixed the moment loading ends, from where the light is then. */
export interface Finish {
  /** Seconds into the spin when it began. */
  from: number;
  startHead: number;
  endHead: number;
  /** The light's last turn, closing the circle. */
  circleMs: number;
  m0: number;
  m1: number;
  /** When each circle dot is passed for the last time and slides onto the bowl. */
  lockMs: number[];
}

/**
 * The finish, begun `t` seconds into the spin: the light goes on at the speed it had, slowing into
 * a last turn that ends where the bowl starts, each dot settling onto the b as the light leaves it.
 */
export function finishFrom(t: number): Finish {
  const startHead = spinHead(t);
  const speed = spinSpeed(t);
  const k = Math.ceil((startHead + TWO_PI * 1.03 - START) / TWO_PI);
  const endHead = START + k * TWO_PI;
  const travel = endHead - startHead;
  const circleMs = Math.round(430 + clamp01((travel - TWO_PI) / TWO_PI) * 190);
  const m0 = Math.max(0.35, Math.min(1.6, (speed * (circleMs / 1000)) / travel));
  const m1 = 1.15;
  const lastTurn = endHead - TWO_PI;
  const lockMs = CIRCLE.map((d, i) => {
    let a = lastTurn;
    if (i !== 0) {
      a = d.ang;
      while (a <= lastTurn) a += TWO_PI;
    }
    return solveHermite(clamp01((a - startHead) / travel), m0, m1) * circleMs;
  });
  return { from: t, startHead, endHead, circleMs, m0, m1, lockMs };
}

/** How long the finish takes, to the word whole. */
export const finishMs = (f: Finish) => f.circleMs + STEM_MS + READER_MS;

const HIDDEN: DotAt = { cx: 0, cy: 0, scale: 0, opacity: 0 };

/** The spinning circle, before the finish, `t` seconds in; the stem and letters not there yet. */
export function spinFrame(t: number): { dots: DotAt[]; shift: number } {
  const head = spinHead(t);
  const tail = 2.95 + 0.5 * Math.sin(t * 3.1);
  const dots: DotAt[] = CIRCLE.map((d) => {
    const lit = cometAt(d.ang, head, tail);
    return { cx: d.cx, cy: d.cy, scale: lerp(0.36, 1, lit), opacity: lerp(0.14, 1, lit) };
  });
  while (dots.length < WORD_DOTS) dots.push(HIDDEN);
  return { dots, shift: SHIFT };
}

/** The circle standing still, half lit, for readers who asked for less motion. */
export function stillFrame(): { dots: DotAt[]; shift: number } {
  const dots = ringAt(0, true);
  while (dots.length < WORD_DOTS) dots.push(HIDDEN);
  return { dots, shift: SHIFT };
}

/** The finish, `ms` into it: every dot of the word, and how far the word is from its place. */
export function finishFrame(f: Finish, ms: number): { dots: DotAt[]; shift: number } {
  const dots: DotAt[] = [];
  const turn = clamp01(ms / f.circleMs);
  const head = lerp(f.startHead, f.endHead, hermite01(turn, f.m0, f.m1));
  const tail = lerp(3, 4.1, turn);
  CIRCLE.forEach((d, i) => {
    const lock = f.lockMs[i];
    if (ms >= lock) {
      const p = easeOutCubic(clamp01((ms - lock) / SETTLE_MS));
      dots.push({ cx: lerp(d.cx, d.bowlCx, p), cy: lerp(d.cy, d.bowlCy, p), scale: 1, opacity: 1 });
      return;
    }
    const lit = cometAt(d.ang, head, tail);
    dots.push({ cx: d.cx, cy: d.cy, scale: lerp(0.36, 1, lit), opacity: lerp(0.14, 1, lit) });
  });

  // The stem rises from the bowl at the speed the light had, straight up.
  const up = clamp01((ms - f.circleMs) / STEM_MS);
  const top = lerp(CY, -0.7, 1 - Math.pow(1 - up, 1.6));
  for (const d of STEM_UP_AT) {
    const p = easeOutCubic(clamp01((d.cy + 1.6 - top) / 3.8));
    dots.push({ cx: d.cx, cy: d.cy, scale: lerp(0.22, 1, p), opacity: p });
  }
  STEM_DOWN_AT.forEach((d, i) => {
    const p = easeOutCubic(clamp01((ms - (f.circleMs - 32 + i * 26)) / STEM_BLOOM_MS));
    dots.push({ cx: d.cx, cy: d.cy, scale: lerp(0.22, 1, p), opacity: p });
  });

  // Then each letter, one after the other, along its pen's path.
  const lettersAt = f.circleMs + STEM_MS;
  for (const letter of LETTERS) {
    const u = clamp01((ms - (lettersAt + letter.start)) / letter.ms);
    for (const d of letter.dots) {
      if (u <= 0) {
        dots.push(HIDDEN);
        continue;
      }
      const p = easeOutCubic(clamp01((u * (1 + TRACE_TAIL) - d.at) / TRACE_TAIL));
      dots.push({ cx: d.cx, cy: d.cy, scale: lerp(0.24, 1, p), opacity: p });
    }
  }
  const shift = SHIFT * (1 - cruiseEase(clamp01((ms - lettersAt) / READER_MS)));
  return { dots, shift };
}

/** Draws one dot as a square, exactly, with its own attributes: no transforms to jitter. */
export function drawDot(el: SVGRectElement, d: DotAt) {
  if (d.opacity <= 0.002 || d.scale <= 0.01) {
    el.setAttribute('width', '0');
    el.setAttribute('height', '0');
    el.setAttribute('fill-opacity', '0');
    return;
  }
  const size = DOT * d.scale;
  el.setAttribute('x', (d.cx - size / 2).toFixed(3));
  el.setAttribute('y', (d.cy - size / 2).toFixed(3));
  el.setAttribute('width', size.toFixed(3));
  el.setAttribute('height', size.toFixed(3));
  el.setAttribute('fill-opacity', d.opacity.toFixed(3));
}

/** Whether the reader asked for less motion. */
export function stillWanted(): boolean {
  if (typeof matchMedia !== 'function') return false;
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}
