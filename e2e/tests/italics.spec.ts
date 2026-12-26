import { addBook, openBook } from '../help/reader.ts';
import { expect, test, type Page } from '../help/test.ts';

/* Words in italics lean out over the space after them. Lit in Immersive, their lean is lit too, not cut off. */

/** Every word ends in an f, which leans the most. */
const OPENING = `<p><em>${'Half of half of '.repeat(8)}half.</em></p>`;

type Lights = { get: (name: string) => Iterable<Range> | undefined };

/** Lights the words at the reader's pace, with no voice, and pauses a few words in. */
async function lightAFewWords(page: Page) {
  await page.getByRole('radio', { name: 'Immersive' }).click();
  await page.getByRole('dialog', { name: 'Immersive' }).getByRole('radio', { name: 'Read' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Begin', exact: true }).click();
  await page.getByRole('button', { name: 'From the top' }).click();
  await expect.poll(() => wordsSaid(page)).toBeGreaterThan(2);
  await page.keyboard.press('Space');
}

const wordsSaid = (page: Page) => page.evaluate(() => {
  const [said] = (CSS as unknown as { highlights: Lights }).highlights.get('narrate-said') ?? [];
  if (!said) return 0;
  return said.toString().split(' ').length;
});

/** The top half of the space after the last word said: only that word's lean is in it. */
const spaceAfterSaid = (page: Page) => page.evaluate(() => {
  const [said] = (CSS as unknown as { highlights: Lights }).highlights.get('narrate-said')!;
  const space = document.createRange();
  space.setStart(said.endContainer, said.endOffset);
  space.setEnd(said.endContainer, said.endOffset + 1);
  const { left, top, width, height } = space.getBoundingClientRect();
  return { x: Math.ceil(left), y: top, width: Math.floor(width), height: height / 2 };
});

/** How many of a picture's dots are red. */
const redDots = (page: Page, picture: Buffer) => page.evaluate(async (bytes) => {
  const drawn = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  const pen = new OffscreenCanvas(drawn.width, drawn.height).getContext('2d')!;
  pen.drawImage(drawn, 0, 0);
  const { data } = pen.getImageData(0, 0, drawn.width, drawn.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [red, green] = data.slice(i, i + 2);
    if (red - green > 60) count += 1;
  }
  return count;
}, [...picture]);

test('a word in italics is lit to the end of its lean', async ({ page }) => {
  await addBook(page, { opening: OPENING });
  await openBook(page);
  // A book's own colour may be close to grey.
  await page.locator('.rd').evaluate((rd: HTMLElement) => rd.style.setProperty('--book-mark', 'red'));
  await lightAFewWords(page);
  const space = await page.screenshot({ clip: await spaceAfterSaid(page) });
  expect(await redDots(page, space)).toBeGreaterThan(5);
});
