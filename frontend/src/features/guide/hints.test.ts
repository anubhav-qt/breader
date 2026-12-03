import { describe, expect, it } from 'vitest';
import { nextHint, type HintSpec } from './hints';

const keep: HintSpec = { id: 'keep-books', text: 'Keep', always: true };
const guide: HintSpec = { id: 'guide', text: 'Guide' };

describe('nextHint', () => {
  it('shows a tip marked always even with tips off', () => {
    expect(nextHint([keep, guide], { tips: false, told: [] }, false)).toBe(keep);
  });

  it('shows no other tip with tips off', () => {
    expect(nextHint([guide], { tips: false, told: [] }, false)).toBeUndefined();
    expect(nextHint([keep, guide], { tips: false, told: ['keep-books'] }, false)).toBeUndefined();
  });

  it('shows each tip once, in order, with tips on', () => {
    expect(nextHint([keep, guide], { tips: true, told: [] }, false)).toBe(keep);
    expect(nextHint([keep, guide], { tips: true, told: ['keep-books'] }, false)).toBe(guide);
  });

  it('shows nothing while held back', () => {
    expect(nextHint([keep, guide], { tips: true, told: [] }, true)).toBeUndefined();
  });
});
