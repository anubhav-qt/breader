/** A page that wouldn't open is asked for again after this, then twice as long each time, up to AGAIN_MOST_MS. */
export const AGAIN_FIRST_MS = 2000;
export const AGAIN_MOST_MS = 30_000;

/** How long a page that failed this many times waits before it's asked for again. */
export function againAfter(tries: number): number {
  const doubled = AGAIN_FIRST_MS * 2 ** tries;
  return Math.min(AGAIN_MOST_MS, doubled);
}
