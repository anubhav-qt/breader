import { describe, expect, it } from 'vitest';
import { markTracker, numberedBefore, opensAtMark, withChaptersRead } from './mark';
import type { LoadedBook, Position, ReadState } from './types';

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

describe('a manga’s mark in a chapter with no number', () => {
  const ch = (number: number | null) => ({ number });

  it('counts the numbered chapters read before it, by the last of them', () => {
    const chapters = [ch(1), ch(2), ch(12.5), ch(null), ch(13)];
    expect(numberedBefore(chapters, 3)).toBe(12);
  });

  it('looks past other extras before it', () => {
    expect(numberedBefore([ch(7), ch(null), ch(null)], 2)).toBe(7);
  });

  it('never counts the chapter it is in, only those before it', () => {
    expect(numberedBefore([ch(3), ch(5)], 1)).toBe(3);
  });

  it('counts none when nothing numbered comes before it', () => {
    expect(numberedBefore([ch(null), ch(1)], 0)).toBe(0);
    expect(numberedBefore([ch(null), ch(null)], 1)).toBe(0);
  });

  const mark = { pos: at(9), progress: 0.5, line: '' };
  const manga = (readBefore?: (pos: Position) => number | undefined) => ({ kind: 'manga', readBefore }) as unknown as LoadedBook;

  it('says so in the mark, for the lists', () => {
    expect(withChaptersRead(mark, manga(() => 12))).toEqual({ ...mark, chapters: 12 });
  });

  it('says nothing in a numbered chapter, and drops what an earlier mark said', () => {
    expect(withChaptersRead({ ...mark, chapters: 4 }, manga(() => undefined))).toEqual(mark);
  });

  it('says nothing for a book', () => {
    const book = { kind: 'flow' } as unknown as LoadedBook;
    expect(withChaptersRead({ ...mark, chapters: 4 }, book)).toEqual(mark);
  });
});

describe('a book that opens on its last words', () => {
  const words = 10_000;
  const end = { pos: at(9), progress: 1, line: 'The end', screen: 300 };
  const markAt = (progress: number) => ({ pos: at(8), progress, line: '' });

  it('is finished when the mark was on that screen', () => {
    expect(markTracker(markAt(0.95), words).step(end, 0).progress).toBe(1);
  });

  it('isn’t when the mark was pages before', () => {
    expect(markTracker(markAt(0.9), words).step(end, 0).progress).toBe(0.9);
  });
});
