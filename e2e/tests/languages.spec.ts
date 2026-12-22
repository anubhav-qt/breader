import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../help/test.ts';
import { HEADERS, makeSeries, pretendManga } from '../help/manga.ts';
import { API } from '../stack/places.ts';

/* The languages manga is read in: one pick, the same in Browse and in its Sources window. */

const SOURCES = {
  core: [
    { pkg: 'mangadex', name: 'MangaDex', lang: 'all', adult: false },
    { pkg: 'quiet.en', name: 'Quiet Scans', lang: 'en', adult: false },
    { pkg: 'manhwa.ko', name: 'Manhwa Site', lang: 'ko', adult: false },
  ],
  off: [], approved: [], mine: [], asked: [], askedLangs: [],
};

/** The site's answers made here; gives the query of each search asked. */
async function pretend(context: BrowserContext): Promise<URLSearchParams[]> {
  const searches: URLSearchParams[] = [];
  await pretendManga(context, makeSeries('Far Series', 1, 1));
  await context.route((url) => url.origin === API && url.pathname === '/v1/extensions', (r) => r.fulfill({ headers: HEADERS, json: SOURCES }));
  await context.route((url) => url.origin === API && url.pathname === '/v1/manga/search', (r) => {
    searches.push(new URL(r.request().url()).searchParams);
    return r.fulfill({ headers: HEADERS, json: { items: [], next: null, short: false } });
  });
  return searches;
}

const browse = (page: Page) => page.getByRole('region', { name: 'Browse' });
const pick = (page: Page, name: string) => browse(page).getByRole('button', { name, exact: true });
const language = (page: Page, name: string) => page.getByRole('group', { name: 'Languages' }).getByRole('checkbox', { name, exact: true });

test('a language ticked in Browse is searched, with its sources, and is ticked in Sources too', async ({ page, context }) => {
  const searches = await pretend(context);
  await page.goto('/#/browse');
  await page.getByRole('combobox', { name: 'Search manga' }).fill('lantern');
  await expect(page.getByText('Nothing goes by “lantern” in English.')).toBeVisible();
  expect(searches.at(-1)?.get('lang')).toBe('en');
  expect(searches.at(-1)?.get('off')).toBe('manhwa.ko');

  await pick(page, 'English').click();
  await expect(language(page, 'English')).toBeFocused();
  // One MangaDex has and no source is for.
  await expect(language(page, 'French')).toBeVisible();
  const before = searches.length;
  await language(page, 'Korean').click();
  await language(page, 'English').click();
  await expect(pick(page, 'Korean')).toBeVisible();
  await expect(page.getByText('Nothing goes by “lantern” in Korean.')).toBeVisible();
  // Two ticks in a row are one search.
  expect(searches.length).toBe(before + 1);
  expect(searches.at(-1)?.get('lang')).toBe('ko');
  expect(searches.at(-1)?.get('off')).toBe('quiet.en');
  await page.keyboard.press('Escape');
  await expect(language(page, 'Korean')).toBeHidden();
  await expect(pick(page, 'Korean')).toBeFocused();

  await browse(page).getByRole('button', { name: /^Sources/ }).click();
  const window = page.getByRole('dialog', { name: 'Sources' });
  await window.getByRole('button', { name: 'Korean', exact: true }).click();
  const beforeWindow = searches.length;
  await language(page, 'English').click();
  await expect(window.getByRole('button', { name: '2 Languages', exact: true })).toBeVisible();
  // The search waits for the window to close, however long that is.
  await page.waitForTimeout(1000);
  expect(searches.length).toBe(beforeWindow);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(window).toBeHidden();
  await expect(page.getByText('Nothing goes by “lantern” in Korean or English.')).toBeVisible();
  expect(searches.at(-1)?.get('lang')).toBe('ko,en');
  expect(searches.at(-1)?.has('off')).toBe(false);

  await page.reload();
  await expect(pick(page, '2 Languages')).toBeVisible();
});

test('a language with no sources keeps its row in Sources until the menu closes, and Escape closes the menu alone', async ({ page, context }) => {
  await pretend(context);
  await page.addInitScript(() => localStorage.setItem('breader.sourceLangs.v1', '["en","fr"]'));
  await page.goto('/#/browse');
  await browse(page).getByRole('button', { name: /^Sources/ }).click();
  const window = page.getByRole('dialog', { name: 'Sources' });
  await window.getByRole('button', { name: '2 Languages', exact: true }).click();
  await language(page, 'French').press('Space');
  await expect(language(page, 'French')).not.toBeChecked();
  await expect(language(page, 'French')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(language(page, 'English')).toBeHidden();
  await expect(window).toBeVisible();
  await window.getByRole('button', { name: 'English', exact: true }).click();
  await expect(language(page, 'English')).toBeVisible();
  await expect(language(page, 'French')).toBeHidden();
});

test('a language no source is for any more can still be unticked in Browse', async ({ page, context }) => {
  await pretend(context);
  await page.addInitScript(() => localStorage.setItem('breader.sourceLangs.v1', '["qu"]'));
  await page.goto('/#/browse');
  await browse(page).locator('.mdx-langs .groups-drop').click();
  const last = page.getByRole('group', { name: 'Languages' }).getByRole('checkbox', { checked: true });
  await expect(last).toBeFocused();
  await last.click();
  await expect(pick(page, 'Languages')).toBeVisible();
});

test('the languages’ menu closes as the keyboard leaves it, and a double click opens it once', async ({ page, context }) => {
  await pretend(context);
  await page.goto('/#/browse');
  await pick(page, 'English').dblclick();
  await expect(language(page, 'English')).toBeVisible();
  await language(page, 'Korean').dblclick();
  await expect(pick(page, 'English')).toBeVisible();
  // Its button, then what's before it. Safari's Tab stops at fields alone, so it's out at once.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(language(page, 'English')).toBeHidden();
});

test('the language Browse had before there was one pick stays picked', async ({ page, context }) => {
  await pretend(context);
  await page.addInitScript(() => {
    if (!localStorage.getItem('breader.sourceLangs.v1')) localStorage.setItem('breader.mangadex.v1', JSON.stringify({ lang: 'pt-br', sort: 'rated' }));
  });
  await page.goto('/#/browse');
  await expect(pick(page, 'Portuguese (Brazil)')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Top rated' })).toBeChecked();
});

test('the languages’ menu fits a small phone, whole, over the series', async ({ page, context }) => {
  await pretend(context);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/#/browse');
  await pick(page, 'English').click();
  const menu = page.getByRole('group', { name: 'Languages' });
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await language(page, 'French').click();
  await expect(language(page, 'French')).toBeChecked();
});
