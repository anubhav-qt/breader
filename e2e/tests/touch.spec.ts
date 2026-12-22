import { expect, test } from '../help/test.ts';
import { addBook, card } from '../help/reader.ts';

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

/* A phone's small buttons take a tap that lands just past their edge (frontend/src/styles/touch.css). */
test('a tap just beside a card’s ⋯ opens its menu, not the book', async ({ page }) => {
  await addBook(page);
  const more = page.getByRole('button', { name: /^Edit / }).first();
  const box = await more.boundingBox();
  if (!box) throw new Error('no box');
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height + 5);
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(card(page)).toBeVisible();
});
