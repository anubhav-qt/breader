import { describe, expect, it } from 'vitest';
import { isCookieFreePath, isPublicPath, PUBLIC_CATALOG_OPEN } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { changeAdminState, readAdminState, watchCatalogCache } from '../src/lib/admin.ts';
import { Memo, MemoryStore } from '../src/lib/cache.ts';
import { ApiError } from '../src/lib/errors.ts';
import { modelMissed, withoutModels } from '../src/lib/unasked.ts';
import { deps, ORIGIN, primary } from './helpers.ts';

describe('which answers are the same for everyone', () => {
  const mediaPaths = [
    '/v1/manga/chapter/a1c7c817-4e59-43b7-9365-09675a149a6f/0',
    '/v1/manga/source/chapter/sw:7:abc-1/12',
    '/v1/manga/source/chapter/sw:7:abc-1',
    '/v1/manga/cover/a1c7c817-4e59-43b7-9365-09675a149a6f/cover-1.jpg',
    '/v1/manga/anilist/cover/30025',
    '/v1/manga/source/sw:7:abc-1/cover',
    '/v1/shared/cover/abc123.webp',
  ];
  const catalogPaths = [
    '/v1/manga/anilist',
    '/v1/manga/anilist/find',
    '/v1/manga/anilist/search',
    '/v1/manga/anilist/names',
    '/v1/manga/anilist/found',
    '/v1/manga/anilist/mal',
    '/v1/manga/anilist/30025',
    '/v1/manga/anilist/30025/found',
    '/v1/manga/saved',
    '/v1/manga/saved/names',
    '/v1/manga/series/a1c7c817-4e59-43b7-9365-09675a149a6f',
    '/v1/manga/series/a1c7c817-4e59-43b7-9365-09675a149a6f/chapters',
    '/v1/manga/series/a1c7c817-4e59-43b7-9365-09675a149a6f/copies',
    '/v1/manga/source/sw:7:abc-1',
    '/v1/manga/source/sw:7:abc-1/chapters',
    '/v1/manga/source/sw:7:abc-1/copies',
  ];

  it('omits cookies for media and shared catalog JSON, and gates server wildcard on PUBLIC_CATALOG_OPEN', () => {
    for (const path of mediaPaths) {
      expect(isCookieFreePath(path), path).toBe(true);
      expect(isPublicPath(path, false), path).toBe(true);
      expect(isPublicPath(path, true), path).toBe(true);
    }
    for (const path of catalogPaths) {
      expect(isCookieFreePath(path), path).toBe(true);
      expect(isPublicPath(path, false), path).toBe(false);
      expect(isPublicPath(path, true), path).toBe(true);
      expect(isPublicPath(path), path).toBe(PUBLIC_CATALOG_OPEN);
    }
  });

  it('leaves out everything a reader’s own, uncacheable search, tracker lists, and lookalikes', () => {
    const no = [
      '',
      '/',
      '/v1/manga',
      '/v1/manga/search',
      '/v1/manga/lists/anilist/alice',
      '/v1/manga/lists/mal/bob',
      '/v1/manga/source/sw:7:abc-1/cover/more',
      '/v1/manga/source/a/b/cover',
      '/v1/manga/source/sw:7:abc-1/other',
      '/v1/manga/series/a1c7c817-4e59-43b7-9365-09675a149a6f/other',
      '/v1/manga/anilist/30025/other',
      '/v1/manga/saved/other',
      '/v1/me',
      '/v1/sync/push',
      '/manga/chapter/x/0',
      '/v2/manga/chapter/x/0',
      '/V1/MANGA/CHAPTER/x/0',
      'https://api.breader.site/v1/manga/chapter/x/0',
      '/v1/manga/chapterx/0',
    ];
    for (const path of no) {
      expect(isCookieFreePath(path), path).toBe(false);
      expect(isPublicPath(path, true), path).toBe(false);
    }
  });

  it('keeps exact-origin CORS on catalog JSON while PUBLIC_CATALOG_OPEN is false, and keeps 15s rough TTL', async () => {
    const store = new MemoryStore(50);
    const memo = new Memo<{ items: string[]; next: null }>(store, 'al-list', 60_000, 600_000, false);
    let calls = 0;
    const loadList = () =>
      memo.get('popular', async () => {
        calls++;
        if (calls === 1) modelMissed();
        return { items: [`round-${calls}`], next: null };
      });
    // Seed an unasked answer, as the walk or prefetch would.
    await withoutModels(loadList);

    const pageMemo = new Memo<number>(store, 'src-pages', 60_000, 600_000, false);
    let pageCalls = 0;
    const loadPages = () =>
      pageMemo.get('ch1', async () => {
        pageCalls++;
        if (pageCalls === 1) modelMissed();
        return 12;
      });
    await withoutModels(loadPages);

    const fakeManga = {
      anilist: {
        list: loadList,
        names: () => [],
        readerList: async () => [],
      },
      sourcePages: loadPages,
      search: async () => ({ items: [], next: null }),
      chapters: async () => {
        throw new ApiError(502, 'upstream', 'Site away.');
      },
    };
    const app = makeApp({ ...deps, manga: fakeManga as any });

    const scope = PUBLIC_CATALOG_OPEN ? 'public' : 'private';
    const expectedOrigin = PUBLIC_CATALOG_OPEN ? '*' : ORIGIN;

    // First reader sees the unasked answer -> shortened to 15s while refreshing in the background.
    const rough = await app.request('/v1/manga/anilist?sort=popular&page=1', { headers: { origin: ORIGIN } });
    expect(rough.status).toBe(200);
    expect(rough.headers.get('access-control-allow-origin')).toBe(expectedOrigin);
    if (PUBLIC_CATALOG_OPEN) {
      expect(rough.headers.get('vary')).toBeNull();
    } else {
      expect(rough.headers.get('access-control-allow-credentials')).toBe('true');
    }
    expect(rough.headers.get('cache-control')).toBe(`${scope}, max-age=15`);

    // Wait a tick for the background refresh to finish, then full max-age applies.
    await new Promise((r) => setTimeout(r, 20));
    const fresh = await app.request('/v1/manga/anilist?sort=popular&page=1', { headers: { origin: ORIGIN } });
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('cache-control')).toBe(`${scope}, max-age=600`);

    // Source chapter page count is already public with wildcard CORS and also shortens rough TTL to 15s.
    const roughPages = await app.request('/v1/manga/source/chapter/sw:7:abc-1', { headers: { origin: ORIGIN } });
    expect(roughPages.status).toBe(200);
    expect(roughPages.headers.get('access-control-allow-origin')).toBe('*');
    expect(roughPages.headers.get('vary')).toBeNull();
    expect(roughPages.headers.get('cache-control')).toBe('public, max-age=15');
    await new Promise((r) => setTimeout(r, 20));
    const freshPages = await app.request('/v1/manga/source/chapter/sw:7:abc-1', { headers: { origin: ORIGIN } });
    expect(freshPages.status).toBe(200);
    expect(freshPages.headers.get('cache-control')).toBe('public, max-age=300');

    // Saved names follows PUBLIC_CATALOG_OPEN with 60s TTL.
    const savedNames = await app.request('/v1/manga/saved/names?q=yo', { headers: { origin: ORIGIN } });
    expect(savedNames.status).toBe(200);
    expect(savedNames.headers.get('cache-control')).toBe(`${scope}, max-age=60`);
    expect(savedNames.headers.get('access-control-allow-origin')).toBe(expectedOrigin);

    // Private routes keep private, no-store and normal CORS.
    const trackerList = await app.request('/v1/manga/lists/anilist/alice', { headers: { origin: ORIGIN } });
    expect(trackerList.status).toBe(200);
    expect(trackerList.headers.get('cache-control')).toBe('private, no-store');
    expect(trackerList.headers.get('access-control-allow-origin')).toBe(ORIGIN);

    const search = await app.request('/v1/manga/search?q=yotsuba', { headers: { origin: ORIGIN } });
    expect(search.status).toBe(200);
    expect(search.headers.get('cache-control')).toBe('private, no-store');

    // Errors on public routes always send no-store.
    const err = await app.request('/v1/manga/series/a1c7c817-4e59-43b7-9365-09675a149a6f/chapters', { headers: { origin: ORIGIN } });
    expect(err.status).toBe(502);
    expect(err.headers.get('cache-control')).toBe('no-store');
    const bad = await app.request('/v1/manga/series/not-a-uuid/chapters', { headers: { origin: ORIGIN } });
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');
  });

  it('shortens Cache-Control to 15s for a second caller joining an in-flight rough fetch', async () => {
    const store = new MemoryStore(10);
    const memo = new Memo<{ items: string[]; next: null }>(store, 'al-join', 60_000, 600_000, false);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fakeManga = {
      anilist: {
        list: () =>
          memo.get('slow', async () => {
            await gate;
            modelMissed();
            return { items: ['rough'], next: null };
          }),
      },
    };
    const app = makeApp({ ...deps, manga: fakeManga as any });
    const scope = PUBLIC_CATALOG_OPEN ? 'public' : 'private';
    const p1 = app.request('/v1/manga/anilist?sort=popular&page=1');
    const p2 = app.request('/v1/manga/anilist?sort=popular&page=1');
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.headers.get('cache-control')).toBe(`${scope}, max-age=15`);
    expect(r2.headers.get('cache-control')).toBe(`${scope}, max-age=15`);
  });

  it('toggles catalog wildcard CORS and public Cache-Control live via POST /admin/catalog-cache', async () => {
    const before = await readAdminState(primary.pool);
    const flag = watchCatalogCache(primary.pool, 60_000);
    const fakeManga = {
      anilist: { list: async () => ({ items: ['ok'], next: null }) },
    };
    const app = makeApp({ ...deps, manga: fakeManga as any, catalogCache: flag });
    const auth = { authorization: `Bearer ${deps.env.ADMIN_TOKEN}`, 'content-type': 'application/json' };
    try {
      await changeAdminState(primary.pool, (s) => ({ ...s, catalogCache: false }));
      flag.set(false);

      // Missing or wrong admin token is rejected.
      const denied = await app.request('/admin/catalog-cache', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on: true }),
      });
      expect(denied.status).toBe(401);

      // Invalid body is rejected with 400.
      const invalid = await app.request('/admin/catalog-cache', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ on: 'yes' }),
      });
      expect(invalid.status).toBe(400);

      // OFF -> exact-origin CORS and private Cache-Control.
      const offRes = await app.request('/v1/manga/anilist?sort=popular&page=1', { headers: { origin: ORIGIN } });
      expect(offRes.status).toBe(200);
      expect(offRes.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(offRes.headers.get('access-control-allow-credentials')).toBe('true');
      expect(offRes.headers.get('cache-control')).toBe('private, max-age=600');

      // Flip ON via admin route -> persisted in Postgres and immediately flips CORS + Cache-Control.
      const turnOn = await app.request('/admin/catalog-cache', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ on: true }),
      });
      expect(turnOn.status).toBe(200);
      expect(await turnOn.json()).toEqual({ on: true });
      expect((await readAdminState(primary.pool)).catalogCache).toBe(true);

      const onRes = await app.request('/v1/manga/anilist?sort=popular&page=1', { headers: { origin: ORIGIN } });
      expect(onRes.status).toBe(200);
      expect(onRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(onRes.headers.get('vary')).toBeNull();
      expect(onRes.headers.get('cache-control')).toBe('public, max-age=600');

      // A second copy's watcher picks up the flag from Postgres on boot.
      const peer = watchCatalogCache(primary.pool, 60_000);
      try {
        for (let i = 0; i < 50 && !peer.get(); i++) {
          await new Promise((r) => setTimeout(r, 15));
        }
        expect(peer.get()).toBe(true);
      } finally {
        peer.stop();
      }

      // Flip back OFF -> reverts cleanly.
      const turnOff = await app.request('/admin/catalog-cache', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ on: false }),
      });
      expect(turnOff.status).toBe(200);
      const backOff = await app.request('/v1/manga/anilist?sort=popular&page=1', { headers: { origin: ORIGIN } });
      expect(backOff.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(backOff.headers.get('cache-control')).toBe('private, max-age=600');
    } finally {
      flag.stop();
      await changeAdminState(primary.pool, (s) => ({ ...s, catalogCache: before.catalogCache })).catch(() => {});
    }
  });
});
