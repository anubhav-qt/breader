import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { API, WEB } from '../stack/places.ts';

/** Someone else's request, each from an address of their own: the server lets one address share only a few libraries an hour. */
function someoneElse(): Record<string, string> {
  const part = () => Math.floor(Math.random() * 254) + 1;
  return { origin: WEB, 'cf-connecting-ip': `10.${part()}.${part()}.${part()}` };
}

/** A library someone made only to share, by its name; gives its key. */
export async function sharedLibrary(page: Page, name: string): Promise<string> {
  const made = await page.context().request.post(`${API}/v1/shared/create`, { headers: someoneElse(), data: { name } });
  if (!made.ok()) throw new Error(await made.text());
  const { key } = await made.json() as { key: string };
  // The reader comes as a new browser.
  await page.context().clearCookies();
  return key;
}

/** A library of someone else's in Public, with these series in it; gives its short id, as its address has it. */
export async function publicLibrary(page: Page, name: string, titles: string[]): Promise<string> {
  const request = page.context().request;
  const headers = someoneElse();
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
