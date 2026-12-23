import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/api', () => ({
  api: { onVia: () => () => {} },
}));

import { sentencesIn, wordMarks } from './narration';

/** The sentences `sentencesIn` finds, as text. */
const split = (text: string, from = 0) => sentencesIn(text, from).map(([a, b]) => text.slice(a, b));

describe('sentencesIn', () => {
  it('splits plain sentences at . ! and ?', () => {
    expect(split('First one. Second one! Third one?')).toEqual(['First one. ', 'Second one! ', 'Third one?']);
  });

  it('keeps an initial with the name after it', () => {
    expect(split('It was by O. Henry. Then we left.')).toEqual(['It was by O. Henry. ', 'Then we left.']);
  });

  it('keeps several initials in a row together', () => {
    expect(split('J. R. R. Tolkien wrote The Hobbit.')).toEqual(['J. R. R. Tolkien wrote The Hobbit.']);
  });

  it('keeps initials in other alphabets', () => {
    expect(split('А. С. Пушкин написал это. Потом мы ушли.')).toEqual(['А. С. Пушкин написал это. ', 'Потом мы ушли.']);
  });

  it('keeps an initial right after an opening quote or bracket', () => {
    expect(split('“O. Henry,” she said. (J. Smith agreed.)')).toEqual(['“O. Henry,” she said. ', '(J. Smith agreed.)']);
  });

  it('still ends a sentence at "I."', () => {
    expect(split('So did I. Then we left.')).toEqual(['So did I. ', 'Then we left.']);
  });

  it('ends a sentence at a small single letter', () => {
    expect(split('Call it x. Then we left.')).toEqual(['Call it x. ', 'Then we left.']);
  });

  it('keeps the known short forms', () => {
    expect(split('Mr. Smith met Dr. Watson, e.g. this morning.')).toEqual(['Mr. Smith met Dr. Watson, e.g. this morning.']);
    expect(split('“Mr. Smith,” she said.')).toEqual(['“Mr. Smith,” she said.']);
  });

  it('starts at `from`', () => {
    const text = 'Skip this. Read this, by O. Henry. And this.';
    expect(split(text, 'Skip this. '.length)).toEqual(['Read this, by O. Henry. ', 'And this.']);
  });

  it('cuts a long run with no spaces between characters, never through one', () => {
    const text = `a${'𠀀'.repeat(300)}`;
    const parts = split(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    for (const part of parts) expect(part).not.toMatch(/\p{Surrogate}/u);
  });

  it('finds nothing in empty or unsayable text', () => {
    expect(split('')).toEqual([]);
    expect(split('... !!! ?')).toEqual([]);
  });
});

describe('wordMarks', () => {
  /** Each word lit, in order, and whether each starts after the one before. */
  const lit = (text: string) => {
    const marks = wordMarks(text);
    let from = 0;
    const words = marks.map((m) => {
      const word = text.slice(from, m.at);
      from = m.at;
      return word;
    });
    for (let i = 1; i < marks.length; i++) expect(marks[i].f).toBeGreaterThan(marks[i - 1].f);
    return words;
  };

  it('lights each word, with a pause at a comma', () => {
    expect(lit('It rained, slowly.')).toEqual(['It', ' rained', ', slowly']);
    const [it, rained, slowly] = wordMarks('It rained, slowly.').map((m) => m.f);
    expect(it).toBe(0);
    expect(slowly - rained).toBeGreaterThan(rained - it);
  });

  it('keeps an apostrophe or a hyphen inside its word', () => {
    expect(lit('She’s well-read.')).toEqual(['She’s', ' well-read']);
  });

  it('lights a Hindi or an Arabic word whole, marks and all', () => {
    expect(lit('ध्यान से किताब पढ़ो।')).toEqual(['ध्यान', ' से', ' किताब', ' पढ़ो']);
    expect(lit('كَانَ البَيْتُ.')).toEqual(['كَانَ', ' البَيْتُ']);
  });

  it('lights Japanese a word at a time, not all at once', () => {
    const words = lit('時計が鳴り、雨が窓を流れていた。');
    expect(words.length).toBeGreaterThan(6);
    expect(words[0]).toBe('時計');
    expect(words.join('')).toBe('時計が鳴り、雨が窓を流れていた');
  });

  it('gives a kanji longer than a kana', () => {
    const marks = wordMarks('雨が。');
    expect(marks[1].f).toBeCloseTo(3.5 / (3.5 + 2 + 6 + 0.6));
  });
});
