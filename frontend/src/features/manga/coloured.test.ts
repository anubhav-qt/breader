import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GONE_SOURCES } from '@breader/shared/extensions';
import type { MangaFound, SavedPlaces } from '@breader/shared/manga';

/*
 * Coloured (coloured.ts): turned on per colour copy, kept on this device; a series' colour copy noted
 * by every place it's read from, and picked from its places as the sharpest copy of an edition.
 */

// The app's API addresses are read from where it's served, as it loads.
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost' }));

// The tests run in Node: this device's storage, kept in a map.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => { kept.set(k, v); },
  removeItem: (k: string) => { kept.delete(k); },
});

const ON = 'breader.coloured.v1';
const COPIES = 'breader.colourCopies.v1';

/** coloured.ts as it loads, from what this device has kept. */
async function fresh() {
  vi.resetModules();
  return import('./coloured');
}

beforeEach(() => kept.clear());

const site = (id: string, edition: string | null = null): MangaFound => ({
  kind: 'source',
  source: 'A site',
  card: { id, title: 'Quiet Blade', cover: null, status: null, adult: false, side: false, kind: 'manga' },
  keys: ['quietblade'],
  stems: [],
  people: [],
  edition,
}) as unknown as MangaFound;

const dex = (id: string, edition: string | null = null): MangaFound => ({ ...site(id, edition), kind: 'mangadex' }) as unknown as MangaFound;

const measured = (chapters: number, width: number | null, group: string | null = null) => ({
  chapters: 10,
  copies: [{ group: group ? { id: group, name: group } : null, chapters, width, height: width === null ? null : width * 1.4 }],
});

describe('turned on and off', () => {
  it('is per colour copy, off to start with, and kept through a reload', async () => {
    const c = await fresh();
    const one = { id: 'sw:1:colour', url: 'sw:1:colour' };
    const two = { id: 'sw:2:colour', url: 'sw:2:colour' };
    expect(c.isColoured(one)).toBe(false);
    c.setColoured(one, true);
    expect(c.isColoured(one)).toBe(true);
    expect(c.isColoured(two)).toBe(false);
    const again = await fresh();
    expect(again.isColoured(one)).toBe(true);
    again.setColoured(one, false);
    expect(again.isColoured(one)).toBe(false);
    expect((await fresh()).isColoured(one)).toBe(false);
  });

  it('is never on for no colour copy, and turning one on twice keeps it once', async () => {
    const c = await fresh();
    expect(c.isColoured(null)).toBe(false);
    const one = { id: 'sw:1:colour', url: 'sw:1:colour' };
    c.setColoured(one, true);
    c.setColoured(one, true);
    expect(JSON.parse(kept.get(ON)!)).toEqual(['sw:1:colour']);
  });

  it('reads past what another version or a broken write left', async () => {
    kept.set(ON, '{"not":"a list"}');
    kept.set(COPIES, '[1,2]');
    const c = await fresh();
    expect(c.isColoured({ id: 'not', url: 'x' })).toBe(false);
    expect(c.colourCopyFor(['sw:1:grey'])).toBeNull();
    kept.set(ON, '["sw:1:colour", 7, null]');
    kept.set(COPIES, JSON.stringify({ 'sw:1:grey': { id: 'sw:1:colour', url: 'sw:1:colour' }, 'sw:2:grey': { id: 3 } }));
    const d = await fresh();
    expect(d.isColoured({ id: 'sw:1:colour', url: 'sw:1:colour' })).toBe(true);
    expect(d.colourCopyFor(['sw:1:grey'])).toEqual({ id: 'sw:1:colour', url: 'sw:1:colour' });
    expect(d.colourCopyFor(['sw:2:grey'])).toBeNull();
    d.setColoured({ id: 'sw:3:colour', url: 'sw:3:colour' }, true);
    expect(JSON.parse(kept.get(ON)!)).toEqual(['sw:1:colour', 'sw:3:colour']);
  });
});

