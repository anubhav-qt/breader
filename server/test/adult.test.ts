import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MangaSeries, SourceSeries } from '@breader/shared';
import { adultOf, markAdult } from '../src/jobs/adult.ts';
import { book, browser, primary, push, registered } from './helpers.ts';

type Reader = Awaited<ReturnType<typeof registered>>['b'];
const pulled = async (b: Reader, id: string) => (await b.get('/v1/sync/pull?since=0')).body.books.find((x: { id: string }) => x.id === id);
const series = (url: string, over = {}) => book({ source: 'remote', format: 'CBZ', url, words: 0, line: '', ...over });

/** MangaDex and the sources as the job asks them: these series are 18+, these fail, the rest aren't. */
function fakeManga(adult: Set<string>, failing = new Set<string>()) {
  const asked: string[] = [];
  return {
    asked,
    async series(id: string, allowed: boolean) {
      asked.push(id);
      expect(allowed).toBe(true);
      if (failing.has(id)) throw new Error('gone');
      let rating = 'safe';
      if (adult.has(id)) rating = 'erotica';
      return { rating } as MangaSeries;
    },
    async sourceSeries(id: string, allowed: boolean) {
      asked.push(id);
      expect(allowed).toBe(true);
      if (failing.has(id)) throw new Error('gone');
      return { adult: adult.has(id) } as SourceSeries;
    },
  };
}

/** Runs until nothing in the test database is left to ask about: other tests' series are there too. */
async function markAll(manga: ReturnType<typeof fakeManga>) {
  for (let i = 0; i < 50; i++) {
    const r = await markAdult(primary.pool, manga);
    if (!r.more) return;
  }
}

