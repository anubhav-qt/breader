// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MangaChapter, MangaCopies, MangaFound } from '@breader/shared/manga';
import type { BookRecord } from '../../books/types';
import type { MangaPrefs } from '../../lib/mangadex';

/* A series' page keeps to one language (pageLang.ts): what it asks for, shows and reads, end to end. */

vi.mock('idb-keyval', async () => (await import('../../lib/fakeDisk')).keyval);

const asked = vi.hoisted(() => ({
  search: vi.fn(),
  chapters: vi.fn(),
  dexCopies: vi.fn(),
  siteChapters: vi.fn(),
  siteCopies: vi.fn(),
  about: vi.fn(),
  dexAbout: vi.fn(),
  places: vi.fn(),
  picks: vi.fn(),
}));

vi.mock('../../lib/mangadex', async (original) => {
  const real = await original<typeof import('../../lib/mangadex')>();
  return {
    ...real,
    mangadex: { ...real.mangadex, search: asked.search, chapters: asked.chapters, copies: asked.dexCopies, series: asked.dexAbout, places: asked.places },
    sources: { ...real.sources, series: asked.about, chapters: asked.siteChapters, copies: asked.siteCopies, places: asked.places },
    anilist: { ...real.anilist, find: () => Promise.resolve({ about: null }) },
  };
});
vi.mock('./sources', () => ({ picksFor: asked.picks }));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });

const DEX = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
const names = { keys: ['quietblade'], stems: [], people: [], edition: null };
const site = (id: string, readIn?: string): MangaFound => ({
  kind: 'source', source: 'A site', card: { id, title: 'Quiet Blade', cover: null, status: null, adult: false, side: false, kind: 'manga', readIn }, ...names,
}) as unknown as MangaFound;
const dex = (langs: string[], readIn?: string): MangaFound => ({
  kind: 'mangadex', source: 'MangaDex', card: { id: DEX, title: 'Quiet Blade', cover: null, rating: 'safe', status: null, year: null, langs, original: 'ko', kind: 'manga', authors: [], side: false, readIn }, ...names,
}) as unknown as MangaFound;
const chapter = (id: string, n: number): MangaChapter => ({ id, chapter: String(n), volume: null, title: id, pages: 10, external: null, groups: [], at: n });
const measured = (width: number): MangaCopies => ({ chapters: 3, copies: [{ group: null, chapters: 3, width, height: 2000 }] });

/** How wide each site's pages are: the Korean ones the widest, so mixing would show. */
const WIDTHS: Record<string, number> = { 'sw:1:en': 800, 'sw:2:en': 900, 'sw:3:ko': 2000, 'sw:4:ko': 1900, 'sw:5:fr': 2100 };
/** What each language's search finds. */
const SITES: Record<string, MangaFound[]> = {
  en: [site('sw:1:en', 'en'), site('sw:2:en', 'en')],
  ko: [site('sw:3:ko', 'ko'), site('sw:4:ko', 'ko')],
  fr: [site('sw:5:fr', 'fr')],
};

let root: Root;
let host: HTMLElement;
/** Everything the page read, by its url, and the series in My manga it was read as. */
let read: string[];
let readAs: Array<string | undefined>;

const rest = () => new Promise((done) => { setTimeout(done, 20); });

