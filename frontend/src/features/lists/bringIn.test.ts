import { describe, expect, it, vi } from 'vitest';
import { placeChapter, type AniCard, type ListEntry, type MangaFound } from '@breader/shared/manga';
import type { ReadState } from '../../books/types';
import type { About } from '../manga/MangaPage';
import { importList, lotOf, type ImportHands, type ListIds } from './bringIn';

vi.mock('../../lib/api', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));
const { ApiError } = await import('../../lib/api');

const card = (id: number, over: Partial<AniCard> = {}): AniCard => ({
  id, title: `Series ${id}`, names: [`Series ${id}`], cover: true, kind: 'manga', format: 'Manga', status: 'ongoing', year: 2010, adult: false, ...over,
});
const entry = (id: number, over: Partial<ListEntry> = {}): ListEntry => ({ id, title: `Listed ${id}`, status: 'reading', chapters: 0, of: null, at: null, card: card(id), ...over });
const onDex = (id: string): MangaFound => ({ kind: 'mangadex', source: 'MangaDex', card: { id }, keys: [], stems: [], people: [] }) as unknown as MangaFound;
const onSite = (id: string): MangaFound => ({ kind: 'source', source: 'Some site', card: { id }, keys: [], stems: [], people: [] }) as unknown as MangaFound;
const dexAbout = (id: string, links: string[]): About => ({ kind: 'mangadex', series: { id, title: id, links: links.map((url) => ({ kind: 'info', label: '', url })) } }) as unknown as About;
const siteAbout = (id: string): About => ({ kind: 'source', series: { id, title: id } }) as unknown as About;

/** Hands that keep what they were asked, with the answers given. */
function handsFor(o: {
  kept?: Record<string, MangaFound[]>;
  found?: Record<number, MangaFound[] | Error>;
  abouts?: Record<string, About>;
  malCards?: Record<string, AniCard>;
  had?: Record<string, string>;
}) {
  const asked = { kept: [] as Array<{ ids: number[]; adult: boolean }>, found: [] as number[], mal: [] as number[][], added: [] as string[], at: [] as Array<number | null>, on: [] as ListIds[], back: [] as string[] };
  const statuses: Record<string, string> = {};
  const reads: Record<string, ReadState> = {};
  let clock = 0;
  const hands: ImportHands = {
    lang: 'en',
    malCards: async (ids) => {
      asked.mal.push(ids);
      return o.malCards ?? {};
    },
    foundKept: async (ids, adult) => {
      asked.kept.push({ ids, adult });
      const out: Record<string, MangaFound[]> = {};
      for (const id of ids) if (o.kept?.[id]) out[id] = o.kept[id];
      return out;
    },
    found: async (id) => {
      asked.found.push(id);
      const f = o.found?.[id] ?? [];
      if (f instanceof Error) throw f;
      return f;
    },
    about: async (f) => o.abouts?.[f.card.id] ?? siteAbout(f.card.id),
    had: (found) => {
      for (const f of found) if (o.had?.[f.card.id]) return o.had[f.card.id];
      return null;
    },
    add: async (_about, url, at, on) => {
      asked.added.push(url);
      asked.at.push(at);
      asked.on.push(on);
      return `rec-${url}`;
    },
    bringBack: (id) => { asked.back.push(id); },
    setStatus: (id, status) => { statuses[id] = status; },
    setRead: (id, read) => { reads[id] = read; },
    urlOf: (f) => f.card.id,
    wait: async (ms) => { clock += ms; },
    now: () => clock,
  };
  return { hands, asked, statuses, reads };
}

const steps = () => {
  const s = { total: 0, done: [] as number[], added: [] as Array<[string, string | null]> };
  return {
    s,
    steps: { onTotal: (n: number) => { s.total = n; }, onDone: (n: number) => { s.done.push(n); }, onAdded: (id: string, u: string | null) => { s.added.push([id, u]); } },
  };
};

