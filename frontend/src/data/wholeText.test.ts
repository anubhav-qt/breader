import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIBRARY_NAME_CHARS, SAY_AS } from '@breader/shared/limits';
import type { BookRecord } from '../books/types';
import { sentence } from '../books/record';
import { sentenceAt } from '../features/reader/dom';

/*
 * No text the app saves or sends is cut in the middle of an emoji: the server's database refuses
 * half of one, and the rest of what was sent with it.
 */

const written: Record<string, unknown> = {};
vi.mock('../lib/api', () => ({ api: { onVia: () => {} }, ApiError: class ApiError extends Error {}, OfflineError: class OfflineError extends Error {} }));
vi.mock('../lib/store', () => ({ store: { get: async () => undefined, set: async () => {} }, readLocal: () => undefined }));
vi.mock('../features/reader/settings', () => ({
  readSetting: (name: string) => written[name],
  writeSetting: (name: string, value: unknown) => { written[name] = value; },
}));

const { renameLabel, LABEL_CHARS } = await import('./labels');
const { renameLibrary } = await import('./shelf');
const { toWire, readToWire } = await import('./sync');
const { setSayAs } = await import('../features/reader/voice/sayas');

/** A text of `whole` letters with an emoji right after, so a cut one past `whole` is in its middle. */
const emojiAt = (whole: number) => `${'a'.repeat(whole)}😀 and more`;

describe('lines from a book', () => {
  it('ends the line where the reader stopped before an emoji at the cut', () => {
    expect(sentenceAt(emojiAt(276), 0)).toBe(`${'a'.repeat(276)}…`);
    expect(sentenceAt(emojiAt(275), 0)).toBe(`${'a'.repeat(275)}😀…`);
  });

  it('is the one sentence where the reader stopped, in any language', () => {
    expect(sentenceAt('家は静かだった。時計が鳴る！誰だろう？', 9)).toBe('時計が鳴る！');
    expect(sentenceAt('घर शांत था। वह रुकी। फिर सुबह हुई।', 14)).toBe('वह रुकी।');
    expect(sentenceAt('من هناك؟ لا أحد. نم.', 10)).toBe('لا أحد.');
    expect(sentenceAt('It rained. She waited. He came.', 12)).toBe('She waited.');
  });

  it('ends a new book’s first line before an emoji at the cut', () => {
    expect(sentence(emojiAt(199))).toBe('a'.repeat(199));
    expect(sentence('Whole 😀. The next one.')).toBe('Whole 😀.');
  });
});

describe('what goes to the server', () => {
  it('cuts a book’s words and a reader’s place before an emoji at the cut', () => {
    const rec = { id: 'b1', title: emojiAt(499), author: emojiAt(299), series: emojiAt(299), line: emojiAt(999), format: 'EPUB', source: 'file' } as BookRecord;
    expect(toWire(rec)).toMatchObject({ title: 'a'.repeat(499), author: 'a'.repeat(299), series: 'a'.repeat(299), line: 'a'.repeat(999) });
    const mark = { pos: { section: 0, block: 0, offset: 0 }, progress: 0.5, line: emojiAt(999) };
    const read = readToWire({ progress: 0.5, line: emojiAt(999), lastOpened: 1, mark });
    expect(read.line).toBe('a'.repeat(999));
    expect(read.mark?.line).toBe('a'.repeat(999));
  });
});

describe('names a reader gives', () => {
  beforeEach(() => {
    for (const name of Object.keys(written)) delete written[name];
  });

  it('cuts them before an emoji at the cut', async () => {
    renameLabel('mine', emojiAt(LABEL_CHARS - 1));
    await renameLibrary('own', emojiAt(LIBRARY_NAME_CHARS - 1));
    setSayAs('Hermione', emojiAt(SAY_AS.sayChars - 1));
    expect(JSON.stringify(written)).not.toContain('\\ud');
    expect(written.libraryName).toBe('a'.repeat(LIBRARY_NAME_CHARS - 1));
    expect(Object.keys(written)).toHaveLength(3);
  });
});
