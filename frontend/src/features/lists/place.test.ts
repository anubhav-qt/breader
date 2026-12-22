import { describe, expect, it } from 'vitest';
import { PLACE_PER, placeChapter, placeKey } from '@breader/shared/manga';
import type { ReadState } from '../../books/types';
import { finishedStatus, furtherOf, linksTo, readOf, readOnStatus } from './place';

const NOW = 1_700_000_000_000;

describe('where a series from a list opens', () => {
  it('stays New when none of it is read', () => {
    expect(readOf({ status: 'reading', chapters: 0, of: null, at: null }, NOW)).toBeNull();
    expect(readOf({ status: 'planning', chapters: 0, of: 40, at: null }, NOW)).toBeNull();
  });

  it('opens at the chapter after the last one read, on any site, by its number', () => {
    const read = readOf({ status: 'reading', chapters: 12, of: null, at: null }, NOW)!;
    expect(placeChapter(read.pos)).toBe(13);
    expect(placeChapter(read.mark!.pos)).toBe(13);
    expect(read.line).toBe('Ch. 13');
    expect(read.progress).toBe(0);
    expect(read.lastOpened).toBe(NOW);
  });

  it('says how far through it is when the list knows how long it is, never finished while reading', () => {
    expect(readOf({ status: 'reading', chapters: 10, of: 40, at: null }, NOW)!.progress).toBe(0.25);
    expect(readOf({ status: 'paused', chapters: 40, of: 40, at: null }, NOW)!.progress).toBe(0.99);
  });

  it('is finished when the list says completed, read or not', () => {
    const done = readOf({ status: 'completed', chapters: 119, of: 119, at: null }, NOW)!;
    expect(done.mark!.progress).toBe(1);
    expect(done.line).toBe('Ch. 119');
    expect(placeChapter(done.pos)).toBe(119);
    const unread = readOf({ status: 'completed', chapters: 0, of: null, at: null }, NOW)!;
    expect(unread.mark!.progress).toBe(1);
    expect(unread.line).toBe('');
    // None read: a list kept in step (server trackers/plan.ts chaptersRead) isn't told one was.
    expect(placeChapter(unread.pos)).toBe(0);
  });

  it('was last read when the list last changed it, never later than now', () => {
    expect(readOf({ status: 'reading', chapters: 3, of: null, at: NOW - 5000 }, NOW)!.lastOpened).toBe(NOW - 5000);
    expect(readOf({ status: 'reading', chapters: 3, of: null, at: NOW + 5000 }, NOW)!.lastOpened).toBe(NOW);
  });

  it('opens past the end when the next chapter isn’t out yet', () => {
    expect(readOf({ status: 'reading', chapters: 5, of: null, at: null }, NOW)!.pos!.section).toBeGreaterThan(100_000);
  });
});

describe('whether a site’s series is surely the one on the list', () => {
  const links = (...urls: string[]) => urls.map((url) => ({ kind: 'info' as const, label: 'x', url }));

  it('is sure when it links the same AniList series', () => {
    expect(linksTo(links('https://anilist.co/manga/30002'), 'anilist', 30002, 30002)).toBe(true);
    expect(linksTo(links('https://anilist.co/manga/30002/'), 'mal', 2, 30002)).toBe(true);
  });

  it('is sure when it links the same MyAnimeList series', () => {
    expect(linksTo(links('https://myanimelist.net/manga/2'), 'mal', 2, null)).toBe(true);
    expect(linksTo(links('https://myanimelist.net/manga/2'), 'mal', 2, 30002)).toBe(true);
  });

  it('goes by AniList’s card alone for a MangaBaka list, whose ids no site links', () => {
    expect(linksTo(links('https://anilist.co/manga/30002'), 'mangabaka', 7, 30002)).toBe(true);
    // MangaBaka's id 2 is not MyAnimeList's 2.
    expect(linksTo(links('https://myanimelist.net/manga/2'), 'mangabaka', 2, 30002)).toBe(false);
    expect(linksTo(links('https://anilist.co/manga/7'), 'mangabaka', 7, null)).toBe(false);
  });

  it('isn’t sure with no links, or links to another series', () => {
    expect(linksTo([], 'anilist', 30002, 30002)).toBe(false);
    expect(linksTo(links('https://anilist.co/manga/300021'), 'anilist', 30002, 30002)).toBe(false);
    expect(linksTo(links('https://myanimelist.net/manga/2'), 'anilist', 30002, 30002)).toBe(false);
  });
});

