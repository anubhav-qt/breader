import type { SendFeedback } from '@breader/shared/feedback';
import type { Locator } from '@playwright/test';
import { expect, type Page } from './test.ts';
import { someoneElse } from './address.ts';
import { picture } from './picture.ts';

/* Request Feature / Report Bug, as a reader works it. */

export const dialog = (page: Page) => page.getByRole('dialog', { name: 'Request Feature / Report Bug' });
export const thumbs = (page: Page) => dialog(page).getByRole('button', { name: /^(Screenshot|Picture)$/ });
export const send = (page: Page) => dialog(page).getByRole('button', { name: 'Send' });

export async function openFromSettings(page: Page) {
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'Request Feature / Report Bug' }).click();
  await expect(dialog(page)).toBeVisible();
}

/** The camera button up top, on a wide screen; once the dialog is open with its picture. `on`: the page it's on, where another is under it. */
export async function takePicture(page: Page, on: Page | Locator = page) {
  await on.getByRole('button', { name: 'Report bug' }).click();
  await expect(dialog(page).getByRole('button', { name: 'Screenshot', exact: true })).toBeVisible();
}

/** A picture file, each `seed` its own. */
export const pictureFile = (seed: number, name = `picture-${seed}.png`) => ({ name, mimeType: 'image/png', buffer: picture(300, 200, seed) });

/** Adds pictures with the +, as picked from the device. */
export async function addFromDevice(page: Page, ...files: ReturnType<typeof pictureFile>[]) {
  const picking = page.waitForEvent('filechooser');
  await dialog(page).getByRole('button', { name: 'Add pictures' }).click();
  await (await picking).setFiles(files);
}

/** A file pasted, or dropped on the window, holding a picture or some text. */
export async function giveFile(page: Page, how: 'paste' | 'drop', file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.evaluate(({ how: kind, name, type, bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type }));
    const target = document.activeElement ?? document.body;
    const told = { bubbles: true, cancelable: true };
    if (kind === 'paste') target.dispatchEvent(new ClipboardEvent('paste', { ...told, clipboardData: data }));
    else target.dispatchEvent(new DragEvent('drop', { ...told, dataTransfer: data }));
  }, { how, name: file.name, type: file.mimeType, bytes: file.buffer.toString('base64') });
}

export async function choose(page: Page, pick: string | RegExp, choice: string) {
  await dialog(page).getByRole('button', { name: pick }).click();
  await page.getByRole('menuitemradio', { name: choice }).click();
}

/** Each test sends from an address of its own, as the server counts by address. */
export async function sendAsSomeoneElse(page: Page) {
  await page.route(/\/v1\/feedback\?/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.continue({ headers: { ...route.request().headers(), ...someoneElse() } });
  });
}

/** Presses Send, and gives what went to the server, once it said yes. */
export async function sent(page: Page): Promise<SendFeedback> {
  const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/feedback');
  await send(page).click();
  const response = await answered;
  expect(response.ok()).toBe(true);
  await expect(dialog(page)).toBeHidden();
  return response.request().postDataJSON();
}
