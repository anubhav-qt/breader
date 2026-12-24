import { expect, test, type BrowserContext, type Page } from '../help/test.ts';
import { addBook, card, firstWord, later, onScreen, openBook, settled, toLibrary, turned, withClock } from '../help/reader.ts';

/** Waits until `look` gives the same answer twice. */
async function unmoving(look: () => Promise<string>) {
  let last = '';
  await expect.poll(async () => {
    const now = await look();
    const still = now === last;
    last = now;
    return still;
  }, { intervals: [150] }).toBe(true);
}

const next = (page: Page) => page.keyboard.press('ArrowRight');
/** The search's button in the reader's top line: a wide screen has it, a small one searches in Contents. */
const magnifier = (page: Page) => page.getByRole('button', { name: 'Search the book' });

test('a new reader adds a book and turns its pages by key and by the page’s edge', async ({ page }) => {
  await withClock(page);
  await addBook(page);
  await expect(card(page)).toHaveAccessibleName(/Not started/);
  await openBook(page);
  const first = await settled(page);
  expect(first).toBe('c1p1s1');

  /** Turns a page once there's been time to read it. */
  const read = async (turn: () => Promise<unknown>) => {
    await later(page, 30);
    return turned(page, turn);
  };
  const second = await read(() => next(page));
  const third = await read(() => page.getByRole('button', { name: 'Next page' }).click());
  expect(await read(() => page.keyboard.press('ArrowLeft'))).toBe(second);
  expect(await read(() => page.getByRole('button', { name: 'Previous page' }).click())).toBe(first);

  // The second chapter comes after the first one's last page.
  await read(() => next(page));
  expect(await read(() => next(page))).toBe(third);
  await expect(async () => {
    await read(() => next(page));
    expect(await firstWord(page)).toMatch(/^c2/);
  }).toPass({ intervals: [0], timeout: 20_000 });

  await toLibrary(page);
  await expect(card(page)).toHaveAccessibleName(/[1-9]\d?%/);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  type Swipe = (from: number, to: number) => Promise<void>;
  const Y = 400;
  const PARTS = [0.3, 0.6, 1];

  /** A finger drawn across the page, as quickly as a flick. */
  async function chromeFinger(context: BrowserContext, page: Page): Promise<Swipe> {
    const touch = await context.newCDPSession(page);
    return async (from, to) => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: Y }] });
      for (const part of PARTS) {
        const x = from + (to - from) * part;
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Y }] });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
  }

  /** The same in Safari's engine, which takes no finger from outside: the page is told of one, all at once. */
  function safariFinger(page: Page): Swipe {
    return (from, to) => page.locator('.rd-stage').evaluate((stage, { along, y }) => {
      const tell = (type: string, x: number, down: boolean) => {
        const finger = { identifier: 1, clientX: x, clientY: y };
        const touches = down ? [finger] : [];
        stage.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches, changedTouches: [finger] }));
      };
      tell('touchstart', along[0], true);
      for (const x of along.slice(1)) tell('touchmove', x, true);
      tell('touchend', along[along.length - 1], false);
    }, { along: [0, ...PARTS].map((part) => from + (to - from) * part), y: Y });
  }

  test('a swipe turns the page, one the other way turns it back, and quick ones all count', async ({ page, context, browserName }) => {
    await addBook(page);
    await openBook(page);
    const first = await settled(page);
    const swipe = browserName === 'webkit' ? safariFinger(page) : await chromeFinger(context, page);
    await turned(page, () => swipe(320, 80));
    const third = await turned(page, () => swipe(320, 80));
    await turned(page, () => swipe(80, 320));
    expect(await turned(page, () => swipe(80, 320))).toBe(first);

    // The second begins while the first's turn still moves.
    await swipe(320, 80);
    await swipe(320, 80);
    await expect.poll(() => firstWord(page)).toBe(third);
  });

  /** How far the words are from the screen's left edge, and how wide their column is. */
  const column = (page: Page) => page.evaluate(() => {
    const words = document.querySelector('.fv-flow p')!.getClientRects()[0];
    const view = document.querySelector('.fv-view')!.getBoundingClientRect();
    const padding = parseFloat(getComputedStyle(document.querySelector('.fv-view')!).paddingLeft);
    return { left: Math.round(view.left + padding), width: Math.round(words.width) };
  });

  test('each margin gives the words a width of its own, at the same place, and is kept', async ({ page }) => {
    await addBook(page);
    await openBook(page);
    await settled(page);
    let place = '';
    for (let i = 0; i < 3; i += 1) place = await turned(page, () => next(page));

    await page.getByRole('button', { name: 'Appearance' }).tap();
    const margins = [
      { name: 'Medium margins', left: 24, width: 342 },
      { name: 'Wide margins', left: 40, width: 310 },
      { name: 'Narrow margins', left: 12, width: 366 },
      { name: 'Wide margins', left: 40, width: 310 },
    ];
    for (const { name, left, width } of margins) {
      const choice = page.getByRole('radio', { name });
      await choice.tap();
      await expect(choice).toBeChecked();
      await expect.poll(() => column(page)).toEqual({ left, width });
      expect(await onScreen(page, place)).toBe(true);
    }

    await page.reload();
    await expect.poll(() => firstWord(page)).not.toBeNull();
    expect(await column(page)).toEqual({ left: 40, width: 310 });
    await expect.poll(() => onScreen(page, place)).toBe(true);
  });

  test('the search is in Contents: over the chapters while it finds, and they come back', async ({ page }) => {
    await addBook(page);
    await openBook(page);
    await settled(page);
    await expect(magnifier(page)).toBeHidden();

    const contents = page.getByRole('dialog', { name: 'Contents' });
    const field = contents.getByRole('searchbox', { name: 'Words to find' });
    const chapter = contents.getByRole('button', { name: /^Chapter 2/ });
    const open = async () => {
      await page.getByRole('button', { name: /^Contents/ }).tap();
      // A tap in a box still opening can end outside it.
      await unmoving(() => contents.evaluate((box) => getComputedStyle(box).clipPath));
    };
    await open();
    await expect(chapter).toBeVisible();
    await expect(field).not.toBeFocused();

    /** Its words are said in one place alone. */
    const found = async (word: string) => {
      await expect(contents.getByRole('status')).toHaveText('1 place');
      await expect(contents.locator('.fd-item b')).toHaveText(word);
    };
    await field.tap();
    await field.pressSequentially('c3p1s2');
    await found('c3p1s2');
    await expect(chapter).toBeHidden();
    await contents.getByRole('button', { name: 'Clear' }).tap();
    await expect(chapter).toBeVisible();
    await expect(field).toHaveValue('');

    await field.pressSequentially('c3p1s2');
    await found('c3p1s2');
    await contents.getByRole('button', { name: /c3p1s2/ }).tap();
    await expect(contents).toBeHidden();
    await expect.poll(() => onScreen(page, 'c3p1s2')).toBe(true);

    // Opened again, it's on the chapters, last time's words waiting: a tap shows their places, and typing takes their place.
    await open();
    await expect(chapter).toBeVisible();
    await expect(field).toHaveValue('c3p1s2');
    await field.tap();
    await found('c3p1s2');
    await page.keyboard.type('c4p2s1');
    await found('c4p2s1');

    // Turned on its side, the words typed stay; the magnifier is up top there.
    await page.setViewportSize({ width: 780, height: 390 });
    await expect(magnifier(page)).toBeVisible();
    await found('c4p2s1');
  });
});

