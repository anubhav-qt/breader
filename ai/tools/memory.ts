import { getHeapStatistics } from 'node:v8';
import type { HeapNow } from '../../shared/src/health.ts';

/*
 * The marker's memory. A call about a huge book holds megabytes of text while it's out, so calls
 * are let through by how full the memory is, not only by how many a model takes at once.
 */

/** The share of its heap the marker may fill before its calls wait for one out to end. */
const FULL = 0.6;

const inMb = (bytes: number) => Math.round(bytes / 2 ** 20);

function heapNow(): HeapNow {
  const used = process.memoryUsage();
  return { usedMb: inMb(used.heapUsed), limitMb: inMb(getHeapStatistics().heap_size_limit), rssMb: inMb(used.rss) };
}

/** How full the memory is. Tests put their own in. */
export const memory = { now: heapNow };

/** How often a call waiting for memory looks again. */
const LOOK_MS = 1_000;

/** The calls out whose text is built. */
let texts = 0;
/** The calls about to build their text, one behind the other. */
let line: Promise<unknown> = Promise.resolve();

function memoryFull(): boolean {
  const { usedMb, limitMb } = memory.now();
  return usedMb >= limitMb * FULL;
}

async function waitForRoom() {
  while (texts > 0 && memoryFull()) {
    await new Promise((r) => setTimeout(r, LOOK_MS));
  }
  texts++;
}

/**
 * Waits until there's memory for one more call's text: while the memory is nearly full, it waits
 * for a call out to end. With none out it goes, so nothing waits forever. The next in line looks
 * only once this one's text is built, or they'd all see the memory empty at once. The caller
 * gives it back (textDone).
 */
export function roomForText(): Promise<void> {
  const mine = line.then(waitForRoom);
  line = mine.then(() => new Promise((r) => setImmediate(r)));
  return mine;
}

/** A call's text is let go of. */
export function textDone() {
  texts--;
}
