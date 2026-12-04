import { describe, expect, it } from 'vitest';
import { opensAtMark } from './mark';
import type { ReadState } from './types';

const at = (section: number) => ({ section, block: 0, offset: 0 });
const read = (over: Partial<ReadState> = {}): ReadState => ({ pos: at(3), progress: 0.2, line: '', lastOpened: 0, ...over });

describe('opening a book right at its mark', () => {
  it('is at the mark when it opens where the mark is', () => {
    expect(opensAtMark(read({ mark: { pos: at(3), progress: 0.02, line: '' } }))).toBe(true);
    // No mark yet: the place read to is the mark.
    expect(opensAtMark(read())).toBe(true);
  });

  it('isn’t when it opens ahead of the mark, so a jump is still told', () => {
    expect(opensAtMark(read({ mark: { pos: at(1), progress: 0.1, line: '' } }))).toBe(false);
  });

  it('isn’t for a finished book, which stays finished', () => {
    expect(opensAtMark(read({ mark: { pos: at(3), progress: 1, line: '' } }))).toBe(false);
    expect(opensAtMark(read({ progress: 1 }))).toBe(false);
  });

  it('isn’t with no place to open at', () => {
    expect(opensAtMark(undefined)).toBe(false);
    expect(opensAtMark(read({ pos: undefined }))).toBe(false);
  });
});