test('on a wide screen the search is up top, and Contents has none', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  await page.getByRole('button', { name: /^Contents/ }).click();
  await expect(page.getByRole('dialog', { name: 'Contents' }).getByRole('button', { name: /^Chapter 2/ })).toBeVisible();
  const field = page.getByRole('searchbox');
  await expect(field).toBeHidden();

  // A phone held sideways, turned upright and back: the words typed stay.
  await page.setViewportSize({ width: 390, height: 780 });
  await field.fill('c4p2s1');
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(magnifier(page)).toBeVisible();
  await expect(field).toHaveValue('c4p2s1');
  await field.fill('');
  await page.keyboard.press('Escape');

  await magnifier(page).click();
  const search = page.getByRole('dialog', { name: 'Search the book' });
  await expect(search.getByRole('searchbox')).toBeFocused();
  await page.keyboard.type('c2p1s1');
  await expect(search.getByRole('status')).toHaveText('1 place');
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  await expect.poll(() => onScreen(page, 'c2p1s1')).toBe(true);
});

test('a book opens at the same words after a reload, and after the letters grow', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  let place = '';
  for (let i = 0; i < 4; i += 1) place = await turned(page, () => next(page));

  await page.reload();
  await expect.poll(() => firstWord(page)).toBe(place);

  await page.getByRole('button', { name: 'Appearance' }).click();
  for (let i = 0; i < 3; i += 1) await page.getByRole('button', { name: 'Larger text' }).click();
  await page.keyboard.press('Escape');
  await settled(page);
  expect(await onScreen(page, place)).toBe(true);

  await page.reload();
  await expect.poll(() => onScreen(page, place)).toBe(true);
});

