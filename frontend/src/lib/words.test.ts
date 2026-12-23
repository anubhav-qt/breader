import { afterEach, describe, expect, it, vi } from 'vitest';
import { firstWords, wordAround, wordsIn, wordStarts } from './words';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('wordsIn', () => {
  it('counts runs of letters and digits', () => {
    expect(wordsIn('It was 1898, and it rained.')).toBe(6);
    expect(wordsIn('')).toBe(0);
    expect(wordsIn('— … —')).toBe(0);
  });

  it('counts a word whose vowels are marks once', () => {
    expect(wordsIn('ध्यान से किताब पढ़ो।')).toBe(4);
    expect(wordsIn('كَانَ البَيْتُ هَادِئًا.')).toBe(3);
  });

  it('counts two Japanese letters as a word, and the spaced words among them', () => {
    expect(wordsIn('雨が窓を流れて')).toBe(4);
    expect(wordsIn('ルーター')).toBe(2);
    expect(wordsIn('1898年、London で')).toBe(3);
  });

  it('counts Korean by its spaces', () => {
    expect(wordsIn('집은 조용했다.')).toBe(2);
  });
});

describe('firstWords', () => {
  it('keeps that many words, one space between', () => {
    expect(firstWords('one  two\nthree four', 3)).toBe('one two three');
    expect(firstWords('one two', 5)).toBe('one two');
  });

  it('cuts Japanese part way, as it has no spaces', () => {
    expect(firstWords('雨が窓を流れて家は静かだった。', 3)).toBe('雨が窓を流れ');
    expect(firstWords('雨だ。 家は静かだった。', 3)).toBe('雨だ。 家は静か');
  });
});

describe('the words of Japanese', () => {
  it('are found where the browser cuts them', () => {
    const text = '時計が鳴り、雨が';
    const starts = [...wordStarts(text)];
    expect(starts).toContain(text.indexOf('が'));
    expect(starts).toContain(text.indexOf('雨'));
    expect(starts).not.toContain(1);
  });

  it('are each letter in a browser that can’t cut them', () => {
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
    vi.stubGlobal('Intl', Object.fromEntries(Object.entries(Intl).filter(([name]) => name !== 'Segmenter')));
    expect([...wordStarts('時計が')]).toEqual([0, 1, 2]);
  });

  it('are none in text with spaces', () => {
    expect(wordStarts('It rained.').size).toBe(0);
    expect(wordStarts('집은 조용했다.').size).toBe(0);
  });

  it('are found around a point', () => {
    expect(wordAround('時計が鳴り', 1)).toEqual([0, 2]);
    expect(wordAround('時計が鳴り', 2)).toEqual([2, 3]);
    expect(wordAround('rained', 3)).toEqual([0, 6]);
  });
});
