import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '../help/test.ts';
import { makeSeries, pretendManga } from '../help/manga.ts';
import { publicLibrary } from '../help/public.ts';
import { WEB } from '../stack/places.ts';

/* Each of the app's places has an address, so Back, a reload and a link find it. */

const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });
const at = (page: Page, hash: string) => expect(page).toHaveURL(`${WEB}/${hash}`);

test('Back and a reload find Shared, Public, a public library and Browse', async ({ page, context }) => {
  const series = makeSeries('Far Series', 2, 3);
  await pretendManga(context, series);
  const shelf = `Rainy Shelf ${randomUUID().slice(0, 8)}`;
  const tag = await publicLibrary(page, shelf, ['Slow Lantern']);
  await page.goto('/');
  await page.getByRole('radio', { name: 'Manga' }).click();
  await tab(page, /^Shared/).click();
  await at(page, '#/shared');
  await tab(page, /^Public/).click();
  await at(page, '#/public');
  await page.getByRole('button', { name: shelf }).click();
  await at(page, `#/public/${tag}`);
  const name = page.getByRole('heading', { name: shelf });
  await expect(name).toBeVisible();

  await page.reload();
  await expect(name).toBeVisible();
  await expect(page.getByRole('button', { name: /^Slow Lantern/ })).toBeVisible();

  await page.goBack();
  await at(page, '#/public');
  await expect(page.getByRole('searchbox', { name: 'Search public libraries' })).toBeVisible();
  await page.goBack();
  await at(page, '#/shared');
  await expect(tab(page, /^Shared/)).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await at(page, '');
  await expect(tab(page, /^Personal/)).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: /^Manga Find/ }).click();
  await at(page, '#/browse');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Search manga' })).toBeVisible();
  await page.goBack();
  await expect(tab(page, /^Personal/)).toHaveAttribute('aria-selected', 'true');
});

test('a public library opens from its address in a new browser, on the shelf its books are on', async ({ page }) => {
  const tag = await publicLibrary(page, 'Windy Shelf', ['Slow Lantern']);
  await page.goto(`/#/public/${tag}`);
  await expect(page.getByRole('heading', { name: 'Windy Shelf' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Slow Lantern/ })).toBeVisible();
  await page.getByRole('button', { name: 'Back to Public' }).click();
  await at(page, '#/public');

  // One that isn't there shows Public.
  await page.goto('/#/public/nosuch');
  await expect(page.getByRole('searchbox', { name: 'Search public libraries' })).toBeVisible();
});
