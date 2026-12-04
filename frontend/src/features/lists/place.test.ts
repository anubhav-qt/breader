import { describe, expect, it } from 'vitest';
import { placeChapter } from '@breader/shared/manga';
import { linksTo, readOf } from './place';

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

  it('isn’t sure with no links, or links to another series', () => {
    expect(linksTo([], 'anilist', 30002, 30002)).toBe(false);
    expect(linksTo(links('https://anilist.co/manga/300021'), 'anilist', 30002, 30002)).toBe(false);
    expect(linksTo(links('https://myanimelist.net/manga/2'), 'anilist', 30002, 30002)).toBe(false);
  });
});
