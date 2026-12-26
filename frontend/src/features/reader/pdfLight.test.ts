// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Box } from '../../books/pdf/page';
import { besideLine, paintFound, paintLight, paintNumbers, type Frame } from './pdfLight';
import type { PageWords } from './pdfWords';

const FRAME: Frame = { x: 40, y: 40, w: 300, h: 400 };
const letter = (x0: number, x1: number): Box => ({ x0, x1, y0: 100, y1: 114 });
/** A number is about 1.55 times as wide as its size. */
const reach = (size: number) => size * 1.55;

/** What's left beside the page on a phone. */
const PAST = 300 * 0.025;

describe('a paragraph’s number', () => {
  it('stands before its first letter, clear of it and of the page’s edge', () => {
    const wide = besideLine(letter(80, 88), FRAME, false);
    expect(wide).toMatchObject({ x: 71, size: 9, anchor: 'end' });
    const narrow = besideLine(letter(50, 58), FRAME, false);
    expect(narrow.x - reach(narrow.size)).toBeGreaterThanOrEqual(FRAME.x - PAST);
    expect(narrow.x).toBeLessThan(50);
  });

  it('stands to the right of words read right to left', () => {
    const wide = besideLine(letter(290, 298), FRAME, true);
    expect(wide).toMatchObject({ x: 307, size: 9, anchor: 'start' });
    const narrow = besideLine(letter(322, 330), FRAME, true);
    expect(narrow.x).toBeGreaterThan(330);
    expect(narrow.x + reach(narrow.size)).toBeLessThanOrEqual(FRAME.x + FRAME.w + PAST);
  });
});

/** "The cat sat" on one line, ten points a letter. */
const word = (start: number, text: string, x: number) => ({ section: 0, block: 0, start, end: start + text.length, x0: x, x1: x + text.length * 10, y: 100, size: 10, italic: false });
const WORDS: PageWords = {
  read: { turn: 0, mirrored: false, width: 400, height: 600 },
  words: [word(0, 'The', 80), word(4, 'cat', 120), word(8, 'sat', 160)],
};
const LIT = { section: 0, block: 0, start: 4, end: 11, at: 3, color: 'red' };

function layers(): HTMLElement {
  const page = document.createElement('div');
  page.innerHTML =
    '<svg class="pdf-over"><path class="is-paper"/></svg><svg class="pdf-ink"><path class="is-sentence"/><path class="is-said"/><path class="is-found"/></svg>' +
    '<svg><path class="is-found"/><g class="is-numbers"/></svg>';
  return page;
}
/** The boxes a layer has, each from its left to its right. */
const across = (page: Element, name: string) =>
  Array.from(page.querySelector(name)!.getAttribute('d')?.matchAll(/M([\d.]+) [\d.]+H([\d.]+)/g) ?? []).map((m) => [Math.round(+m[1]), Math.round(+m[2])]);

describe('light on a page', () => {
  it('is over the sentence, over what’s said of it, and through a hole in the paper', () => {
    const page = layers();
    paintLight(page, FRAME, WORDS, LIT);
    expect(across(page, '.is-sentence')).toEqual([[120, 191]]);
    expect(across(page, '.is-said')).toEqual([[120, 151]]);
    expect(across(page, '.is-paper')).toEqual([[40, 340], [120, 191]]);
  });

  it('takes in where words in italics lean, for a sentence, not a find', () => {
    const page = layers();
    const slanted = { ...WORDS, words: WORDS.words.map((w) => ({ ...w, italic: true })) };
    paintLight(page, FRAME, slanted, LIT);
    expect(across(page, '.is-sentence')).toEqual([[120, 191], [191, 193], [118, 120]]);
    expect(across(page, '.is-said')).toEqual([[120, 151], [151, 153], [118, 120]]);
    expect(across(page, '.is-paper')).toHaveLength(4);
    paintFound(page, slanted, { section: 0, block: 0, start: 8, end: 11 });
    expect(across(page, '.is-found')).toEqual([[160, 191]]);
  });

  it('goes out, and leaves the paper whole', () => {
    const page = layers();
    paintLight(page, FRAME, WORDS, LIT);
    paintLight(page, FRAME, WORDS, null);
    expect(across(page, '.is-sentence')).toEqual([]);
    expect(across(page, '.is-said')).toEqual([]);
    expect(across(page, '.is-paper')).toEqual([[40, 340]]);
  });

  it('points at a match: its ink, and the paper behind it', () => {
    const page = layers();
    paintFound(page, WORDS, { section: 0, block: 0, start: 8, end: 11 });
    const found = Array.from(page.querySelectorAll('.is-found'));
    expect(found).toHaveLength(2);
    expect(found[0].getAttribute('d')).toBe(found[1].getAttribute('d'));
    expect(across(page, '.is-found')).toEqual([[160, 191]]);
  });

  it('numbers only the paragraphs on the page', () => {
    const page = layers();
    paintNumbers(page, FRAME, WORDS, [{ section: 0, block: 0, start: 0, label: '01' }, { section: 0, block: 3, start: 0, label: '04' }]);
    expect(page.querySelector('.is-numbers')!.textContent).toBe('01');
    paintNumbers(page, FRAME, WORDS, []);
    expect(page.querySelector('.is-numbers')!.textContent).toBe('');
  });
});
