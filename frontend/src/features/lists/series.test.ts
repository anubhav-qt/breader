import { describe, expect, it, vi } from 'vitest';
import type { MangaFound } from '@breader/shared/manga';
import { remoteOf } from '../../books/remote';
import { readUrlOf } from './series';

// The app's API addresses are read from where it's served, as it loads.
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' }));

const DEX = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
const dex = (readIn?: string): MangaFound => ({ kind: 'mangadex', source: 'MangaDex', card: { id: DEX, readIn }, keys: [], stems: [], people: [], edition: null }) as unknown as MangaFound;

describe('the url a series brought in is read from', () => {
  it('is in the language it was found in, whichever were picked', () => {
    expect(readUrlOf(dex('ko'), 'en,ko')).toBe(`mangadex:${DEX}:ko`);
    expect(readUrlOf(dex('en'), 'ko,en')).toBe(`mangadex:${DEX}`);
  });

  it('is in the first language picked when its place didn’t say, never in several', () => {
    expect(readUrlOf(dex(), 'ko,en')).toBe(`mangadex:${DEX}:ko`);
    expect(remoteOf(readUrlOf(dex(), 'ko,en'))).toMatchObject({ series: DEX, lang: 'ko' });
    expect(readUrlOf(dex(), '')).toBe(`mangadex:${DEX}`);
  });

  it('is a site’s series’ own id', () => {
    const site = { ...dex('ko'), kind: 'source', card: { id: 'sw:1:/a', readIn: 'ko' } } as unknown as MangaFound;
    expect(readUrlOf(site, 'en,ko')).toBe('sw:1:/a');
  });
});
