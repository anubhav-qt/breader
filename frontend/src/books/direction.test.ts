import { describe, expect, it } from 'vitest';
import { giveDirections, readsLeftward } from './direction';
import { BookRefused, refuseBlank, refusedWhy } from './refused';
import type { FlowBook } from './types';

const HEBREW = '<p>בראשית ברא אלהים את השמים ואת הארץ</p>';
const ENGLISH = '<p>In the beginning God created the heaven and the earth.</p>';
const bookOf = (parts: Array<{ html: string; words: number; dir?: 'rtl' }>, more: Partial<FlowBook> = {}) =>
  ({ kind: 'flow', sections: parts.map((p) => ({ title: '', ...p })), words: parts.reduce((n, p) => n + p.words, 0), ...more }) as FlowBook;

describe('which way a book reads', () => {
  it('goes by its letters where its file says nothing', () => {
    expect(readsLeftward(HEBREW)).toBe(true);
    expect(readsLeftward('<p>كان يا ما كان في قديم الزمان</p>')).toBe(true);
    expect(readsLeftward(ENGLISH)).toBe(false);
    expect(readsLeftward('<p>1984</p>')).toBe(false);
    expect(readsLeftward(`${ENGLISH}<p>שלום</p>`)).toBe(false);
  });

  it('goes by its file, and never turns a Japanese book round', () => {
    expect(readsLeftward(ENGLISH, 'rtl')).toBe(true);
    expect(readsLeftward(`${ENGLISH}${HEBREW}`, undefined, true)).toBe(true);
    expect(readsLeftward('<p>これは本です。</p>', undefined, true)).toBe(false);
  });

  it('is the book’s when most of its words read so, each chapter keeping its own', () => {
    const most = bookOf([{ html: ENGLISH, words: 10 }, { html: HEBREW, words: 90 }]);
    giveDirections(most);
    expect(most.dir).toBe('rtl');
    expect(most.sections.map((s) => s.dir)).toEqual([undefined, 'rtl']);
    const few = bookOf([{ html: ENGLISH, words: 90 }, { html: HEBREW, words: 10 }]);
    giveDirections(few);
    expect(few.dir).toBeUndefined();
    expect(few.sections[1].dir).toBe('rtl');
  });
});

describe('a file with nothing to read', () => {
  it('is refused, saying why, but not one of pictures', () => {
    const blank = bookOf([{ html: '<p>&nbsp; </p>', words: 0 }, { html: '', words: 0 }]);
    expect(() => refuseBlank(blank)).toThrow(BookRefused);
    expect(() => refuseBlank(bookOf([]))).toThrow('This book has no text.');
    expect(() => refuseBlank(bookOf([{ html: '<img src="blob:a">', words: 0 }]))).not.toThrow();
    expect(() => refuseBlank(bookOf([{ html: '<p>1</p>', words: 1 }]))).not.toThrow();
  });

  it('has a reason only when refused', () => {
    expect(refusedWhy(new BookRefused('is locked by its shop'))).toBe('is locked by its shop');
    expect(refusedWhy(new Error('odd'))).toBeNull();
  });
});
