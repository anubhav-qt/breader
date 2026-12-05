import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionCard, ExtensionsAnswer } from '@breader/shared/extensions';

const { api, ApiError, OfflineError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  class OfflineError extends Error {}
  return { api: { get: vi.fn(), post: vi.fn() }, ApiError, OfflineError };
});
vi.mock('../../lib/api', () => ({ api, ApiError, OfflineError }));

import { askableFor, askSource, byName, extFor, extNow, forAdult, forgetSources, messageOf, ownExt, pickSource, readSources, readStore, sourcesNow, withPick } from './sources';

const card = (name: string, lang = 'en', adult = false): ExtensionCard => ({ pkg: `eu.kanade.tachiyomi.extension.${lang}.${name.toLowerCase().replace(/\W/g, '')}`, name, lang, adult });

const bato = card('Bato.to', 'all');
const comick = card('Comick');
const toonily = card('Toonily', 'en', true);
const list = (mine: ExtensionCard[], asked: ExtensionCard[] = []): ExtensionsAnswer => ({ approved: [bato, comick, toonily], mine: mine.map((c) => c.pkg), asked });

function askedNow(): ExtensionCard[] {
  const now = sourcesNow();
  if (now.state !== 'ready') return [];
  return now.list.asked;
}

beforeEach(() => {
  forgetSources();
  api.get.mockReset();
  api.post.mockReset();
});

describe('which of a library’s sources a search sends', () => {
  it('sends the approved ones it added, in one order whatever order they were added in', () => {
    expect(ownExt(list([comick, bato]), false)).toEqual([bato.pkg, comick.pkg].sort());
    expect(ownExt(list([bato, comick]), false)).toEqual(ownExt(list([comick, bato]), false));
  });

  it('sends an 18+ one only with 18+ on', () => {
    expect(ownExt(list([toonily, comick]), false)).toEqual([comick.pkg]);
    expect(ownExt(list([toonily, comick]), true)).toEqual([comick.pkg, toonily.pkg].sort());
  });

  it('never sends one no longer approved', () => {
    const gone = card('Gone');
    expect(ownExt({ ...list([comick]), mine: [comick.pkg, gone.pkg] }, true)).toEqual([comick.pkg]);
  });

  it('sends none until the list is read, and none when it has none', async () => {
    expect(extNow(true)).toBeUndefined();
    api.get.mockResolvedValueOnce(list([]));
    await readSources();
    expect(extNow(true)).toBeUndefined();
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    expect(extNow(true)).toEqual([comick.pkg]);
  });
});