/** A read at chapter n, this far through the series. */
function readAt(n: number, progress: number): ReadState {
  const pos = { section: 0, block: (placeKey(n) + 1) * PLACE_PER, offset: 0 };
  return { pos, progress, line: '', lastOpened: 0, mark: { pos, progress, line: '' } };
}

describe('the further of two reads of one series', () => {
  it('is the one at the later chapter, whatever the share of the series says', () => {
    const early = readAt(3, 0.9);
    const late = readAt(12, 0.2);
    expect(furtherOf(early, late)).toBe(late);
    expect(furtherOf(late, early)).toBe(late);
  });

  it('is a finished one over any other', () => {
    const done = readAt(2, 1);
    expect(furtherOf(readAt(40, 0.99), done)).toBe(done);
  });

  it('goes by the share in the same chapter, and keeps the first when they’re the same', () => {
    const a = readAt(5, 0.1);
    const b = readAt(5, 0.3);
    expect(furtherOf(a, b)).toBe(b);
    expect(furtherOf(a, readAt(5, 0.1))).toBe(a);
  });

  it('is whichever there is when one is missing', () => {
    const a = readAt(5, 0.1);
    expect(furtherOf(a, undefined)).toBe(a);
    expect(furtherOf(undefined, a)).toBe(a);
    expect(furtherOf(undefined, undefined)).toBeUndefined();
  });
});

describe('marking a series finished, on the lists', () => {
  it('completes it, whatever it was', () => {
    expect(finishedStatus(undefined, true)).toEqual({ status: 'completed' });
    expect(finishedStatus('reading', true)).toEqual({ status: 'completed' });
    expect(finishedStatus('dropped', true)).toEqual({ status: 'completed' });
    expect(finishedStatus('completed', true)).toBeNull();
  });

  it('taken back, it’s completed no longer, and any other status stays', () => {
    expect(finishedStatus('completed', false)).toEqual({ status: undefined });
    expect(finishedStatus('paused', false)).toBeNull();
    expect(finishedStatus(undefined, false)).toBeNull();
  });
});

describe('a series put aside, then read on', () => {
  const at = (chapter: number, progress = 0.5) => ({ pos: { block: (placeKey(chapter) + 1) * PLACE_PER + 4 }, progress });

  it('is being read once a chapter more is finished', () => {
    for (const status of ['paused', 'dropped', 'planning'] as const) {
      expect(readOnStatus(status, at(10), at(11))).toEqual({ status: 'reading' });
      expect(readOnStatus(status, at(10), at(10, 1))).toEqual({ status: 'reading' });
      expect(readOnStatus(status, undefined, at(2))).toEqual({ status: 'reading' });
    }
  });

  it('stays put while its chapter isn’t finished, or it’s read again from before', () => {
    expect(readOnStatus('paused', at(10), at(10))).toBeNull();
    expect(readOnStatus('paused', undefined, at(1))).toBeNull();
    expect(readOnStatus('paused', at(48), { ...at(5), n: 1 })).toBeNull();
    expect(readOnStatus('paused', { ...at(5), n: 1 }, { ...at(6), n: 1 })).toEqual({ status: 'reading' });
  });

  it('leaves one being read, completed or on no list as it is', () => {
    expect(readOnStatus('reading', at(10), at(11))).toBeNull();
    expect(readOnStatus('completed', at(10), at(11))).toBeNull();
    expect(readOnStatus(undefined, at(10), at(11))).toBeNull();
  });
});
