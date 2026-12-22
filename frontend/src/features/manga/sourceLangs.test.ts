import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionCard, ExtensionsAnswer } from '@breader/shared/extensions';

// The tests run in Node: this device's storage, kept in a map, there before the module reads it.
const { api, stored } = vi.hoisted(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => { stored.set(k, v); },
    clear: () => stored.clear(),
  });
  return { api: { get: vi.fn(), post: vi.fn() }, stored };
});
vi.mock('../../lib/api', () => ({ api, ApiError: Error, OfflineError: Error }));

import { forgetLangs, keepLangs, keptLangsNow, langAsk, pickedLangs } from '../../lib/mangaLangs';
import { readMangaPrefs, writeMangaPrefs } from '../../lib/mangadex';
import { browseLangs, canAskLang, inLangs, langsOf, langsOff, langsSaid, pickedName, sourceLangName, withLang } from './sourceLangs';
import { askLanguage, forgetSources, picksNow, picksOf, readSources, sourcesNow } from './sources';

const card = (name: string, lang: string): ExtensionCard => ({ pkg: `eu.kanade.tachiyomi.extension.${lang.toLowerCase()}.${name.toLowerCase().replace(/\W/g, '')}`, name, lang, adult: false });

const dex: ExtensionCard = { pkg: 'mangadex', name: 'MangaDex', lang: 'all', adult: false };
const fire = card('MangaFire', 'all');
const weeb = card('Weeb Central', 'en');
const asura = card('Asura Scans', 'en');
const inmanga = card('InManga', 'es');
const mango = card('Mango Toons', 'pt-BR');
const dm5 = card('DM5', 'zh');
const zona = card('ZonaTMO', 'es');
const bili = card('Bilibili', 'zh-Hans');

const list = (mine: ExtensionCard[] = [], off: ExtensionCard[] = []): ExtensionsAnswer => ({
  core: [dex, fire, asura, weeb, inmanga, mango, dm5],
  off: off.map((c) => c.pkg),
  approved: [zona, bili],
  mine: mine.map((c) => c.pkg),
  asked: [],
  askedLangs: [],
});

beforeEach(() => {
  stored.clear();
  forgetLangs();
  forgetSources();
  api.get.mockReset();
  api.post.mockReset();
});

describe('the languages listed', () => {
  it('are those the sources are for, English first, then A to Z by name, never every-language', () => {
    // zh and zh-Hans are one language, as MangaDex has it.
    expect(langsOf(list())).toEqual(['en', 'zh', 'pt-br', 'es']);
    expect(langsOf(list()).map(sourceLangName)).toEqual(['English', 'Chinese (Simplified)', 'Portuguese (Brazil)', 'Spanish']);
  });

  it('are MangaDex’s too in Browse, each once, before the sources are known and after', () => {
    const before = browseLangs(null);
    expect(before[0]).toBe('en');
    expect(before).toContain('fr');
    const after = browseLangs({ ...list(), approved: [zona, bili, card('Quechua Scans', 'qu')] });
    expect(after).toHaveLength(before.length + 1);
    expect(after).toContain('qu');
    expect(new Set(after).size).toBe(after.length);
  });

  it('always have English, even with no English source', () => {
    expect(langsOf({ ...list(), core: [dex], approved: [inmanga] })).toEqual(['en', 'es']);
  });
});

describe('the languages picked before the reader picks any', () => {
  it('are English alone, whatever the browser speaks', () => {
    expect(keptLangsNow()).toBeNull();
    expect(pickedLangs(keptLangsNow())).toEqual(['en']);
  });

  it('are a fresh list each time, so a change to one never changes the next', () => {
    const first = pickedLangs(null);
    first.push('es');
    expect(pickedLangs(null)).toEqual(['en']);
  });
});

