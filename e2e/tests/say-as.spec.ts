import { HONORIFICS } from '../../shared/src/honorifics.ts';
import { expect, test, type Page } from '../help/test.ts';
import { addBook, openBook } from '../help/reader.ts';

/* A word tapped while a voice reads, to change how it's said: a name and its "-san" are two words. */

const OPENING = `<p>It rained. “Ayanokoji-san, wait,” said a well-known voice in San Francisco.</p>
<p>Then <i>Horikita</i>-san left.</p>`;

// One at a time: each has a voice working, which takes the machine.
test.describe.configure({ mode: 'default' });

test.beforeEach(async ({ page }) => {
  // The voice itself runs here, started afresh for each test.
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function told(this: Worker, message: { type?: string; text?: string }, ...rest: unknown[]) {
      if (message?.type === 'say') said.push(message.text ?? '');
      Reflect.apply(send, this, [message, ...rest]);
    };
  });
});

/** The reader's list, as it's kept. */
const kept = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('breader.reader.v1') ?? '{}') as { sayAs?: object }).sayAs ?? {});

/** What the voice was given to say. */
const said = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said.join('\n'));

/** Opens a book in `lang`, as its reader said, and has it read aloud. */
async function listen(page: Page, { lang = 'en', opening = OPENING } = {}) {
  await addBook(page, { opening });
  await openBook(page);
  const book = page.url().split('/').at(-1)!;
  await page.evaluate(([id, code]) => localStorage.setItem('breader.bookLang.v2', JSON.stringify({ [id]: code })), [book, lang]);
  await page.reload();
  await page.getByRole('button', { name: 'Read aloud' }).click();
  // Safari doesn't say what connection it's on, so there the voice's download is asked about.
  const download = page.getByRole('button', { name: /^Download .* and read$/ });
  await expect(download.or(pause(page))).toBeVisible();
  if (await download.isVisible()) {
    await download.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await reading(page);
}

const pause = (page: Page) => page.getByRole('button', { name: 'Pause the voice' });
const reading = (page: Page) => expect(pause(page)).toBeVisible();

/** A point on some letters in the book, this far across them. */
function pointOn(page: Page, letters: string, inside: string, across: number) {
  return page.evaluate(({ part, whole, share }) => {
    const block = [...document.querySelectorAll('.fv-flow p')].find((p) => p.textContent!.includes(whole))!;
    const from = block.textContent!.indexOf(whole) + whole.indexOf(part);
    const range = document.createRange();
    const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let before = 0;
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      const start = from - before;
      const end = start + part.length;
      if (start >= 0 && start < text.length) range.setStart(text, start);
      if (end > 0 && end <= text.length) range.setEnd(text, end);
      before += text.length;
    }
    const box = range.getBoundingClientRect();
    return { x: box.x + box.width * share, y: box.y + box.height / 2 };
  }, { part: letters, whole: inside, share: across });
}

/** Taps some letters, in their middle unless it says how far across. */
async function tap(page: Page, letters: string, inside: string, across = 0.5) {
  const { x, y } = await pointOn(page, letters, inside, across);
  await page.mouse.click(x, y);
}

const card = (page: Page) => page.getByRole('dialog', { name: /^How to say/ });
const field = (page: Page) => card(page).getByRole('textbox', { name: 'Say it as' });

/** The card is about this alone, which is all that's lit. */
async function asksAbout(page: Page, word: string) {
  await expect(page.getByRole('dialog', { name: `How to say ${word}`, exact: true })).toBeVisible();
  const lit = await page.evaluate(() => {
    const marks = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('say-as');
    return [...marks ?? []].map(String);
  });
  expect(lit).toEqual([word]);
}

async function press(page: Page, name: string) {
  await card(page).getByRole('button', { name }).click();
  await expect(card(page)).toBeHidden();
  await reading(page);
}

test('“-san” is asked about and kept alone, apart from the name before it', async ({ page }) => {
  await listen(page);
  await tap(page, '-san', 'Ayanokoji-san');
  await asksAbout(page, '-san');
  await field(page).fill('sahn');
  await press(page, 'Save');
  await expect.poll(() => said(page)).toContain('Ayanokoji sahn, wait');
  expect(await said(page)).toContain('San Francisco');

  await tap(page, 'a', '-san');
  await asksAbout(page, '-san');
  await expect(field(page)).toHaveValue('sahn');
  await press(page, 'Cancel');

  // The hyphen is the ending's, and it's the same one after a name in italics.
  await tap(page, '-', '-san left');
  await asksAbout(page, '-san');
  await expect(field(page)).toHaveValue('sahn');
  await press(page, 'Cancel');

  for (const name of ['Ayanokoji', 'Horikita']) {
    await tap(page, name, `${name}-san`);
    await asksAbout(page, name);
    await expect(field(page)).toHaveValue(name);
    await press(page, 'Cancel');
  }
  await tap(page, 'j', 'ji-san');
  await asksAbout(page, 'Ayanokoji');
  await press(page, 'Cancel');
  // The far side of a name's last letter, where the browser puts the caret after it.
  await tap(page, 'i', 'i-san', 0.8);
  await asksAbout(page, 'Ayanokoji');
  await press(page, 'Cancel');
  await tap(page, 'well', 'well-known');
  await asksAbout(page, 'well-known');
  await press(page, 'Cancel');
  await tap(page, 'San', 'San Francisco');
  await asksAbout(page, 'San');
  await expect(field(page)).toHaveValue('San');
});

