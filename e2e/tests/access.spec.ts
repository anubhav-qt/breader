import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '../help/test.ts';
import { choose, takePicture } from '../help/feedback.ts';
import { openByKey } from '../help/key.ts';
import { libraryWith, makeSeries, pretendManga } from '../help/manga.ts';
import { addBook, openBook } from '../help/reader.ts';
import known from './access-known.json' with { type: 'json' };

/*
 * axe on each page, by the WCAG 2.2 AA rules it can check. What failed the day this was written is in
 * access-known.json, each page's rules: a rule not there fails, and one mended is taken out of it.
 */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** And one that's only good practice: each page says what it is. */
const HEADING = 'page-has-heading-one';

async function check(page: Page, name: keyof typeof known) {
  let said = '';
  const failed = async () => {
    const { violations } = await new AxeBuilder({ page }).options({ runOnly: { type: 'tag', values: RULES }, rules: { [HEADING]: { enabled: true } } }).analyze();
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
  await page.getByRole('banner').getByRole('button', { name: 'Log in', exact: true }).waitFor();
  await check(page, 'Settings');
  await page.getByRole('banner').getByRole('button', { name: 'Log in', exact: true }).click();
  // Its code loads as it's first opened.
  await page.getByRole('dialog', { name: 'Log in' }).waitFor();
  await check(page, 'Log in');
  await page.keyboard.press('Escape');
  await takePicture(page);
  await choose(page, 'What', 'Looks wrong');
  await check(page, 'Report Bug');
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
  await page.getByRole('button', { name: 'Browse Manga' }).click();
  await check(page, 'Browse');
  await page.goto('/');
  await page.getByRole('button', { name: /^Far Series, / }).click();
  await page.getByRole('img', { name: 'Page 1' }).waitFor();
  await check(page, 'a chapter');
});

test('the keyboard keeps its place: into Browse, out of Select, and after a new name', async ({ page, context }) => {
  await pretendManga(context, makeSeries('Far Series', 2, 3));
  const focused = page.locator(':focus');
  await addBook(page);
  await page.getByRole('button', { name: 'Select', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('toolbar', { name: 'Picked' })).toBeVisible();
  await page.getByRole('button', { name: 'Select all' }).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: 'Picked' })).toBeHidden();
  await expect(focused).toHaveAccessibleName('Select');

  await page.getByRole('button', { name: 'Rename Personal' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename Personal' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Attic');
  await page.keyboard.press('Enter');
  await expect(focused).toHaveAccessibleName('Rename Attic');
  await page.keyboard.press('Escape');

  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: /^Find manga/ }).focus();
  await page.keyboard.press('Enter');
  await expect(focused).toHaveText('Browse');
});
