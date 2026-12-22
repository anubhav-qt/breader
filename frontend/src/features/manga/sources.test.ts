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

import { askableFor, askSource, byName, countedOn, firstThenByName, orderOnce, forgetSources, isLastOn, isOn, lookOf, messageOf, offOf, ownExt, pickSource, picksFor, picksNow, picksOf, readSources, readStore, shownOf, sourcesNow, withPick } from './sources';

/** The library's own sources a search sends now, and once the list is read. */
const extNow = () => picksNow().ext;
const extFor = async () => (await picksFor()).ext;

const card = (name: string, lang = 'en', adult = false): ExtensionCard => ({ pkg: `eu.kanade.tachiyomi.extension.${lang}.${name.toLowerCase().replace(/\W/g, '')}`, name, lang, adult });

const bato = card('Bato.to', 'all');
const comick = card('Comick');
const toonily = card('Toonily', 'en', true);
const dex: ExtensionCard = { pkg: 'mangadex', name: 'MangaDex', lang: 'all', adult: false };
const fire = card('MangaFire', 'all');
const weeb = card('Weeb Central');
const list = (mine: ExtensionCard[], asked: ExtensionCard[] = [], off: ExtensionCard[] = []): ExtensionsAnswer => ({
  core: [dex, fire, weeb],
  off: off.map((c) => c.pkg),
  approved: [bato, comick, toonily],
  mine: mine.map((c) => c.pkg),
  asked,
  askedLangs: [],
});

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
    expect(ownExt(list([comick, bato]))).toEqual([bato.pkg, comick.pkg].sort());
    expect(ownExt(list([bato, comick]))).toEqual(ownExt(list([comick, bato])));
  });

  it('sends an 18+ one too: only its series marked 18+ hide with 18+ off', () => {
    expect(ownExt(list([toonily, comick]))).toEqual([comick.pkg, toonily.pkg].sort());
  });

  it('never sends one no longer approved', () => {
    const gone = card('Gone');
    expect(ownExt({ ...list([comick]), mine: [comick.pkg, gone.pkg] })).toEqual([comick.pkg]);
  });

  it('sends none until the list is read, and none when it has none', async () => {
    expect(extNow()).toBeUndefined();
    api.get.mockResolvedValueOnce(list([]));
    await readSources();
    expect(extNow()).toBeUndefined();
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    expect(extNow()).toEqual([comick.pkg]);
  });
});

