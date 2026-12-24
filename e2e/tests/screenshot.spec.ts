import JSZip from 'jszip';
import { expect, test, type Page } from '../help/test.ts';
import { takePicture, thumbs } from '../help/feedback.ts';
import { picture } from '../help/picture.ts';
import { addBook, addBooks, card, firstWord, openBook, settled, turned } from '../help/reader.ts';

/*
 * The camera's picture beside the browser's own of the same moment. The page draws itself
 * (features/feedback/screenshot.ts), under the built app's real content policy.
 */

interface Box { x: number; y: number; width: number; height: number }

interface Seen {
  width: number;
  height: number;
  /** The share of the box that isn't the browser's own picture of it. */
  off: number;
  /** The share of the box that's dark, as words are on a light page. */
  dark: number;
}

const WHOLE = { x: 0, y: 0, width: Infinity, height: Infinity };

/** The dialog's screenshot against the browser's own, over a box of the page. */
function look(page: Page, real: Buffer, box: Box = WHOLE): Promise<Seen> {
  const shot = thumbs(page).first().locator('img');
  return shot.evaluate(async (img: HTMLImageElement, { own, box: part }) => {
    const load = async (src: string) => {
      const loaded = new Image();
      loaded.src = src;
      await loaded.decode();
      return loaded;
    };
    const taken = await load(img.src);
    const { naturalWidth: width, naturalHeight: height } = taken;
    const scale = width / innerWidth;
    const left = Math.round(part.x * scale);
    const top = Math.round(part.y * scale);
    const across = Math.min(width - left, Math.round(part.width * scale));
    const down = Math.min(height - top, Math.round(part.height * scale));
    const pixels = (from: HTMLImageElement) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(from, 0, 0, width, height);
      return context.getImageData(left, top, across, down).data;
    };
    const ours = pixels(taken);
    const theirs = pixels(await load(`data:image/png;base64,${own}`));
    let off = 0;
    let dark = 0;
    for (let i = 0; i < ours.length; i += 4) {
      const apart = [0, 1, 2].map((c) => Math.abs(ours[i + c] - theirs[i + c]));
      if (Math.max(...apart) > 64) off += 1;
      if (ours[i] < 100) dark += 1;
    }
    const all = ours.length / 4;
    return { width, height, off: off / all, dark: dark / all };
  }, { own: real.toString('base64'), box });
}

/** The page as the browser itself takes it, with the pointer where the camera's press leaves it. */
async function realPicture(page: Page): Promise<Buffer> {
  await page.getByRole('button', { name: 'Report bug' }).hover();
  await page.waitForTimeout(500);
  return page.screenshot();
}

