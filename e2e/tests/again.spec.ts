import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '../help/test.ts';
import { awayAt, type Away } from '../help/away.ts';
import { openByKey } from '../help/key.ts';
import { HEADERS, libraryWith, makeSeries, pretendManga } from '../help/manga.ts';
import { publicLibrary } from '../help/public.ts';
import { addBook, openBook, turned } from '../help/reader.ts';

/* What a reader waits for is asked for again by itself: it says why it isn't here, and never gives the asking to them. */

const WHY = 'The site is slow today.';

/** Turned away twice, it still waits by itself, with no button to press. */
async function waitsByItself(page: Page, server: Away) {
  await expect.poll(server.turnedAway, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('button', { name: /try again/i })).toHaveCount(0);
  await expect(page.getByText(/try again/i)).toHaveCount(0);
}

test('Browse’s search comes by itself once the site answers', async ({ page, context }) => {
  await pretendManga(context, makeSeries('Far Series', 1, 1));
  const lists = await awayAt(context, /^\/v1\/manga\/anilist$/);
  await page.goto('/#/browse');
  await expect(page.getByText(WHY, { exact: true })).toBeVisible();
  await waitsByItself(page, lists);
  lists.back();
  await expect(page.getByText(WHY, { exact: true })).toBeHidden({ timeout: 15_000 });

  const search = await awayAt(context, /^\/v1\/manga\/(search|saved)$/);
  await page.getByRole('combobox', { name: 'Search manga' }).fill('far lantern');
  await page.keyboard.press('Enter');
  await expect(page.getByText(WHY, { exact: true }).first()).toBeVisible();
  await waitsByItself(page, search);
  search.back();
  await expect(page.getByText('Nothing goes by “far lantern” in English.')).toBeVisible({ timeout: 15_000 });
});

test('Browse’s sources come by themselves once the server answers', async ({ page, context }) => {
  await pretendManga(context, makeSeries('Far Series', 1, 1));
  const server = await awayAt(context, /^\/v1\/extensions$/);
  await page.goto('/#/browse');
  await page.getByRole('button', { name: /^Sources/ }).click();
  const box = page.getByRole('dialog');
  await expect(box.getByRole('alert')).toHaveText('Breader can’t be reached right now.');
  await waitsByItself(page, server);
  server.back();
  await expect(box.getByText('MangaDex')).toBeVisible({ timeout: 15_000 });
});

test('Public comes by itself once the server answers', async ({ page, context }) => {
  const shelf = `Quiet Shelf ${randomUUID().slice(0, 8)}`;
  await publicLibrary(page, shelf, ['Slow Lantern']);
  const server = await awayAt(context, /^\/v1\/shared\/feed$/);
  await page.goto('/#/public');
  await expect(page.getByText('Couldn’t open the feed')).toBeVisible();
  await waitsByItself(page, server);
  server.back();
  await page.getByRole('radio', { name: 'Manga' }).click();
  await expect(page.getByRole('button', { name: shelf })).toBeVisible({ timeout: 15_000 });
});

test('a series’ chapters to download are counted by themselves once the site answers', async ({ page, context }) => {
  const series = makeSeries('Far Series', 2, 3);
  await pretendManga(context, series);
  const { key } = await libraryWith(page, series);
  await openByKey(page, key);
  await page.getByRole('radio', { name: 'Manga' }).click();
  const site = await awayAt(context, /^\/v1\/manga\/series\/[^/]+\/chapters$/);
  await page.getByRole('button', { name: /^Edit/ }).click();
  await page.getByRole('button', { name: 'Download' }).click();
  await expect(page.getByText(WHY, { exact: true })).toBeVisible();
  await waitsByItself(page, site);
  site.back();
  await expect(page.getByText(/^2 chapters, 6 pages/)).toBeVisible({ timeout: 15_000 });
});

test('Revisit’s notes come by themselves once the server answers', async ({ page, context }) => {
  await context.route(/\/v1\/books\/[^/]+\/ai$/, (route) => route.fulfill({ headers: HEADERS, json: { made: '2026-01-01', revisit: true, voices: false, music: false } }));
  const river = { key: 1, name: 'The River Man', also: [], about: 'He carries the boats.', events: [], first: [0, 0], last: [0, 0], seen: [0] };
  await context.route(/\/v1\/books\/[^/]+\/revisit$/, (route) => route.fulfill({ headers: HEADERS, json: { made: '2026-01-01', upTo: [0, 9], people: [river], places: [], terms: [] } }));
  const server = await awayAt(context, /\/revisit$/);
  await addBook(page);
  await page.getByRole('button', { name: /^Edit/ }).click();
  await page.getByRole('switch', { name: /^Let an AI/ }).click();
  await page.keyboard.press('Escape');
  await openBook(page);
  await turned(page, () => page.keyboard.press('ArrowRight'));
  await page.mouse.move(500, 700);
  await page.getByRole('button', { name: 'Revisit' }).click();
  await page.getByRole('button', { name: /^This chapter/ }).click();
  const box = page.getByRole('dialog');
  await expect(box.getByRole('status')).toHaveText('Can’t reach your notes', { timeout: 10_000 });
  await waitsByItself(page, server);
  server.back();
  await expect(box.getByText('The River Man')).toBeVisible({ timeout: 15_000 });
});

test('Check’s matches come by themselves once the site answers', async ({ page, context }) => {
  const series = makeSeries('Far Series', 1, 1);
  await pretendManga(context, series);
  const { key, bookId } = await libraryWith(page, series);
  await context.route(/\/v1\/trackers\/unsure$/, (route) => route.fulfill({ headers: HEADERS, json: { series: [{ bookId, listed: 'Far Lantern' }] } }));
  await openByKey(page, key);
  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: /^Edit/ }).click();
  await page.getByRole('button', { name: /^Check/ }).click();
  const site = await awayAt(context, /^\/v1\/manga\/search$/);
  await page.getByRole('button', { name: 'Not it: Far Series' }).click();
  await expect(page.getByRole('alert')).toHaveText(WHY);
  await waitsByItself(page, site);
  site.back();
  await expect(page.getByText('No matches')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
});
