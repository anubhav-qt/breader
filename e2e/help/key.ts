import type { Page } from '@playwright/test';

/** Opens a library in a new browser by its key, as its reader would. */
export async function openByKey(page: Page, key: string) {
  await page.goto('/');
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('button', { name: 'Library key' }).click();
  await page.getByRole('textbox', { name: 'Someone else’s key' }).fill(key);
  await page.getByRole('button', { name: 'It’s my own key' }).click();
  await page.getByRole('button', { name: 'Swap to this library' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}
