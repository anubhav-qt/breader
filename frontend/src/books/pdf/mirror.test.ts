import { describe, expect, it } from 'vitest';
import { mirrorLetters, rightwardTurned, runsLeftward } from './mirror';
import type { Letter } from './page';

const WIDTH = 400;

/** Letters as they're drawn from the page's left, each 5 points wide. */
const drawn = (texts: string[]): Letter[] => {
  let x = 50;
  return texts.map((text) => {
    const width = /^\p{M}+$/u.test(text) ? 0 : 5;
    const letter = { text, x, y: 100, width, size: 10, font: {}, hidden: false, space: text === ' ', turn: 0 };
    x += width;
    return letter;
  });
};
const read = (seen: string) => rightwardTurned(mirrorLetters(drawn([...seen]), WIDTH)).map((l) => l.text).join('');

describe('words read right to left', () => {
  it('are told by most of a page’s letters', () => {
    expect(runsLeftward(drawn([...'שלום abc']))).toBe(true);
    expect(runsLeftward(drawn([...'the lamp של']))).toBe(false);
  });

  it('are put in order', () => {
    expect(read('םולש')).toBe('שלום');
  });

  it('keep names and numbers as they’re read', () => {
    expect(read('Harbour Map Store לש')).toBe('של Harbour Map Store');
    expect(read('1948 תנש')).toBe('שנת 1948');
    expect(read('14 ,12 ויה')).toBe('היו 12, 14');
  });

  it('keep brackets facing each other, in Hebrew and in a name', () => {
    expect(read('(אל)')).toBe('(לא)');
    expect(read('Clock (Model B) לש')).toBe('של Clock (Model B)');
  });

  it('keep each accent on its letter, whichever way the line is drawn', () => {
    const fromLeft = mirrorLetters(drawn(['ם', 'ִ', 'י']), WIDTH);
    expect(fromLeft.map((l) => l.text)).toEqual(['יִ', 'ם']);
    const fromRight = drawn(['י', 'ם']).map((l, i) => ({ ...l, x: 100 - i * 5 }));
    const accent = { ...fromRight[0], text: 'ִ', width: 0 };
    expect(mirrorLetters([fromRight[0], accent, fromRight[1]], WIDTH).map((l) => l.text)).toEqual(['יִ', 'ם']);
  });

  it('are Arabic’s own letters on an Arabic page, and Persian’s on a Persian one', () => {
    expect(mirrorLetters(drawn(['ة', '\u06cc']), WIDTH).map((l) => l.text)).toEqual(['\u064a', 'ة']);
    expect(mirrorLetters(drawn(['ب', '\u06cc']), WIDTH).map((l) => l.text)).toEqual(['\u06cc', 'ب']);
  });
});
