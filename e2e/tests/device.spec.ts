import { expect, test } from '../help/test.ts';
import { openByKey } from '../help/key.ts';
import { addBook, card, later, onScreen, openBook, settled, toLibrary, turned, withClock } from '../help/reader.ts';

test('the key opens the library on another device, with the book and the place in it', async ({ page, browser, contextOptions }) => {
  await withClock(page);
  await addBook(page);
  await openBook(page);
  await settled(page);
  let place = '';
  for (let i = 0; i < 3; i += 1) {
    await later(page, 30);
    place = await turned(page, () => page.keyboard.press('ArrowRight'));
  }
  await toLibrary(page);

  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'Library key' }).click();
  const dialog = page.getByRole('dialog', { name: 'Library key' });
  const key = (await dialog.textContent())!.match(/BRDR(-[0-9A-Z]{4}){5}/)![0];
  // Said while a book's file is still on its way up.
  await expect(dialog.getByRole('status')).not.toContainText('hasn’t uploaded yet');

  const other = await browser.newContext({ ...contextOptions, serviceWorkers: 'block', baseURL: test.info().project.use.baseURL });
  const there = await other.newPage();
  await openByKey(there, key);
  await expect(card(there)).toBeVisible();
  await openBook(there);
  await expect.poll(() => onScreen(there, place)).toBe(true);
  await other.close();
});
