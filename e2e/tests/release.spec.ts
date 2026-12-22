import { expect, test, type Page } from '../help/test.ts';

/* A page that opens as a release goes out names the old build's styles, which the site no longer has. */

/** The styles this page starts with. Those of pieces loaded later aren't in it. */
async function stylesOf(page: Page, address: string): Promise<string[]> {
  const answer = await page.request.get(address);
  const html = await answer.text();
  return html.match(/\/assets\/[\w-]+\.css/g) ?? [];
}

/** Opens a page whose styles are gone, answered as the site does, for its first few opens. */
async function openWithoutStyles(page: Page, address: string, opens: number) {
  const styles = await stylesOf(page, address);
  expect(styles).not.toEqual([]);
  const seen = { opens: 0 };
  page.on('request', (request) => {
    if (request.isNavigationRequest()) seen.opens += 1;
  });
  for (const file of styles) {
    await page.route(`**${file}`, async (route) => {
      if (seen.opens > opens) await route.continue();
      else await route.fulfill({ status: 404, contentType: 'text/html', body: '<p>Not found</p>' });
    });
  }
  // The page may load again before it's done.
  await page.goto(address, { waitUntil: 'commit' });
  return seen;
}

/** The app's styles take away the browser's own margin around a page. */
const styled = (page: Page) => expect(page.locator('body')).toHaveCSS('margin', '0px');

for (const [name, address] of [['the app', '/'], ['the admin page', '/admin.html']]) {
  test(`${name} loads again when its styles are gone, and shows with them`, async ({ page }) => {
    const seen = await openWithoutStyles(page, address, 1);
    await styled(page);
    expect(seen.opens).toBe(2);
  });
}

test('the app loads again only once when its styles stay gone', async ({ page }) => {
  const seen = await openWithoutStyles(page, '/', Infinity);
  await expect.poll(() => seen.opens).toBe(2);
  await expect(page.getByRole('button', { name: 'Add a book' })).toBeVisible();
  // Time for another reload, were there one.
  await page.waitForTimeout(2000);
  expect(seen.opens).toBe(2);
});
