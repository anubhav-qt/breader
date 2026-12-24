import type { AiStatus } from '../../shared/src/ai.ts';
import { expect, test, type Page } from '../help/test.ts';
import { addBook, openBook } from '../help/reader.ts';

/* How far the AI has got with the open book: at the top of the voices' sheet, whose icon takes colours meanwhile. */

const MARKING: AiStatus = {
  made: null,
  revisit: false,
  voices: false,
  music: false,
  now: [{ task: 'marks', step: 'mark', skipped: [], parts: 14, of: 24 }],
};
/** All of it is made. */
const READY: AiStatus = {
  made: '2026-12-24T00:00:00.000Z',
  revisit: true,
  voices: true,
  music: true,
  done: ['marks', 'music', 'notes'],
  now: [],
};

/** Opens the test's book with an AI reading along, as far as `status` says. */
async function openWithAi(page: Page, status: AiStatus) {
  await page.route(/\/v1\/books\/[^/]+\/ai$/, (route) => route.fulfill({ json: status }));
  await addBook(page);
  await page.getByRole('button', { name: /^Edit The Slow River/ }).click();
  await page.getByRole('switch', { name: 'Let an AI read along' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await openBook(page);
}

const voices = (page: Page) => page.getByRole('button', { name: /^Voices and modes/ });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Voices and modes' });
/** The colours the icon's lines are drawn in. */
const colours = (page: Page) => voices(page).locator('rect').evaluateAll((dots) => new Set(dots.map((dot) => getComputedStyle(dot).fill)).size);

async function placeOf(target: ReturnType<typeof voices>) {
  const place = await target.boundingBox();
  if (!place) throw new Error('it isn’t on the page');
  return place;
}

/** The sheet, opened from the icon, with the steps at its top. */
async function opensSteps(page: Page) {
  await expect(voices(page)).toHaveAccessibleName(/AI reading along \d+%$/);
  expect(await colours(page)).toBe(4);
  await voices(page).click();
  await expect(sheet(page).getByText('14/24')).toBeInViewport();
  const steps = await placeOf(sheet(page).getByText('14/24'));
  expect(steps.y).toBeLessThan((await placeOf(sheet(page).getByText('Mode', { exact: true }))).y);
}

test('its steps are at the top of the voices’ sheet, and the icon has a colour for each line', async ({ page }) => {
  await openWithAi(page, MARKING);
  await opensSteps(page);
});

test('once all is made the icon is plain again, and the steps are gone', async ({ page }) => {
  await openWithAi(page, READY);
  await expect(voices(page)).toHaveAccessibleName('Voices and modes');
  expect(await colours(page)).toBe(1);
  await voices(page).click();
  await expect(sheet(page).getByText('All ready')).toBeVisible();
  await expect(sheet(page).getByText('Casting the voices')).toBeHidden();
});

test.describe('on a phone', () => {
  for (const [width, height] of [[390, 844], [320, 568]]) {
    test.describe(`${width} wide`, () => {
      test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

      test('the sheet is in the middle, as far from one side as from the other', async ({ page }) => {
        await openWithAi(page, MARKING);
        await opensSteps(page);
        const place = await placeOf(sheet(page));
        expect(place.x).toBe(12);
        expect(width - place.x - place.width).toBe(12);
        expect(place.y).toBeGreaterThanOrEqual(0);
        expect(place.y + place.height).toBeLessThanOrEqual((await placeOf(voices(page))).y);
      });
    });
  }
});
