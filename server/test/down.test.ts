import { describe, expect, it } from 'vitest';
import { EngineAway, makeDown, placeOf, RETRY_MS } from '../src/manga/down.ts';
import { MemoryStore } from '../src/lib/cache.ts';
import { ApiError } from '../src/lib/errors.ts';

/*
 * Copies whose pages stopped coming (manga/down.ts): one picture the site didn't send puts a series'
 * copy down for every API copy sharing the store; its pages then fail at once, and the leader's check
 * tries one an hour later, clearing it when it comes.
 */

const CHAPTER = 'sw:111:c2VyaWVz:Y2hhcHRlcg';
const PLACE = 'sw:111:c2VyaWVz';
const unreachable = () => new ApiError(503, 'manga_unreachable', 'no');

function clock() {
  let t = 1_000_000;
  return { now: () => t, pass: (ms: number) => { t += ms; } };
}

async function failOnce(down: ReturnType<typeof makeDown>, error: unknown = unreachable(), chapter = CHAPTER) {
  await expect(down.fetching(chapter, 0, async () => { throw error; })).rejects.toBe(error);
}

describe('a copy going down', () => {
  it('names the copy of a source chapter, and none for MangaDex', () => {
    expect(placeOf(CHAPTER)).toBe(PLACE);
    expect(placeOf('sw:111:c2VyaWVz')).toBeNull();
    expect(placeOf('0b1a2c3d-uuid')).toBeNull();
  });

  it('goes down at its first picture the site did not send, and its pages then fail at once', async () => {
    const c = clock();
    const down = makeDown(new MemoryStore(Infinity), c.now);
    await down.fetching(CHAPTER, 0, async () => 'page');
    expect(await down.places()).toEqual([]);
    await failOnce(down);
    expect(await down.places()).toEqual([PLACE]);
    let asked = false;
    const fetch = async () => { asked = true; return 'page'; };
    await expect(down.fetching(CHAPTER, 1, fetch)).rejects.toMatchObject({ status: 503, code: 'manga_down' });
    expect(asked).toBe(false);
  });

  it('marks it once however many pages fail together', async () => {
    const down = makeDown(new MemoryStore(Infinity), clock().now);
    await Promise.all([failOnce(down), failOnce(down), failOnce(down)]);
    expect(await down.places()).toEqual([PLACE]);
  });

  it('never counts our own pacing or a page that is not there', async () => {
    const down = makeDown(new MemoryStore(Infinity), clock().now);
    for (let i = 0; i < 3; i++) await failOnce(down, new ApiError(503, 'manga_busy', 'busy'));
    for (let i = 0; i < 3; i++) await failOnce(down, new ApiError(404, 'manga_no_page', 'gone'));
    expect(await down.places()).toEqual([]);
  });

  it('counts the source refusing too', async () => {
    const down = makeDown(new MemoryStore(Infinity), clock().now);
    await failOnce(down, new ApiError(503, 'manga_source_down', 'down'));
    expect(await down.places()).toEqual([PLACE]);
  });

  it('never counts Breader’s own Suwayomi being away', async () => {
    const down = makeDown(new MemoryStore(Infinity), clock().now);
    await failOnce(down, new EngineAway(503, 'manga_engine_away', 'away'));
    await failOnce(down, new EngineAway(503, 'manga_unreachable', 'away for long'));
    expect(await down.places()).toEqual([]);
  });

  it('forgives the copies marked as Suwayomi was going away, and keeps those down from before', async () => {
    const c = clock();
    const store = new MemoryStore(Infinity);
    const down = makeDown(store, c.now);
    await failOnce(down);
    c.pass(60_000);
    const since = c.now();
    await failOnce(down, unreachable(), 'sw:111:b3RoZXI:Y2g');
    expect(await down.places()).toEqual([PLACE, 'sw:111:b3RoZXI']);
    await down.forgive(since);
    expect(await down.places()).toEqual([PLACE]);
    // For every API copy sharing the store.
    expect(await makeDown(store, c.now).places()).toEqual([PLACE]);
  });

  it('keeps other copies of the same source reading', async () => {
    const down = makeDown(new MemoryStore(Infinity), clock().now);
    await failOnce(down);
    await expect(down.fetching('sw:111:b3RoZXI:Y2g', 0, async () => 'page')).resolves.toBe('page');
  });

  it('is known by every API copy sharing the store', async () => {
    const c = clock();
    const store = new MemoryStore(Infinity);
    const one = makeDown(store, c.now);
    const two = makeDown(store, c.now);
    expect(await two.places()).toEqual([]);
    await failOnce(one);
    c.pass(20_000);
    expect(await two.places()).toEqual([PLACE]);
    await expect(two.fetching(CHAPTER, 0, async () => 'page')).rejects.toMatchObject({ code: 'manga_down' });
  });

  it('works with no store, in this process alone', async () => {
    const down = makeDown(null, clock().now);
    await failOnce(down);
    expect(await down.places()).toEqual([PLACE]);
  });
});

describe('trying a copy down again', () => {
  async function wentDown() {
    const c = clock();
    const store = new MemoryStore(Infinity);
    const down = makeDown(store, c.now);
    await failOnce(down);
    return { c, down, store };
  }

  it('waits an hour before trying', async () => {
    const { c, down } = await wentDown();
    let tries = 0;
    const attempt = async () => { tries += 1; };
    c.pass(RETRY_MS - 1);
    await down.check(attempt);
    expect(tries).toBe(0);
    expect(await down.places()).toEqual([PLACE]);
  });

  it('clears a copy whose page comes, asking the page that failed through the gate', async () => {
    const { c, down } = await wentDown();
    c.pass(RETRY_MS);
    const asked: Array<[string, number]> = [];
    await down.check((chapter, n) => {
      asked.push([chapter, n]);
      return down.fetching(chapter, n, async () => 'page');
    });
    expect(asked).toEqual([[CHAPTER, 0]]);
    expect(await down.places()).toEqual([]);
    await expect(down.fetching(CHAPTER, 3, async () => 'page')).resolves.toBe('page');
  });

  it('says nothing of a copy tried while Suwayomi is away: it’s tried at the next check, not an hour on', async () => {
    const { c, down } = await wentDown();
    c.pass(RETRY_MS);
    await down.check(async () => { throw new EngineAway(503, 'manga_engine_away', 'away'); });
    expect(await down.places()).toEqual([PLACE]);
    await down.check((chapter, n) => down.fetching(chapter, n, async () => 'page'));
    expect(await down.places()).toEqual([]);
  });

  it('keeps a copy still failing, and tries it again only an hour later', async () => {
    const { c, down, store } = await wentDown();
    const wentAt = c.now();
    c.pass(RETRY_MS);
    let tries = 0;
    const attempt = (chapter: string, n: number) => {
      tries += 1;
      return down.fetching(chapter, n, async () => { throw unreachable(); });
    };
    await down.check(attempt);
    expect(tries).toBe(1);
    expect(await down.places()).toEqual([PLACE]);
    c.pass(RETRY_MS - 1);
    await down.check(attempt);
    expect(tries).toBe(1);
    c.pass(1);
    await down.check(attempt);
    expect(tries).toBe(2);
    expect(await down.places()).toEqual([PLACE]);
    // Still down since it first went, and tried last just now.
    const kept = (await store.get('manga:v1:down')) as Record<string, { since: number; tried: number }>;
    expect(kept[PLACE].since).toBe(wentAt);
    expect(kept[PLACE].tried).toBe(c.now());
  });
});
