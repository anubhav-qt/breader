import { describe, expect, it, vi } from 'vitest';
import type { MangaFound } from '@breader/shared/manga';
import { fillersIn, firstLang, langOf, libraryPlace, onlyIn, openingOf, placesIn } from './pageLang';

// The app's API addresses are read from where it's served, as it loads.
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' }));

const DEX = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
const site = (id: string, readIn?: string): MangaFound => ({ kind: 'source', source: 'A site', card: { id, readIn }, keys: ['x'], stems: [], people: [], edition: null }) as unknown as MangaFound;
const dex = (langs: string[], readIn?: string): MangaFound => ({ kind: 'mangadex', source: 'MangaDex', card: { id: DEX, langs, readIn }, keys: ['x'], stems: [], people: [], edition: null }) as unknown as MangaFound;
const ids = (found: MangaFound[]) => found.map((f) => f.card.id);

const COMING = { coming: true };
const FAILED = { coming: false };

describe('the language a series’ page opens in', () => {
  it('is its first place’s, known at once', () => {
    expect(openingOf([site('a', 'ko'), site('b', 'en')], null, 'en,ko', COMING)).toMatchObject({ lang: 'ko', sure: true, wait: false });
    expect(openingOf([dex(['en', 'ko'], 'ko')], null, 'en,ko', COMING)).toMatchObject({ lang: 'ko', sure: true, wait: false });
  });

  it('is the one it’s read in in My manga, over its first place’s', () => {
    const found = [site('a', 'en'), dex(['en', 'fr'], 'en')];
    const library = libraryPlace(found, (id) => (id === DEX ? { url: `mangadex:${DEX}:fr` } : undefined));
    expect(library).toMatchObject({ lang: 'fr' });
    expect(openingOf(found, library, 'en', COMING)).toMatchObject({ lang: 'fr', sure: true, wait: false });
  });

  it('is a site’s series’ own in My manga too, when that’s known', () => {
    const found = [site('a', 'en'), site('b', 'ko')];
    const inLibrary = (id: string) => (id === 'b' ? { url: 'sw:1:b' } : undefined);
    expect(libraryPlace(found, inLibrary)).toMatchObject({ at: found[1], lang: 'ko' });
    expect(libraryPlace([site('b')], inLibrary)).toBeNull();
    expect(libraryPlace(found, () => undefined)).toBeNull();
  });

  it('waits for a site’s series that doesn’t say, with several picked or none, till its site does', () => {
    const found = [site('a')];
    expect(openingOf(found, null, 'en,ko', COMING)).toMatchObject({ sure: false, wait: true });
    expect(openingOf(found, null, '', COMING)).toMatchObject({ sure: false, wait: true });
    expect(openingOf(found, null, 'en,ko', { coming: false, readIn: 'ko' })).toMatchObject({ lang: 'ko', sure: true, wait: false });
  });

  it('waits for nothing with one picked, and is put right when its site says another', () => {
    const found = [site('a')];
    expect(openingOf(found, null, 'en', COMING)).toMatchObject({ lang: 'en', sure: false, wait: false });
    expect(openingOf(found, null, 'en', { coming: false, readIn: 'ko' })).toMatchObject({ lang: 'ko', sure: true, wait: false });
  });

  it('is the first picked when its site can’t say, English with none', () => {
    const found = [site('a')];
    expect(openingOf(found, null, 'ko,en', FAILED)).toMatchObject({ lang: 'ko', sure: true, wait: false });
    expect(openingOf(found, null, '', FAILED)).toMatchObject({ lang: 'en', sure: true, wait: false });
  });

  it('is the first picked a MangaDex series is in, else English, else one it’s in', () => {
    expect(openingOf([dex(['en', 'fr', 'ko'])], null, 'de,ko,en', FAILED).lang).toBe('ko');
    expect(openingOf([dex(['fr', 'en'])], null, 'de,ko', FAILED).lang).toBe('en');
    expect(openingOf([dex(['fr', 'it'])], null, 'de,ko', FAILED).lang).toBe('fr');
    expect(openingOf([dex(['fr'], 'ko')], null, 'ko', FAILED).lang).toBe('fr');
  });

  it('goes by what MangaDex says a series is in when its card didn’t', () => {
    expect(openingOf([dex([])], null, 'en,ko', COMING)).toMatchObject({ sure: false, wait: true });
    expect(openingOf([dex([])], null, 'en,ko', { coming: false, langs: ['ko', 'fr'] })).toMatchObject({ lang: 'ko', sure: true });
    expect(openingOf([dex([], 'ko')], null, 'en', COMING)).toMatchObject({ lang: 'ko', sure: true });
  });

  it('names one language as MangaDex does, whatever a site calls it', () => {
    expect(langOf(site('a', 'zh-Hans'))).toBe('zh');
    expect(firstLang('pt-BR,en')).toBe('pt-br');
    expect(firstLang('')).toBe('en');
  });
});

describe('the places a page starts from', () => {
  it('leaves out those in another language, and keeps those that don’t say', () => {
    const found = [site('a', 'en'), site('b', 'ko'), site('c'), dex(['en', 'ko'], 'ko')];
    const places = placesIn(found, { at: found[0], lang: 'en' });
    expect(ids(places)).toEqual(['a', 'c']);
    expect(places.map(langOf)).toEqual(['en', 'en']);
  });

  it('starts from the one it’s read at, in the language read, though it was found in another', () => {
    const found = [site('a', 'en'), dex(['en', 'fr'], 'en')];
    const places = placesIn(found, { at: found[1], lang: 'fr' });
    expect(ids(places)).toEqual([DEX]);
    expect(langOf(places[0])).toBe('fr');
  });

  it('takes of a search only what’s in the language', () => {
    expect(ids(onlyIn([site('a', 'ko'), site('b', 'en'), site('c')], 'en'))).toEqual(['b', 'c']);
  });
});

describe('the copies a series in My manga was filled in from', () => {
  it('leaves out MangaDex’s in another language', () => {
    expect(fillersIn(`sw:1:a#g|mangadex:${DEX}:ko|sw:2:b`, 'en')).toEqual(['sw:2:b']);
    expect(fillersIn(`sw:1:a|mangadex:${DEX}:ko`, 'ko')).toEqual([`mangadex:${DEX}:ko`]);
  });

  it('has none for a MangaDex series read in another language, or no url', () => {
    expect(fillersIn(`mangadex:${DEX}|sw:2:b`, 'fr')).toEqual([]);
    expect(fillersIn(`mangadex:${DEX}|sw:2:b`, 'en')).toEqual(['sw:2:b']);
    expect(fillersIn(undefined, 'en')).toEqual([]);
  });
});
