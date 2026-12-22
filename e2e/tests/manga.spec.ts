import { expect, test, type Page } from '../help/test.ts';
import { openByKey } from '../help/key.ts';
import { libraryWith, makeSeries, pretendManga, statusOf } from '../help/manga.ts';
import { later, withClock } from '../help/reader.ts';

const PAGES = 6;

/** The pages of the chapter across the middle of the screen. */
function pagesShown(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const shown: number[] = [];
    for (const img of document.querySelectorAll<HTMLImageElement>('main img[alt^="Page "]')) {
      const at = img.getBoundingClientRect();
      const middle = at.left + at.width / 2;
      const across = middle > 0 && middle < innerWidth;
      const down = at.top < innerHeight / 2 && at.bottom > innerHeight / 2;
      if (across && down) shown.push(Number(img.alt.replace('Page ', '')));
    }
    return shown;
  });
}
const lastShown = async (page: Page) => Math.max(0, ...await pagesShown(page));

async function pickLayout(page: Page, name: string) {
  await page.getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name, exact: true }).click();
  await page.keyboard.press('Escape');
}
const chapterIs = (page: Page, n: number, timeout?: number) => expect(page.getByRole('button', { name: new RegExp(`^Contents\\. Ch\\. ${n} `) })).toBeVisible({ timeout });

test('a paused series reads on in every layout, keeps its page, and is Reading again', async ({ page, context }) => {
  const series = makeSeries('Far Series', 3, PAGES);
  await withClock(page);
  await pretendManga(context, series);
  const { key, bookId } = await libraryWith(page, series);
  await openByKey(page, key);
  expect(await statusOf(page, bookId)).toBe('paused');
  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: /^Far Series, / }).click();
  await chapterIs(page, 1);

  // Scrolled, as a series with no pictures looked at yet opens.
  await expect.poll(() => lastShown(page)).toBeGreaterThan(0);
  const top = await lastShown(page);
  await page.mouse.move(550, 400);
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => lastShown(page)).toBeGreaterThan(top);

  // No panel model here, so each page is shown whole, and the arrows go from one to the next.
  await pickLayout(page, 'Panels');
  await expect(page.getByRole('button', { name: 'Next panel' })).toBeVisible();
  const picture = () => page.locator('.mg-panels > img').getAttribute('src');
  const whole = await picture();
  await page.keyboard.press('ArrowRight');
  await expect.poll(picture).not.toBe(whole);
  await pickLayout(page, 'Pages');
  await expect.poll(() => lastShown(page)).toBeGreaterThan(0);

  // On to the second chapter's second screen, each page stayed on.
  await expect(async () => {
    await later(page, 60);
    await page.keyboard.press('ArrowRight');
    await chapterIs(page, 2, 400);
  }).toPass({ intervals: [0], timeout: 15_000 });
  await later(page, 60);
  const start = await lastShown(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => lastShown(page)).toBeGreaterThan(start);
  const place = await pagesShown(page);

  await page.reload();
  await chapterIs(page, 2);
  await expect.poll(() => pagesShown(page)).toEqual(place);
  await expect.poll(() => statusOf(page, bookId)).toBe('reading');
});
