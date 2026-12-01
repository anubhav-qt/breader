import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * Background manga work (the 04:00 prefetch, the walk and its update pass) asks no model: grouping a
 * search's series (manga/same.ts) and checking Browse's tabs (manga/curate.ts) wait for a reader.
 * What the model told before is still used. An answer made without the model's word, because it was
 * left out or didn't answer in time, is kept as past its time for readers (Memo, lib/cache.ts): the
 * next to ask has it at once, and it's made again behind them, with the model.
 */

/** What's being made here: whether models are left out, and whether one's word was missed. */
interface Making {
  off: boolean;
  missed: boolean;
}

const making = new AsyncLocalStorage<Making>();

/** Runs fn asking no model. */
export function withoutModels<T>(fn: () => Promise<T>): Promise<T> {
  return making.run({ off: true, missed: false }, fn);
}

/** Whether models are left out here: background work. */
export function modelsOff(): boolean {
  const here = making.getStore();
  if (!here) return false;
  return here.off;
}

/** Says what's made here lacks a model's word: it was left out, or didn't answer in time. */
export function modelMissed(): void {
  const here = making.getStore();
  if (here) here.missed = true;
}

/** fn's answer, and whether it lacks a model's word. */
export async function noting<T>(fn: () => Promise<T>): Promise<{ value: T; missed: boolean }> {
  const outer = making.getStore();
  let off = false;
  if (outer) off = outer.off;
  const inner: Making = { off, missed: false };
  try {
    const value = await making.run(inner, fn);
    return { value, missed: inner.missed };
  } finally {
    // What it was made for lacks it too.
    if (inner.missed && outer) outer.missed = true;
  }
}
