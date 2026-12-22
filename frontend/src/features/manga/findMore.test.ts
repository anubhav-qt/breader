import { describe, expect, it } from 'vitest';
import type { MangaFound } from '@breader/shared/manga';
import { endOf, liveWanted, nothingBy, notSaved, type Ends } from './findMore';

const found = (id: string, title: string): MangaFound =>
  ({ kind: 'source', source: 'Asura', card: { id, title, cover: null, status: null, adult: false, side: false, kind: 'manga' }, keys: [title.toLowerCase().replace(/\W/g, '')], stems: [], people: [], edition: null }) as MangaFound;

describe('how many live series a search shows', () => {
  it('shows three, then three more each Find more', () => {
    expect([0, 1, 2].map((s) => liveWanted(s, false))).toEqual([3, 6, 9]);
  });

  it('shows none with a whole name at first, then three each Find more', () => {
    expect([0, 1, 2].map((s) => liveWanted(s, true))).toEqual([0, 3, 6]);
  });
});

describe('what a search that shows nothing says', () => {
  it('says a source didn’t answer, else that nothing goes by it, in the language asked for', () => {
    expect(nothingBy('chainsw man', 'English', true)).toBe('Some sources didn’t answer. Nothing by “chainsw man” so far.');
    expect(nothingBy('chainsw man', 'English', false)).toBe('Nothing goes by “chainsw man” in English.');
    expect(nothingBy('chainsw man', null, false)).toBe('Nothing goes by “chainsw man”.');
  });
});

describe('the live series not saved already', () => {
  it('leaves out one the same as a saved series, keeping the order', () => {
    const live = [{ found: [found('a', 'Naruto')] }, { found: [found('b', 'Bleach')] }, { found: [found('c', 'One Piece')] }];
    const kept = notSaved(live, [[found('x', 'Bleach')]]);
    expect(kept.map((c) => c.found[0].card.title)).toEqual(['Naruto', 'One Piece']);
    expect(notSaved(live, [])).toHaveLength(3);
  });
});

describe('what shows at a search’s end', () => {
  const quiet: Ends = { shelfAsking: false, shelfMore: false, live: 3, wanted: 3, liveComing: false, settled: true };

  it('waits while a saved page or a lookup is coming', () => {
    expect(endOf({ ...quiet, shelfAsking: true })).toBe('loading');
    expect(endOf({ ...quiet, settled: false })).toBe('loading');
  });

  it('waits while the sites are short of what’s wanted and still searching', () => {
    expect(endOf({ ...quiet, live: 1, liveComing: true })).toBe('loading');
    // Every site done: what came is all there is.
    expect(endOf({ ...quiet, live: 1 })).toBe('none');
  });

  it('offers Find more while either half has more', () => {
    expect(endOf({ ...quiet, shelfMore: true })).toBe('more');
    expect(endOf({ ...quiet, live: 4 })).toBe('more');
    expect(endOf({ ...quiet, liveComing: true })).toBe('more');
    expect(endOf(quiet)).toBe('none');
  });
});
