import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GONE_SOURCES, MANGA_KINDS, type AniCard, type MangaFound, type SavedSeries } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import type { Manga } from '../src/manga/index.ts';
import { makeShelf, type Kept } from '../src/manga/shelf.ts';
import { browser, deps } from './helpers.ts';

/*
 * The walk's shelf (manga/shelf.ts): what's saved stays on disk, a search finds the closest three at
 * a time, a whole name alone at first, and the names under the search come only from it.
 */

const ani = (id: number, title: string, over: Partial<AniCard> = {}): AniCard => ({
  id, title, names: [title], cover: true, kind: 'manga', format: 'Manga', status: 'ongoing', year: 2020, adult: false, ...over,
});
const site = (id: string, title: string, adult = false): MangaFound =>
  ({ kind: 'source', source: 'Asura', card: { id, title, cover: null, status: null, adult, side: false, kind: 'manhwa' }, keys: [], stems: [], people: [], edition: null }) as MangaFound;

const EVERY = { adult: false, adultOnly: false, kinds: [...MANGA_KINDS] };
const titleOf = (s: SavedSeries) => (s.al ? s.al.title : s.found[0].card.title);

let dir = '';
let file = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shelf-'));
  file = join(dir, 'walk', 'shelf.jsonl');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function stocked() {
  const shelf = makeShelf(file);
  await shelf.add({ al: ani(1, 'Yuuna and the Haunted Hot Springs', { names: ['Yuragi-sou no Yuuna-san'] }) });
  await shelf.add({ al: ani(2, 'Yuuki Yuuna wa Yuusha-bu Shozoku') });
  await shelf.add({ al: ani(3, 'Yuuki Yuuna wa Yuusha de Aru Punitto!') });
  await shelf.add({ found: [site('sw:a:1', 'Yuuna of the Mountain')] });
  await shelf.add({ al: ani(5, 'Yona of the Dawn') });
  await shelf.add({ al: ani(6, 'Yuuna Night', { adult: true }) });
  return shelf;
}

describe('the kinds the walk’s shelf knows', () => {
  const untold = (id: string, title: string): MangaFound =>
    ({ kind: 'source', source: 'Toonily', card: { id, title, cover: null, status: null, adult: false, side: false, kind: null }, keys: [], stems: [], people: [], edition: null }) as MangaFound;

  it('knows a copy it saved by its series’ kind, else a series by its whole saved name, after a restart too', async () => {
    const shelf = makeShelf(file);
    // A site's series saved with its copies, of no AniList card: the kind its other copy names.
    await shelf.add({ found: [untold('sw:t:1', 'Edge (Toonily)'), site('sw:a:1', 'Silent Edge')] });
    await shelf.add({ al: ani(2, 'Quiet Lone', { kind: 'manhua' }) });
    await shelf.add({ al: ani(3, 'Western One', { kind: 'comics' }) });
    const asked = [untold('sw:t:1', 'Another Name'), untold('sw:x:2', 'Quiet Lone'), untold('sw:x:3', 'Western One'), untold('sw:x:9', 'Never Saved'), site('sw:a:9', 'Quiet Lone')];
    const told = Object.fromEntries(await shelf.kinds(asked));
    // A comic is no known kind to give; one whose site said its kind is left be.
    expect(told).toEqual({ 'sw:t:1': 'manhwa', 'sw:x:2': 'manhua' });
    const again = makeShelf(file);
    expect(Object.fromEntries(await again.kinds(asked))).toEqual(told);
  });
});

