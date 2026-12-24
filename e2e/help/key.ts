import type { Page } from '@playwright/test';
import { someoneElse } from './address.ts';

/** Opens a library in a new browser by its key, as its reader would. */
export async function openByKey(page: Page, key: string) {
  // At an address of its own: the server lets one address open ten keys a minute.
  await page.route('**/v1/session/key*', (route) => route.continue({ headers: { ...route.request().headers(), ...someoneElse() } }));
  await page.goto('/');
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'Library key' }).click();
  await page.getByRole('textbox', { name: 'Someone else’s key' }).fill(key);
  await page.getByRole('button', { name: 'It’s my own key' }).click();
  await page.getByRole('button', { name: 'Swap to this library' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}
