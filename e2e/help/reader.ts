import { expect, type Page } from './test.ts';
import { BOOK_TITLE, makeEpub } from './book.ts';

/** Adds the test's book from the empty library's own button, as a new reader would. */
export async function addBook(page: Page, made: Parameters<typeof makeEpub>[0] = {}) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a book' }).click();
  const file = { name: 'river.epub', mimeType: 'application/epub+zip', buffer: await makeEpub(made) };
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.getByRole('button', { name: 'Add book' }).click();
  await expect(card(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Adds books by these titles, all at once. */
export async function addBooks(page: Page, titles: string[]) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a book' }).click();
  const files = [];
  for (const title of titles) {
    files.push({ name: `${title}.epub`, mimeType: 'application/epub+zip', buffer: await makeEpub({ chapters: 1, title }) });
  }
  await page.locator('input[type=file]').first().setInputFiles(files);
  await page.getByRole('button', { name: `Add ${titles.length} books` }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** The book's card in the library, which says its name and how far it's read. */
export const card = (page: Page) => page.getByRole('button', { name: new RegExp(`^${BOOK_TITLE}, `) });

/** Lets the page's clock be moved on, as only pages stayed on for a while count as read. */
export async function withClock(page: Page) {
  await page.addInitScript(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + Number(sessionStorage.getItem('ahead') ?? 0);
  });
}
export async function later(page: Page, seconds: number) {
  await page.evaluate((s) => {
    const ahead = Number(sessionStorage.getItem('ahead') ?? 0);
    sessionStorage.setItem('ahead', String(ahead + s * 1000));
  }, seconds);
}

export async function openBook(page: Page) {
  await card(page).click();
  await expect.poll(() => firstWord(page)).not.toBeNull();
}

export async function toLibrary(page: Page) {
  await page.getByRole('button', { name: 'Back to library' }).click();
  await expect(page.getByRole('tablist', { name: 'Library' })).toBeVisible();
}

/** Every sentence on the screen, by the word it starts with ("c2p5s3"). */
function wordsShown(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const flow = document.querySelector('.fv-flow');
    const view = document.querySelector('.fv-view')?.getBoundingClientRect();
    if (!flow || !view) return [];
    const shown: string[] = [];
    const texts = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      for (const word of text.data.matchAll(/c\d+p\d+s\d+/g)) {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        const at = range.getBoundingClientRect();
        const across = at.left >= view.left - 1 && at.right <= view.right + 1;
        const down = at.top >= view.top - 1 && at.bottom <= view.bottom + 1;
        if (across && down) shown.push(word[0]);
      }
    }
    return shown;
  });
}

/** The first sentence on the screen; null while there's no page yet. */
export async function firstWord(page: Page): Promise<string | null> {
  const [first] = await wordsShown(page);
  return first ?? null;
}

/** Whether a sentence is on the screen: once the letters grow, the page a place is on may start earlier. */
export async function onScreen(page: Page, word: string): Promise<boolean> {
  return (await wordsShown(page)).includes(word);
}

/** Turns a page with `turn` and waits until another is there; gives its first sentence. */
export async function turned(page: Page, turn: () => Promise<unknown>): Promise<string> {
  const before = await firstWord(page);
  await turn();
  await expect.poll(() => firstWord(page)).not.toBe(before);
  return settled(page);
}

/** The first sentence once the page has stopped moving. */
export async function settled(page: Page): Promise<string> {
  let last = await firstWord(page);
  await expect.poll(async () => {
    const now = await firstWord(page);
    const still = now !== null && now === last;
    last = now;
    return still;
  }, { intervals: [150] }).toBe(true);
  return last!;
}