describe('the walk’s shelf', () => {
  it('gives its series in the order saved, after a restart too, each once', async () => {
    const shelf = await stocked();
    await shelf.add({ al: ani(1, 'Yuuna and the Haunted Hot Springs') });
    expect(titleOf((await shelf.at(0))!)).toBe('Yuuna and the Haunted Hot Springs');
    expect(titleOf((await shelf.at(3))!)).toBe('Yuuna of the Mountain');
    expect(await shelf.at(6)).toBeUndefined();
    const again = makeShelf(file);
    expect(await again.size()).toBe(6);
    expect(titleOf((await again.at(5))!)).toBe('Yuuna Night');
  });

  it('finds the three closest, then three more, while there are more', async () => {
    const shelf = await stocked();
    const first = await shelf.page({ q: 'yunna', ...EVERY }, 0);
    expect(first.items.map(titleOf)).toEqual(['Yuuna and the Haunted Hot Springs', 'Yuuna of the Mountain', 'Yuuki Yuuna wa Yuusha-bu Shozoku']);
    expect(first).toMatchObject({ exact: false, more: true });
    const next = await shelf.page({ q: 'yunna', ...EVERY }, 3);
    expect(next.items.map(titleOf)).toEqual(['Yuuki Yuuna wa Yuusha de Aru Punitto!', 'Yona of the Dawn']);
    expect(next.more).toBe(false);
  });

  it('says a site’s series is read in English, one saved before cards said it too', async () => {
    const shelf = await stocked();
    const { items } = await shelf.page({ q: 'Yuuna of the Mountain', ...EVERY }, 0);
    expect(items[0].found?.map((f) => f.card.readIn)).toEqual(['en']);
  });

  it('shows a whole name alone at first, and the rest after it', async () => {
    const shelf = await stocked();
    const first = await shelf.page({ q: 'Yona of the Dawn', ...EVERY }, 0);
    expect(first.items.map(titleOf)).toEqual(['Yona of the Dawn']);
    expect(first.exact).toBe(true);
    // Any of its names counts.
    expect((await shelf.page({ q: 'yuragi-sou no yuuna-san', ...EVERY }, 0)).items.map(titleOf)).toEqual(['Yuuna and the Haunted Hot Springs']);
    const after = await shelf.page({ q: 'Yona of the Dawn', ...EVERY }, 1);
    expect(after.exact).toBe(false);
  });

  it('keeps 18+ out unless it’s asked for', async () => {
    const shelf = await stocked();
    const safe = await shelf.page({ q: 'yuuna night', ...EVERY }, 0);
    expect(safe.items.map(titleOf)).not.toContain('Yuuna Night');
    const adult = await shelf.page({ q: 'yuuna night', ...EVERY, adult: true }, 0);
    expect(adult.items.map(titleOf)).toEqual(['Yuuna Night']);
  });

  it('gives the names closest to what’s typed, once each', async () => {
    const shelf = await stocked();
    await shelf.add({ al: ani(7, 'Yuuna and the Haunted Hot Springs') });
    const names = await shelf.names({ q: 'yuuna', ...EVERY });
    expect(names.map((n) => n.title)).toEqual(['Yuuna and the Haunted Hot Springs', 'Yuuna of the Mountain', 'Yuuki Yuuna wa Yuusha-bu Shozoku', 'Yuuki Yuuna wa Yuusha de Aru Punitto!']);
    expect(names[0].id).toBe('al:1');
    expect(await shelf.names({ q: '', ...EVERY })).toEqual([]);
  });

  it('reads back what it saved, once each, past a half-written line', async () => {
    const shelf = await stocked();
    await shelf.add({ al: ani(1, 'Yuuna and the Haunted Hot Springs') });
    expect(await shelf.size()).toBe(6);
    await appendFile(file, '{"al":{"id":9,"tit');
    const again = makeShelf(file);
    expect(await again.size()).toBe(6);
    expect((await again.page({ q: 'yona', ...EVERY }, 0)).items.map(titleOf)[0]).toBe('Yona of the Dawn');
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
    expect(lines).toHaveLength(7);
  });

  it('forgets a series read only on a source taken away, and that copy of one read elsewhere', async () => {
    const gone = (n: number) => `sw:${GONE_SOURCES[0].id}:${n}`;
    const shelf = makeShelf(file);
    await shelf.add({ found: [site(gone(1), 'Berserk')] });
    await shelf.add({ found: [site(gone(2), 'Vinland Saga'), site('sw:b:2', 'Vinland Saga')] });
    await shelf.add({ al: ani(7, 'Slime') });
    const again = makeShelf(file);
    expect(await again.size()).toBe(2);
    const vinland = (await again.page({ q: 'vinland saga', ...EVERY }, 0)).items[0];
    expect(vinland.found?.map((f) => f.card.id)).toEqual(['sw:b:2']);
    expect((await again.page({ q: 'slime', ...EVERY }, 0)).items.map(titleOf)).toEqual(['Slime']);
  });

  it('shows a series saved from AniList and from a site once, as AniList’s', async () => {
    const shelf = await stocked();
    await shelf.add({ found: [site('sw:b:2', 'Yuuki Yuuna wa Yuusha-bu Shozoku')] });
    await shelf.add({ found: [site('md:3', 'Yuragi-sou no Yuuna-san')] });
    await shelf.add({ found: [site('sw:c:4', 'Yuuna of the Mountain')] });
    const all = [...(await shelf.page({ q: 'yuuna', ...EVERY }, 0)).items, ...(await shelf.page({ q: 'yuuna', ...EVERY }, 3)).items];
    expect(all.map(titleOf)).toEqual(['Yuuna and the Haunted Hot Springs', 'Yuuna of the Mountain', 'Yuuki Yuuna wa Yuusha-bu Shozoku', 'Yuuki Yuuna wa Yuusha de Aru Punitto!', 'Yona of the Dawn']);
    expect(all.filter((s) => s.found).map((s) => s.found![0].card.id)).toEqual(['sw:a:1']);
    expect((await shelf.names({ q: 'yuuna', ...EVERY })).map((n) => n.id)).toEqual(['al:1', 'sw:a:1', 'al:2', 'al:3']);
  });

  it('leaves a site’s series out for a reader of another language, as the walk reads in English', async () => {
    const shelf = await stocked();
    const titles = async (lang?: string) => (await shelf.page({ q: 'yunna', ...EVERY }, 0, lang)).items.map(titleOf);
    expect(await titles()).toContain('Yuuna of the Mountain');
    expect(await titles('en')).toContain('Yuuna of the Mountain');
    // AniList's series stay: the app looks up their copies in the reader's language.
    expect(await titles('fr')).toEqual(['Yuuna and the Haunted Hot Springs', 'Yuuki Yuuna wa Yuusha-bu Shozoku', 'Yuuki Yuuna wa Yuusha de Aru Punitto!']);
    // English among several: its site series are readable.
    expect(await titles('fr,en')).toContain('Yuuna of the Mountain');
    expect(await titles('fr,ko')).not.toContain('Yuuna of the Mountain');
    const names = await shelf.names({ q: 'yuuna', ...EVERY }, 'fr');
    expect(names.map((n) => n.id)).toEqual(['al:1', 'al:2', 'al:3']);
  });

  it('finds a series only once it’s on disk, and saves it when it’s saved again', async () => {
    const shelf = makeShelf(file);
    expect(await shelf.size()).toBe(0);
    // A file where its folder should be: the folder can't be made.
    await writeFile(join(dir, 'walk'), 'not a folder');
    await expect(shelf.add({ al: ani(1, 'Yona of the Dawn') })).rejects.toThrow();
    expect((await shelf.page({ q: 'yona', ...EVERY }, 0)).items).toEqual([]);
    await rm(join(dir, 'walk'));
    await shelf.add({ al: ani(1, 'Yona of the Dawn') });
    expect((await shelf.page({ q: 'yona', ...EVERY }, 0)).items.map(titleOf)).toEqual(['Yona of the Dawn']);
    expect((await readFile(file, 'utf8')).split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('says it can’t read a shelf, and reads it at the next look', async () => {
    // A folder where the file should be: it can't be read.
    await mkdir(file, { recursive: true });
    const shelf = makeShelf(file);
    await expect(shelf.page({ q: 'yona', ...EVERY }, 0)).rejects.toThrow();
    await rm(file, { recursive: true });
    await writeFile(file, `${JSON.stringify({ al: ani(1, 'Yona of the Dawn') })}\n`);
    expect((await shelf.page({ q: 'yona', ...EVERY }, 0)).items.map(titleOf)).toEqual(['Yona of the Dawn']);
  });

  it('writes a series added twice at once only once', async () => {
    const shelf = makeShelf(file);
    await Promise.all([shelf.add({ al: ani(1, 'Yona of the Dawn') }), shelf.add({ al: ani(1, 'Yona of the Dawn') })]);
    expect((await readFile(file, 'utf8')).split('\n').filter(Boolean)).toHaveLength(1);
    expect(await shelf.size()).toBe(1);
  });

  it('finds nothing on a shelf not made yet', async () => {
    const shelf = makeShelf(file);
    expect(await shelf.page({ q: 'yuuna', ...EVERY }, 0)).toEqual({ items: [], exact: false, more: false });
  });

  it('puts the walk’s earlier AniList series on it when a site has them', async () => {
    const shelf = makeShelf(file);
    await shelf.add({ al: ani(1, 'Kept Already') });
    const asked: string[] = [];
    const kept: Kept = {
      card: async (id) => {
        if (id === 4) return undefined;
        return ani(id, `Series ${id}`, { adult: id === 3 });
      },
      found: async (ids, adult) => {
        asked.push(`${adult ? '18+' : 'all'} ${ids.join(',')}`);
        const out: Record<string, MangaFound[]> = {};
        for (const id of ids) {
          // 2 is read safe, 3 only with 18+, 4 has no card kept, 5 isn't read anywhere.
          if (id === 2 && !adult) out[id] = [site('sw:2', 'Two')];
          if (id === 3 && adult) out[id] = [site('sw:3', 'Three', true)];
          if (id === 4) out[id] = [site('sw:4', 'Four')];
          if (id === 5) out[id] = [];
        }
        return out;
      },
    };
    const added = await shelf.fill(['al:1', 'al:2', 'sw:2', 'al:3', 'al:4', 'al:5', 'al:x'], kept);
    expect(added).toBe(2);
    expect(asked).toEqual(['all 2,3,4,5', '18+ 3,5']);
    expect(await shelf.size()).toBe(3);
    expect((await shelf.page({ q: 'series', ...EVERY, adult: true }, 0)).items.map(titleOf)).toEqual(['Series 2', 'Series 3']);
  });
});

describe('doujinshi on the shelf', () => {
  const doujin = (id: string, title: string): MangaFound => {
    const f = site(id, title);
    return { ...f, card: { ...f.card, side: true } } as MangaFound;
  };

  async function withDoujinshi() {
    const shelf = await stocked();
    await shelf.add({ found: [doujin('sw:d:1', 'Yuuna and the Haunted Hot Springs Anthology')] });
    await shelf.add({ found: [doujin('sw:d:2', 'Yuuna Fan Book')] });
    await shelf.add({ found: [doujin('sw:d:6', 'Yuuna - Spa Day (Doujinshi)')] });
    return shelf;
  }

  it('finds one by its name without "dj", however it’s written', async () => {
    const shelf = await withDoujinshi();
    await shelf.add({ found: [doujin('sw:d:7', 'Yona DJ - Gift')] });
    await shelf.add({ found: [doujin('sw:d:8', 'Yona dj - Letter')] });
    expect((await shelf.page({ q: 'yona - gift', ...EVERY }, 0)).items.map(titleOf)).toContain('Yona DJ - Gift');
    expect((await shelf.page({ q: 'yona letter', ...EVERY }, 0)).items.map(titleOf)).toContain('Yona dj - Letter');
  });

  it('leaves them out of a loose search and its names', async () => {
    const shelf = await withDoujinshi();
    for (const q of ['yunna', 'yuuna', 'yuuna and the haunted hot springs', 'yuuna fan']) {
      const all = [];
      for (let skip = 0; ; skip += 3) {
        const page = await shelf.page({ q, ...EVERY }, skip);
        all.push(...page.items.map(titleOf));
        if (!page.more) break;
      }
      expect(all).not.toContain('Yuuna Fan Book');
      expect(all).not.toContain('Yuuna and the Haunted Hot Springs Anthology');
      const names = (await shelf.names({ q, ...EVERY })).map((n) => n.title);
      expect(names).not.toContain('Yuuna Fan Book');
    }
  });

  it('finds one by its whole name over 90% right', async () => {
    const shelf = await withDoujinshi();
    // Its whole name: it alone at first.
    const whole = await shelf.page({ q: 'yuuna fan book', ...EVERY }, 0);
    expect(whole.items.map(titleOf)).toEqual(['Yuuna Fan Book']);
    // A letter off in 36: over 90% right.
    const slip = await shelf.page({ q: 'yuuna and the haunted hot springs anthologi', ...EVERY }, 0);
    expect(slip.items.map(titleOf)).toEqual(['Yuuna and the Haunted Hot Springs Anthology']);
    expect((await shelf.names({ q: 'yuuna fan book', ...EVERY })).map((n) => n.title)).toEqual(['Yuuna Fan Book']);
    // Without what says it's a doujinshi, as readers type it.
    expect((await shelf.page({ q: 'yuuna spa day', ...EVERY }, 0)).items.map(titleOf)).toEqual(['Yuuna - Spa Day (Doujinshi)']);
    expect((await shelf.page({ q: 'yuuna spa', ...EVERY }, 0)).items.map(titleOf)).not.toContain('Yuuna - Spa Day (Doujinshi)');
    // A letter off in 10 is just 90%: not over it.
    expect((await shelf.page({ q: 'yuuna fan boom', ...EVERY }, 0)).items.map(titleOf)).toEqual([]);
    expect((await shelf.page({ q: 'yuuna fan bo', ...EVERY }, 0)).items.map(titleOf)).toEqual([]);
  });

  it('puts the original first when both go by the name', async () => {
    const shelf = makeShelf(file);
    await shelf.add({ found: [doujin('sw:d:3', 'Bleach')] });
    await shelf.add({ al: ani(9, 'Bleach') });
    const first = await shelf.page({ q: 'bleach', ...EVERY }, 0);
    expect(first.items.map((s) => (s.al ? 'original' : 'doujin'))).toEqual(['original']);
    const next = await shelf.page({ q: 'bleach', ...EVERY }, 1);
    expect(next.items.map((s) => (s.al ? 'original' : 'doujin'))).toEqual(['doujin']);
  });

  it('puts looser originals before a doujinshi named whole, unless no original is', async () => {
    const shelf = makeShelf(file);
    await shelf.add({ found: [doujin('sw:d:4', 'Naruto')] });
    await shelf.add({ al: ani(10, 'Naruto Pilot', { names: ['Naruto Pilot', 'NARUTO'] }) });
    await shelf.add({ al: ani(11, 'Naruto: Road to Ninja') });
    const first = await shelf.page({ q: 'naruto', ...EVERY }, 0);
    expect(first.items.map(titleOf)).toEqual(['Naruto Pilot']);
    const next = await shelf.page({ q: 'naruto', ...EVERY }, 1);
    expect(next.items.map((s) => `${titleOf(s)} ${s.al ? 'original' : 'doujin'}`)).toEqual(['Naruto: Road to Ninja original', 'Naruto doujin']);
    // No original goes by it whole: the doujinshi named whole leads, alone.
    const alone = makeShelf(join(dir, 'other.jsonl'));
    await alone.add({ found: [doujin('sw:d:5', 'Naruto')] });
    await alone.add({ al: ani(11, 'Naruto: Road to Ninja') });
    const page = await alone.page({ q: 'naruto', ...EVERY }, 0);
    expect(page.items.map((s) => (s.al ? 'original' : 'doujin'))).toEqual(['doujin']);
    expect(page.exact).toBe(true);
  });
});

describe('the shelf through the API', () => {
  // The routes only need manga to be on; what they give comes from the shelf.
  const on = {} as Manga;

  it('pages through the closest, a whole name alone, and the names for the list', async () => {
    const shelf = await stocked();
    const b = browser(undefined, makeApp({ ...deps, manga: on, shelf }));
    const first = await b.get('/v1/manga/saved?q=yunna');
    expect(first.status).toBe(200);
    expect(first.body.items.map(titleOf)).toHaveLength(3);
    expect(first.body).toMatchObject({ exact: false, more: true });
    const next = await b.get('/v1/manga/saved?q=yunna&skip=3');
    expect(next.body.items.map(titleOf)).toEqual(['Yuuki Yuuna wa Yuusha de Aru Punitto!', 'Yona of the Dawn']);
    expect((await b.get('/v1/manga/saved?q=yona%20of%20the%20dawn')).body).toMatchObject({ exact: true, more: false });
    expect((await b.get('/v1/manga/saved?q=yuuna%20night&adult=1')).body.items.map(titleOf)).toEqual(['Yuuna Night']);
    expect((await b.get('/v1/manga/saved?q=yunna&lang=fr')).body.items.map(titleOf)).not.toContain('Yuuna of the Mountain');
    expect((await b.get('/v1/manga/saved/names?q=yuuna&lang=fr')).body.items.map((n: { id: string }) => n.id)).not.toContain('sw:a:1');
    const names = await b.get('/v1/manga/saved/names?q=yuuna');
    expect(names.body.items[0]).toEqual({ id: 'al:1', title: 'Yuuna and the Haunted Hot Springs' });
    expect(names.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('turns away a bad skip and gives nothing where there’s no walk', async () => {
    const b = browser(undefined, makeApp({ ...deps, manga: on, shelf: await stocked() }));
    expect((await b.get('/v1/manga/saved?q=yuuna&skip=-1')).status).toBe(400);
    expect((await b.get('/v1/manga/saved?q=yuuna&skip=x')).status).toBe(400);
    expect((await b.get('/v1/manga/saved?q=yuuna&lang=French')).status).toBe(400);
    expect((await b.get('/v1/manga/saved/names?q=yuuna&lang=French')).status).toBe(400);
    const none = browser(undefined, makeApp({ ...deps, manga: on }));
    expect((await none.get('/v1/manga/saved?q=yuuna')).body).toEqual({ items: [], exact: false, more: false });
    expect((await none.get('/v1/manga/saved/names?q=yuuna')).body).toEqual({ items: [] });
  });
});

describe('a name saved with a site’s HTML codes', () => {
  it('is read as its letters, after a restart too', async () => {
    await mkdir(join(dir, 'walk'), { recursive: true });
    await writeFile(file, `${JSON.stringify({ found: [site('sw:a:1', 'Boner&#8217;s Ark')] })}\n`);
    const shelf = makeShelf(file);
    const names = await shelf.names({ q: 'boners ark', ...EVERY });
    expect(names.map((n) => n.title)).toEqual(['Boner’s Ark']);
  });
});
