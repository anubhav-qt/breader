import { test as base } from '@playwright/test';
import { someoneElse } from './address.ts';

export const test = base.extend({
  // A test that wants the service worker asks for it: elsewhere it only stands between the app and what a test pretends.
  serviceWorkers: 'block',
  // Each test's reader makes a library at an address of its own: the server lets one address make 50 an hour.
  context: async ({ context }, use) => {
    await context.route('**/v1/libraries', (route) => route.continue({ headers: { ...route.request().headers(), ...someoneElse() } }));
    await use(context);
  },
});
export { expect, type BrowserContext, type Page } from '@playwright/test';
