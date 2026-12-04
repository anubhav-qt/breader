import { describe, expect, it } from 'vitest';
import type { BookRecord } from '../books/types';
import { shownCover, withCoverKept } from './library';

const covers = { a: 'blob:cover' };

function rec(over: Partial<BookRecord>): BookRecord {
  return { id: 'a', title: 'A', author: '', format: 'EPUB', source: 'file', shared: false, addedAt: 0, words: 0, color: 'ink', hasCover: true, progress: 0, line: '', lastOpened: 0, ...over };
}

describe('which covers show', () => {
  it('shows a new cover of a reader’s own book only once the model said yes to it', () => {
    expect(shownCover(rec({ coverOk: false }), covers)).toBeUndefined();
    expect(shownCover(rec({ coverOk: true }), covers)).toBe('blob:cover');
  });

  it('shows a cover from before the check until the model says no', () => {
    expect(shownCover(rec({}), covers)).toBe('blob:cover');
  });

  it('shows a manga’s, a sample’s and a preview’s as they are', () => {
    expect(shownCover(rec({ source: 'remote' }), covers)).toBe('blob:cover');
    expect(shownCover(rec({ format: 'CBZ' }), covers)).toBe('blob:cover');
    expect(shownCover(rec({ source: 'sample' }), covers)).toBe('blob:cover');
    expect(shownCover(rec({ source: 'placeholder' }), covers)).toBe('blob:cover');
  });

  it('shows nothing where this browser holds no picture', () => {
    expect(shownCover(rec({ coverOk: true, id: 'b' }), covers)).toBeUndefined();
  });
});

describe('a cover this browser keeps', () => {
  it('waits for its check when this browser found it and sends it', () => {
    expect(withCoverKept(rec({ hasCover: false, coverOk: true }), true)).toMatchObject({ hasCover: true, coverOk: false });
  });

  it('keeps the server’s yes when fetched from the server, so it still shows', () => {
    const kept = withCoverKept(rec({ hasCover: false, coverOk: true }), false);
    expect(kept.hasCover).toBe(true);
    expect(shownCover(kept, covers)).toBe('blob:cover');
  });

  it('keeps a cover from before the check showing when fetched', () => {
    const kept = withCoverKept(rec({ hasCover: false }), false);
    expect(kept.coverOk).toBeUndefined();
    expect(shownCover(kept, covers)).toBe('blob:cover');
  });

  it('keeps the server’s no when fetched', () => {
    expect(shownCover(withCoverKept(rec({ coverOk: false }), false), covers)).toBeUndefined();
  });
});