async function open(found: MangaFound[], lang: string, records: Record<string, string> = {}) {
  const { MangaPage } = await import('./MangaPage');
  const { urlOf } = await import('./copies');
  const prefs = { lang, adult: false, adultOnly: false, kinds: [], sort: 'popular', saver: false } as unknown as MangaPrefs;
  const props = {
    found,
    prefs,
    recordOf: (id: string) => {
      const url = records[id];
      if (!url) return undefined;
      return { id: `rec-${id}`, title: 'Quiet Blade', source: 'remote', url } as unknown as BookRecord;
    },
    placeOf: () => null,
    onRead: (_about: unknown, picked: import('./MangaPage').Picked, had: BookRecord | undefined) => {
      read.push([urlOf(picked.found, picked.group, picked.lang), ...picked.also].join('|'));
      readAs.push(had?.id);
    },
    onKeep: vi.fn(),
    onBetter: vi.fn(),
    say: vi.fn(),
    onAddTo: vi.fn(),
    trackedOf: () => true,
    onTrack: vi.fn(),
    from: 'Browse',
    onOpen: vi.fn(),
    covered: false,
    onBack: vi.fn(),
    onScreenshot: vi.fn(),
  };
  await act(async () => {
    root.render(createElement(MangaPage, props));
    await rest();
  });
}

const readNow = async () => {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('.mds-actions .btn-primary')!.click();
    await rest();
  });
  return read[read.length - 1];
};

