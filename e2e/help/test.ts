import { test as base } from '@playwright/test';

export const test = base.extend({
  // A test that wants the service worker asks for it: elsewhere it only stands between the app and what a test pretends.
  serviceWorkers: 'block',
});
export { expect, type BrowserContext, type Page } from '@playwright/test';
