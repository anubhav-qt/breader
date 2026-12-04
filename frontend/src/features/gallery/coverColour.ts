import { useEffect, useState } from 'react';
import type { ShelfItem } from '../../data/useLibrary';
import { readLocal, writeLocal } from '../../lib/store';

/*
 * A hero card's colour, from its cover (features/gallery/Hero.tsx): the colour most of the cover
 * has, its edges counting more, since the outer band is what touches the card.
 */

export type Rgb = [number, number, number];

/** The cover is read this small: enough to tell its colours, quick to count. */
const W = 40;
const H = 56;
/** Colours kept for the next visit, so a hero opens in its colour. The newest this many stay. */
const KEEP = 60;
const KEY = 'breader.coverColours.v1';

/**
 * The cover's colour from its pixels (RGBA, w by h). Close colours count together; a pixel near
 * the edge counts up to 4 times one in the middle. Stronger colours count more, and black, white
 * and grey less: a cover of ink lines over splashes of colour gets that colour, and only a cover
 * mostly white or black gets that.
 */
export function edgeColour(px: ArrayLike<number>, w: number, h: number): Rgb | null {
  const buckets = new Map<number, { w: number; r: number; g: number; b: number }>();
  const half = Math.min(w, h) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const toEdge = Math.min(x, y, w - 1 - x, h - 1 - y) / half;
      const nearEdge = 1 - toEdge;
      const weight = 1 + 3 * nearEdge * nearEdge;
      const r = px[i];
      const g = px[i + 1];
      const b = px[i + 2];
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { w: 0, r: 0, g: 0, b: 0 };
        buckets.set(key, bucket);
      }
      bucket.w += weight;
      bucket.r += r * weight;
      bucket.g += g * weight;
      bucket.b += b * weight;
    }
  }
  let best: Rgb | null = null;
  let bestScore = 0;
  for (const k of buckets.values()) {
    const rgb: Rgb = [k.r / k.w, k.g / k.w, k.b / k.w];
    const hi = Math.max(...rgb);
    const lo = Math.min(...rgb);
    let score = k.w * (0.25 + (hi - lo) / 255);
    const grey = hi < 50 || (hi - lo) / hi < 0.2;
    if (grey) score *= 0.6;
    if (score > bestScore) {
      best = rgb;
      bestScore = score;
    }
  }
  if (!best) return null;
  return [Math.round(best[0]), Math.round(best[1]), Math.round(best[2])];
}

/** The words on a cover's colour: near black on a light one, white on a dark one. */
export function inkFor(rgb: Rgb): string {
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  if (lum > 0.55) return '#141414';
  return '#FFFFFF';
}

export const rgbCss = (rgb: Rgb) => `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`;

/** What a cover is known by across visits: a file in this browser by its book, any other by its address. */
export function coverKey(b: ShelfItem): string | null {
  if (!b.coverUrl) return null;
  if (b.coverUrl.startsWith('blob:')) return `${b.id}:${b.coverId ?? 'here'}`;
  return b.coverUrl;
}

let known: Array<[string, Rgb]> | null = null;
const asked = new Map<string, Promise<Rgb | null>>();

function knownList(): Array<[string, Rgb]> {
  if (!known) known = readLocal<Array<[string, Rgb]>>(KEY, []);
  return known;
}

function knownColour(key: string): Rgb | null {
  const hit = knownList().find(([k]) => k === key);
  if (!hit) return null;
  return hit[1];
}

function keep(key: string, rgb: Rgb) {
  const rest = knownList().filter(([k]) => k !== key);
  known = [[key, rgb] as [string, Rgb], ...rest].slice(0, KEEP);
  writeLocal(KEY, known);
}

/** Reads the cover's pixels; null when it won't load or can't be read (a site that doesn't allow it). */
function readCover(url: string): Promise<Rgb | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, W, H);
        resolve(edgeColour(ctx.getImageData(0, 0, W, H).data, W, H));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function colourOf(key: string, url: string): Promise<Rgb | null> {
  let p = asked.get(key);
  if (!p) {
    p = readCover(url).then((rgb) => {
      if (rgb) keep(key, rgb);
      return rgb;
    });
    asked.set(key, p);
  }
  return p;
}

/** A book's cover colour: at once when it was read before, else once the cover is read; null until then, or with no cover. */
export function useCoverColour(b: ShelfItem): Rgb | null {
  const key = coverKey(b);
  const url = b.coverUrl;
  const [got, setGot] = useState<{ key: string; rgb: Rgb } | null>(null);
  useEffect(() => {
    if (!key || !url || knownColour(key)) return;
    let live = true;
    colourOf(key, url).then((rgb) => {
      if (live && rgb) setGot({ key, rgb });
    });
    return () => { live = false; };
  }, [key, url]);
  if (!key) return null;
  if (got && got.key === key) return got.rgb;
  return knownColour(key);
}