beforeEach(async () => {
  localStorage.clear();
  read = [];
  readAs = [];
  // Each place is measured once a visit: a new visit each time.
  vi.resetModules();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  asked.picks.mockReset().mockResolvedValue({});
  asked.places.mockReset().mockResolvedValue(null);
  asked.search.mockReset().mockImplementation(async (s: { lang?: string }) => {
    const items: MangaFound[] = [];
    for (const lang of (s.lang ?? 'en,ko,fr').split(',')) items.push(...SITES[lang]);
    return { items, next: null };
  });
  asked.siteCopies.mockReset().mockImplementation(async (id: string) => measured(WIDTHS[id]));
  asked.dexCopies.mockReset().mockImplementation(async () => measured(500));
  // Each site has two chapters the others lack.
  asked.siteChapters.mockReset().mockImplementation(async (id: string) => {
    const n = Number(id.split(':')[1]);
    return { lang: '', chapters: [chapter(`${id} own`, n * 10), chapter(`${id} shared`, 1)] };
  });
  asked.chapters.mockReset().mockImplementation(async (id: string, lang: string) => ({ lang, chapters: [chapter(`${id} ${lang}`, 1)] }));
  asked.about.mockReset().mockImplementation(async (id: string) => ({ ...site(id).card, readIn: id.split(':')[2], source: 'A site', authors: [], description: '', genres: [], link: null }));
  asked.dexAbout.mockReset().mockImplementation(async () => ({ ...dex(['en', 'ko', 'fr']).card, altTitles: [], description: '', tags: [], demographic: null, artists: [], links: [], page: '' }));
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe('a series’ page with several languages picked', () => {
  it('reads and fills in an English series from English copies alone, wider Korean ones or not', async () => {
    await open([site('sw:1:en', 'en'), site('sw:3:ko', 'ko')], 'en,ko');
    expect(await readNow()).toBe('sw:2:en|sw:1:en');
    expect(host.textContent).toContain('sw:1:en own');
    expect(host.textContent).not.toContain(':ko');
    expect(asked.search.mock.calls.map(([s]) => s.lang)).toEqual(['en']);
    expect(asked.picks.mock.calls.every(([lang]) => lang === 'en')).toBe(true);
  });

  it('reads a Korean one from Korean copies alone', async () => {
    await open([site('sw:3:ko', 'ko'), site('sw:1:en', 'en')], 'ko,en');
    expect(await readNow()).toBe('sw:3:ko|sw:4:ko');
    expect(host.textContent).not.toContain(':en');
  });

  it('waits for its site to say a library series’ language, and looks in that one alone', async () => {
    let say: (v: unknown) => void = () => {};
    asked.about.mockImplementation(() => new Promise((done) => { say = done; }));
    await open([site('sw:3:ko')], 'en,ko', { 'sw:3:ko': 'sw:3:ko' });
    expect(asked.search).not.toHaveBeenCalled();
    expect(asked.places).not.toHaveBeenCalled();
    await act(async () => {
      say({ ...site('sw:3:ko', 'ko').card, source: 'A site', authors: [], description: '', genres: [], link: null });
      await rest();
    });
    expect(asked.search.mock.calls.map(([s]) => s.lang)).toEqual(['ko']);
    expect(await readNow()).toBe('sw:3:ko|sw:4:ko');
  });

  it('looks in the first picked when its site can’t say', async () => {
    asked.about.mockRejectedValue(new Error('away'));
    await open([site('sw:1:en')], 'en,ko');
    expect(asked.search.mock.calls.map(([s]) => s.lang)).toEqual(['en']);
  });

  it('asks MangaDex’s chapters in one language', async () => {
    asked.search.mockResolvedValue({ items: [], next: null });
    await open([dex(['en', 'ko'], 'ko')], 'en,ko');
    expect(new Set(asked.chapters.mock.calls.map(([, lang]) => lang))).toEqual(new Set(['ko']));
    expect(new Set(asked.dexCopies.mock.calls.map(([, lang]) => lang))).toEqual(new Set(['ko']));
    expect(await readNow()).toBe(`mangadex:${DEX}:ko`);
  });
});

describe('what comes in another language', () => {
  it('is left out, though a search for one brings it', async () => {
    asked.search.mockResolvedValue({ items: [...SITES.en, ...SITES.ko], next: null });
    await open([site('sw:1:en', 'en')], 'en,ko');
    expect(await readNow()).toBe('sw:2:en|sw:1:en');
  });

  it('asks for none of MangaDex’s chapters till the series’ languages are known', async () => {
    let say: (v: unknown) => void = () => {};
    asked.dexAbout.mockImplementation(() => new Promise((done) => { say = done; }));
    await open([dex([])], 'en,ko');
    expect(asked.chapters).not.toHaveBeenCalled();
    await act(async () => {
      say({ ...dex(['ko']).card, altTitles: [], description: '', tags: [], demographic: null, artists: [], links: [], page: '' });
      await rest();
    });
    expect(new Set(asked.chapters.mock.calls.map(([, lang]) => lang))).toEqual(new Set(['ko']));
  });

  it('never leaves its colour copy noted for a series whose language wasn’t known yet', async () => {
    let say: (v: unknown) => void = () => {};
    asked.about.mockImplementation(() => new Promise((done) => { say = done; }));
    const colour = { ...site('sw:2:en', 'en'), edition: 'Color' } as MangaFound;
    asked.search.mockImplementation(async (s: { lang?: string }) => ({ items: s.lang === 'en' ? [colour] : [], next: null }));
    await open([site('sw:3:ko')], 'en');
    expect(localStorage.getItem('breader.colourCopies.v1')).toBeNull();
    await act(async () => {
      say({ ...site('sw:3:ko', 'ko').card, source: 'A site', authors: [], description: '', genres: [], link: null });
      await rest();
    });
    expect(localStorage.getItem('breader.colourCopies.v1')).toBeNull();
  });
});

describe('a series’ page with one language picked', () => {
  it('looks at once, and starts over when the site says a library series is in another', async () => {
    await open([site('sw:3:ko')], 'en', { 'sw:3:ko': 'sw:3:ko' });
    expect(asked.search.mock.calls.map(([s]) => s.lang)).toEqual(['en', 'ko']);
    expect(await readNow()).toBe('sw:3:ko|sw:4:ko');
    expect(host.textContent).not.toContain(':en');
  });

  it('takes nothing the walk kept in English for a Korean series', async () => {
    asked.places.mockResolvedValue({ lang: 'en', places: [{ found: site('sw:2:en', 'en'), copies: measured(3000) }] });
    await open([site('sw:3:ko', 'ko')], 'en');
    expect(await readNow()).toBe('sw:3:ko|sw:4:ko');
  });
});

describe('MangaDex’s language select', () => {
  const select = () => host.querySelector<HTMLSelectElement>('.mdx-lang select');
  const pick = async (lang: string) => {
    await act(async () => {
      const el = select()!;
      el.value = lang;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      await rest();
    });
  };

  it('takes the whole page to the language picked, and stays to pick another', async () => {
    asked.dexCopies.mockResolvedValue(measured(5000));
    await open([dex(['en', 'ko', 'fr'], 'en')], 'en,ko');
    expect(select()!.value).toBe('en');
    expect(await readNow()).toBe(`mangadex:${DEX}|sw:2:en|sw:1:en`);
    await pick('fr');
    expect(select()!.value).toBe('fr');
    expect(await readNow()).toBe(`mangadex:${DEX}:fr|sw:5:fr`);
    await pick('en');
    expect(await readNow()).toBe(`mangadex:${DEX}|sw:2:en|sw:1:en`);
  });

  it('stays when a site has the language picked sharper', async () => {
    asked.dexCopies.mockImplementation(async (_id: string, lang: string) => measured(lang === 'fr' ? 500 : 5000));
    await open([dex(['en', 'ko', 'fr'], 'en')], 'en');
    await pick('fr');
    expect(await readNow()).toBe(`sw:5:fr|mangadex:${DEX}:fr`);
    expect(select()!.value).toBe('fr');
    await pick('en');
    expect(await readNow()).toBe(`mangadex:${DEX}|sw:2:en|sw:1:en`);
  });

  it('opens a series in My manga in the language it’s read in there', async () => {
    asked.search.mockResolvedValue({ items: [], next: null });
    await open([dex(['en', 'ko', 'fr'], 'en')], 'en,ko', { [DEX]: `mangadex:${DEX}:fr` });
    expect(select()!.value).toBe('fr');
    expect(host.querySelector('.mds-actions .btn-primary')!.textContent).toBe('Carry on');
    await pick('ko');
    expect(host.querySelector('.mds-actions .btn-primary')!.textContent).toBe('Read');
    expect(await readNow()).toBe(`mangadex:${DEX}:ko`);
  });

  it('never fills one language in from what the series in My manga was filled in from in another', async () => {
    let done: (v: unknown) => void = () => {};
    asked.search.mockImplementation(() => new Promise((ok) => { done = ok; }));
    await open([dex(['en', 'fr'], 'en')], 'en', { [DEX]: `mangadex:${DEX}|sw:1:en` });
    expect(host.textContent).toContain('sw:1:en own');
    await pick('fr');
    expect(host.textContent).not.toContain('sw:1:en own');
    done({ items: [], next: null });
  });

  it('goes to MangaDex’s at once from a site’s series, still the one in My manga', async () => {
    asked.dexCopies.mockResolvedValue(measured(5000));
    await open([site('sw:1:en', 'en'), dex(['en', 'fr'], 'en')], 'en', { 'sw:1:en': 'sw:1:en|sw:2:en' });
    asked.search.mockImplementation(() => new Promise(() => {}));
    await pick('fr');
    expect(await readNow()).toBe(`mangadex:${DEX}:fr`);
    expect(readAs).toEqual(['rec-sw:1:en']);
    expect(host.textContent).not.toContain('sw:2:en own');
  });

  it('never notes a French colour copy for the series in My manga read in English', async () => {
    asked.dexCopies.mockResolvedValue(measured(5000));
    const colour = { ...site('sw:5:fr', 'fr'), edition: 'Color' } as MangaFound;
    asked.search.mockImplementation(async (s: { lang?: string }) => ({ items: s.lang === 'fr' ? [colour] : [], next: null }));
    await open([site('sw:1:en', 'en'), dex(['en', 'fr'], 'en')], 'en', { 'sw:1:en': 'sw:1:en' });
    await pick('fr');
    const noted = JSON.parse(localStorage.getItem('breader.colourCopies.v1')!) as Record<string, unknown>;
    expect(Object.keys(noted)).toEqual([`${DEX}:fr`]);
  });
});