describe('bringing a list into My manga', () => {
  it('adds each series with its place on the list and how far it’s read, sure by its link', async () => {
    const h = handsFor({
      kept: { 1: [onDex('dex-1')] },
      abouts: { 'dex-1': dexAbout('dex-1', ['https://anilist.co/manga/1']) },
    });
    const { s, steps: st } = steps();
    const r = await importList('anilist', lotOf([entry(1, { chapters: 12 })]), h.hands, st);
    expect(r).toEqual({ added: 1, had: 0, unsure: 0, missing: [] });
    expect(h.asked.added).toEqual(['dex-1']);
    expect(h.statuses).toEqual({ 'rec-dex-1': 'reading' });
    expect(placeChapter(h.reads['rec-dex-1'].pos)).toBe(13);
    expect(s.total).toBe(1);
    expect(s.added).toEqual([['rec-dex-1', null]]);
    // Its ids go with the add itself, never apart from it.
    expect(h.asked.on).toEqual([{ anilist: 1, mal: null, mangabaka: null, listed: 'Listed 1', sure: true }]);
    expect(s.done[s.done.length - 1]).toBe(1);
    // Known already: no site is searched.
    expect(h.asked.found).toEqual([]);
  });

  it('marks one found by its name alone to check, with the list’s title', async () => {
    const h = handsFor({ found: { 2: [onSite('sw:a:2')] } });
    const { s, steps: st } = steps();
    const r = await importList('anilist', lotOf([entry(2)]), h.hands, st);
    expect(r.unsure).toBe(1);
    expect(s.added).toEqual([['rec-sw:a:2', 'Listed 2']]);
    expect(h.asked.on).toEqual([{ anilist: 2, mal: null, mangabaka: null, listed: 'Listed 2', sure: false }]);
    // Not started: it stays New.
    expect(h.reads).toEqual({});
  });

  it('is sure of a site’s copy when MangaDex has it too and links it', async () => {
    const h = handsFor({
      found: { 3: [onSite('sw:a:3'), onDex('dex-3')] },
      abouts: { 'dex-3': dexAbout('dex-3', ['https://anilist.co/manga/3']) },
    });
    const { s, steps: st } = steps();
    await importList('anilist', lotOf([entry(3)]), h.hands, st);
    expect(h.asked.added).toEqual(['sw:a:3']);
    expect(s.added).toEqual([['rec-sw:a:3', null]]);
  });

  it('only sets the place on the list of a series already in My manga', async () => {
    const h = handsFor({ kept: { 4: [onDex('dex-4')] }, had: { 'dex-4': 'mine-4' } });
    const r = await importList('anilist', lotOf([entry(4, { status: 'paused', chapters: 30 })]), h.hands, steps().steps);
    expect(r).toEqual({ added: 0, had: 1, unsure: 0, missing: [] });
    expect(h.asked.added).toEqual([]);
    expect(h.statuses).toEqual({ 'mine-4': 'paused' });
    expect(h.reads).toEqual({});
    // Kept only in a shared library, it comes back into My manga.
    expect(h.asked.back).toEqual(['mine-4']);
  });

  it('names those no site has, and those that failed, and goes on', async () => {
    const h = handsFor({ kept: { 5: [] }, found: { 6: new Error('site down'), 7: [onDex('dex-7')] } });
    const { s, steps: st } = steps();
    const r = await importList('anilist', lotOf([entry(5), entry(6), entry(7)]), h.hands, st);
    expect(r.missing.sort()).toEqual(['Listed 5', 'Listed 6']);
    expect(r.added).toBe(1);
    expect(s.done[s.done.length - 1]).toBe(3);
  });

  it('counts a series added or brought back as such even when its place on the list then fails', async () => {
    const h = handsFor({ kept: { 9: [onDex('dex-9')], 10: [onDex('dex-10')] }, had: { 'dex-10': 'mine-10' } });
    h.hands.setStatus = () => { throw new Error('store full'); };
    const { s, steps: st } = steps();
    const r = await importList('anilist', lotOf([entry(9), entry(10)]), h.hands, st);
    expect(r).toEqual({ added: 1, had: 1, unsure: 1, missing: [] });
    // Found by name alone, it still goes to Check.
    expect(s.added).toEqual([['rec-dex-9', 'Listed 9']]);
    expect(s.done[s.done.length - 1]).toBe(2);
  });

  it('stops all of it when Breader’s computer is off', async () => {
    const h = handsFor({ found: { 8: new ApiError(503, 'laptop_off', 'Off.') } });
    await expect(importList('anilist', lotOf([entry(8)]), h.hands, steps().steps)).rejects.toMatchObject({ code: 'laptop_off' });
  });

  it('asks AniList for MyAnimeList series’ cards, 50 at a time, and names those it lacks', async () => {
    const entries = Array.from({ length: 51 }, (_, i) => entry(100 + i, { card: null }));
    const h = handsFor({ malCards: { 100: card(9100) }, kept: { 9100: [onDex('dex-9100')] } });
    const r = await importList('mal', lotOf(entries), h.hands, steps().steps);
    expect(h.asked.mal.map((ids) => ids.length)).toEqual([50, 1]);
    // Its own MyAnimeList id, with AniList's.
    expect(h.asked.on).toEqual([{ anilist: 9100, mal: 100, mangabaka: null, listed: 'Listed 100', sure: false }]);
    expect(r.added).toBe(1);
    expect(r.missing).toHaveLength(50);
  });

  it('takes a MangaBaka list’s own cards, asks AniList for none, and names one with no card missing', async () => {
    const entries = [entry(7, { card: card(9100) }), entry(8, { card: null, title: 'No card' })];
    const h = handsFor({ kept: { 9100: [onDex('dex-9100')] } });
    const r = await importList('mangabaka', lotOf(entries), h.hands, steps().steps);
    expect(h.asked.mal).toEqual([]);
    // Its own MangaBaka id, with AniList's; no MyAnimeList id known: the server finds it.
    expect(h.asked.on).toEqual([{ anilist: 9100, mal: null, mangabaka: 7, listed: 'Listed 7', sure: false }]);
    expect(r.added).toBe(1);
    expect(r.missing).toEqual(['No card']);
  });

  it('asks what the server knows of 18+ series apart', async () => {
    const h = handsFor({});
    await importList('anilist', lotOf([entry(10), entry(11, { card: card(11, { adult: true }) })]), h.hands, steps().steps);
    expect(h.asked.kept).toEqual([{ ids: [10], adult: false }, { ids: [11], adult: true }]);
  });

  it('adds each as if when the list last changed it, never later than now', async () => {
    const h = handsFor({ kept: { 30: [onDex('dex-30')], 31: [onDex('dex-31')], 32: [onDex('dex-32')] } });
    h.hands.now = () => 5000;
    h.hands.wait = async () => {};
    const entries = [entry(30, { at: 1000 }), entry(31, { at: 9000 }), entry(32)];
    await importList('anilist', lotOf(entries), h.hands, steps().steps);
    expect(h.asked.at).toEqual([1000, null, null]);
  });

  it('adds them 90 ms apart, so they rise in one after another, even when found at once', async () => {
    const kept: Record<string, MangaFound[]> = {};
    for (let i = 20; i < 24; i += 1) kept[i] = [onDex(`dex-${i}`)];
    const h = handsFor({ kept });
    // The clock stands still: each wait is how long that one is held back.
    const waits: number[] = [];
    h.hands.now = () => 1000;
    h.hands.wait = async (ms) => { waits.push(ms); };
    await importList('anilist', lotOf([20, 21, 22, 23].map((id) => entry(id))), h.hands, steps().steps);
    expect(waits).toEqual([90, 180, 270]);
    expect(h.asked.added).toHaveLength(4);
  });
});

