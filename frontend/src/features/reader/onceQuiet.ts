import { useRef } from 'react';

/**
 * The latest of something the AI made, or while `wait`, the one before it. What's made while the
 * reader is listening waits for their next play, as if the book had opened then: a voice never
 * changes, stops to ask for a download, or gets music by itself under someone who may be asleep.
 */
export function useOnceQuiet<T>(latest: T, wait: boolean): T {
  const taken = useRef(latest);
  if (!wait) taken.current = latest;
  return taken.current;
}
