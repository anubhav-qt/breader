import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORK, writeJson } from './lib.ts';

/*
 * The share of each book that fits each model, once one said a call was too long (balancer.ts).
 * Kept on disk, so after a restart the first call starts at the size that fit and isn't refused
 * all over again.
 */

const FILE = join(WORK, 'fits.json');

const isShare = (n: unknown): n is number => typeof n === 'number' && n > 0 && n <= 1;

/** The shares kept in `file`: none when there's no file or it can't be read. */
export function readFits(file: string): Map<string, number> {
  const fits = new Map<string, number>();
  if (!existsSync(file)) return fits;
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    console.error(`${file} can't be read: every book starts whole again.`);
    return fits;
  }
  if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return fits;
  for (const [key, share] of Object.entries(kept)) {
    if (isShare(share)) fits.set(key, share);
  }
  return fits;
}

const FITS = readFits(FILE);
const keyOf = (model: string, book: unknown) => `${model} ${String(book)}`;

/** The share of `book` that fits `model`, or undefined when it was never said to be too long. */
export function fitFor(model: string, book: unknown): number | undefined {
  return FITS.get(keyOf(model, book));
}

/** Keeps the share of `book` that fits `model`. A disk that won't take it only loses it at the next restart. */
export function keepFit(model: string, book: unknown, share: number) {
  FITS.set(keyOf(model, book), share);
  try {
    writeJson(FILE, Object.fromEntries(FITS));
  } catch (e) {
    console.error(`Couldn't keep how much of a book fits: ${e instanceof Error ? e.message : String(e)}`);
  }
}
