/*
 * Which page of a colour copy's chapter is the grey page read (tint.ts). Pages are told apart by how
 * they look small and grey: 24 by 36, blurred a little, scaled about their mean, so a page coloured,
 * redrawn sharper or a little lighter still looks the same. A spread is looked at as its two pages
 * too, right then left. Measured on four real chapters, colour against two grey copies each: 243 of
 * 245 pages paired as a whole-chapter alignment pairs them, from the first page on.
 */

export const LOOK_W = 24;
export const LOOK_H = 36;
/** At least this alike, it's the page: no need to look further. */
export const SURE = 0.6;
/** At least this alike, the best looked at is the page; less, the grey page has no colour one. */
export const MAYBE = 0.5;
/** How far either side of where it's expected a page is looked for. */
export const SPAN = 8;

/** A page's look: LOOK_W by LOOK_H grey levels, blurred, less their mean, of length 1. */
export type Look = Float32Array;

/** A page's looks: the whole, and for a spread its right half then its left. */
export interface PageLooks {
  whole: Look;
  halves: [Look, Look] | null;
}

/** Whether a picture this wide for its height is a spread: two pages side by side. */
export function isSpread(width: number, height: number): boolean {
  return width > height * 1.1;
}

/** The look of LOOK_W by LOOK_H grey levels, row by row. */
export function lookOf(grey: ArrayLike<number>): Look {
  return scaled(blurred(grey));
}

/** Gaussian blur, sigma 0.6, three by three, its edges as if repeated. */
function blurred(grey: ArrayLike<number>): Float32Array {
  const side = Math.exp(-1 / (2 * 0.6 * 0.6));
  const sum = 1 + 2 * side;
  const k = [side / sum, 1 / sum, side / sum];
  const across = new Float32Array(LOOK_W * LOOK_H);
  for (let y = 0; y < LOOK_H; y++) {
    for (let x = 0; x < LOOK_W; x++) {
      let v = 0;
      for (let d = -1; d <= 1; d++) {
        const xx = Math.min(LOOK_W - 1, Math.max(0, x + d));
        v += k[d + 1] * grey[y * LOOK_W + xx];
      }
      across[y * LOOK_W + x] = v;
    }
  }
  const out = new Float32Array(LOOK_W * LOOK_H);
  for (let y = 0; y < LOOK_H; y++) {
    for (let x = 0; x < LOOK_W; x++) {
      let v = 0;
      for (let d = -1; d <= 1; d++) {
        const yy = Math.min(LOOK_H - 1, Math.max(0, y + d));
        v += k[d + 1] * across[yy * LOOK_W + x];
      }
      out[y * LOOK_W + x] = v;
    }
  }
  return out;
}

/** Less its mean, of length 1; a page all one shade stays all zero, alike to nothing. */
function scaled(v: Float32Array): Look {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let length = 0;
  for (const x of v) length += (x - mean) * (x - mean);
  length = Math.sqrt(length);
  const out = new Float32Array(v.length);
  if (length === 0) return out;
  for (let i = 0; i < v.length; i++) out[i] = (v[i] - mean) / length;
  return out;
}

/** How alike two looks are: 1 the same, 0 nothing in common. */
export function likeness(a: Look, b: Look): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Where a grey page is in a colour chapter: its page, and which half of it when that's a spread. */
export interface Match {
  page: number;
  half: 0 | 1 | null;
}

/**
 * How alike a grey page is to a colour page, and the part of it that's alike: the whole, or a half
 * of a spread. A grey spread is only ever a colour spread. used: a half another grey page has.
 */
export function compare(grey: PageLooks, colour: PageLooks, used: 0 | 1 | null = null): { score: number; half: 0 | 1 | null } {
  if (grey.halves) {
    if (!colour.halves || used !== null) return { score: -1, half: null };
    return { score: likeness(grey.whole, colour.whole), half: null };
  }
  if (!colour.halves) return { score: likeness(grey.whole, colour.whole), half: null };
  let best = { score: -1, half: null as 0 | 1 | null };
  for (const half of [0, 1] as const) {
    if (half === used) continue;
    const score = likeness(grey.whole, colour.halves[half]);
    if (score > best.score) best = { score, half };
  }
  return best;
}

/** The colour pages to look at, nearest where it's expected first, then out either side, within from to to. */
export function tryOrder(expected: number, from: number, to: number): number[] {
  const near = [expected];
  for (let d = 1; d <= SPAN; d++) near.push(expected + d, expected - d);
  return near.filter((j) => j >= from && j <= to);
}

/**
 * One grey chapter against its colour chapter. Each page is looked for where the last one found says
 * it should be, then either side, never back past a page before it found, nor on past one after it.
 */
export class Matcher {
  private matched = new Map<number, Match | null>();
  /** How many pages on the colour chapter is from the grey: what the last page found says. */
  private offset: number | null = null;

  private readonly greyPages: number;
  private readonly colourPages: number;
  private readonly colourAt: (page: number) => Promise<PageLooks | null>;

  constructor(greyPages: number, colourPages: number, colourAt: (page: number) => Promise<PageLooks | null>) {
    this.greyPages = greyPages;
    this.colourPages = colourPages;
    this.colourAt = colourAt;
  }

  /** Where grey page k is, or null when the colour chapter hasn't got it. Asked once a page. */
  async match(k: number, grey: PageLooks): Promise<Match | null> {
    const had = this.matched.get(k);
    if (had !== undefined) return had;
    const found = await this.look(k, grey);
    this.matched.set(k, found);
    if (found) this.offset = found.page - k;
    return found;
  }

  private async look(k: number, grey: PageLooks): Promise<Match | null> {
    if (this.colourPages === 0) return null;
    const before = this.nearest(k, -1);
    const after = this.nearest(k, 1);
    let from = 0;
    if (before) from = before.page;
    let to = this.colourPages - 1;
    if (after) to = after.page;
    let expected = k + (this.offset ?? 0);
    if (this.offset === null) expected = Math.round((k * this.colourPages) / Math.max(1, this.greyPages));
    expected = Math.min(to, Math.max(from, expected));
    let best: Match | null = null;
    let bestScore = -1;
    for (const j of tryOrder(expected, from, to)) {
      const used = this.usedOf(j, before, after);
      if (used === 'all') continue;
      const colour = await this.colourAt(j);
      if (!colour) continue;
      const { score, half } = compare(grey, colour, used);
      if (score > bestScore) {
        bestScore = score;
        best = { page: j, half };
      }
      if (score >= SURE) break;
    }
    if (bestScore < MAYBE) return null;
    return best;
  }

  /** The nearest grey page found before k (step -1) or after it (step 1). */
  private nearest(k: number, step: -1 | 1): Match | null {
    let best: { k: number; m: Match } | null = null;
    for (const [i, m] of this.matched) {
      if (!m || (i - k) * step <= 0) continue;
      if (!best || Math.abs(i - k) < Math.abs(best.k - k)) best = { k: i, m };
    }
    return best?.m ?? null;
  }

  /** What of colour page j the pages found either side have: all of it, a half, or nothing. */
  private usedOf(j: number, before: Match | null, after: Match | null): 0 | 1 | null | 'all' {
    let used: 0 | 1 | null = null;
    for (const m of [before, after]) {
      if (!m || m.page !== j) continue;
      if (m.half === null) return 'all';
      if (used !== null && used !== m.half) return 'all';
      used = m.half;
    }
    return used;
  }
}
