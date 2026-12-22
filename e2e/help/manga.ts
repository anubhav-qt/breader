import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { newLibraryKey } from '@breader/shared';
import { API, WEB } from '../stack/places.ts';
import { someoneElse } from './address.ts';
import { picture } from './picture.ts';

/* A MangaDex series made here, and the API's answers about it, so no test asks a real site. */

export interface Series {
  id: string;
  title: string;
  /** Its chapters' ids, chapter 1 first. */
  chapters: string[];
  pages: number;
}

export function makeSeries(title: string, chapters: number, pages: number): Series {
  return { id: randomUUID(), title, chapters: Array.from({ length: chapters }, () => randomUUID()), pages };
}

const DAY = 86_400_000;

function chapterList(s: Series) {
  return s.chapters.map((id, i) => ({
    id,
    chapter: String(i + 1),
    volume: null,
    title: null,
    pages: s.pages,
    external: null,
    groups: [{ id: 'group', name: 'Group' }],
    at: Date.now() - (s.chapters.length - i) * DAY,
  }));
}

function about(s: Series) {
  return {
    id: s.id, title: s.title, cover: null, rating: 'safe', status: 'ongoing', year: 2020, langs: ['en'], original: 'ja', kind: 'manga',
    authors: ['Someone'], side: false, altTitles: [], description: 'A series.', tags: [], demographic: null, artists: [], links: [],
    page: 'https://series.example',
  };
}

/** What the API says of an address under /v1/manga/, or null when it has no such thing. */
function answerTo(path: string, s: Series): unknown {
  switch (path) {
    case '': return { on: true, sources: [] };
    case 'down': return { places: [] };
    case `series/${s.id}`: return about(s);
    case `series/${s.id}/chapters`: return { lang: 'en', chapters: chapterList(s) };
    case `series/${s.id}/places`: return { saved: null };
    case `series/${s.id}/copies`: return { chapters: s.chapters.length, copies: [{ group: null, chapters: s.chapters.length, width: 400, height: 600 }] };
    case 'anilist/find': return { about: null };
  }
  if (/^(anilist|saved|search)/.test(path)) return { items: [], next: null, found: {} };
  return null;
}

/** Read by the app's page alone, its asks with a cookie and without. */
export const HEADERS = { 'access-control-allow-origin': WEB, 'access-control-allow-credentials': 'true' };

export async function pretendManga(context: BrowserContext, s: Series) {
  await context.route((url) => url.origin === API && /^\/v1\/manga(\/|$)/.test(url.pathname), async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/v1\/manga\/?/, '');
    const page = /^chapter\/([^/]+)\/(\d+)$/.exec(path);
    if (page) {
      const seed = s.chapters.indexOf(page[1]) * s.pages + Number(page[2]);
      await route.fulfill({ contentType: 'image/png', headers: HEADERS, body: picture(400, 600, seed) });
      return;
    }
    const answer = answerTo(path, s);
    if (answer === null) await route.fulfill({ status: 404, headers: HEADERS, json: { code: 'manga_not_found', message: 'Not here.' } });
    else await route.fulfill({ headers: HEADERS, json: answer });
  });
}

/** A library made through the API with this series in it, paused; gives its key and the series' id there. */
export async function libraryWith(page: Page, s: Series): Promise<{ key: string; bookId: string }> {
  const key = newLibraryKey();
  const bookId = `b${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const request = page.context().request;
  const headers = someoneElse();
  const made = await request.post(`${API}/v1/libraries`, { headers, data: { libraryId: randomUUID(), key } });
  if (!made.ok()) throw new Error(await made.text());
  const book = {
    id: bookId, title: s.title, author: 'Someone', format: 'CBZ', source: 'remote', url: `mangadex:${s.id}`, shared: false,
    addedAt: Date.now() - DAY, words: 0, color: 'rose', progress: 0, line: '', lastOpened: Date.now() - DAY, adult: false,
  };
  const mutations = [
    { id: 1, type: 'book.put', book },
    { id: 2, type: 'edit.put', bookId, edit: { status: 'paused' } },
  ];
  const sent = await request.post(`${API}/v1/sync/push`, { headers, data: { clientId: 'browser-tests-seed', mutations } });
  const { rejected } = await sent.json() as { rejected: unknown[] };
  if (!sent.ok() || rejected.length > 0) throw new Error(await sent.text());
  // The page starts as a new browser, which only the key opens it on.
  await page.context().clearCookies();
  return { key, bookId };
}

/** A series' list status, as the library the page has open is kept on the server. */
export async function statusOf(page: Page, bookId: string): Promise<string | undefined> {
  const pulled = await page.context().request.get(`${API}/v1/sync/pull?since=0`, { headers: { origin: WEB } });
  const { books } = await pulled.json() as { books: Array<{ id: string; edit?: { status?: string } }> };
  return books.find((b) => b.id === bookId)?.edit?.status;
}
