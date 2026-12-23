import { describe, expect, it } from 'vitest';
import { withDrawnDots, withoutLineNumbers } from './margins';
import type { Box } from './page';
import { set, wordsOf } from './typeset';

const said = (words: Array<{ text: string }>) => words.map((w) => w.text).join(' ');

describe('a list’s drawn dots', () => {
  const lines = set(['three oars', 'a lamp']);
  const words = lines.flatMap(wordsOf);
  const dotAt = (y: number, size = 3): Box => ({ x0: 40, x1: 40 + size, y0: y - 5, y1: y - 5 + size });

  it('are words, each before its line', () => {
    expect(said(withDrawnDots(words, [dotAt(60), dotAt(72)]))).toBe('• three oars • a lamp');
  });

  it('are none where there’s only one, or it’s no dot', () => {
    expect(withDrawnDots(words, [dotAt(60)])).toEqual(words);
    expect(withDrawnDots(words, [dotAt(60, 20), dotAt(72, 20)])).toEqual(words);
    const dashes = [dotAt(60), dotAt(72)].map((dot) => ({ ...dot, x0: dot.x0 - 9 }));
    expect(withDrawnDots(words, dashes)).toEqual(words);
  });
});

describe('numbers down the margin', () => {
  const text = ['The tenant shall keep', 'the roof and the walls', 'in good repair, and not', 'suffer any tree to grow', 'within three yards.'];
  const numbered = (gap: number, first = 1, by = 1) => text.flatMap((line, i) => {
    const y = 60 + i * 12;
    const number = String(first + i * by);
    return [...wordsOf({ text: number, x: 30, y, size: 10 }), ...wordsOf({ text: line, x: 30 + number.length * 5 + gap, y, size: 10 })];
  });

  it('are left out where they count the lines', () => {
    expect(said(withoutLineNumbers(numbered(20)))).toBe(text.join(' '));
    expect(said(withoutLineNumbers(numbered(20, 5, 5)))).toBe(text.join(' '));
  });

  it('stay where they’re a word’s width from the text, as "0 passengers" is', () => {
    expect(withoutLineNumbers(numbered(2.5))).toHaveLength(numbered(2.5).length);
  });

  it('stay before sentences: that’s a numbered list', () => {
    const list = ['Count the oars.', 'Light the lamp.', 'Wait.', 'Go home.'].flatMap((line, i) => {
      const y = 60 + i * 12;
      return [...wordsOf({ text: String(i + 1), x: 30, y, size: 10 }), ...wordsOf({ text: line, x: 55, y, size: 10 })];
    });
    expect(withoutLineNumbers(list)).toEqual(list);
  });

  it('stay where they skip', () => {
    const skipping = numbered(20).map((w) => (/^\d$/.test(w.text) && w.text > '2' ? { ...w, text: String(Number(w.text) + 4) } : w));
    expect(withoutLineNumbers(skipping)).toEqual(skipping);
  });

  it('stay where they don’t count on', () => {
    const years = numbered(20).map((w) => (w.text === '3' ? { ...w, text: '9' } : w));
    expect(withoutLineNumbers(years)).toEqual(years);
  });
});
