import { randomUUID } from 'node:crypto';
import { expect, test } from '../help/test.ts';
import { addFromDevice, choose, dialog, giveFile, openFromSettings, pictureFile, send, sendAsSomeoneElse, sent, takePicture, thumbs } from '../help/feedback.ts';
import { openByKey } from '../help/key.ts';
import { libraryWith, makeSeries, pretendManga } from '../help/manga.ts';
import { addBook, openBook } from '../help/reader.ts';
import { devSettings } from '../stack/places.ts';

/* Request Feature / Report Bug: words, pictures, quick picks, and the camera button, sent to the real API. */

test.beforeEach(({ page }) => sendAsSomeoneElse(page));

test('words alone, with a quick pick set and another taken off again', async ({ page }) => {
  await page.goto('/');
  await openFromSettings(page);
  await expect(send(page)).toBeDisabled();
  await dialog(page).getByRole('textbox').fill('  Dark covers at night  ');
  await choose(page, 'Where', 'Library');
  await choose(page, 'What', 'Something new');
  await expect(dialog(page).getByRole('button', { name: 'What: Something new' })).toBeVisible();
  await choose(page, /^What/, 'Something new');
  await expect(dialog(page).getByRole('button', { name: 'What', exact: true })).toBeVisible();
  const asked = await sent(page);
  expect(asked).toMatchObject({ kind: 'feature', body: 'Dark covers at night', picks: { where: 'library' } });
  expect(asked.pictures).toBeUndefined();

  await openFromSettings(page);
  await expect(dialog(page).getByRole('textbox')).toHaveValue('');
  await expect(dialog(page).getByRole('button', { name: 'Where', exact: true })).toBeVisible();
  await expect(send(page)).toBeDisabled();
});

test('a picture alone; and pictures pasted, dropped, picked and taken off', async ({ page }) => {
  await page.goto('/');
  await openFromSettings(page);
  await addFromDevice(page, pictureFile(1), pictureFile(2));
  await expect(thumbs(page)).toHaveCount(2);
  await giveFile(page, 'paste', pictureFile(3));
  await expect(thumbs(page)).toHaveCount(3);
  await giveFile(page, 'drop', pictureFile(4));
  await expect(thumbs(page)).toHaveCount(4);
  await giveFile(page, 'paste', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(dialog(page).getByRole('alert')).toHaveText('“notes.txt” isn’t a picture.');
  await expect(thumbs(page)).toHaveCount(4);

  for (const left of [3, 2, 1]) {
    await dialog(page).getByRole('button', { name: 'Remove picture' }).first().click();
    await expect(thumbs(page)).toHaveCount(left);
  }
  await expect(dialog(page).getByRole('alert')).toBeHidden();
  const asked = await sent(page);
  expect(asked.body).toBe('');
  expect(asked.pictures).toHaveLength(1);

  await openFromSettings(page);
  await expect(thumbs(page)).toHaveCount(0);
});

test('the camera up top: one screenshot at a time, and a draft kept until it’s sent', async ({ page }) => {
  await addBook(page);
  await takePicture(page);
  await expect(dialog(page).getByRole('radio', { name: 'Report bug' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog(page).getByRole('button', { name: 'Where: Library' })).toBeVisible();
  await expect(dialog(page).getByRole('textbox')).toBeFocused();
  await page.keyboard.type('The page jumps');
  await choose(page, 'How often', 'Every time');
  await addFromDevice(page, pictureFile(1));
  await expect(thumbs(page)).toHaveCount(2);
  const first = await thumbs(page).first().locator('img').getAttribute('src');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();

  await openBook(page);
  await takePicture(page);
  await expect(thumbs(page)).toHaveCount(2);
  await expect(thumbs(page).first()).toHaveAccessibleName('Screenshot');
  expect(await thumbs(page).first().locator('img').getAttribute('src')).not.toBe(first);
  await expect(dialog(page).getByRole('textbox')).toHaveValue('The page jumps');
  await expect(dialog(page).getByRole('button', { name: 'Where: Reading' })).toBeVisible();
  const asked = await sent(page);
  expect(asked).toMatchObject({ kind: 'bug', body: 'The page jumps', picks: { where: 'reading', often: 'always' } });
  expect(asked.pictures).toHaveLength(2);
  // The book is still open, and has the keys again.
  await expect(page.getByRole('button', { name: 'Back to library' })).toBeAttached();
});

test('two quick presses of the camera take one picture, and one of Send sends once', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Report bug' }).dblclick();
  await expect(thumbs(page)).toHaveCount(1);
  let asks = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/v1/feedback') asks += 1; });
  await send(page).dblclick();
  await expect(dialog(page)).toBeHidden();
  expect(asks).toBe(1);
});

test('a bug from a manga says so', async ({ page, context }) => {
  const series = makeSeries('Far Series', 2, 3);
  await pretendManga(context, series);
  const { key } = await libraryWith(page, series);
  await openByKey(page, key);
  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: /^Far Series, / }).click();
  await page.getByRole('img', { name: 'Page 1' }).waitFor();
  await takePicture(page);
  await expect(dialog(page).getByRole('button', { name: 'Where: Manga' })).toBeVisible();
});