test('the field starts with how “-san” is said now, and only another way is kept', async ({ page }) => {
  await listen(page);
  await tap(page, '-san', 'Ayanokoji-san');
  await expect(field(page)).toHaveValue(HONORIFICS.san);
  await press(page, 'Save');
  expect(await kept(page)).toEqual({});

  await tap(page, '-san', 'Ayanokoji-san');
  await field(page).fill('san');
  await field(page).press('Enter');
  await reading(page);
  expect(await kept(page)).toEqual({ '-san': 'san' });
  await expect.poll(() => said(page)).toContain('Ayanokoji san, wait');

  await tap(page, '-san', 'Ayanokoji-san');
  await expect(field(page)).toHaveValue('san');
  await field(page).fill('   ');
  await expect(card(page).getByRole('button', { name: 'Preview' })).toBeDisabled();
  await press(page, 'Save');
  expect(await kept(page)).toEqual({});
});

test('in a French book, “-san” starts without its hyphen, and saved as it is keeps nothing', async ({ page }) => {
  await listen(page, { lang: 'fr' });
  await tap(page, '-san', 'Ayanokoji-san');
  await asksAbout(page, '-san');
  await expect(field(page)).toHaveValue('san');
  await press(page, 'Save');
  expect(await kept(page)).toEqual({});
});

test('selected by hand, “san” after a name is the ending, and the whole name is itself', async ({ page }) => {
  await listen(page);
  const select = async (letters: string, inside: string) => {
    await page.evaluate(([part, whole]) => {
      const text = [...document.querySelectorAll('.fv-flow p')].find((p) => p.textContent!.includes(whole))!.firstChild as Text;
      const from = text.data.indexOf(whole) + whole.lastIndexOf(part);
      document.getSelection()!.setBaseAndExtent(text, from, text, from + part.length);
    }, [letters, inside]);
  };
  const picks = [
    ['san', 'Ayanokoji-san', '-san'],
    ['-san', 'Ayanokoji-san', '-san'],
    ['-san,', 'Ayanokoji-san,', '-san'],
    ['an', 'Ayanokoji-san', 'an'],
    ['Ayanokoji-san', 'Ayanokoji-san', 'Ayanokoji-san'],
    ['San', 'San Francisco', 'San'],
  ];
  for (const [letters, inside, word] of picks) {
    await select(letters, inside);
    await expect(page.getByRole('dialog', { name: `How to say ${word}`, exact: true })).toBeVisible();
    await press(page, 'Cancel');
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a tap on either half of “-san” cut by a line’s end lights both, with the card by them', async ({ page }) => {
    // Names enough that some have their "-" at a line's end and "san" on the next.
    const names = Array.from({ length: 20 }, (_, i) => `${'o'.repeat(1 + (i % 7))} Kiyotaka-san`).join(' ');
    await listen(page, { opening: `<blockquote><p>c0p0s0 ${names}.</p></blockquote>` });
    const cut = await page.evaluate(() => {
      const text = [...document.querySelectorAll('.fv-flow p')].find((p) => p.textContent!.includes('Kiyotaka'))!.firstChild as Text;
      const letter = (at: number) => {
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      for (const found of text.data.matchAll(/-san/g)) {
        const [hyphen, end] = [letter(found.index), letter(found.index + 3)];
        // A tap by the page's edge turns it.
        const onWords = [hyphen, end].every(({ x, y }) => document.elementFromPoint(x, y)?.closest('.fv-flow'));
        if (hyphen.y < end.y && onWords) return [hyphen, end];
      }
      return [];
    });
    expect(cut).toHaveLength(2);
    for (const { x, y } of cut) {
      await page.touchscreen.tap(x, y);
      await asksAbout(page, '-san');
      const box = (await card(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
      expect(box.y).toBeGreaterThan(cut[1].y);
      expect(box.y).toBeLessThan(cut[1].y + 60);
      await press(page, 'Cancel');
    }
  });

  test('the card of a word low on the page is over the controls it reaches', async ({ page }) => {
    await listen(page);
    const controls = (await page.getByRole('group', { name: 'Play' }).boundingBox())!;
    // The lowest line whose card opens under it.
    let reached = 0;
    for (let y = controls.y - 10; reached < y; y -= 15) {
      await page.touchscreen.tap(188, y);
      if (!await card(page).isVisible()) continue;
      const box = (await card(page).boundingBox())!;
      if (box.y > y) reached = box.y + box.height;
      await press(page, 'Save');
    }
    expect(reached).toBeGreaterThan(controls.y + 50);
  });
});