describe('bringing a list in lots', () => {
  const keptFor = (ids: number[]) => {
    const kept: Record<string, MangaFound[]> = {};
    for (const id of ids) kept[id] = [onDex(`dex-${id}`)];
    return kept;
  };

  it('brings the first lot in while the next is still coming, the total growing with each', async () => {
    const h = handsFor({ kept: keptFor([1, 2, 3]) });
    const { s, steps: st } = steps();
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    let asked = 0;
    async function* lots() {
      asked += 1;
      yield [entry(1)];
      asked += 1;
      await held;
      yield [entry(2), entry(3)];
    }
    const going = importList('mangabaka', lots(), h.hands, st);
    await vi.waitFor(() => expect(h.asked.added).toEqual(['dex-1']));
    // The second lot was asked for as the first came in, and isn't here yet.
    expect(asked).toBe(2);
    expect(s.total).toBe(1);
    expect(s.done[s.done.length - 1]).toBe(1);
    release();
    const r = await going;
    expect(r).toEqual({ added: 3, had: 0, unsure: 3, missing: [] });
    expect(h.asked.added).toEqual(['dex-1', 'dex-2', 'dex-3']);
    expect(s.total).toBe(3);
    expect(s.done[s.done.length - 1]).toBe(3);
    // Each with its own MangaBaka id, in the list's order across lots.
    expect(h.asked.on.map((on) => on.mangabaka)).toEqual([1, 2, 3]);
  });

  it('stops where a lot can’t be read, keeping those brought in', async () => {
    const h = handsFor({ kept: keptFor([1, 2]) });
    async function* lots() {
      yield [entry(1)];
      throw new ApiError(503, 'tracker_away', 'Away.');
    }
    await expect(importList('mangabaka', lots(), h.hands, steps().steps)).rejects.toMatchObject({ code: 'tracker_away' });
    expect(h.asked.added).toEqual(['dex-1']);
  });

  it('counts a lot with nothing in it, and goes on to the next', async () => {
    const h = handsFor({ kept: keptFor([4]) });
    const { s, steps: st } = steps();
    async function* lots() {
      yield [];
      yield [entry(4)];
    }
    const r = await importList('mangabaka', lots(), h.hands, st);
    expect(r.added).toBe(1);
    expect(s.total).toBe(1);
  });

  it('stops all of it when Breader’s computer is off, reading no more lots', async () => {
    const h = handsFor({ found: { 8: new ApiError(503, 'laptop_off', 'Off.') } });
    let read = 0;
    async function* lots() {
      for (let i = 0; i < 5; i += 1) {
        read += 1;
        yield [entry(8 + i)];
      }
    }
    await expect(importList('mangabaka', lots(), h.hands, steps().steps)).rejects.toMatchObject({ code: 'laptop_off' });
    // The first, and the one read while it came in.
    expect(read).toBe(2);
  });
});
