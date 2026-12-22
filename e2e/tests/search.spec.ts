import { expect, test } from '../help/test.ts';
import { addBooks } from '../help/reader.ts';

test('the library’s search finds a book that’s in Recent', async ({ page }) => {
  // Three across in Recent, and one more below, where the search is.
  await page.setViewportSize({ width: 1300, height: 800 });
  await addBooks(page, ['Paper Moons', 'Tin Roofs', 'Salt Roads', 'Low Tide']);
  const found = page.locator('.groups-list');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Search', exact: true });
  await box.fill('tide');
  await expect(found.getByRole('button', { name: /^Low Tide, / })).toBeVisible();
  await box.fill('  ROOFS ');
  await expect(found.getByRole('button', { name: /^Tin Roofs, / })).toBeVisible();
  await box.fill('zzz.*[');
  await expect(page.getByText('No match')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(found.getByRole('button', { name: /^Paper Moons, / })).toBeVisible();
});
