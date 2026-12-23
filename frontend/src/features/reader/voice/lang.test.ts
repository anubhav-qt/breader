import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * A book's language (lang.ts): what it speaks, how long play waits for it, and the reader's answer
 * where it couldn't be told, which counts from then on and which they may change.
 */

// The library as the app has it now: each test sets a book's record there.
const records = vi.hoisted(() => new Map<string, { lang?: string; fileId?: string }>());
vi.mock('../../../data/useLibrary', () => ({ recordNow: (id: string) => records.get(id) }));
vi.mock('../../../data/shelf', () => ({ refreshLibrary: async () => {}, sharedLangOf: () => undefined, tokenForFile: () => undefined }));
const server = vi.hoisted(() => ({ away: false, flush: async () => {} }));
vi.mock('../../../data/sync', () => ({ flush: () => server.flush(), serverAway: () => server.away }));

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
  server.away = false;
  server.flush = async () => {};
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

  it('counts whatever the server tells later, and may still be changed', async () => {
    const m = await load();
    m.setPickedLang('b1', 'de');
    for (const lang of ['und', undefined, 'es', 'ja']) {
      expect(m.speaksNow(book(lang))).toEqual({ kind: 'voices', lang: 'de' });
      expect(m.langByHand(book(lang))).toBe('de');
    }
    m.setPickedLang('b1', 'fr');
    expect(m.speaksNow(book('es'))).toEqual({ kind: 'voices', lang: 'fr' });
  });

  it('gives way when it was Other, only to the name of a language with no voices', async () => {
    const m = await load();
    m.setPickedLang('b1', 'mis');
    expect(m.speaksNow(book('zh'))).toEqual({ kind: 'other', code: 'zh' });
    expect(m.langByHand(book('zh'))).toBeNull();
    expect(m.speaksNow(book('nn'))).toEqual({ kind: 'other', code: 'mis' });
    expect(m.speaksNow(book('es'))).toEqual({ kind: 'other', code: 'mis' });
    expect(m.langByHand(book('es'))).toBe('mis');
  });

  it('from when there were five to pick from is kept, but for Other: there are ten more now', async () => {
    kept.set('breader.bookLang.v1', JSON.stringify({ b1: 'mis', b2: 'fr' }));
    const m = await load();
    expect(m.speaksNow(book('ja'))).toEqual({ kind: 'voices', lang: 'ja' });
    expect(m.speaksNow(book('und'))).toEqual({ kind: 'ask' });
    expect(m.speaksNow({ ...book('und'), id: 'b2' })).toEqual({ kind: 'voices', lang: 'fr' });
    m.setPickedLang('b1', 'mis');
    const again = await load();
    expect(again.langByHand(book('und'))).toBe('mis');
    expect(again.langByHand({ ...book('und'), id: 'b2' })).toBe('fr');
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
    expect(m.LANG_CHOICES.map((c) => c.name)).toEqual([
      'English', 'French', 'German', 'Spanish', 'Portuguese',
      'Arabic', 'Dutch', 'Finnish', 'Hindi', 'Italian', 'Japanese', 'Korean', 'Norwegian', 'Polish', 'Swedish',
      'Other',
    ]);
  });
});

describe('a book in one of Phonon’s languages', () => {
  it('reads in its voices, whichever code the language comes as', async () => {
    const m = await load();
    const told: Array<[string, string]> = [['it', 'it'], ['ja', 'ja'], ['ko', 'ko'], ['no', 'no'], ['nb', 'no'], ['nn', 'no'], ['arb', 'ar'], ['arz', 'ar'], ['nl-BE', 'nl'], ['pt-PT', 'pt'], ['zh-Hant', '']];
    for (const [code, lang] of told) {
      if (lang) expect(m.speaksNow(book(code)), code).toEqual({ kind: 'voices', lang });
      else expect(m.speaksNow(book(code)), code).toEqual({ kind: 'other', code });
    }
  });
});

describe('the language a book’s words are marked as', () => {
  it('is what’s known of it, else what its file says, which may name its country', async () => {
    const m = await load();
    expect(m.textLang(book('fr'), 'en')).toBe('fr');
    expect(m.textLang(book('pt'), 'pt-BR')).toBe('pt-BR');
    expect(m.textLang(book(), 'he')).toBe('he');
    expect(m.textLang(book('und'), 'he')).toBe('he');
    expect(m.textLang(book('und'))).toBeUndefined();
    expect(m.textLang({ ...book(), source: 'sample' as never })).toBe('en');
    m.setPickedLang('b1', 'de');
    expect(m.textLang(book('und'), 'en')).toBe('de');
    m.setPickedLang('b1', 'mis');
    expect(m.textLang(book('und'), 'is')).toBe('is');
  });
});

describe('play waiting for a book’s language', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Waits until it settles, and says what it came to and after how long. */
  const waits = async (b = book(), live = () => true) => {
    const m = await load();
    const from = Date.now();
    let after = -1;
    const going = m.waitToBeTold(b, live).then((speaks) => {
      after = Date.now() - from;
      return speaks;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(after).toBeGreaterThanOrEqual(0);
    return { speaks: await going, after };
  };

  it('ends once the server tells it', async () => {
    setTimeout(() => records.set('b1', { lang: 'fr', fileId: 'f1' }), 7_000);
    const { speaks, after } = await waits();
    expect(speaks).toEqual({ kind: 'voices', lang: 'fr' });
    expect(after).toBe(9_000);
  });

  it('asks the reader after 20 seconds of a server that answers but never tells it', async () => {
    const { speaks, after } = await waits();
    expect(speaks).toEqual({ kind: 'ask' });
    expect(after).toBe(20_000);
  });

  it('asks after 5 seconds of a server that isn’t there', async () => {
    server.away = true;
    const { speaks, after } = await waits();
    expect(speaks).toEqual({ kind: 'ask' });
    expect(after).toBe(5_000);
  });

  it('asks after 20 seconds of a server that never answers at all', async () => {
    server.flush = () => new Promise(() => {});
    const { speaks, after } = await waits();
    expect(speaks).toEqual({ kind: 'ask' });
    expect(after).toBe(20_000);
  });

  it('asks at once for a book whose file isn’t on the server', async () => {
    const { speaks, after } = await waits({ ...book(), fileId: undefined as never });
    expect(speaks).toEqual({ kind: 'ask' });
    expect(after).toBe(0);
  });

  it('never waits for a book the reader answered about', async () => {
    const m = await load();
    m.setPickedLang('b1', 'pt');
    const { speaks, after } = await waits();
    expect(speaks).toEqual({ kind: 'voices', lang: 'pt' });
    expect(after).toBe(0);
  });

  it('stops when play is stopped', async () => {
    let on = true;
    setTimeout(() => { on = false; }, 4_000);
    const { speaks } = await waits(book(), () => on);
    expect(speaks).toBeNull();
  });
});