/** When this browser's one book was last read, as kept here: the later of two devices' places wins by it. */
const lastRead = (page: Page) => page.evaluate(() => new Promise<number>((resolve) => {
  const opening = indexedDB.open('breader');
  opening.onsuccess = () => {
    const db = opening.result;
    const asked = db.transaction('kv').objectStore('kv').get('reads');
    asked.onsuccess = () => {
      const [read] = Object.values(asked.result as Record<string, { lastOpened: number }>);
      db.close();
      resolve(read.lastOpened);
    };
  };
}));

test('a book opens at the same words when its font comes after it, and isn’t read anew by that', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  let place = '';
  for (let i = 0; i < 2; i += 1) place = await turned(page, () => next(page));

  // Places are saved a moment after the turn.
  await page.waitForTimeout(1000);
  const readAt = await lastRead(page);

  let letFontCome = () => {};
  const fontMayCome = new Promise<void>((resolve) => { letFontCome = resolve; });
  await page.route(/Dongle.*\.woff2$/, async (route) => {
    await fontMayCome;
    await route.continue();
  });
  await page.reload({ waitUntil: 'commit' });
  // In the stand-in font, the page that has those words starts earlier.
  await expect.poll(() => firstWord(page)).not.toBeNull();
  expect(await settled(page)).not.toBe(place);
  letFontCome();
  await expect.poll(() => firstWord(page)).toBe(place);
  await page.waitForTimeout(1000);
  expect(await lastRead(page)).toBe(readAt);

  await turned(page, () => next(page));
  await expect.poll(() => lastRead(page)).toBeGreaterThan(readAt);
});

for (const width of [1100, 375]) {
  test(`the toast after a jump covers none of the page’s words, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await withClock(page);
    await addBook(page);
    await openBook(page);
    for (let i = 0; i < 4; i += 1) {
      await later(page, 30);
      await turned(page, () => page.keyboard.press('ArrowRight'));
    }
    await page.keyboard.press('End');
    await page.getByRole('button', { name: /^Contents/ }).click();
    await page.getByRole('button', { name: /^Chapter 4/ }).last().click();
    await expect.poll(() => firstWord(page)).toMatch(/^c4/);
    await later(page, 5);
    await page.keyboard.press('Escape');
    await openBook(page);
    await settled(page);
    const goBack = page.getByRole('button', { name: 'Go back' });
    await expect(goBack).toBeVisible();
    // Once it has stopped moving in.
    await expect.poll(async () => {
      const toast = await page.locator('.rd-toast .toast').boundingBox();
      const words = await page.locator('.fv-flow h1, .fv-flow h2').last().boundingBox();
      return toast!.y >= 0 && toast!.y + toast!.height <= words!.y;
    }).toBe(true);
    await goBack.click();
    await expect(goBack).toBeHidden();
    expect(await firstWord(page)).toMatch(/^c[1-3]/);
  });
}

test('a long name with no spaces leaves Add book in the window', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Paste text' }).click();
  const box = page.getByRole('dialog');
  await box.getByLabel('Text').fill('a'.repeat(200));
  await box.getByRole('button', { name: 'Continue' }).click();
  const add = box.getByRole('button', { name: 'Add book' });
  await expect(add).toBeVisible();
  const right = async (what: typeof box) => {
    const at = await what.boundingBox();
    return at!.x + at!.width;
  };
  expect(await right(add)).toBeLessThan(await right(box));
});
