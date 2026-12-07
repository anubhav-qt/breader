import { describe, expect, it } from 'vitest';
import { EDGE, NOTE_GAP, overlaps, placeNote, type Box } from './notePlace';

/*
 * Where a note goes (notePlace.ts): it stays home unless it really overlaps a note placed before it,
 * then slides sideways inside the screen, and only goes above when sliding can't help.
 */

const SCREEN = { left: 0, right: 400 };

function box(left: number, width: number, top = 500, height = 27): Box {
  return { left, top, width, height };
}

function place(home: Box, others: Box[], was?: { x: number; y: number }) {
  return placeNote(home, others, SCREEN.left, SCREEN.right, was);
}

describe('overlaps', () => {
  it('is true for boxes sharing some area', () => {
    expect(overlaps(box(0, 100), box(50, 100))).toBe(true);
  });

  it('is false for boxes only touching', () => {
    expect(overlaps(box(0, 100), box(100, 100))).toBe(false);
    expect(overlaps(box(0, 100, 500), box(0, 100, 527))).toBe(false);
  });
});

describe('placeNote', () => {
  it('stays home with no other note', () => {
    expect(place(box(150, 100), [])).toEqual({ x: 0, y: 0 });
  });

  it('stays home when it overlaps nothing', () => {
    expect(place(box(150, 100), [box(10, 100)])).toEqual({ x: 0, y: 0 });
  });

  it('slides the shortest way sideways, a gap from the other', () => {
    const other = box(150, 100);
    const shift = place(box(180, 60), [other]);
    expect(shift.y).toBe(0);
    expect(shift.x).toBe(150 + 100 + NOTE_GAP - 180);
  });

  it('slides left when right would leave the screen', () => {
    const shift = place(box(300, 80), [box(280, 100)]);
    expect(shift).toEqual({ x: 280 - NOTE_GAP - 380, y: 0 });
  });

  it('keeps EDGE inside the screen when sliding', () => {
    // Right would end at 400 - 4, left would start at 4: both too near the edges.
    const shift = place(box(160, 80), [box(90, 220)]);
    expect(shift.x).toBe(0);
    expect(shift.y).toBeLessThan(0);
    expect(EDGE).toBe(12);
  });

  it('goes above, a gap apart, when sliding cannot help', () => {
    const other = box(50, 300, 500);
    const shift = place(box(100, 200, 500), [other]);
    expect(shift).toEqual({ x: 0, y: -(27 + NOTE_GAP) });
  });

  it('goes above every note it would meet on the way', () => {
    const low = box(50, 300, 500);
    const high = box(50, 300, 500 - 27 - NOTE_GAP);
    const shift = place(box(100, 200, 500), [low, high]);
    expect(shift.y).toBe(-2 * (27 + NOTE_GAP));
  });

  it('stays where it was while that is still clear', () => {
    const was = { x: 0, y: -33 };
    expect(place(box(100, 200), [], was)).toEqual(was);
  });

  it('moves from where it was only when a note now overlaps it there', () => {
    const was = { x: 0, y: -33 };
    const shift = place(box(100, 200, 500), [box(50, 300, 467)], was);
    expect(shift).toEqual({ x: 0, y: 0 });
  });
});
