import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { API, WEB } from '../stack/places.ts';

/** A library of someone else's in Public, with these series in it; gives its short id, as its address has it. */
export async function publicLibrary(page: Page, name: string, titles: string[]): Promise<string> {
  const request = page.context().request;
  const headers = { origin: WEB };
  const ask = async (path: string, data: unknown) => {
    const answer = await request.post(`${API}${path}`, { headers, data });
    if (!answer.ok()) throw new Error(await answer.text());
    return answer.json() as Promise<Record<string, unknown>>;
  };
  const made = await ask('/v1/shared/create', { name });
  for (const title of titles) {
    const book = {
      id: `b${randomUUID().replaceAll('-', '').slice(0, 16)}`, title, author: 'Someone', format: 'CBZ', source: 'remote',
      url: `mangadex:${randomUUID()}`, shared: true, addedAt: Date.now(), words: 0, color: 'rose', progress: 0, line: '', lastOpened: Date.now(),
    };
    await ask('/v1/shared/add', { token: made.token, book });
  }
  await ask('/v1/shared/public', { token: made.token, on: true });
  // The reader comes as a new browser.
  await page.context().clearCookies();
  return String(made.token).replaceAll('-', '').slice(0, 6);
}