/** A book of one chapter: words, a picture of its own, and one kept on a web site. */
async function bookWithPictures(): Promise<Buffer> {
  const zip = new JSZip();
  const words = '<p>The slow river carried small boats past the quiet town while people talked about rain.</p>';
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
<rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file('book.opf', `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">breader-pictures</dc:identifier>
<dc:title>Two Pictures</dc:title><dc:language>en</dc:language></metadata>
<manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
<item id="own" href="own.png" media-type="image/png"/></manifest>
<spine><itemref idref="one"/></spine></package>`);
  zip.file('own.png', picture(200, 120, 0));
  zip.file('one.xhtml', `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>
${words}<p><img src="own.png" alt="Own"/></p>${words}<p><img src="${ELSEWHERE}" alt="Elsewhere"/></p>${words}</body></html>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const ELSEWHERE = 'https://pictures.example/kept.png';

test('a book’s turned page comes out as it looks, and stays where it was', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  const place = await turned(page, () => page.keyboard.press('ArrowRight'));
  const real = await realPicture(page);
  await takePicture(page);
  const seen = await look(page, real);
  expect(seen).toMatchObject({ width: 1100, height: 760 });
  expect(seen.off).toBeLessThan(0.01);
  expect(seen.dark).toBeGreaterThan(0.02);
  expect(await firstWord(page)).toBe(place);
});

test('the sentence being read aloud is lit in it, with the words already said', async ({ page }) => {
  await addBook(page);
  await openBook(page);
  await settled(page);
  // As narration.ts lights them: two lights from the same letter.
  const lit = await page.evaluate(() => {
    // A book's colour is any of many, some near black.
    document.querySelector<HTMLElement>('.rd')!.style.setProperty('--book-mark', '#d00000');
    // Not the first words, whose big letter Safari leaves unlit.
    const words = document.createTreeWalker(document.querySelectorAll('.fv-flow p')[1], NodeFilter.SHOW_TEXT).nextNode()!;
    const upTo = (end: number) => {
      const range = document.createRange();
      range.setStart(words, 0);
      range.setEnd(words, end);
      return range;
    };
    CSS.highlights.set('narrate', new Highlight(upTo(24)));
    const said = new Highlight(upTo(8));
    said.priority = 1;
    CSS.highlights.set('narrate-said', said);
    const { x, y, width, height } = upTo(24).getClientRects()[0];
    return { x, y, width, height };
  });
  const real = await realPicture(page);
  await takePicture(page);
  const seen = await look(page, real, lit);
  expect(seen.off).toBeLessThan(0.02);
});

test('a picture its site keeps to itself is an empty box, and the rest is all there', async ({ page, context }) => {
  // A dark one, so its place can't be taken for empty.
  await context.route(ELSEWHERE, (route) => route.fulfill({ contentType: 'image/png', body: picture(200, 120, 0) }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a book' }).click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'two.epub', mimeType: 'application/epub+zip', buffer: await bookWithPictures() });
  await page.getByRole('button', { name: 'Add book' }).click();
  await page.getByRole('button', { name: /^Two Pictures, / }).click();
  const pictureNamed = (name: string) => page.locator('.fv-flow').getByRole('img', { name });
  for (const name of ['Own', 'Elsewhere']) {
    await expect.poll(() => pictureNamed(name).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(200);
  }
  const own = (await pictureNamed('Own').boundingBox())!;
  const elsewhere = (await pictureNamed('Elsewhere').boundingBox())!;
  const words = (await page.locator('.fv-flow p').last().boundingBox())!;

  const real = await realPicture(page);
  await takePicture(page);
  const ownSeen = await look(page, real, own);
  expect(ownSeen.off).toBeLessThan(0.02);
  expect(ownSeen.dark).toBeGreaterThan(0.5);
  expect((await look(page, real, elsewhere)).dark).toBe(0);
  // Below the box: still in their place, as the box is as big as the picture.
  const wordsSeen = await look(page, real, words);
  expect(wordsSeen.off).toBeLessThan(0.02);
  expect(wordsSeen.dark).toBeGreaterThan(0.02);
});

test('Arabic comes out in the same letters, which are the device’s own', async ({ page }) => {
  const line = 'كان النهر البطيء يحمل القوارب الصغيرة عبر المدينة الهادئة بينما تحدث الناس عن المطر والخبز. ';
  await page.goto('/');
  await page.getByRole('button', { name: 'Add a book' }).click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'river.txt', mimeType: 'text/plain', buffer: Buffer.from(Array(12).fill(line.repeat(4)).join('\n\n')) });
  await page.getByRole('button', { name: 'Add book' }).click();
  await page.getByRole('button', { name: /^river, /i }).click();
  await expect(page.locator('.fv-flow p').first()).toBeVisible();
  const real = await realPicture(page);
  await takePicture(page);
  const seen = await look(page, real);
  expect(seen.off).toBeLessThan(0.01);
  expect(seen.dark).toBeGreaterThan(0.02);
});

test('the library comes out as far down as it’s scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 500 });
  await addBooks(page, ['Paper Moons', 'Tin Roofs', 'Salt Roads', 'Low Tide', 'Far Hills', 'Slow Lantern']);
  const list = page.locator('.gallery');
  await list.evaluate((el) => { el.scrollTop = 180; });
  expect(await list.evaluate((el) => el.scrollTop)).toBe(180);
  const real = await realPicture(page);
  await takePicture(page);
  expect((await look(page, real)).off).toBeLessThan(0.01);
  expect(await list.evaluate((el) => el.scrollTop)).toBe(180);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

  test('it’s sharp, no longer than a picture may be, and without the menu it was asked for in', async ({ page }) => {
    await addBook(page);
    await expect(card(page)).toBeVisible();
    await page.waitForTimeout(500);
    const real = await page.screenshot();
    await page.getByRole('button', { name: /^Settings/ }).tap();
    await page.getByRole('button', { name: 'Screenshot a Bug' }).tap();
    await expect(thumbs(page)).toHaveCount(1);
    const seen = await look(page, real);
    expect(seen).toMatchObject({ width: 924, height: 2000 });
    expect(seen.off).toBeLessThan(0.02);
    expect(seen.dark).toBeGreaterThan(0.02);
  });
});