describe('18+ manga', () => {
  it('keeps the 18+ mark the app gives, whatever a later put says', async () => {
    const { b } = await registered();
    const s = series(`mangadex:${randomUUID()}:en`, { adult: true });
    expect((await b.post('/v1/sync/push', push('a', { type: 'book.put', book: s }))).body.rejected).toEqual([]);
    expect((await pulled(b, s.id)).adult).toBe(true);
    const { adult: _, ...older } = s;
    await b.post('/v1/sync/push', push('b', { type: 'book.put', book: { ...older, progress: 0.5 } }));
    expect((await pulled(b, s.id)).adult).toBe(true);
    // An app still holding an old answer doesn't undo the one it was given.
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: { ...s, adult: false, progress: 0.6 } }));
    expect((await pulled(b, s.id)).adult).toBe(true);
  });

  it('leaves the mark out while it isn’t known', async () => {
    const { b } = await registered();
    const s = series(`mangadex:${randomUUID()}:en`);
    await b.post('/v1/sync/push', push('a', { type: 'book.put', book: s }));
    expect('adult' in (await pulled(b, s.id))).toBe(false);
  });

  it('marks the series the app didn’t, in every library, each in a new revision', async () => {
    const md = randomUUID();
    const sw = `sw:${Date.now()}:adult-${Math.random().toString(36).slice(2)}`;
    const safe = randomUUID();
    const url = `mangadex:${md}:en`;
    const { b: one } = await registered();
    const { b: two } = await registered();
    const inOne = [series(url), series(sw), series(`mangadex:${safe}:en|${sw}`)];
    const inTwo = series(url);
    await one.post('/v1/sync/push', push('a', ...inOne.map((s) => ({ type: 'book.put', book: s }))));
    await two.post('/v1/sync/push', push('a', { type: 'book.put', book: inTwo }));
    const before = (await two.get('/v1/sync/pull?since=0')).body.rev;

    const manga = fakeManga(new Set([md, sw]));
    await markAll(manga);
    expect((await pulled(one, inOne[0].id)).adult).toBe(true);
    expect((await pulled(one, inOne[1].id)).adult).toBe(true);
    // A series read with other copies filling in is the first copy's.
    expect((await pulled(one, inOne[2].id)).adult).toBe(false);
    const after = await two.get(`/v1/sync/pull?since=${before}`);
    expect(after.body.books.map((x: { id: string; adult: boolean }) => [x.id, x.adult])).toEqual([[inTwo.id, true]]);

    // Asked once each, and not again within the month.
    expect(manga.asked.filter((id) => id === md)).toHaveLength(1);
    const again = fakeManga(new Set());
    await markAll(again);
    expect(again.asked).not.toContain(md);
    expect((await pulled(one, inOne[0].id)).adult).toBe(true);
  });

  it('puts right what the app said when the site says otherwise, and leaves a right one be', async () => {
    const md = randomUUID();
    const same = randomUUID();
    const { b } = await registered();
    const wrong = series(`mangadex:${md}:en`, { adult: false });
    const right = series(`mangadex:${same}:en`, { adult: false });
    await b.post('/v1/sync/push', push('a', ...[wrong, right].map((s) => ({ type: 'book.put', book: s }))));
    const before = (await b.get('/v1/sync/pull?since=0')).body.rev;
    const manga = fakeManga(new Set([md]));
    await markAll(manga);
    expect(manga.asked).toEqual(expect.arrayContaining([md, same]));
    const after = await b.get(`/v1/sync/pull?since=${before}`);
    expect(after.body.books.map((x: { id: string; adult: boolean }) => [x.id, x.adult])).toEqual([[wrong.id, true]]);
  });

  it('asks again at once for a library it couldn’t mark, and only that one', async () => {
    const md = randomUUID();
    const [{ b: one, libraryId }, { b: two }] = [await registered(), await registered()];
    const [inOne, inTwo] = [series(`mangadex:${md}:en`), series(`mangadex:${md}:en`)];
    await one.post('/v1/sync/push', push('a', { type: 'book.put', book: inOne }));
    await two.post('/v1/sync/push', push('a', { type: 'book.put', book: inTwo }));
    // The database lets go while that one library is marked.
    const pool = new Proxy(primary.pool, {
      get(target, name) {
        if (name !== 'connect') return Reflect.get(target, name).bind(target);
        return async () => {
          const c = await target.connect();
          const query = (text: string, values?: unknown[]) => {
            if (text.includes('SET adult') && values?.[0] === libraryId) throw new Error('lost');
            return c.query(text, values as never);
          };
          return { query, release: () => c.release() };
        };
      },
    });
    for (let i = 0; i < 50 && (await markAdult(pool as never, fakeManga(new Set([md])))).more; i++);
    expect('adult' in (await pulled(one, inOne.id))).toBe(false);
    expect((await pulled(two, inTwo.id)).adult).toBe(true);
    const next = fakeManga(new Set([md]));
    await markAll(next);
    expect(next.asked).toContain(md);
    expect((await pulled(one, inOne.id)).adult).toBe(true);
  });

  it('asks again a month on, and marks what a site rated anew', async () => {
    const md = randomUUID();
    const { b } = await registered();
    const s = series(`mangadex:${md}:en`);
    await b.post('/v1/sync/push', push('a', { type: 'book.put', book: s }));
    await markAll(fakeManga(new Set()));
    expect((await pulled(b, s.id)).adult).toBe(false);
    const url = `mangadex:${md}:en`;
    await primary.pool.query(`UPDATE library_items SET adult_at = now() - interval '29 days' WHERE url = $1`, [url]);
    const early = fakeManga(new Set([md]));
    await markAll(early);
    expect(early.asked).not.toContain(md);
    await primary.pool.query(`UPDATE library_items SET adult_at = now() - interval '31 days' WHERE url = $1`, [url]);
    const later = fakeManga(new Set([md]));
    await markAll(later);
    expect(later.asked).toContain(md);
    expect((await pulled(b, s.id)).adult).toBe(true);
  });

  it('asks nothing about books, even one read from a url like a series', async () => {
    const md = randomUUID();
    const { b } = await registered();
    const url = `mangadex:${md}:en`;
    const s = book({ source: 'remote', format: 'EPUB', url });
    await b.post('/v1/sync/push', push('a', { type: 'book.put', book: s }));
    const manga = fakeManga(new Set([md]));
    await markAll(manga);
    expect(manga.asked).not.toContain(md);
    const { rows } = await primary.pool.query(`SELECT adult, adult_at FROM library_items WHERE url = $1`, [url]);
    expect(rows).toEqual([{ adult: null, adult_at: null }]);
  });

  it('leaves a series it couldn’t ask about unmarked, and waits before asking again', async () => {
    const md = randomUUID();
    const { b } = await registered();
    const s = series(`mangadex:${md}:en`);
    await b.post('/v1/sync/push', push('a', { type: 'book.put', book: s }));
    const failing = fakeManga(new Set([md]), new Set([md]));
    await markAll(failing);
    expect(failing.asked).toContain(md);
    expect('adult' in (await pulled(b, s.id))).toBe(false);
    const soon = fakeManga(new Set([md]));
    await markAll(soon);
    expect(soon.asked).not.toContain(md);
  });

  it('tells nothing of a url that isn’t a series', async () => {
    const manga = fakeManga(new Set());
    expect(await adultOf(manga, '/samples/alice.epub')).toBeNull();
    expect(manga.asked).toEqual([]);
  });

  it('sends the mark with a shared library’s books, and counts 18+ manga in the feed', async () => {
    const { b, key } = await registered();
    const adult = series(`mangadex:${randomUUID()}:en`, { shared: true, adult: true });
    const safe = series(`mangadex:${randomUUID()}:en`, { shared: true, adult: false });
    const unknown = series(`mangadex:${randomUUID()}:en`, { shared: true });
    await b.post('/v1/sync/push', push('a', ...[adult, safe, unknown].map((s) => ({ type: 'book.put', book: s }))));
    const token = (await browser().post('/v1/shared/open', { key })).body.token as string;
    const books = (await browser().post('/v1/shared/books', { token })).body.books as Array<{ id: string; adult?: boolean }>;
    const byId = new Map(books.map((x) => [x.id, x]));
    expect(byId.get(adult.id)!.adult).toBe(true);
    expect(byId.get(safe.id)!.adult).toBe(false);
    expect('adult' in byId.get(unknown.id)!).toBe(false);

    await b.post('/v1/shared/public', { on: true });
    const id = token.slice(0, token.lastIndexOf('.'));
    const feed = (await browser().get('/v1/shared/feed')).body.libraries as Array<{ token: string; manga: number; adult: number }>;
    const listed = feed.find((l) => l.token.slice(0, l.token.lastIndexOf('.')) === id);
    expect(listed).toMatchObject({ manga: 3, adult: 1 });
  });

  it('keeps the mark in a copy saved from Public', async () => {
    const { b } = await registered();
    const adult = series(`mangadex:${randomUUID()}:en`, { shared: true, adult: true });
    await b.post('/v1/sync/push', push('a', { type: 'book.put', book: adult }));
    await b.post('/v1/shared/public', { on: true });
    const feedToken = (await b.get('/v1/shared/feed')).body.libraries.find((l: { own: boolean }) => l.own).token as string;
    const { b: saver } = await registered();
    const copy = await saver.post('/v1/shared/copy', { token: feedToken });
    expect(copy.status, JSON.stringify(copy.body)).toBe(200);
    const books = (await browser().post('/v1/shared/books', { token: copy.body.token })).body.books as Array<{ title: string; adult?: boolean }>;
    expect(books.find((x) => x.title === adult.title)!.adult).toBe(true);
  });
});