describe('a series’ page opened before Browse', () => {
  it('reads the list first, and only once', async () => {
    api.get.mockResolvedValue(list([comick]));
    expect(await extFor(false)).toEqual([comick.pkg]);
    expect(await extFor(false)).toEqual([comick.pkg]);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('sends none when the list can’t be read', async () => {
    api.get.mockRejectedValueOnce(new ApiError(401, 'signed_out', 'No library.'));
    expect(await extFor(true)).toBeUndefined();
  });
});

describe('reading the list', () => {
  it('keeps the list read before when a read fails', async () => {
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    api.get.mockRejectedValueOnce(new ApiError(503, 'away', 'Away.'));
    await readSources();
    expect(extNow(false)).toEqual([comick.pkg]);
  });

  it('asks once for reads at the same time', async () => {
    api.get.mockResolvedValue(list([]));
    await Promise.all([readSources(), readSources()]);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('reads the store again after a failed read, and only once after one that worked', async () => {
    api.get.mockRejectedValueOnce(new Error('down'));
    await expect(readStore()).rejects.toThrow('down');
    api.get.mockResolvedValueOnce({ items: [bato] });
    expect(await readStore()).toEqual([bato]);
    expect(await readStore()).toEqual([bato]);
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe('ticking one', () => {
  it('shows the tick at once and keeps it when the server takes it', async () => {
    api.get.mockResolvedValueOnce(list([]));
    await readSources();
    let answer!: () => void;
    api.post.mockReturnValueOnce(new Promise<void>((r) => { answer = r; }));
    const going = pickSource(comick.pkg, true);
    expect(extNow(false)).toEqual([comick.pkg]);
    answer();
    await going;
    expect(api.post).toHaveBeenCalledWith('/v1/extensions/add', { pkg: comick.pkg });
    expect(extNow(false)).toEqual([comick.pkg]);
  });

  it('puts it back when the server says no', async () => {
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    api.post.mockRejectedValueOnce(new ApiError(409, 'extension_too_many', 'Too many.'));
    await expect(pickSource(bato.pkg, true)).rejects.toThrow('Too many.');
    expect(extNow(false)).toEqual([comick.pkg]);
    api.post.mockRejectedValueOnce(new Error('offline'));
    await expect(pickSource(comick.pkg, false)).rejects.toThrow('offline');
    expect(extNow(false)).toEqual([comick.pkg]);
    expect(api.post).toHaveBeenLastCalledWith('/v1/extensions/remove', { pkg: comick.pkg });
  });

  it('adds or drops one only once', () => {
    expect(withPick(list([comick]), comick.pkg, true).mine).toEqual([comick.pkg]);
    expect(withPick(list([comick]), comick.pkg, false).mine).toEqual([]);
  });
});

describe('asking for one', () => {
  it('shows it as asked once the server has it, and not twice', async () => {
    const wish = card('Kagane');
    api.get.mockResolvedValueOnce(list([], [wish]));
    await readSources();
    api.post.mockResolvedValue({ ok: true });
    await askSource(wish);
    expect(api.post).toHaveBeenCalledWith('/v1/extensions/ask', { pkg: wish.pkg });
    expect(askedNow()).toEqual([wish]);
    const other = card('Tapas');
    await askSource(other);
    expect(askedNow()).toEqual([wish, other]);
  });

  it('shows nothing asked when the server says no', async () => {
    api.get.mockResolvedValueOnce(list([]));
    await readSources();
    api.post.mockRejectedValueOnce(new ApiError(429, 'too_many', 'Slow down.'));
    await expect(askSource(card('Kagane'))).rejects.toThrow('Slow down.');
    expect(askedNow()).toEqual([]);
  });
});

describe('what a typed name asks for', () => {
  const store = [card('Kagane'), card('Mangago'), card('MangaTown'), card('Manga Park', 'all'), card('Mangakakalot'), card('Tapas', 'all'), card('Tapas', 'es'), card('Hentai Place', 'en', true)];

  it('asks for nothing when nothing is typed, or only spaces', () => {
    expect(askableFor(store, '', [], false, null)).toEqual({ match: null, offered: [] });
    expect(askableFor(store, '    ', [], false, null)).toEqual({ match: null, offered: [] });
  });

  it('asks for the one whose whole name is typed, in any case, with spaces round it', () => {
    expect(askableFor(store, '  kAGANE ', [], false, null).match?.name).toBe('Kagane');
  });

  it('offers names with the letters in them, those starting with them first, four at most', () => {
    const r = askableFor(store, 'ka', [], false, null);
    expect(r.match).toBeNull();
    expect(r.offered.map((c) => c.name)).toEqual(['Kagane', 'Mangakakalot']);
    expect(askableFor(store, 'manga', [], false, null).offered.map((c) => c.name)).toEqual(['Mangago', 'MangaTown', 'Manga Park', 'Mangakakalot']);
  });

  it('offers English and every-language ones before the rest', () => {
    const many = [card('Manga Lek', 'th'), card('Manga Ai', 'ar'), card('Manga One'), card('Manga Two', 'all')];
    expect(askableFor(many, 'manga', [], false, null).offered.map((c) => c.lang)).toEqual(['en', 'all', 'th', 'ar']);
  });

  it('takes English first of several with one name, and the one picked over it', () => {
    const tapas = store.filter((c) => c.name === 'Tapas');
    expect(askableFor(store, 'tapas', [], false, null).match).toBe(tapas[0]);
    expect(askableFor(store, 'Tapas', [], false, tapas[1]).match).toBe(tapas[1]);
    // Typed on past the pick's name, it's gone.
    expect(askableFor(store, 'Tapass', [], false, tapas[1]).match).toBeNull();
  });

  it('offers no 18+ one with 18+ off, and none asked for already', () => {
    expect(askableFor(store, 'hentai place', [], false, null).match).toBeNull();
    expect(askableFor(store, 'hentai place', [], true, null).match?.name).toBe('Hentai Place');
    expect(askableFor(store, 'kagane', [store[0]], false, null).match).toBeNull();
    expect(askableFor(store, 'kagane', [store[0]], false, store[0]).match).toBeNull();
  });

  it('finds nothing for odd characters, and doesn’t break on them', () => {
    expect(askableFor(store, '.*(?[', [], true, null)).toEqual({ match: null, offered: [] });
    expect(askableFor(store, '<script>', [], true, null)).toEqual({ match: null, offered: [] });
  });
});

describe('the order they show in', () => {
  it('is A to Z whatever the case, then by language', () => {
    const names = [card('vgperson'), card('Dark Legacy'), card('DB New Hope'), card('Tapas', 'es'), card('Tapas', 'all'), card('Ébène')];
    expect(byName(names).map((c) => `${c.name} ${c.lang}`)).toEqual(['Dark Legacy en', 'DB New Hope en', 'Ébène en', 'Tapas all', 'Tapas es', 'vgperson en']);
  });
});

describe('18+ sources', () => {
  it('show only with 18+ on', () => {
    expect(forAdult([bato, toonily], false)).toEqual([bato]);
    expect(forAdult([bato, toonily], true)).toEqual([bato, toonily]);
  });
});

describe('what a failure says', () => {
  it('says the server’s words, or that Breader can’t be reached, never that it syncs later', () => {
    expect(messageOf(new ApiError(409, 'extension_too_many', 'At most 30.'))).toBe('At most 30.');
    expect(messageOf(new OfflineError('Your changes sync when it’s back.'))).toBe('Breader can’t be reached right now. Try again.');
  });
});
