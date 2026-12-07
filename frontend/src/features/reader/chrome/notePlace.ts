/*
 * Where a note goes (chrome/Notes.tsx): home on its floor unless it really overlaps a note placed
 * before it; then sideways, EDGE inside the screen; then above, NOTE_GAP apart.
 */

/** How far a note keeps inside the screen's edges, and from another note. */
export const EDGE = 12;
export const NOTE_GAP = 6;

export interface Box { left: number; top: number; width: number; height: number }
export interface Shift { x: number; y: number }

const STILL: Shift = { x: 0, y: 0 };

export function moved(box: Box, by: Shift): Box {
  return { ...box, left: box.left + by.x, top: box.top + by.y };
}

/** True when two boxes share some area: touching edges isn't overlapping. */
export function overlaps(a: Box, b: Box): boolean {
  const apartX = a.left + a.width <= b.left || b.left + b.width <= a.left;
  const apartY = a.top + a.height <= b.top || b.top + b.height <= a.top;
  return !apartX && !apartY;
}

function hitsAny(box: Box, others: Box[]): boolean {
  return others.some((o) => overlaps(box, o));
}

/** Within the screen, EDGE in from both sides. */
function inside(box: Box, left: number, right: number): boolean {
  return box.left >= left + EDGE && box.left + box.width <= right - EDGE;
}

/** The smallest slide sideways that clears every other note, or null when none does. */
function sideways(home: Box, others: Box[], left: number, right: number): Shift | null {
  let best: Shift | null = null;
  for (const o of others) {
    const toRight = o.left + o.width + NOTE_GAP - home.left;
    const toLeft = o.left - NOTE_GAP - (home.left + home.width);
    for (const x of [toRight, toLeft]) {
      const box = moved(home, { x, y: 0 });
      if (!inside(box, left, right)) continue;
      if (hitsAny(box, others)) continue;
      if (best === null || Math.abs(x) < Math.abs(best.x)) best = { x, y: 0 };
    }
  }
  return best;
}

/** Straight up, over each note it meets, a gap apart, until it meets none. */
function above(home: Box, others: Box[]): Shift {
  let y = 0;
  // Each step goes over at least one more note, so there are at most as many steps as notes.
  for (let step = 0; step <= others.length; step++) {
    const box = moved(home, { x: 0, y });
    const hit = others.filter((o) => overlaps(box, o));
    if (!hit.length) break;
    const top = Math.min(...hit.map((o) => o.top));
    y = top - NOTE_GAP - (home.top + home.height);
  }
  return { x: 0, y };
}

/**
 * Where a note goes, from its home on the floor, among the notes placed before it: where it was
 * (`was`) while that's still clear, else home, else sideways, else above.
 */
export function placeNote(home: Box, others: Box[], left: number, right: number, was: Shift = STILL): Shift {
  const before = moved(home, was);
  if (!hitsAny(before, others)) return was;
  if (!hitsAny(home, others)) return STILL;
  const side = sideways(home, others, left, right);
  if (side) return side;
  return above(home, others);
}
