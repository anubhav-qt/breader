import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '../help/test.ts';
import { openByKey } from '../help/key.ts';
import { libraryWith, makeSeries, pretendManga } from '../help/manga.ts';
import { addBook, openBook } from '../help/reader.ts';
import known from './access-known.json' with { type: 'json' };

/*
 * axe on each page, by the WCAG 2.2 AA rules it can check. What failed the day this was written is in
 * access-known.json, each page's rules: a rule not there fails, and one mended is taken out of it.
 */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function check(page: Page, name: keyof typeof known) {
  let said = '';
  const failed = async () => {
    const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
    said = violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`).join('\n');
    return violations.map((v) => v.id).sort();
  };
  // Asked again for a moment: a box half faded in has too little contrast.
  await expect.poll(failed, { timeout: 6000 }).toEqual(known[name]).catch((e: Error) => {
    throw new Error(`${name}: ${said}`, { cause: e });
  });
}

test('Personal, a book and the login window', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a book' }).waitFor();
  await check(page, 'an empty library');
  await addBook(page);
  await check(page, 'Personal');
  await page.getByRole('button', { name: /^Settings/ }).click();
  await check(page, 'Settings');
  await page.getByRole('button', { name: /^Log in Keep/ }).click();
  await check(page, 'Log in');
  await page.keyboard.press('Escape');
  await openBook(page);
  await check(page, 'a book');
});

test('Public, Browse and a series’ chapter', async ({ page, context }) => {
  const series = makeSeries('Far Series', 2, 3);
  await pretendManga(context, series);
  const { key } = await libraryWith(page, series);
  await openByKey(page, key);
  await page.getByRole('tab', { name: /^Public/ }).click();
  await check(page, 'Public');
  await page.getByRole('tab', { name: /^Personal/ }).click();
  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: /^Manga Find/ }).click();
  await check(page, 'Browse');
  await page.goto('/');
  await page.getByRole('button', { name: /^Far Series, / }).click();
  await page.getByRole('img', { name: 'Page 1' }).waitFor();
  await check(page, 'a chapter');
});
