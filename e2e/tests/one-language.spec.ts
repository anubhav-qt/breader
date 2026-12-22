import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../help/test.ts';
import { HEADERS, makeSeries, pretendManga } from '../help/manga.ts';
import { picture } from '../help/picture.ts';
import { API } from '../stack/places.ts';

/* A series found in several languages: its page looks, shows and reads in one of them alone. */

const TITLE = 'Quiet Blade';
const NAMES = { keys: ['quietblade'], stems: [], people: [], edition: null };
/** The Korean sites' pages are the widest, so a page that mixed languages would read theirs. */
const SITES = [
  { id: 'sw:1:one', lang: 'en', width: 600, chapters: [1, 2] },
  { id: 'sw:2:two', lang: 'en', width: 800, chapters: [2, 3] },
  { id: 'sw:3:three', lang: 'ko', width: 1600, chapters: [1, 4] },
  { id: 'sw:4:four', lang: 'ko', width: 1400, chapters: [5] },
];
const DEX = randomUUID();
const DEX_LANGS = ['en', 'fr', 'ko'];

const cardOf = (s: typeof SITES[number]) => ({ id: s.id, title: TITLE, cover: null, status: 'ongoing', adult: false, side: false, kind: 'manga', readIn: s.lang });
const dexCard = (readIn: string) => ({
  id: DEX, title: TITLE, cover: null, rating: 'safe', status: 'ongoing', year: 2020, langs: DEX_LANGS, original: 'ko', kind: 'manga', authors: [], side: false, readIn,
});
const chapterOf = (at: string, lang: string, n: number) => ({
  id: `${at}:c${n}`, chapter: String(n), volume: null, title: `${lang} chapter`, pages: 3, external: null, groups: [], at: n,
});

/** The sites' answers made here; gives each address asked, after /v1/manga/. onDex: MangaDex has it too. */
async function pretend(context: BrowserContext, onDex = false): Promise<URL[]> {
  const asked: URL[] = [];
  await pretendManga(context, makeSeries('Another Series', 1, 1));
  await context.route((url) => url.origin === API && url.pathname === '/v1/extensions', (r) => r.fulfill({
    headers: HEADERS, json: { core: [], off: [], approved: [], mine: [], asked: [], askedLangs: [] },
  }));
  await context.route((url) => url.origin === API && /^\/v1\/manga\/(search|source\/|series\/)/.test(url.pathname), async (r) => {
    const url = new URL(r.request().url());
    asked.push(url);
    const path = url.pathname.replace('/v1/manga/', '');
    const say = (json: unknown) => r.fulfill({ headers: HEADERS, json });
    if (path === 'search') {
      const langs = (url.searchParams.get('lang') ?? '').split(',');
      // The sites answer in their own order, whichever language is liked best.
      const items: unknown[] = [];
      if (onDex) items.push({ kind: 'mangadex', source: 'MangaDex', card: dexCard(langs[0]), ...NAMES });
      for (const s of SITES) {
        if (langs.includes(s.lang)) items.push({ kind: 'source', source: `Site ${s.id}`, card: cardOf(s), ...NAMES });
      }
      return say({ items, next: null });
    }
    if (path.endsWith('/places')) return say({ saved: null });
    if (path === `series/${DEX}`) return say({ ...dexCard('en'), altTitles: [], description: '', tags: [], demographic: null, artists: [], links: [], page: 'https://series.example' });
    if (path === `series/${DEX}/copies`) return say({ chapters: 1, copies: [{ group: null, chapters: 1, width: 3000, height: 4000 }] });
    if (path === `series/${DEX}/chapters`) {
      const lang = url.searchParams.get('lang') ?? '';
      return say({ lang, chapters: [{ ...chapterOf('dex', `MangaDex ${lang}`, 1), id: randomUUID() }] });
    }
    const page = /^source\/chapter\/(.+?)\/(\d+)$/.exec(path);
    if (page) return r.fulfill({ headers: HEADERS, contentType: 'image/png', body: picture(400, 600, Number(page[2])) });
    if (path.startsWith('source/chapter/')) return say({ pages: 3 });
    const s = SITES.find((x) => path.startsWith(`source/${x.id}`));
    if (!s) return r.fulfill({ status: 404, headers: HEADERS, json: { code: 'manga_not_found', message: 'Not here.' } });
    const chapters = s.chapters.map((n) => chapterOf(s.id, s.lang, n));
    if (path.endsWith('/chapters')) return say({ lang: s.lang, chapters });
    if (path.endsWith('/copies')) return say({ chapters: chapters.length, copies: [{ group: null, chapters: chapters.length, width: s.width, height: 2000 }] });
    return say({ ...cardOf(s), source: `Site ${s.id}`, authors: [], description: '', genres: [], link: null });
  });
  return asked;
}

