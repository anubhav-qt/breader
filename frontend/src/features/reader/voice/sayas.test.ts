import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '../../../books/furigana';

let saved: Record<string, unknown> = {};
vi.mock('../settings', () => ({
  readSetting: (name: string) => saved[name],
  writeSetting: (name: string, value: unknown) => { saved[name] = value; },
}));

/** The app's list, read again with these words said another way. */
async function saying(words: Record<string, string>) {
  saved = { sayAs: words };
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.resetModules();
  const { respell } = await import('./sayas');
  return (text: string, readings?: Reading[]) => respell(text, readings).said;
}

beforeEach(() => { saved = {}; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('respell', () => {
  it('changes a word on its own, never part of a longer one', async () => {
    const say = await saying({ ann: 'an', 'mr darcy': 'mister darcy' });
    expect(say('Ann met Annabel and Mr  Darcy.')).toBe('an met Annabel and mister darcy.');
  });

  it('takes a Hindi word’s vowel marks as part of it', async () => {
    const say = await saying({ घर: 'घर्र' });
    expect(say('घर में, घरों में')).toBe('घर्र में, घरों में');
  });

  it('says a book’s own readings, but the reader’s way over them', async () => {
    const readings = [{ start: 0, end: 1, say: 'せい' }, { start: 2, end: 4, say: 'だいどころ' }];
    expect((await saying({}))('清は台所にいた。', readings)).toBe('せいはだいどころにいた。');
    expect((await saying({ 清: 'きよ' }))('清は台所にいた。', readings)).toBe('きよはだいどころにいた。');
  });

  it('finds a Japanese word among the others, as no space parts them', async () => {
    const say = await saying({ 吾輩: 'わがはい' });
    expect(say('吾輩は猫である。')).toBe('わがはいは猫である。');
  });
});
