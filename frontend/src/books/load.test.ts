// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { titleFromName } from './load';

describe('a book’s name from its file’s', () => {
  it('is its words, without the ending', () => {
    expect(titleFromName('the_slow-river.epub')).toBe('The slow river');
  });
  it('drops unseen marks that would turn it round', () => {
    expect(titleFromName('\u202eabc.txt')).toBe('Abc');
    expect(titleFromName('\u200fسلام \u2067x\u2069.txt')).toBe('سلام x');
  });
});
