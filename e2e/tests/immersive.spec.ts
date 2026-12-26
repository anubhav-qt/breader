import { printOf, type AiCastResponse, type AiStatus, type AiVoicesResponse } from '../../shared/src/ai.ts';
import { chapterWords, CHAPTERS } from '../help/book.ts';
import { addBook, openBook } from '../help/reader.ts';
import { expect, test, type Page } from '../help/test.ts';

/* Immersive with a voice: the page is the reader's alone while it reads, whoever in the book speaks next. */

const MADE = '2026-12-24T00:00:00.000Z';
const READY: AiStatus = { made: MADE, revisit: false, voices: true, music: false, done: ['marks', 'music', 'notes'], now: [] };

/** Who speaks in the first chapter, their voice, and the one line they say. */
const SPEAKERS = [
  { key: 0, voice: 'harper', g: 'F', paragraph: 2, line: 2 },
  { key: 1, voice: 'alfie', g: 'M', paragraph: 3, line: 1 },
  { key: 2, voice: 'zoey', g: 'F', paragraph: 3, line: 4 },
] as const;

/** Where a line stands in its paragraph, to its full stop. */
function lineAt(paragraph: number, line: number): [number, number] {
  const words = chapterWords(1)[paragraph];
  const start = words.indexOf(`c1p${paragraph}s${line} `);
  return [start, words.indexOf('.', start) + 1];
}

/** The AI's voice marks for the test's book. */
function marks(): AiVoicesResponse {
  const chapters = Array.from({ length: CHAPTERS }, (_, i) => i + 1);
  return {
    made: MADE,
    sections: chapters.map((chapter) => printOf(chapterWords(chapter))),
    narration: [[0, 0, null]],
    spans: SPEAKERS.map(({ paragraph, line, g }) => [0, paragraph, ...lineAt(paragraph, line), g]),
    who: SPEAKERS.map(({ key }) => key),
    tellers: [],
    picks: SPEAKERS.map(({ key, voice }) => [key, voice]),
    ids: SPEAKERS.map(({ key, voice }) => [key, `someone-${voice}`]),
  };
}

/** Who the reader has met, for the voices' sheet. */
function cast(): AiCastResponse {
  const people = SPEAKERS.map(({ key, voice, g }) => ({ key, id: `someone-${voice}`, name: voice, g, lines: 1, voice: { phonon: voice } }));
  return { made: MADE, upTo: null, people };
}

/** Opens the test's book, its speakers each with a voice of their own, in Immersive at its fastest. */
async function openWithCast(page: Page) {
  let book = '';
  await page.route(/\/v1\/books\/[^/]+\/ai$/, (route) => {
    book = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]);
    return route.fulfill({ json: READY });
  });
  await page.route(/\/v1\/books\/[^/]+\/voices$/, (route) => route.fulfill({ json: marks() }));
  await page.route(/\/v1\/books\/[^/]+\/cast$/, (route) => route.fulfill({ json: cast() }));
  await addBook(page);
  await page.getByRole('button', { name: /^Edit The Slow River/ }).click();
  await page.getByRole('switch', { name: 'Let an AI read along' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => book).not.toBe('');
  // Picked on this device before: Immersive, character voices, and the language the test's server can't tell.
  await page.evaluate((id) => {
    localStorage.setItem('breader.voice.v5', JSON.stringify({ mode: 'immersive', count: { normal: 1, immersive: 2 }, pace: 600 }));
    localStorage.setItem('breader.cast.v3', JSON.stringify({ on: true }));
    localStorage.setItem('breader.bookLang.v2', JSON.stringify({ [id]: 'en' }));
  }, book);
  await page.reload();
  await openBook(page);
}

const reader = (page: Page) => page.locator('.rd');
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Voices and modes' });

/** Presses Begin, from the top of the page. Safari always asks before a download, in the voices' sheet. */
async function begin(page: Page, browserName: string) {
  await page.getByRole('button', { name: 'Begin', exact: true }).click();
  await page.getByRole('button', { name: 'From the top' }).click();
  if (browserName === 'webkit') await sheet(page).getByRole('button', { name: /^Download/ }).click();
  await offTheControls(page);
}

/** The controls never sleep under the pointer. */
const offTheControls = (page: Page) => page.mouse.move(550, 380);

