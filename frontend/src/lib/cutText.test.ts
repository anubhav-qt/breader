import { describe, expect, it } from 'vitest';
import { cutText, wholeCut } from './cutText';

describe('cutText', () => {
  it('leaves out an emoji at the cut whole', () => {
    expect(cutText('ab😀cd', 3)).toBe('ab');
    expect(cutText('ab😀cd', 4)).toBe('ab😀');
    expect(cutText('😀😀', 3)).toBe('😀');
    expect(cutText('😀', 1)).toBe('');
  });

  it('cuts other text right at the length, and leaves a short one as it is', () => {
    expect(cutText('abcdef', 3)).toBe('abc');
    expect(cutText('ab', 3)).toBe('ab');
    expect(cutText('ab😀', 4)).toBe('ab😀');
    expect(cutText('', 3)).toBe('');
  });
});

describe('wholeCut', () => {
  it('moves only a cut in the middle of an emoji', () => {
    expect(wholeCut('a😀b', 1)).toBe(1);
    expect(wholeCut('a😀b', 2)).toBe(1);
    expect(wholeCut('a😀b', 3)).toBe(3);
  });
});