describe('a series’ page opened before Browse', () => {
  it('reads the list first, and only once', async () => {
    api.get.mockResolvedValue(list([comick]));
    expect(await extFor()).toEqual([comick.pkg]);
    expect(await extFor()).toEqual([comick.pkg]);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('sends none when the list can’t be read', async () => {
    api.get.mockRejectedValueOnce(new ApiError(401, 'signed_out', 'No library.'));
    expect(await extFor()).toBeUndefined();
  });
});

describe('reading the list', () => {
  it('keeps the list read before when a read fails', async () => {
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    api.get.mockRejectedValueOnce(new ApiError(503, 'away', 'Away.'));
    await readSources();
    expect(extNow()).toEqual([comick.pkg]);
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
    expect(extNow()).toEqual([comick.pkg]);
    answer();
    await going;
    expect(api.post).toHaveBeenCalledWith('/v1/extensions/add', { pkg: comick.pkg });
    expect(extNow()).toEqual([comick.pkg]);
  });

  it('puts it back when the server says no', async () => {
    api.get.mockResolvedValueOnce(list([comick]));
    await readSources();
    api.post.mockRejectedValueOnce(new ApiError(409, 'extension_too_many', 'Too many.'));
    await expect(pickSource(bato.pkg, true)).rejects.toThrow('Too many.');
    expect(extNow()).toEqual([comick.pkg]);
    api.post.mockRejectedValueOnce(new Error('offline'));
    await expect(pickSource(comick.pkg, false)).rejects.toThrow('offline');
    expect(extNow()).toEqual([comick.pkg]);
    expect(api.post).toHaveBeenLastCalledWith('/v1/extensions/remove', { pkg: comick.pkg });
  });

  it('adds or drops one only once', () => {
    expect(withPick(list([comick]), comick.pkg, true).mine).toEqual([comick.pkg]);
    expect(withPick(list([comick]), comick.pkg, false).mine).toEqual([]);
  });
});

describe('Breader’s Default Sources', () => {
  it('are all ticked until one is turned off, and only those off are sent, in one order', () => {
    const all = list([]);
    expect(all.core.every((c) => isOn(all, c.pkg))).toBe(true);
    expect(picksOf(all, ['en'])).toEqual({});
    const some = list([comick], [], [weeb, dex]);
    expect(isOn(some, dex.pkg)).toBe(false);
    expect(isOn(some, fire.pkg)).toBe(true);
    expect(picksOf(some, ['en'])).toEqual({ ext: [comick.pkg], off: [dex.pkg, weeb.pkg].sort() });
  });

  it('never sends one turned off that is no longer a default', () => {
    expect(offOf({ ...list([]), off: [weeb.pkg, 'eu.kanade.tachiyomi.extension.en.gone'] })).toEqual([weeb.pkg]);
  });

  it('reads an older server’s answer, which has none, as none', async () => {
    api.get.mockResolvedValueOnce({ approved: [bato], mine: [bato.pkg], asked: [] });
    await readSources();
    expect(picksNow()).toEqual({ ext: [bato.pkg] });
  });

  it('turns one off and on again without touching the library’s own', () => {
    const off = withPick(list([comick]), fire.pkg, false);
    expect(off.off).toEqual([fire.pkg]);
    expect(off.mine).toEqual([comick.pkg]);
    expect(withPick(off, fire.pkg, true).off).toEqual([]);
    expect(withPick(withPick(off, fire.pkg, false), fire.pkg, false).off).toEqual([fire.pkg]);
  });

  it('posts a default turned off and on as any other, and puts it back when the server says no', async () => {
    api.get.mockResolvedValueOnce(list([]));
    await readSources();
    api.post.mockResolvedValueOnce({ ok: true });
    await pickSource(dex.pkg, false);
    expect(api.post).toHaveBeenLastCalledWith('/v1/extensions/remove', { pkg: dex.pkg });
    expect(picksNow()).toEqual({ off: [dex.pkg] });
    api.post.mockRejectedValueOnce(new ApiError(409, 'extension_last', 'At least one source must be selected.'));
    await expect(pickSource(fire.pkg, false)).rejects.toThrow('At least one source must be selected.');
    expect(picksNow()).toEqual({ off: [dex.pkg] });
  });
});

const EN = ['en'];

describe('the last one ticked', () => {
  it('is the only one ticked, a default or the library’s own', () => {
    const oneDefault = list([], [], [dex, fire]);
    expect(countedOn(oneDefault, EN)).toEqual([weeb.pkg]);
    expect(isLastOn(oneDefault, weeb.pkg, EN)).toBe(true);
    const oneOwn = list([comick], [], [dex, fire, weeb]);
    expect(isLastOn(oneOwn, comick.pkg, EN)).toBe(true);
  });

  it('is none while two are ticked', () => {
    const two = list([comick], [], [dex, fire]);
    expect(isLastOn(two, weeb.pkg, EN)).toBe(false);
    expect(isLastOn(two, comick.pkg, EN)).toBe(false);
    expect(isLastOn(list([]), dex.pkg, EN)).toBe(false);
  });

  it('counts an 18+ one as any other', () => {
    const own = list([toonily], [], [dex, fire]);
    expect(countedOn(own, EN)).toEqual([weeb.pkg, toonily.pkg]);
    expect(isLastOn(own, weeb.pkg, EN)).toBe(false);
    const onlyAdult = list([toonily], [], [dex, fire, weeb]);
    expect(isLastOn(onlyAdult, toonily.pkg, EN)).toBe(true);
  });

  it('counts only those a search asks for the languages picked, never a grey one', () => {
    const spanish = card('InManga', 'es');
    const withSpanish = { ...list([], [], [dex, fire]), core: [dex, fire, weeb, spanish] };
    expect(countedOn(withSpanish, EN)).toEqual([weeb.pkg]);
    expect(isLastOn(withSpanish, weeb.pkg, EN)).toBe(true);
    expect(countedOn(withSpanish, ['en', 'es'])).toEqual([weeb.pkg, spanish.pkg]);
    expect(isLastOn(withSpanish, weeb.pkg, ['en', 'es'])).toBe(false);
    const ownSpanish = { ...withSpanish, core: [dex, fire, weeb], approved: [spanish], mine: [spanish.pkg] };
    expect(countedOn(ownSpanish, EN)).toEqual([weeb.pkg]);
    expect(isLastOn(ownSpanish, weeb.pkg, EN)).toBe(true);
    expect(isLastOn(ownSpanish, spanish.pkg, EN)).toBe(false);
  });

  it('counts a source for every language whatever is picked', () => {
    const onlyDex = list([], [], [fire, weeb]);
    expect(countedOn(onlyDex, [])).toEqual([dex.pkg]);
    expect(isLastOn(onlyDex, dex.pkg, [])).toBe(true);
  });

  it('is never one unticked', () => {
    expect(isLastOn(list([], [], [dex, fire]), dex.pkg, EN)).toBe(false);
  });

  it('is none from an older server, which sends no defaults and asks its own all the same', async () => {
    const old = { approved: [comick], mine: [comick.pkg], asked: [] } as unknown as ExtensionsAnswer;
    api.get.mockResolvedValueOnce(old);
    await readSources();
    const now = sourcesNow();
    if (now.state !== 'ready') throw new Error('not read');
    expect(isLastOn(now.list, comick.pkg, EN)).toBe(false);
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
    expect(askableFor(store, '', [], null)).toEqual({ match: null, offered: [] });
    expect(askableFor(store, '    ', [], null)).toEqual({ match: null, offered: [] });
  });

  it('asks for the one whose whole name is typed, in any case, with spaces round it', () => {
    expect(askableFor(store, '  kAGANE ', [], null).match?.name).toBe('Kagane');
  });

  it('offers names with the letters in them, those starting with them first, four at most', () => {
    const r = askableFor(store, 'ka', [], null);
    expect(r.match).toBeNull();
    expect(r.offered.map((c) => c.name)).toEqual(['Kagane', 'Mangakakalot']);
    expect(askableFor(store, 'manga', [], null).offered.map((c) => c.name)).toEqual(['Mangago', 'MangaTown', 'Manga Park', 'Mangakakalot']);
  });

  it('offers English and every-language ones before the rest', () => {
    const many = [card('Manga Lek', 'th'), card('Manga Ai', 'ar'), card('Manga One'), card('Manga Two', 'all')];
    expect(askableFor(many, 'manga', [], null).offered.map((c) => c.lang)).toEqual(['en', 'all', 'th', 'ar']);
  });

  it('takes English first of several with one name, and the one picked over it', () => {
    const tapas = store.filter((c) => c.name === 'Tapas');
    expect(askableFor(store, 'tapas', [], null).match).toBe(tapas[0]);
    expect(askableFor(store, 'Tapas', [], tapas[1]).match).toBe(tapas[1]);
    // Typed on past the pick's name, it's gone.
    expect(askableFor(store, 'Tapass', [], tapas[1]).match).toBeNull();
  });

  it('offers an 18+ one too, and none asked for already', () => {
    expect(askableFor(store, 'hentai place', [], null).match?.name).toBe('Hentai Place');
    expect(askableFor(store, 'kagane', [store[0]], null).match).toBeNull();
    expect(askableFor(store, 'kagane', [store[0]], store[0]).match).toBeNull();
  });

  it('finds nothing for odd characters, and doesn’t break on them', () => {
    expect(askableFor(store, '.*(?[', [], null)).toEqual({ match: null, offered: [] });
    expect(askableFor(store, '<script>', [], null)).toEqual({ match: null, offered: [] });
  });
});

describe('the order they show in', () => {
  it('is A to Z whatever the case, then by language', () => {
    const names = [card('vgperson'), card('Dark Legacy'), card('DB New Hope'), card('Tapas', 'es'), card('Tapas', 'all'), card('Ébène')];
    expect(byName(names).map((c) => `${c.name} ${c.lang}`)).toEqual(['Dark Legacy en', 'DB New Hope en', 'Ébène en', 'Tapas all', 'Tapas es', 'vgperson en']);
  });

  it('puts the ones given first, each lot A to Z', () => {
    const cards = [card('vgperson'), card('Dark Legacy'), toonily, comick, bato];
    const first = new Set([toonily.pkg, card('Dark Legacy').pkg]);
    expect(firstThenByName(cards, first).map((c) => c.name)).toEqual(['Dark Legacy', 'Toonily', 'Bato.to', 'Comick', 'vgperson']);
  });

  it('is plain A to Z with none given, or one given that isn’t listed', () => {
    const cards = [comick, bato, toonily];
    expect(firstThenByName(cards, new Set()).map((c) => c.name)).toEqual(['Bato.to', 'Comick', 'Toonily']);
    expect(firstThenByName(cards, new Set(['gone'])).map((c) => c.name)).toEqual(['Bato.to', 'Comick', 'Toonily']);
  });

  it('is fixed once from the library’s own as the list is read, none before', async () => {
    expect(orderOnce(null)).toBeNull();
    api.get.mockResolvedValueOnce(list([comick, toonily]));
    await readSources();
    const first = orderOnce(null);
    expect([...(first ?? [])].sort()).toEqual([comick.pkg, toonily.pkg].sort());
    // A tick or an untick while it's open keeps the order it had.
    await pickSource(bato.pkg, true);
    await pickSource(comick.pkg, false);
    expect(orderOnce(first)).toBe(first);
  });

  it('stays unfixed after a first read that failed, and is fixed by the next that works', async () => {
    api.get.mockRejectedValueOnce(new OfflineError());
    await readSources();
    expect(orderOnce(null)).toBeNull();
    api.get.mockResolvedValueOnce(list([toonily]));
    await readSources();
    expect([...(orderOnce(null) ?? [])]).toEqual([toonily.pkg]);
  });
});

describe('what a failure says', () => {
  it('says the server’s words, or that Breader can’t be reached, never that it syncs later', () => {
    expect(messageOf(new ApiError(409, 'extension_too_many', 'At most 30.'))).toBe('At most 30.');
    expect(messageOf(new OfflineError('Your changes sync when it’s back.'))).toBe('Breader can’t be reached right now. Try again.');
  });
});

describe('how the window shows one for the languages picked', () => {
  const spanish = card('InManga', 'es');
  const korean = card('Toonkor', 'ko');
  const ownKorean = card('Newtoki', 'ko');
  const withLangs: ExtensionsAnswer = { ...list([ownKorean]), core: [dex, fire, weeb, spanish, korean], approved: [comick, ownKorean] };
  const none = new Set<string>();

  it('shows live those for a language picked or for every language', () => {
    expect(lookOf(withLangs, weeb, EN, none)).toBe('live');
    expect(lookOf(withLangs, dex, EN, none)).toBe('live');
    expect(lookOf(withLangs, spanish, ['es'], none)).toBe('live');
    expect(lookOf(withLangs, comick, EN, none)).toBe('live');
  });

  it('greys the English defaults when English is not picked', () => {
    expect(lookOf(withLangs, weeb, ['es'], none)).toBe('grey');
    expect(lookOf(withLangs, weeb, [], none)).toBe('grey');
  });

  it('hides another language’s defaults when English is picked', () => {
    expect(lookOf(withLangs, spanish, EN, none)).toBe('hidden');
    expect(lookOf(withLangs, korean, ['es'], none)).toBe('hidden');
  });

  it('greys the library’s own for a language not picked, ticked or ticked as the window opened', () => {
    expect(lookOf(withLangs, ownKorean, EN, none)).toBe('grey');
    const unticked = { ...withLangs, mine: [] };
    expect(lookOf(unticked, ownKorean, EN, none)).toBe('hidden');
    expect(lookOf(unticked, ownKorean, EN, new Set([ownKorean.pkg]))).toBe('grey');
  });

  it('hides an approved one for a language not picked that the library never had', () => {
    const approvedKorean = { ...withLangs, approved: [comick, ownKorean, korean] };
    expect(lookOf(approvedKorean, card('Toonkor', 'ko'), EN, none)).toBe('hidden');
  });

  it('lists the live ones apart from the grey ones, each in the order they came', () => {
    expect(shownOf(withLangs, withLangs.core, ['es'], none)).toEqual({ live: [dex, fire, spanish], grey: [weeb] });
    expect(shownOf(withLangs, withLangs.core, EN, none)).toEqual({ live: [dex, fire, weeb], grey: [] });
  });

  it('never asks the library’s own for a language not picked, nor a grey default', () => {
    const both = { ...withLangs, mine: [comick.pkg, ownKorean.pkg] };
    expect(picksOf(both, EN)).toEqual({ ext: [comick.pkg], off: [korean.pkg, spanish.pkg].sort() });
    expect(picksOf(both, ['ko'])).toEqual({ ext: [ownKorean.pkg], off: [spanish.pkg, weeb.pkg].sort() });
    expect(picksOf(both, ['en', 'ko']).ext).toEqual([comick.pkg, ownKorean.pkg].sort());
  });
});

describe('what a series’ page sends', () => {
  const raw: ExtensionCard = { ...card('Raw', 'ko') };
  const hans: ExtensionCard = { ...card('Hans', 'zh-Hans') };
  const both = (): ExtensionsAnswer => {
    const l = list([comick]);
    return { ...l, core: [...l.core, raw, hans] };
  };

  it('is its own language’s sources, whatever’s picked on this device', async () => {
    api.get.mockResolvedValueOnce(both());
    expect(await picksFor('ko')).toEqual({ off: [hans.pkg, weeb.pkg].sort() });
    expect(picksNow('en')).toEqual({ ext: [comick.pkg], off: [hans.pkg, raw.pkg].sort() });
    expect(picksNow()).toEqual(picksNow('en'));
  });

  it('knows a store’s own name for a language', async () => {
    api.get.mockResolvedValueOnce(both());
    expect((await picksFor('zh')).off).not.toContain(hans.pkg);
  });
});