/** Whether the voice has said a word: what it's on is lit. */
const isHeard = (page: Page) => page.evaluate(() => {
  const { highlights } = CSS as unknown as { highlights: Map<string, unknown> };
  return [...highlights.keys()].some((name) => name.startsWith('narrate'));
});

/** Waits until the voice reads with the controls asleep. Before its first word, what it needs may still be loading. */
async function readsAlone(page: Page) {
  await expect.poll(() => isHeard(page), { timeout: 60_000 }).toBe(true);
  await expect(reader(page)).toHaveClass(/is-listening/, { timeout: 30_000 });
  await expect(reader(page)).not.toHaveClass(/is-awake/);
}

/** The voices whose files have come, one more as each does. */
function voicesFetched(page: Page): string[] {
  const fetched: string[] = [];
  page.on('requestfinished', (request) => {
    const voice = /\/tts\/phonon-voices\/([a-z-]+)\./.exec(request.url());
    if (voice) fetched.push(voice[1]);
  });
  return fetched;
}

/** Keeps every look the reader has from now on, by its classes. */
async function watchReader(page: Page) {
  await reader(page).evaluate((rd) => {
    const looks = [rd.className];
    Object.assign(window, { looks });
    new MutationObserver(() => looks.push(rd.className)).observe(rd, { attributeFilter: ['class'] });
  });
}
const looksOf = (page: Page) => page.evaluate(() => (window as unknown as { looks: string[] }).looks);

/** Holds these voices' files until they're let through. */
async function holdVoices(page: Page, voices: string[]) {
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => { letThrough = resolve; });
  await page.route(new RegExp(`/tts/phonon-voices/(${voices.join('|')})\\.`), async (route) => {
    await held;
    await route.continue();
  });
  return letThrough;
}

// Each test runs a voice engine: one at a time, and slow where the computer is busy.
test.describe.configure({ mode: 'default', timeout: 120_000 });

test('the controls stay away as each new speaker’s voice loads', async ({ page, browserName }) => {
  await openWithCast(page);
  const fetched = voicesFetched(page);
  const letThrough = await holdVoices(page, SPEAKERS.map(({ voice }) => voice));
  await begin(page, browserName);
  await readsAlone(page);
  await watchReader(page);

  letThrough();
  await expect.poll(() => fetched, { timeout: 80_000 }).toEqual(expect.arrayContaining(SPEAKERS.map(({ voice }) => voice)));
  // The last one goes into the engine, and the controls would have come up.
  await page.waitForTimeout(1000);
  const woken = (await looksOf(page)).filter((look) => look.includes('is-awake') || !look.includes('is-listening'));
  expect(woken).toEqual([]);
});

test('the controls stay up while the reader waits for the voice they started', async ({ page, browserName }) => {
  await openWithCast(page);
  const letThrough = await holdVoices(page, ['everly']);
  await begin(page, browserName);
  await expect(reader(page)).toHaveClass(/is-aloud/);
  // Longer than the controls take to sleep.
  await page.waitForTimeout(4000);
  await expect(reader(page)).not.toHaveClass(/is-focus/);
  await page.getByRole('button', { name: /^Voices and modes/ }).click();
  await expect(sheet(page).getByRole('progressbar', { name: 'Downloading the voice' })).toBeVisible();
  await page.keyboard.press('Escape');
  await offTheControls(page);
  letThrough();
  await readsAlone(page);
});

test('a voice that comes by itself is no longer offered for download', async ({ page, browserName }) => {
  await openWithCast(page);
  // The sheet asks who's in the book as it opens, and counts their voices from then on.
  await page.getByRole('button', { name: /^Voices and modes/ }).click();
  await expect(sheet(page).getByText('zoey', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  const letThrough = await holdVoices(page, ['zoey']);
  const asked = page.waitForRequest(/\/tts\/phonon-voices\/zoey\./, { timeout: 60_000 });
  await begin(page, browserName);
  await asked;
  // The mouse brings the controls back.
  await page.mouse.move(100, 380, { steps: 5 });
  await page.getByRole('button', { name: /^Voices and modes/ }).click();
  await sheet(page).getByRole('button', { name: 'Stop' }).click();
  await expect(sheet(page).getByRole('button', { name: /^Download/ })).toBeVisible();
  letThrough();
  await expect(sheet(page).getByRole('button', { name: 'Read aloud' })).toBeVisible();
});