describe('a series’ colour copy', () => {
  const colour = { id: 'sw:9:colour', url: 'sw:9:colour#g' };

  it('is found by any place the series is read from, and kept through a reload', async () => {
    const c = await fresh();
    c.noteColourCopy(['md-series', 'sw:1:grey'], colour);
    expect(c.colourCopyFor(['sw:1:grey'])).toEqual(colour);
    expect(c.colourCopyFor(['sw:5:other', 'md-series'])).toEqual(colour);
    expect(c.colourCopyFor(['sw:5:other'])).toBeNull();
    expect(c.colourCopyFor([])).toBeNull();
    expect((await fresh()).colourCopyFor(['md-series'])).toEqual(colour);
  });

  it('is none when the one kept is on a source taken away', async () => {
    const id = `sw:${GONE_SOURCES[0].id}:Z29uZQ`;
    kept.set(COPIES, JSON.stringify({ 'sw:1:grey': { id, url: id }, 'sw:2:grey': colour }));
    const c = await fresh();
    expect(c.colourCopyFor(['sw:1:grey'])).toBeNull();
    expect(c.colourCopyFor(['sw:2:grey'])).toEqual(colour);
  });

  it('is none for a series read from its colour copy already, whatever fills it in', async () => {
    const c = await fresh();
    c.noteColourCopy(['sw:1:grey', 'sw:9:colour'], colour);
    expect(c.colourCopyFor(['sw:9:colour', 'sw:1:grey'])).toBeNull();
    expect(c.colourCopyFor(['sw:1:grey', 'sw:9:colour'])).toEqual(colour);
  });

  it('takes the newest colour copy found, and writes nothing when nothing changed', async () => {
    const c = await fresh();
    c.noteColourCopy(['sw:1:grey'], colour);
    const newer = { id: 'sw:8:colour', url: 'sw:8:colour' };
    c.noteColourCopy(['sw:1:grey'], newer);
    expect(c.colourCopyFor(['sw:1:grey'])).toEqual(newer);
    const regrouped = { id: 'sw:8:colour', url: 'sw:8:colour#other' };
    c.noteColourCopy(['sw:1:grey'], regrouped);
    expect(c.colourCopyFor(['sw:1:grey'])).toEqual(regrouped);
    c.noteColourCopy(['sw:1:grey'], newer);
    kept.delete(COPIES);
    c.noteColourCopy(['sw:1:grey'], newer);
    expect(kept.has(COPIES)).toBe(false);
  });

  it('gives a series’ places ids from the url it’s read from: its own first, then those filling in', async () => {
    const c = await fresh();
    expect(c.placeIds('sw:1:grey#official|mangadex:0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0:fr|sw:2:x')).toEqual(['sw:1:grey', '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0:fr', 'sw:2:x']);
    expect(c.placeIds('mangadex:0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0')).toEqual(['0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0']);
    expect(c.placeIds(undefined)).toEqual([]);
    expect(c.placeIds('blob:not-a-series')).toEqual([]);
  });
});

describe('one language', () => {
  const DEX = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';

  it('never gives a MangaDex series read in French the colour copy noted as it was read in English', async () => {
    const c = await fresh();
    const english = { id: 'sw:3:colour', url: 'sw:3:colour' };
    c.noteColourCopy(c.placeIds(`mangadex:${DEX}`), english);
    expect(c.colourCopyFor(c.placeIds(`mangadex:${DEX}`))).toEqual(english);
    expect(c.colourCopyFor(c.placeIds(`mangadex:${DEX}:fr`))).toBeNull();
  });

  it('notes none for a MangaDex series read from its colour copy already, in any language', async () => {
    const c = await fresh();
    const own = { id: DEX, url: `mangadex:${DEX}:fr#g1` };
    c.noteColourCopy(['sw:1:grey', ...c.placeIds(own.url)], own);
    expect(c.colourCopyFor(c.placeIds('sw:1:grey'))).toEqual(own);
    expect(c.colourCopyFor([...c.placeIds(own.url), 'sw:1:grey'])).toBeNull();
  });

  it('takes no copy the walk found in English for a series read in French, a site’s too', async () => {
    const c = await fresh();
    const { keptAsPlaces } = await import('./copies');
    const saved: SavedPlaces = { lang: 'en', places: [{ found: site('sw:2:colour', 'Color'), copies: measured(10, 800) }] };
    expect(c.colourCopyOf(keptAsPlaces(saved, 'en'), 'en')).not.toBeNull();
    expect(c.colourCopyOf(keptAsPlaces(saved, 'fr'), 'fr')).toBeNull();
  });
});

describe('the colour copy among a series’ places', () => {
  it('is the sharpest copy of an edition, read from in its group', async () => {
    const c = await fresh();
    const { keptAsPlaces } = await import('./copies');
    const saved: SavedPlaces = {
      lang: 'en',
      places: [
        { found: site('sw:1:grey'), copies: measured(10, 1400) },
        { found: site('sw:2:colour', 'Color'), copies: measured(10, 800, 'g2') },
        { found: site('sw:3:colour', 'Color'), copies: measured(10, 1200, 'g3') },
        { found: site('sw:4:colour', 'Color'), copies: measured(10, null) },
        { found: site('sw:5:colour', 'Color'), copies: null },
      ],
    };
    expect(c.colourCopyOf(keptAsPlaces(saved, 'en'), 'en')).toEqual({ id: 'sw:3:colour', url: 'sw:3:colour#g3' });
  });

  it('is none where no edition was measured', async () => {
    const c = await fresh();
    const { keptAsPlaces } = await import('./copies');
    const saved: SavedPlaces = {
      lang: 'en',
      places: [
        { found: site('sw:1:grey'), copies: measured(10, 1400) },
        { found: site('sw:4:colour', 'Color'), copies: measured(10, null) },
      ],
    };
    expect(c.colourCopyOf(keptAsPlaces(saved, 'en'), 'en')).toBeNull();
    expect(c.colourCopyOf([], 'en')).toBeNull();
  });

  it('takes MangaDex’s only as measured in the language read, and reads it in that language', async () => {
    const c = await fresh();
    const { keptAsPlaces } = await import('./copies');
    const saved: SavedPlaces = { lang: 'fr', places: [{ found: dex('0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0', 'Color'), copies: measured(10, 1000) }] };
    expect(c.colourCopyOf(keptAsPlaces(saved, 'en'), 'en')).toBeNull();
    expect(c.colourCopyOf(keptAsPlaces(saved, 'fr'), 'fr')).toEqual({ id: '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0', url: 'mangadex:0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0:fr' });
  });
});
