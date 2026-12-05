import { describe, expect, it, vi } from 'vitest';
import { readsAs, shownKind, type MangaFound, type MangaGuess, type MangaKind } from '@breader/shared/manga';
import { viewOf } from './found';

// The app's API addresses are read from where it's served, as it loads.
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' }));

/** A site's series of a kind, or of none with a guess at how it reads. */
const site = (id: string, kind: MangaKind | null, guess?: MangaGuess): MangaFound => {
  const card: Record<string, unknown> = { id, title: 'Quiet Blade', cover: null, status: null, adult: false, side: false, kind };
  if (guess) card.guess = guess;
  return { kind: 'source', source: 'Asura Scans', card, keys: ['quietblade'], stems: [], people: [], edition: null } as unknown as MangaFound;
};

const meta = (...found: MangaFound[]) => viewOf({ key: found[0].card.id, found }).meta;

describe('a series of no known kind on its card', () => {
  it('says Manga when that’s the guess, and nothing for a strip, which may be a manhwa or a manhua', () => {
    expect(meta(site('a', null, 'manga'))).toBe('Asura Scans · Manga');
    expect(meta(site('a', null, 'strip'))).toBe('Asura Scans');
    expect(meta(site('a', null))).toBe('Asura Scans');
    expect(meta(site('a', 'comics', 'manga'))).toBe('Asura Scans');
  });

  it('says the kind a copy knows over another copy’s guess', () => {
    expect(meta(site('a', null, 'manga'), site('b', 'manhwa'))).toBe('Asura Scans · Manga');
    expect(meta(site('a', null, 'strip'), site('b', 'manhwa'))).toBe('Asura Scans · Manhwa');
  });
});

describe('the kind a series is read and shown as', () => {
  it('goes by its own kind first, a comic too, then its guess; a strip reads as a manhwa but shows as none', () => {
    expect(readsAs('manhua', 'manga')).toBe('manhua');
    expect(readsAs(null, 'strip')).toBe('manhwa');
    expect(readsAs(null, 'manga')).toBe('manga');
    expect(readsAs(null, undefined)).toBeNull();
    expect(readsAs('comics', 'strip')).toBe('comics');
    expect(shownKind(null, 'strip')).toBeNull();
    expect(shownKind(null, 'manga')).toBe('manga');
    expect(shownKind('manhwa', 'manga')).toBe('manhwa');
    expect(shownKind(undefined, undefined)).toBeNull();
    expect(shownKind('comics', 'manga')).toBeNull();
  });
});
