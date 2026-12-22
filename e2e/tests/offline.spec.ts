import { expect, test } from '../help/test.ts';
import { addBook, card, firstWord, openBook, settled, turned } from '../help/reader.ts';

test.use({ serviceWorkers: 'allow' });

test('the app opens with no connection, and a book reads on from its place', async ({ page, context }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  const place = await turned(page, () => page.keyboard.press('ArrowRight'));
  // The whole build is kept once its page is (public/sw.js).
  const kept = () => page.evaluate(async () => Boolean(await (await caches.open('breader-shell-v1')).match('/')));
  await expect.poll(kept, { timeout: 20_000 }).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect.poll(() => firstWord(page)).toBe(place);
  await turned(page, () => page.keyboard.press('ArrowRight'));

  await page.goto('/');
  await expect(card(page)).toBeVisible();
});