test('a series’ own page has the camera too', async ({ page, context }) => {
  const series = makeSeries('Far Series', 2, 3);
  await pretendManga(context, series);
  const { key } = await libraryWith(page, series);
  await openByKey(page, key);
  await page.getByRole('radio', { name: 'Manga' }).click();
  await page.getByRole('button', { name: 'Edit Far Series' }).click();
  await page.getByRole('button', { name: 'Chapters' }).click();
  const own = page.getByRole('main', { name: 'Far Series' });
  await takePicture(page, own);
  await expect(dialog(page).getByRole('button', { name: 'Where: Browse' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(own).toBeVisible();
});

test('by keyboard: the picks, a picture large, and Escape closing the top thing alone', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await takePicture(page);
  const focused = page.locator(':focus');

  await dialog(page).getByRole('button', { name: 'What', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(focused).toHaveAccessibleName('Looks wrong');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(focused).toHaveAccessibleName('What: Slow');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: 'Slow' })).toHaveAttribute('aria-checked', 'true');
  await expect(focused).toHaveAccessibleName('Slow');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(focused).toHaveAccessibleName('What: Slow');
  // Long enough for the dialog to have gone, had it closed too.
  await page.waitForTimeout(600);
  await expect(dialog(page)).toBeVisible();

  await thumbs(page).first().focus();
  await page.keyboard.press('Enter');
  const large = page.getByRole('dialog', { name: 'Picture' });
  await expect(large).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(large).toBeHidden();
  await expect(focused).toHaveAccessibleName('Screenshot');

  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  // The book under it stays open.
  await expect(page).toHaveURL(/#\/read\//);
});

test('what doesn’t send stays, and says why', async ({ page, context }) => {
  await page.goto('/');
  await takePicture(page);
  await dialog(page).getByRole('textbox').fill('No line here');
  await context.setOffline(true);
  await send(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText('Can’t reach Breader. Try again in a minute.');
  await expect(dialog(page).getByRole('textbox')).toHaveValue('No line here');
  await expect(thumbs(page)).toHaveCount(1);
  await context.setOffline(false);
  expect((await sent(page)).pictures).toHaveLength(1);
});

test('the admin page shows the bug, its picks and its picture, large on a tap', async ({ page }) => {
  await page.goto('/');
  await takePicture(page);
  const words = `Bug ${randomUUID()}`;
  await dialog(page).getByRole('textbox').fill(words);
  await choose(page, 'What', 'Looks wrong');
  await sent(page);
  await page.evaluate((token) => sessionStorage.setItem('breader.admin', token), devSettings().ADMIN_TOKEN);
  await page.goto('/admin.html?part=feedback');
  const row = page.getByRole('listitem').filter({ hasText: words });
  await expect(row).toContainText('Bug');
  await expect(row).toContainText('Library');
  await expect(row).toContainText('Looks wrong');
  await row.getByRole('button', { name: 'Picture 1' }).click();
  const large = page.getByRole('dialog', { name: 'Picture' }).locator('img');
  await expect.poll(() => large.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(500);
});

test.describe('with motion', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' } });

  test('the picture flies into its place and nothing is left over the page', async ({ page }) => {
    await page.goto('/');
    await takePicture(page);
    await expect(page.locator('.fb-fly, .fb-flash')).toHaveCount(0);
    await expect(thumbs(page).first().locator('img')).toHaveCSS('opacity', '1');
  });

  test('two quick presses of the camera flash once', async ({ page }) => {
    await page.goto('/');
    const flashes = await page.evaluateHandle(() => {
      const seen = { count: 0 };
      new MutationObserver((changes) => {
        const added = changes.flatMap((change) => [...change.addedNodes]);
        seen.count += added.filter((node) => (node as Element).className === 'fb-flash').length;
      }).observe(document.body, { childList: true });
      return seen;
    });
    await page.getByRole('button', { name: 'Report bug' }).dblclick();
    await expect(thumbs(page)).toHaveCount(1);
    await expect(page.locator('.fb-fly, .fb-flash')).toHaveCount(0);
    expect((await flashes.jsonValue()).count).toBe(1);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('the camera is in Settings, and in a book up top, and no keyboard comes up', async ({ page }) => {
    await addBook(page);
    await expect(page.getByRole('button', { name: 'Report bug' })).toBeHidden();
    await page.getByRole('button', { name: /^Settings/ }).tap();
    await page.getByRole('button', { name: 'Screenshot a Bug' }).tap();
    await expect(thumbs(page)).toHaveCount(1);
    await expect(dialog(page).getByRole('button', { name: 'Where: Library' })).toBeVisible();
    await expect(dialog(page).getByRole('textbox')).not.toBeFocused();
    await expect(page.locator('.acct-menu')).toHaveCount(0);
    await dialog(page).getByRole('button', { name: 'Cancel' }).tap();
    await expect(dialog(page)).toBeHidden();

    await openBook(page);
    await page.getByRole('button', { name: 'Appearance' }).tap();
    await expect(page.getByRole('button', { name: 'Screenshot a Bug' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Report bug' }).tap();
    await expect(thumbs(page)).toHaveCount(1);
    await expect(dialog(page).getByRole('button', { name: 'Where: Reading' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Appearance' })).toHaveCount(0);
  });
});
