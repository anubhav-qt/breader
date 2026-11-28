import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * A book's language (lang.ts): what it speaks, and the reader's answer where it can't be told,
 * which they may change for as long as the server hasn't told one.
 */

// The library as the app has it now: each test sets a book's record there.
const records = vi.hoisted(() => new Map<string, { lang?: string; fileId?: string }>());
vi.mock('../../../data/useLibrary', () => ({ recordNow: (id: string) => records.get(id) }));
vi.mock('../../../data/shelf', () => ({ refreshLibrary: async () => {}, sharedLangOf: () => undefined, tokenForFile: () => undefined }));
vi.mock('../../../data/sync', () => ({ flush: async () => {} }));

// The tests run in Node: this device's storage, kept in a map.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => { kept.set(k, v); },
});

const load = async () => {
  vi.resetModules();
  return import('./lang');
};

const book = (lang?: string) => ({ id: 'b1', source: 'file' as const, lang, fileId: 'f1' });

beforeEach(() => {
  kept.clear();
  records.clear();
});

describe('the reader’s answer', () => {
  it('is asked for a book that can’t be told, and read in once given', async () => {
    const m = await load();
    expect(m.speaksNow(book('und'))).toEqual({ kind: 'ask' });
    m.setPickedLang('b1', 'fr');
    expect(m.speaksNow(book('und'))).toEqual({ kind: 'voices', lang: 'fr' });
  });

  it('can be changed, Other included, and is kept on this device', async () => {
    const m = await load();
    m.setPickedLang('b1', 'fr');
    m.setPickedLang('b1', 'mis');
    expect(m.langByHand(book('und'))).toBe('mis');
    expect(m.speaksNow(book('und'))).toEqual({ kind: 'other', code: 'mis' });
    const again = await load();
    expect(again.langByHand(book('und'))).toBe('mis');
  });

  it('counts while the server can’t tell, and not once it tells a language', async () => {
    const m = await load();
    m.setPickedLang('b1', 'de');
    expect(m.langByHand(book('und'))).toBe('de');
    // No file on the server to tell it by: the pick is what it reads in.
    expect(m.langByHand({ ...book(), fileId: undefined })).toBe('de');
    expect(m.langByHand(book('es'))).toBeNull();
    expect(m.speaksNow(book('es'))).toEqual({ kind: 'voices', lang: 'es' });
  });

  it('doesn’t count while the server, with the file, is still to tell it', async () => {
    const m = await load();
    m.setPickedLang('b1', 'de');
    expect(m.langByHand(book())).toBeNull();
    expect(m.speaksNow(book())).toEqual({ kind: 'waiting' });
  });

  it('reads the same only for the same language', async () => {
    const m = await load();
    const fr = { kind: 'voices', lang: 'fr' } as const;
    expect(m.sameSpeaks(fr, { kind: 'voices', lang: 'fr' })).toBe(true);
    expect(m.sameSpeaks(fr, { kind: 'voices', lang: 'de' })).toBe(false);
    expect(m.sameSpeaks({ kind: 'other', code: 'mis' }, { kind: 'other', code: 'mis' })).toBe(true);
    expect(m.sameSpeaks({ kind: 'other', code: 'mis' }, { kind: 'other', code: 'ja' })).toBe(false);
    expect(m.sameSpeaks(fr, { kind: 'other', code: 'fr' })).toBe(false);
    expect(m.sameSpeaks({ kind: 'ask' }, { kind: 'ask' })).toBe(true);
  });

  it('is none for a book never asked', async () => {
    const m = await load();
    expect(m.langByHand(book('und'))).toBeNull();
  });

  it('is named as it was picked', async () => {
    const m = await load();
    expect(m.choiceName('pt')).toBe('Portuguese');
    expect(m.choiceName('mis')).toBe('Other');
    expect(m.LANG_CHOICES.map((c) => c.name)).toEqual(['English', 'French', 'German', 'Spanish', 'Portuguese', 'Other']);
  });
});