describe('a pick', () => {
  it('is kept on this device and read back, in lower case, once each', () => {
    expect(keptLangsNow()).toBeNull();
    keepLangs(['es', 'pt-BR', 'es']);
    expect(keptLangsNow()).toEqual(['es', 'pt-br']);
    forgetLangs();
    expect(keptLangsNow()).toEqual(['es', 'pt-br']);
    expect(pickedLangs(keptLangsNow())).toEqual(['es', 'pt-br']);
  });

  it('can be none at all, which is kept too', () => {
    keepLangs([]);
    forgetLangs();
    expect(keptLangsNow()).toEqual([]);
    expect(pickedLangs(keptLangsNow())).toEqual([]);
    expect(pickedName([])).toBe('Languages');
  });

  it('reads anything odd kept as no pick', () => {
    localStorage.setItem('breader.sourceLangs.v1', '{"en":1}');
    forgetLangs();
    expect(keptLangsNow()).toBeNull();
    localStorage.setItem('breader.sourceLangs.v1', '[1,2]');
    forgetLangs();
    expect(keptLangsNow()).toBeNull();
    localStorage.setItem('breader.sourceLangs.v1', 'not json');
    forgetLangs();
    expect(keptLangsNow()).toBeNull();
  });

  it('ticks and unticks one language', () => {
    expect(withLang(['en'], 'es')).toEqual(['en', 'es']);
    expect(withLang(['en', 'es'], 'es')).toEqual(['en']);
    expect(withLang(['en'], 'en')).toEqual([]);
  });

  it('is named by its one language, or by how many', () => {
    expect(pickedName(['en'])).toBe('English');
    expect(pickedName(['zh-hans'])).toBe('Chinese (Simplified)');
    expect(pickedName(['en', 'es'])).toBe('2 Languages');
  });
});

describe('Browse’s own language, from when it had one', () => {
  const keptByBrowse = (prefs: object) => {
    stored.set('breader.mangadex.v1', JSON.stringify(prefs));
    forgetLangs();
  };

  it('becomes the pick, once, and the rest of what Browse kept stays', () => {
    stored.set('breader.sourceLangs.v1', '["en","es"]');
    keptByBrowse({ lang: 'ko', adult: true, sort: 'rated' });
    expect(keptLangsNow()).toEqual(['ko']);
    expect(readMangaPrefs()).toMatchObject({ lang: 'ko', adult: true, sort: 'rated' });
    keepLangs(['ko', 'en']);
    forgetLangs();
    expect(keptLangsNow()).toEqual(['ko', 'en']);
  });

  it('leaves the Sources window’s pick as it was when it was English or any', () => {
    stored.set('breader.sourceLangs.v1', '["en","es"]');
    keptByBrowse({ lang: 'en' });
    expect(keptLangsNow()).toEqual(['en', 'es']);
    keptByBrowse({ lang: '' });
    expect(keptLangsNow()).toEqual(['en', 'es']);
    stored.clear();
    keptByBrowse({ lang: '' });
    expect(pickedLangs(keptLangsNow())).toEqual(['en']);
  });

  it('is never kept with Browse’s other picks again', () => {
    keepLangs(['fr']);
    writeMangaPrefs({ ...readMangaPrefs(), adult: true });
    expect(JSON.parse(stored.get('breader.mangadex.v1') ?? '{}')).not.toHaveProperty('lang');
    expect(readMangaPrefs()).toMatchObject({ lang: 'fr', adult: true });
  });
});

describe('the pick in an ask', () => {
  it('has a comma between, the first ticked first, and leaves out what no server takes', () => {
    expect(langAsk(['en', 'pt-br'])).toBe('en,pt-br');
    expect(langAsk(['ko', 'en'])).toBe('ko,en');
    expect(langAsk([])).toBe('');
    expect(langAsk(['en', 'x', 'odd one'])).toBe('en');
  });

  it('is said in words when a search finds nothing', () => {
    expect(langsSaid('')).toBeNull();
    expect(langsSaid('ko')).toBe('Korean');
    expect(langsSaid('en,ko')).toBe('English or Korean');
    expect(langsSaid('en,ko,fr')).toBe('3 languages');
  });
});

