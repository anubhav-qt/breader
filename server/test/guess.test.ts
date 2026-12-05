import { describe, expect, it } from 'vitest';
import model from '../src/manga/kinds.json';
import { GUESS_BAR, guessOf, pagesLean, saidLean, type PageLook } from '../src/manga/guess.ts';

/*
 * The kind guess (manga/guess.ts): what a site says of a series and its pages lean to manga or a
 * strip, and only a sure lean is a guess.
 */

const chance = (lean: number) => 1 / (1 + Math.exp(-lean));

/** A series as train.py's checks keep it: its people already one line. */
function said(c: { title: string; people: string; tags: string[]; desc: string }) {
  return { title: c.title, author: c.people || null, artist: null, genres: c.tags, description: c.desc };
}

const page = (width: number, height: number, colour: number): PageLook => ({ width, height, colour });

describe('saidLean', () => {
  it('gives each check the chance sklearn gave it', () => {
    expect(model.checks.length).toBeGreaterThan(5);
    for (const c of model.checks) {
      expect(chance(saidLean(said(c)))).toBeCloseTo(c.strip, 4);
    }
  });

  it('leans to a strip for a martial-arts manhwa and to manga for a Japanese one', () => {
    const murim = saidLean({
      title: 'Return of the Mount Hua Sect',
      author: 'Biga',
      artist: 'LICO',
      genres: ['Action', 'Martial Arts', 'Full Color', 'Long Strip'],
      description: 'The 13th disciple of the Mount Hua Sect, the Plum Blossom Sword Saint, returns in the body of a beggar.',
    });
    const isekai = saidLean({
      title: 'Tensei shitara Slime Datta Ken',
      author: 'Fuse',
      artist: 'Kawakami Taiki',
      genres: ['Isekai', 'Shounen', 'Fantasy'],
      description: 'A salaryman is stabbed and reborn in another world as a slime.',
    });
    expect(guessOf(murim)).toBe('strip');
    expect(guessOf(isekai)).toBe('manga');
  });

  it('says nothing sure of a series with only a plain title', () => {
    const lean = saidLean({ title: 'Untitled', author: null, artist: null, genres: [], description: null });
    expect(guessOf(lean)).toBeNull();
  });

  it('takes odd text without breaking', () => {
    const lean = saidLean({ title: '🌸 ｱｲｳ 𝔄𝔟𝔠 — ', author: '', artist: null, genres: ['', '  '], description: '\u0000'.repeat(10) });
    expect(Number.isFinite(lean)).toBe(true);
  });
});

describe('pagesLean', () => {
  it('leans hard to a strip for one page much taller than wide', () => {
    expect(pagesLean([page(800, 1200, 0), page(800, 15000, 0.3), page(800, 1200, 0)])).toBeCloseTo(Math.log(22));
  });

  it('leans to manga for black and white pages, to a strip for colour ones', () => {
    expect(pagesLean([page(1100, 1600, 0), page(1100, 1600, 0.01), page(1100, 1600, 0.4)])).toBeLessThan(0);
    expect(pagesLean([page(800, 1280, 0.3), page(800, 1280, 0.5), page(800, 1280, 0)])).toBeGreaterThan(0);
  });

  it('leans nowhere with no pages, and takes a page of no width', () => {
    expect(pagesLean([])).toBe(0);
    expect(Number.isFinite(pagesLean([page(0, 0, 0)]))).toBe(true);
  });
});

describe('guessOf', () => {
  it('guesses only at the bar', () => {
    const at = Math.log(GUESS_BAR / (1 - GUESS_BAR));
    expect(guessOf(at + 0.01)).toBe('strip');
    expect(guessOf(-at - 0.01)).toBe('manga');
    expect(guessOf(at - 0.01)).toBeNull();
    expect(guessOf(0)).toBeNull();
  });
});
