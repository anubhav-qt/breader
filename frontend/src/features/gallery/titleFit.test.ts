import { describe, expect, it } from 'vitest';
import { FLOOR, MOST_LINES, firstWords, linesIn, piecesOf, sameFit, titleSize } from './titleFit';

describe('titleSize', () => {
  it('keeps the size when the longest word fits', () => {
    expect(titleSize(28, 140, 120)).toEqual({ size: 28, breaks: false });
    expect(titleSize(28, 140, 140)).toEqual({ size: 28, breaks: false });
  });

  it('shrinks only as much as the longest word needs, rounded down to half pixels', () => {
    // Wonderland at 28px is 162.6 wide; the line at 375 is 137.6.
    expect(titleSize(28, 137.6, 162.6)).toEqual({ size: 23.5, breaks: false });
    expect(titleSize(34, 150, 200)).toEqual({ size: 25.5, breaks: false });
  });

  it('stops at the floor and lets the word break', () => {
    expect(titleSize(28, 137.6, 450.5)).toEqual({ size: FLOOR, breaks: true });
  });

  it('keeps the size while the card has no width yet', () => {
    expect(titleSize(28, 0, 200)).toEqual({ size: 28, breaks: false });
    expect(titleSize(28, -5, 200)).toEqual({ size: 28, breaks: false });
  });

  it('is exactly the floor without breaking when that is all it needs', () => {
    expect(titleSize(32, 100, 200)).toEqual({ size: FLOOR, breaks: false });
  });
});

describe('piecesOf', () => {
  it('splits on spaces of any kind', () => {
    expect(piecesOf('Alice’s Adventures  in\tWonderland')).toEqual(['Alice’s', 'Adventures', 'in', 'Wonderland']);
  });

  it('keeps a dash or slash with the part before it', () => {
    expect(piecesOf('Self-Help 1914–1918 and/or')).toEqual(['Self-', 'Help', '1914–', '1918', 'and/', 'or']);
  });

  it('gives nothing for an empty or blank title', () => {
    expect(piecesOf('')).toEqual([]);
    expect(piecesOf('   ')).toEqual([]);
  });

  it('lets Chinese, Japanese and Korean break between letters', () => {
    expect(piecesOf('東京グール')).toEqual(['東', '京', 'グ', 'ー', 'ル']);
    expect(piecesOf('나 혼자만')).toEqual(['나', '혼', '자', '만']);
    expect(piecesOf('ONE PIECE 第1巻')).toEqual(['ONE', 'PIECE', '第', '1', '巻']);
  });

  it('lets a line break between emoji', () => {
    expect(piecesOf('A 📚📚📚')).toEqual(['A', '📚', '📚', '📚']);
  });

  it('keeps one long word whole', () => {
    expect(piecesOf('Supercalifragilisticexpialidocious')).toEqual(['Supercalifragilisticexpialidocious']);
  });
});

describe('linesIn', () => {
  it('counts the whole lines that fit', () => {
    // A 200px card at 320: 109px for the title.
    expect(linesIn(109, 30.8)).toBe(3);
    expect(linesIn(109, 22)).toBe(4);
  });

  it('takes a line that is short by under half a pixel', () => {
    expect(linesIn(87.6, 22)).toBe(4);
    expect(linesIn(87.4, 22)).toBe(3);
  });

  it('never gives fewer than 1 or more than the most', () => {
    expect(linesIn(0, 22)).toBe(1);
    expect(linesIn(-10, 22)).toBe(1);
    expect(linesIn(1000, 22)).toBe(MOST_LINES);
  });

  it('gives the most for a line height it cannot use', () => {
    expect(linesIn(100, 0)).toBe(MOST_LINES);
  });
});

describe('sameFit', () => {
  const fit = { size: 20, breaks: false, lines: 4 };

  it('is the same for equal fits and for none', () => {
    expect(sameFit(fit, { ...fit })).toBe(true);
    expect(sameFit(null, null)).toBe(true);
  });

  it('differs on any part, or when only one is there', () => {
    expect(sameFit(fit, { ...fit, size: 19.5 })).toBe(false);
    expect(sameFit(fit, { ...fit, breaks: true })).toBe(false);
    expect(sameFit(fit, { ...fit, lines: 3 })).toBe(false);
    expect(sameFit(fit, null)).toBe(false);
    expect(sameFit(null, fit)).toBe(false);
  });
});

describe('firstWords', () => {
  it('keeps a title of 5 words or fewer as it is', () => {
    expect(firstWords('Dune')).toBe('Dune');
    expect(firstWords('One Hundred Years of Solitude')).toBe('One Hundred Years of Solitude');
    expect(firstWords('')).toBe('');
  });

  it('cuts a longer one to its first 5 words and an ellipsis', () => {
    expect(firstWords('The Curious Incident of the Dog in the Night-Time')).toBe('The Curious Incident of the…');
    expect(firstWords('Do Androids Dream of Electric Sheep?')).toBe('Do Androids Dream of Electric…');
  });

  it('never ends on a comma, colon or dash before the ellipsis', () => {
    expect(firstWords('One Two Three Four Five, Six')).toBe('One Two Three Four Five…');
    expect(firstWords('One Two Three Four Five: Six')).toBe('One Two Three Four Five…');
    expect(firstWords('One Two Three Four Five- Six')).toBe('One Two Three Four Five…');
  });

  it('does not count a lone dash or ampersand as a word', () => {
    expect(firstWords('Romeo & Juliet — A Love Story')).toBe('Romeo & Juliet — A Love Story');
    expect(firstWords('A B C D E — F')).toBe('A B C D E…');
  });

  it('counts a word joined by a dash as one', () => {
    expect(firstWords('Self-Help for the Very Busy')).toBe('Self-Help for the Very Busy');
  });

  it('keeps a title with no spaces whole, as in Japanese', () => {
    expect(firstWords('東京グールの長い長い名前')).toBe('東京グールの長い長い名前');
  });

  it('counts emoji as words', () => {
    expect(firstWords('📚 📚 📚 📚 📚 📚')).toBe('📚 📚 📚 📚 📚…');
  });
});
