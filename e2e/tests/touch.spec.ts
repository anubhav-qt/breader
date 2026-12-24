import { expect, test, type Page } from '../help/test.ts';
import { BOOK_TITLE } from '../help/book.ts';
import { addBook, addBooks, card, openBook } from '../help/reader.ts';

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

/** Every field on the page that takes words or a choice, by its name, and how big its words are. */
const fields = (page: Page) => page.evaluate(() => {
  const found = document.querySelectorAll<HTMLInputElement>('input:not([type="file"], [type="range"], [type="color"]), textarea, select');
  return [...found].map((field) => {
    const name = field.getAttribute('aria-label') ?? field.labels?.[0]?.textContent ?? field.placeholder;
    return { name, size: parseFloat(getComputedStyle(field).fontSize) };
  });
});

/** An iPhone zooms into a field under 16px and stays there. `field` is one that must be there. */
async function noneZooms(page: Page, field: string) {
  await expect(page.getByLabel(field, { exact: true }).first()).toBeVisible();
  const small = (await fields(page)).filter(({ size }) => size < 16);
  expect(small).toEqual([]);
}

test('no field is small enough for an iPhone to zoom into, and a bigger one stays as big', async ({ page }) => {
  // More than one, so there's a shelf to search.
  await addBooks(page, [BOOK_TITLE, 'Second', 'Third']);
  const press = (name: string | RegExp) => page.getByRole('button', { name, exact: true }).first().tap();
  const closeDialog = async () => {
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await expect(page.getByRole('dialog')).toBeHidden();
  };

  await press(/^Edit /);
  await noneZooms(page, 'Name');
  expect((await fields(page)).find(({ name }) => name === 'Name')?.size).toBe(22);
  await closeDialog();

  await press('Search');
  await noneZooms(page, 'Search');
  await press('Close search');

  await press(/^Settings/);
  await press('Rename libraries');
  await noneZooms(page, 'Name for your own library');
  await page.keyboard.press('Escape');

  const dialogs = [
    { opens: 'Guide', field: 'Find in the guide' },
    { opens: 'Library key', field: 'Someone else’s key' },
    { opens: 'Log in', field: 'Password' },
    { opens: 'Request Feature / Report Bug', field: 'What should Breader do?' },
  ];
  for (const { opens, field } of dialogs) {
    await press(/^Settings/);
    await page.getByRole('banner').getByRole('button', { name: opens, exact: true }).tap();
    await noneZooms(page, field);
    await closeDialog();
  }

  await openBook(page);
  await press(/^Contents/);
  await noneZooms(page, 'Words to find');
});
