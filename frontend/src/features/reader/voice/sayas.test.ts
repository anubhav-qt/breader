import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HONORIFICS } from '@breader/shared/honorifics';
import { spokenIn } from '@breader/shared/spoken-newer';
import type { Lang } from '@breader/shared/voices';
import type { Reading } from '../../../books/furigana';

let saved: Record<string, unknown> = {};
vi.mock('../settings', () => ({
  readSetting: (name: string) => saved[name],
  writeSetting: (name: string, value: unknown) => { saved[name] = value; },
}));

/** The app's list, read again with these words said another way. */
async function listOf(words: Record<string, string>) {
  saved = { sayAs: words };
  const heard: Record<string, () => void> = {};
  vi.stubGlobal('window', { addEventListener: (name: string, hear: () => void) => { heard[name] = hear; } });
  vi.resetModules();
  return { ...await import('./sayas'), again: () => heard['breader:settings']() };
}

async function saying(words: Record<string, string>, lang: Lang = 'en') {
  const { respell } = await listOf(words);
  return (text: string, readings?: Reading[]) => respell(text, lang, readings).said;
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

describe('a name’s ending said the reader’s way', () => {
  it('changes after any name, with a space where its hyphen was', async () => {
    const say = await saying({ '-san': 'sahn' });
    expect(say('Ayanokoji-san met TANAKA-SAN.')).toBe('Ayanokoji sahn met TANAKA sahn.');
    expect(say('Ayanokoji-san’s desk')).toBe('Ayanokoji sahn’s desk');
    expect(say('Ayanokoji\u2010san, Ayanokoji\u2011san')).toBe('Ayanokoji sahn, Ayanokoji sahn');
  });

  it('leaves the name before it said as it was', async () => {
    const line = 'Ike-san, Kurosagi-san, Kaede-san, Yamada-san, onee-san, Kate-san, Kyo\u0304suke-san';
    const asBuiltIn = spokenIn('en', (await saying({}))(line));
    const asChanged = spokenIn('en', (await saying({ '-san': 'sahn' }))(line));
    expect(asBuiltIn).toBe('Eekeh saan, Koo roh sah ghee saan, Ka eh deh saan, Yamada saan, Ohneh saan, Kate saan, Kyoh skeh saan');
    expect(asChanged).toBe(asBuiltIn.replace(/saan/g, 'sahn'));
    expect((await saying({ '-san': 'sahn' }, 'de'))('Ike-san')).toBe('Ike sahn');
  });

  it('works on either of two in a row', async () => {
    const both = 'Ike-kun-sensei';
    expect(spokenIn('en', (await saying({ '-sensei': 'sen say' }))(both))).toBe('Eekeh kuhn sen say');
    expect(spokenIn('en', (await saying({ '-kun': 'koon' }))(both))).toBe('Eekeh koon sensay');
  });

  it('never changes the same letters anywhere else', async () => {
    const say = await saying({ '-san': 'sahn' });
    const others = 'San Francisco, san, -san, a -san, 4-san, Ayanokoji-sandwich, Ayanokoji—san';
    expect(say(others)).toBe(others);
  });

  it('works beside the name said another way, and under the two kept as one', async () => {
    expect((await saying({ '-san': 'sahn', ayanokoji: 'eye anno koji' }))('Ayanokoji-san')).toBe('eye anno koji sahn');
    const whole = await saying({ '-san': 'sahn', ayanokoji: 'eye anno koji', 'ayanokoji-san': 'mister koji' });
    expect(whole('Ayanokoji-san and Ayanokoji\u2011san, Yamada-san')).toBe('mister koji and mister koji, Yamada sahn');
  });

  it('leaves the reader’s own way of saying the name before it to them', async () => {
    const say = await saying({ kaede: 'Hina', ayanokoji: 'Aya Noge' });
    expect(spokenIn('en', say('Kaede-san and Ayanokoji-san'))).toBe('hina saan and aya noge saan');
    expect(spokenIn('en', say('Kaede left. Ayanokoji, Ayanokoji-sandwich'))).toBe('hina left. Aya Noge, Aya Noge-sandwich');
    expect((await saying({ kaede: 'Hina' }, 'de'))('Kaede ging.')).toBe('Hina ging.');
    expect(spokenIn('en', (await saying({ kaede: 'Hina', '-san': 'sahn' }))('Kaede-san'))).toBe('hina sahn');
  });

  it('is another word than the same letters kept without the hyphen', async () => {
    const say = await saying({ san: 'sen', koji: 'ko gee' });
    expect(say('San Francisco, Kai-san, Kai\u2011San, san-serif, 4-san')).toBe('sen Francisco, Kai-san, Kai\u2011San, sen-serif, 4-sen');
    expect(say('Kai-koji')).toBe('Kai-ko gee');
  });

  it('is said without a hyphen typed before its new way, as a voice stops at one', async () => {
    expect((await saying({ '-san': '-sahn' }))('Yamada-san left.')).toBe('Yamada sahn left.');
    expect((await saying({ '-san': '\u2011 sa-hn' }))('Yamada-san left.')).toBe('Yamada sa-hn left.');
    expect((await saying({ '-san': '-' }))('Yamada-san left.')).toBe('Yamada-san left.');
  });

  it('says where it stood, and how long its new way is', async () => {
    const { respell } = await listOf({ '-san': 'sahn' });
    expect(respell('Oh, Kai-san!', 'fr').swaps).toEqual([{ start: 7, end: 11, len: 5 }]);
  });

  it('finds words kept with a look-alike hyphen, before it counted as the plain one', async () => {
    const list = await listOf({ 'jean\u2010luc': 'zhon luke' });
    expect(list.respell('Jean\u2010Luc, Jean-Luc', 'en').said).toBe('zhon luke, zhon luke');
    expect(list.sayAsFor('Jean-Luc')).toBe('zhon luke');
  });
});

describe('how a word is said before the reader changes it', () => {
  it('is the word itself, and for an ending the way built in, in English alone', async () => {
    const { saidAtFirst } = await listOf({});
    expect(saidAtFirst('Ayanokoji', 'en')).toBe('Ayanokoji');
    expect(saidAtFirst('Ayanokoji-san', 'en')).toBe('Ayanokoji-san');
    expect(saidAtFirst('San', 'en')).toBe('San');
    for (const [ending, say] of Object.entries(HONORIFICS)) {
      expect(saidAtFirst(`-${ending.toUpperCase()}`, 'en')).toBe(say);
      expect(saidAtFirst(`\u2011${ending}`, 'fr')).toBe(ending);
    }
  });
});

describe('the reader’s own way, as a voice is given it', () => {
  it('has no hyphen before it, and is never taken for a name in English', async () => {
    const { ownWay } = await listOf({});
    expect(ownWay('-sahn', 'en')).toBe('sahn');
    expect(ownWay(' \u2011 sa-hn', 'fr')).toBe('sa-hn');
    expect(ownWay('Hina', 'en')).toBe('hina');
    expect(ownWay('Hina', 'de')).toBe('Hina');
    expect(ownWay('Zhon Luke', 'en')).toBe('Zhon Luke');
    expect(ownWay('--', 'en')).toBe('');
  });
});

describe('keeping how to say it', () => {
  it('keeps an ending apart from the word, and forgets it once cleared', async () => {
    const list = await listOf({});
    list.setSayAs('-San', ' sahn ', 'saan');
    expect(saved.sayAs).toEqual({ '-san': 'sahn' });
    list.again();
    expect(list.sayAsFor('\u2011san')).toBe('sahn');
    expect(list.sayAsFor('san')).toBeUndefined();
    list.setSayAs('-san', '  ', 'saan');
    expect(saved.sayAs).toEqual({});
  });

  it('keeps nothing said as it is already, but the plain letters where that’s another way', async () => {
    const list = await listOf({ '-san': 'sahn' });
    list.setSayAs('-san', 'Saan', 'saan');
    expect(saved.sayAs).toEqual({});
    list.setSayAs('-san', 'san', 'saan');
    expect(saved.sayAs).toEqual({ '-san': 'san' });
    list.again();
    list.setSayAs('Ann', 'ann');
    expect(saved.sayAs).toEqual({ '-san': 'san' });
  });
});