describe('what a search asks', () => {
  it('asks every default for English with English picked, and sends the other languages’ as off', () => {
    expect(picksOf(list(), ['en'])).toEqual({ off: [dm5.pkg, inmanga.pkg, mango.pkg].sort() });
  });

  it('asks only MangaDex and MangaFire of the defaults with no language picked', () => {
    const off = picksOf(list(), []).off ?? [];
    expect(off).not.toContain(dex.pkg);
    expect(off).not.toContain(fire.pkg);
    expect(off).toEqual([asura.pkg, dm5.pkg, inmanga.pkg, mango.pkg, weeb.pkg].sort());
  });

  it('asks a language’s defaults once it’s picked, in any case', () => {
    expect(picksOf(list(), ['en', 'es', 'pt-br', 'zh'])).toEqual({});
    expect(langsOff(list(), ['PT-BR'.toLowerCase()])).not.toContain(mango.pkg);
  });

  it('asks the library’s own only for a language picked, and keeps a default it turned off off', () => {
    expect(picksOf(list([zona], [weeb]), ['en'])).toEqual({ off: [dm5.pkg, inmanga.pkg, mango.pkg, weeb.pkg].sort() });
    expect(picksOf(list([zona], [weeb]), ['en', 'es'])).toEqual({ ext: [zona.pkg], off: [dm5.pkg, mango.pkg, weeb.pkg].sort() });
  });

  it('sends each default once, turned off and in a language not picked alike', () => {
    expect(picksOf(list([], [inmanga]), ['en']).off).toEqual([dm5.pkg, inmanga.pkg, mango.pkg].sort());
  });

  it('goes by English alone before a pick, and by the pick after it', async () => {
    api.get.mockResolvedValueOnce(list());
    await readSources();
    expect(picksNow().off).toEqual([dm5.pkg, inmanga.pkg, mango.pkg].sort());
    keepLangs(['en', 'es']);
    expect(picksNow().off).toEqual([dm5.pkg, mango.pkg].sort());
  });
});

describe('the window’s list', () => {
  it('shows a source for a language picked, or for every language', () => {
    expect(inLangs(fire, [])).toBe(true);
    expect(inLangs(dex, [])).toBe(true);
    expect(inLangs(mango, ['pt-br'])).toBe(true);
    expect(inLangs(mango, ['en'])).toBe(false);
    expect(inLangs(card('Odd', 'other'), [])).toBe(true);
  });
});

describe('Request a Language', () => {
  const langs = ['en', 'es', 'zh-hans'];

  it('asks for a name typed, not empty, not listed, not asked already', () => {
    expect(canAskLang('French', langs, [])).toBe(true);
    expect(canAskLang('', langs, [])).toBe(false);
    expect(canAskLang('   ', langs, [])).toBe(false);
    expect(canAskLang('spanish', langs, [])).toBe(false);
    expect(canAskLang(' ES ', langs, [])).toBe(false);
    expect(canAskLang('Chinese (Simplified)', langs, [])).toBe(false);
    expect(canAskLang('  french  ', langs, ['French'])).toBe(false);
    expect(canAskLang('Old  Norse', langs, ['old norse'])).toBe(false);
  });

  it('takes odd characters as a name like any other', () => {
    expect(canAskLang('<script>', langs, [])).toBe(true);
    expect(canAskLang('.*(?[', langs, [])).toBe(true);
  });

  it('shows the name asked for once, its spaces made one', async () => {
    api.get.mockResolvedValueOnce(list());
    await readSources();
    api.post.mockResolvedValue({ ok: true });
    await askLanguage('  Old   Norse ');
    expect(api.post).toHaveBeenLastCalledWith('/v1/extensions/ask-language', { name: 'Old Norse' });
    await askLanguage('old norse');
    const now = sourcesNow();
    if (now.state !== 'ready') throw new Error('not read');
    expect(now.list.askedLangs).toEqual(['old norse']);
  });

  it('shows nothing asked when the server says no', async () => {
    api.get.mockResolvedValueOnce(list());
    await readSources();
    api.post.mockRejectedValueOnce(new Error('Slow down.'));
    await expect(askLanguage('French')).rejects.toThrow('Slow down.');
    const now = sourcesNow();
    if (now.state !== 'ready') throw new Error('not read');
    expect(now.list.askedLangs).toEqual([]);
  });

  it('reads an older server’s answer, which has none asked, as none', async () => {
    api.get.mockResolvedValueOnce({ core: [], off: [], approved: [], mine: [], asked: [] });
    await readSources();
    const now = sourcesNow();
    if (now.state !== 'ready') throw new Error('not read');
    expect(now.list.askedLangs).toEqual([]);
  });
});
