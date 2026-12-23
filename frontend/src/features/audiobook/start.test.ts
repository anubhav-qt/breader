// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { BookRecord } from '../../books/types';

/* An audiobook half made of a book that changed since, in its words and in its language. */

vi.mock('../../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('../../lib/store', async (from) => ({ ...(await from<object>()), store: { del: async () => {}, get: async () => undefined, set: async () => {} } }));
vi.mock('../reader/voice/speaker', () => ({ bookVoices: () => {}, releaseBookVoice: () => {}, synthForBook: () => new Promise(() => {}) }));
vi.mock('../reader/voice/lang', async (from) => ({ ...(await from<object>()), waitToBeTold: async () => ({ kind: 'voices', lang: 'no' }) }));

/** Two parts in English, one in Norwegian. */
const planOf = vi.fn(async (_rec: BookRecord, lang: string) => ({
  parts: lang === 'no' ? [['Den 3. mai regnet det.']] : [['Den 3.'], ['mai regnet det.']],
  chapters: [{ title: 'One', from: 0 }],
  words: 5,
}));
vi.mock('./plan', () => ({ planOf }));

const { langIn, start } = await import('./audiobooks');
const { MAKER, madeOf, put } = await import('./made');
const BOOK = { id: 'b1', title: 'Regn', format: 'EPUB', source: 'file' } as BookRecord;

beforeEach(() => planOf.mockClear());

it('starts again in its new voice, its sentences cut in that voice’s language', async () => {
  put('b1', MAKER, { voice: 'phonon:everly', total: 9, done: 4, bytes: 10, at: 3, words: 50, state: 'paused', chapters: [] });
  await start(BOOK, MAKER);
  const made = madeOf('b1', MAKER)!;
  expect(langIn(made.voice)).toBe('no');
  expect(made).toMatchObject({ total: 1, done: 0, at: 0 });
});
