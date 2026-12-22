import type { BrowserContext } from '@playwright/test';
import { API } from '../stack/places.ts';
import { HEADERS } from './manga.ts';

export interface Away {
  /** The server answers again. */
  back: () => void;
  /** How many asks it has turned away. */
  turnedAway: () => number;
}

/** The server has trouble of its own at the paths this names, until it's back. */
export async function awayAt(context: BrowserContext, path: RegExp): Promise<Away> {
  let away = true;
  let turned = 0;
  await context.route((url) => url.origin === API && path.test(url.pathname), async (route) => {
    if (!away) return route.fallback();
    turned += 1;
    return route.fulfill({
      status: 503,
      headers: HEADERS,
      json: { code: 'away', message: 'The site is slow today. Try again in a minute.' },
    });
  });
  return {
    back: () => { away = false; },
    turnedAway: () => turned,
  };
}
