import { expect, test, type Page } from '../help/test.ts';
import { addBook, openBook } from '../help/reader.ts';

/* Each box the reader opens is whole on a small phone: none hangs off its edge. */

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

const BOXES: Array<{ opener: RegExp; box: string }> = [
  { opener: /^Contents/, box: 'Contents' },
  { opener: /^Search the book$/, box: 'Search the book' },
  { opener: /^Appearance$/, box: 'Appearance' },
  { opener: /^Voices and modes$/, box: 'Voices' },
];

async function expectInside(page: Page, name: string) {
  const box = page.getByRole('dialog', { name });
  await expect(box).toBeVisible();
  await expect(async () => {
    const at = (await box.boundingBox())!;
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.y).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(375);
    expect(at.y + at.height).toBeLessThanOrEqual(812);
  }).toPass({ timeout: 3000 });
}

test('the reader’s boxes are whole on a phone', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  for (const { opener, box } of BOXES) {
    await page.getByRole('button', { name: opener }).click();
    await expectInside(page, box);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  }
});