/** The languages picked on this device, the one liked best first. */
async function picked(page: Page, langs: string[]) {
  await page.addInitScript((l) => {
    if (sessionStorage.getItem('picked')) return;
    sessionStorage.setItem('picked', '1');
    localStorage.setItem('breader.sourceLangs.v1', JSON.stringify(l));
    // A pick kept makes the device one that had Breader before, which What's new would open over.
    localStorage.setItem('breader.news.v1', JSON.stringify({ seen: '9999' }));
  }, langs);
}

async function openFromBrowse(page: Page) {
  await page.goto('/#/browse');
  await page.getByRole('combobox', { name: 'Search manga' }).fill('quiet blade');
  await page.getByRole('region', { name: 'Browse' }).getByRole('button', { name: /Quiet Blade/ }).first().click();
  await expect(seriesPage(page)).toBeVisible();
}

const seriesPage = (page: Page) => page.getByRole('main', { name: TITLE });
const rows = (page: Page) => seriesPage(page).locator('.mds-ch');
const settled = (page: Page) => expect(seriesPage(page).getByText('Finding copies…')).toHaveCount(0);
/** The sites a page asked for anything, by their numbers. */
const sitesIn = (asked: URL[]) => new Set(asked.map((u) => /\/source\/(?:chapter\/)?sw:(\d)/.exec(decodeURIComponent(u.pathname))?.[1]).filter(Boolean));

test('a series found in English and Korean opens in the one liked best, its chapters and copies in that alone', async ({ page, context }) => {
  const asked = await pretend(context);
  await picked(page, ['en', 'ko']);
  await openFromBrowse(page);
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*en chapter/, /Ch\. 2.*en chapter/, /Ch\. 3.*en chapter/]);
  expect(sitesIn(asked)).toEqual(new Set(['1', '2']));
  // Its other copies are looked for in English alone, though both languages are picked.
  expect(asked.filter((u) => u.searchParams.has('names')).map((u) => u.searchParams.get('lang'))).toEqual(['en']);

  await seriesPage(page).getByRole('button', { name: 'Read', exact: true }).click();
  await expect(page.locator('main img[alt^="Page "]').first()).toBeVisible();
  expect(sitesIn(asked)).toEqual(new Set(['1', '2']));
});

test('liked best in Korean, it opens and stays in Korean, with English alone picked later too', async ({ page, context }) => {
  const asked = await pretend(context);
  await picked(page, ['ko', 'en']);
  await openFromBrowse(page);
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*ko chapter/, /Ch\. 4.*ko chapter/, /Ch\. 5.*ko chapter/]);
  expect(sitesIn(asked)).toEqual(new Set(['3', '4']));
  await seriesPage(page).getByRole('button', { name: 'Read', exact: true }).click();
  await expect(page.locator('main img[alt^="Page "]').first()).toBeVisible();

  // Opened from its address, all that's known of it is its site: which says it's Korean.
  await page.evaluate(() => localStorage.setItem('breader.sourceLangs.v1', '["en"]'));
  await page.goto('/');
  await page.goto('/#/manga/sw%3A3%3Athree');
  await page.reload();
  await expect(seriesPage(page).getByRole('button', { name: 'Carry on' })).toBeVisible();
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*ko chapter/, /Ch\. 4.*ko chapter/, /Ch\. 5.*ko chapter/]);
});

test('MangaDex’s language select takes the whole page to that language and back', async ({ page, context }) => {
  const asked = await pretend(context, true);
  await picked(page, ['en', 'ko']);
  await openFromBrowse(page);
  await settled(page);
  const select = seriesPage(page).getByRole('combobox', { name: 'Chapters in' });
  await expect(select).toHaveValue('en');
  await expect(rows(page)).toHaveText([/Ch\. 1.*MangaDex en/, /Ch\. 2.*en chapter/, /Ch\. 3.*en chapter/]);
  await select.selectOption('ko');
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*MangaDex ko/, /Ch\. 4.*ko chapter/, /Ch\. 5.*ko chapter/]);
  await select.selectOption('fr');
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*MangaDex fr/]);
  // Fast changes: only the last counts.
  await select.selectOption('ko');
  await select.selectOption('fr');
  await select.selectOption('en');
  await settled(page);
  await expect(rows(page)).toHaveText([/Ch\. 1.*MangaDex en/, /Ch\. 2.*en chapter/, /Ch\. 3.*en chapter/]);
  // MangaDex is never asked for two at once.
  const langs = asked.filter((u) => /\/series\/.+\/(chapters|copies)$/.test(u.pathname)).map((u) => u.searchParams.get('lang'));
  expect(new Set(langs)).toEqual(new Set(['en', 'ko', 'fr']));
});
