import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '../help/test.ts';
import { addBook, card } from '../help/reader.ts';
import { API_LOG } from '../stack/places.ts';

const PASSWORD = 'a long enough password';

/** The link in the email the API would have sent, from its log. */
function linkTo(email: string): string | undefined {
  const line = readFileSync(API_LOG, 'utf8').split('\n').find((l) => l.includes(email) && l.includes('link'));
  return line?.match(/https?:\/\/[^"\s]+/)?.[0];
}

async function openLogin(page: Page) {
  await page.getByRole('button', { name: /^Settings/ }).click();
  await page.getByRole('banner').getByRole('button', { name: 'Log in', exact: true }).click();
}

test('a reader makes an account, confirms it, logs out and gets the library back by logging in', async ({ page }) => {
  const email = `${randomUUID()}@example.invalid`;
  await addBook(page);
  await openLogin(page);
  await page.getByRole('button', { name: 'Create an account' }).click();
  const make = page.getByRole('button', { name: 'Create account' });
  // The login form slides out first: typed then, a password lands in the new form's email.
  await expect(make).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('short');
  await expect(make).toBeDisabled();
  await page.getByLabel('Password').fill(PASSWORD);
  await make.click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await expect.poll(() => linkTo(email)).toBeDefined();
  await page.goto(linkTo(email)!);
  await expect(page.getByText('Your email is confirmed.')).toBeVisible();

  await page.getByRole('button', { name: /^Settings/ }).click();
  // Asked, then said yes to.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(card(page)).toBeHidden();

  await openLogin(page);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('not the password');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  // Typing goes on where it was, though the fields were off while it asked.
  await expect(page.getByLabel('Password')).toBeFocused();
  await page.getByLabel('Password').fill('nor this one');
  // By key: Safari gives a clicked button no focus.
  await page.getByRole('dialog').getByRole('button', { name: 'Log in', exact: true }).press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Log in', exact: true })).toBeFocused();
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('dialog').getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(card(page)).toBeVisible();
});

test('a Google login says why it was refused, and leaves nothing in the address', async ({ page }) => {
  await page.goto('/?login=failed&error=account_not_linked');
  await expect(page.getByText('This email’s account isn’t confirmed yet. Log in with its password and confirm it first.')).toBeVisible();
  await expect(page).toHaveURL('/');
  await page.goto('/?login=failed&error=access_denied');
  await expect(page.getByText('Google login didn’t work.')).toBeVisible();
});
