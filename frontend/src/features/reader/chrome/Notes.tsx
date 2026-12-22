import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { moved, placeNote, type Box, type Shift } from './notePlace';

/*
 * The notes that come and go over the bottom of the reader: what the AI just made, a word on what
 * to do, the voice bar's question, the reader's toast, the touch tip and the row's nudge. Each sits
 * on one floor, just over the play row (or the bottom line with no row), set in CSS from --foot, so
 * a box the reader opens never moves them: it covers them. A note stays where it is. Only when it really
 * overlaps another does it move: sideways first, 12px inside the screen, and only if that can't
 * help, above the other, 6px apart. The note that came first keeps its place.
 *
 * A toast that waits for an answer isn't on the floor: it sits in the top line, over no words (reader.css).
 */

/** Every note that keeps out of the others' way. */
const NOTES = '.i3-notes > .i3-hint, .rd-toast > .toast, .sa-tip.is-touch, .pl-nudge';

/** A note's box as its CSS puts it: its own transforms and shift left out. */
function homeOf(el: HTMLElement): Box | null {
  const parent = el.offsetParent;
  if (!parent) return null;
  const at = parent.getBoundingClientRect();
  return { left: at.left + el.offsetLeft, top: at.top + el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
}

/** Keeps the reader's notes out of each other's way, for as long as the reader is open. */
function useApart(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const reader = ref.current?.closest<HTMLElement>('.rd');
    if (!reader) return;
    const shifts = new WeakMap<Element, Shift>();
    const firstSeen = new WeakMap<Element, number>();
    let seen = 0;

    // Run straight from the watchers, before the next paint, so a note never shows on another.
    const place = () => {
      const notes = [...reader.querySelectorAll<HTMLElement>(NOTES)];
      for (const el of notes) {
        if (firstSeen.has(el)) continue;
        firstSeen.set(el, seen);
        seen += 1;
        sizes.observe(el);
      }
      notes.sort((a, b) => (firstSeen.get(a) ?? 0) - (firstSeen.get(b) ?? 0));
      const screen = reader.getBoundingClientRect();
      const placed: Box[] = [];
      for (const el of notes) {
        const home = homeOf(el);
        if (!home) continue;
        const shift = placeNote(home, placed, screen.left, screen.right, shifts.get(el));
        shifts.set(el, shift);
        let translate = '';
        if (shift.x !== 0 || shift.y !== 0) translate = `${shift.x}px ${shift.y}px`;
        // Only a real change, so setting it never wakes the watchers again.
        if (el.style.translate !== translate) el.style.translate = translate;
        placed.push(moved(home, shift));
      }
    };
    // A note's text grows as it types, so each is watched for its size.
    const sizes = new ResizeObserver(place);
    // A new size of screen starts every note from home.
    const resized = () => {
      for (const el of reader.querySelectorAll(NOTES)) shifts.delete(el);
      place();
    };

    place();
    const comings = new MutationObserver(place);
    comings.observe(reader, { subtree: true, childList: true });
    window.addEventListener('resize', resized);
    return () => {
      comings.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', resized);
    };
  }, [ref]);
}

export function Notes({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useApart(ref);
  return <div ref={ref} className="i3-notes">{children}</div>;
}
