import { HONORIFICS } from '@breader/shared/honorifics';
import { spokenIn } from '@breader/shared/spoken-newer';
import { LANGS } from '@breader/shared/voices';
import { describe, expect, it } from 'vitest';

/* What Phonon is given to say for the Japanese names in an English book. How each sounds: evals/voice/. */

const said = (text: string) => spokenIn('en', text);

describe('a Japanese name’s ending', () => {
  it('is given with no hyphen, which the voice says aloud, and its own vowel', () => {
    expect(said('Yamada-san bowed.')).toBe('Yamada saan bowed.');
    for (const [ending, way] of Object.entries(HONORIFICS)) {
      expect(said(`Yamada-${ending}, wait!`)).toBe(`Yamada ${way}, wait!`);
    }
  });

  it('is found however it’s typed, with its "’s", and two in a row', () => {
    expect(said('YAMADA-SAN, Yamada‐San, Yamada‑kun')).toBe('YAMADA saan, Yamada saan, Yamada kuhn');
    expect(said('Yamada-san’s desk, Yamada-chan\'s')).toBe('Yamada saan’s desk, Yamada chahn\'s');
    expect(said('Yamada-kun-sensei')).toBe('Yamada kuhn sensay');
  });

  it('is only ever an ending', () => {
    const others = 'San Francisco, san, -san, a -san, 4-san, Yamada-sandwich, Yamada—san, Yamada-san2, Yamada-sán, '
      + 'double-chin, sun-tan, twenty-one, Yamada san';
    expect(said(others)).toBe(others);
  });

  it('is left as written in every other language', () => {
    for (const lang of LANGS) {
      if (lang !== 'en') expect(spokenIn(lang, 'Kaede-san')).toContain('Kaede-san');
    }
  });
});

describe('a Japanese name', () => {
  it('is spelled as the voice says it right', () => {
    expect(said('Kaede saw Ichinose’s bag.')).toBe('Ka eh deh saw Eechee noseh’s bag.');
    expect(said('Kaede-chan')).toBe('Ka eh deh chahn');
    expect(said('“Kaede!” (Kaede)')).toBe('“Ka eh deh!” (Ka eh deh)');
  });

  it('is left as written when it’s right so, or not known', () => {
    const right = 'Ayanokoji, Tanaka and Yamamoto';
    expect(said(right)).toBe(right);
    expect(said('Ayanokoji-san')).toBe('Ayanokoji saan');
    // Looks Japanese, but so does Yosemite: without an ending nobody can tell.
    expect(said('Kurosagi')).toBe('Kurosagi');
  });

  it('is one name however its long vowels are written', () => {
    for (const way of ['Ryuuen', 'Ryuen', 'Ryūen', 'Ryu\u0304en']) expect(said(way)).toBe('Ryoo en');
    for (const way of ['Satou', 'Sato', 'Satoo', 'Satō']) expect(said(way)).toBe('Sahtoh');
  });

  it('starts with a capital, and shouted has five letters or more', () => {
    expect(said('kaede, KAEDE!')).toBe('kaede, Ka eh deh!');
    expect(said('KEI, REI')).toBe('KEI, REI');
    expect(said('KEI-SAN')).toBe('Kay saan');
  });

  it('that’s an English word or name too needs an ending', () => {
    const english = 'Ike won. Rio was hot. Memento Mori. Todo list. A Honda.';
    expect(said(english)).toBe(english);
    expect(said('Ike-kun, Todo-san, Mori-sensei')).toBe('Eekeh kuhn, Todoh saan, Moh ree sensay');
  });

  it('is family too, in small letters or not', () => {
    expect(said('Onee-sama, onee-chan, tou-san')).toBe('Ohneh sama, Ohneh chahn, Toh saan');
    expect(said('Otou-san and Okaa-san')).toBe('Ohtoh saan and Okaa saan');
  });

  it('nobody measured is said a syllable at a time, with an ending', () => {
    const ways = {
      // Every long vowel is one sound.
      Kousei: 'Koh say', Shintarou: 'Sheen tah roh', Oogami: 'Oh gah mee', Shuuhei: 'Shoo hay', Shuu: 'Shoo', Seiya: 'Say yah',
      Heiwajima: 'Hay wah jee mah', Aikawa: 'Eye kah wah', Daichi: 'Dye chee', Hiiragi: 'Hee rah ghee',
      // Two vowels beside each other are two sounds.
      Maeda: 'Mah eh dah', Naofumi: 'Nah oh foo mee', Ikuo: 'Ee koo oh', Umeda: 'Oo meh dah', Satone: 'Sah toh neh',
      // A "g" is never a "j".
      Genta: 'Ghen tah', Kengeki: 'Ken gheh kee', Yanagi: 'Yah nah ghee',
      // The "u" of "suke" is hardly said.
      Kyousuke: 'Kyoh skeh', Sukegawa: 'Skeh gah wah',
      // An "n" or a doubled letter ends a syllable, but an "n" before a vowel starts one.
      Teppei: 'Tep pay', Etchuu: 'Et choo', Minegishi: 'Mee neh ghee shee',
    };
    for (const [name, way] of Object.entries(ways)) expect(said(`${name}-san`)).toBe(`${way} saan`);
  });

  it('nobody measured, but read right in English, is left as written', () => {
    for (const name of ['Kurosawa', 'Kitamura', 'Tamaki']) expect(said(`${name}-san`)).toBe(`${name} saan`);
  });

  it('that no other spelling made better is left as written', () => {
    for (const name of ['Uzumaki', 'Watanabe', 'Yui', 'Abe']) expect(said(`${name}-san`)).toBe(`${name} saan`);
  });

  it('that isn’t Japanese keeps its letters before an ending', () => {
    const names = [
      'Emilia', 'Alice', 'Lee', 'Smith', 'Luna', 'Roxy', 'Julie', 'Tia', 'Weiss',
      // Western names and English words of Japanese syllables.
      'Mike', 'Naomi', 'Joe', 'Kate', 'Sue', 'Gina', 'Penguin', 'Pirate', 'Mage', 'Someone',
      // Each has two letters together no Japanese name in an English book has.
      'Rosie', 'Katie', 'Tuomi', 'Hue', 'Suzie', 'Sadie', 'Duane', 'Kaye', 'Meiyi', 'Bowie', 'Guowu', 'Rowe', 'Rafe', 'Tsai',
      'Renee', 'Boone', 'Jennie', 'Anne', 'Odette', 'Antoinette',
    ];
    for (const name of names) expect(said(`${name}-san`)).toBe(`${name} saan`);
  });

  it('in the reader’s own spelling is left to them', () => {
    // As voice/sayas.ts gives it: small before an ending.
    expect(said('ko gee-san')).toBe('ko gee saan');
    expect(said('kay eh day-san')).toBe('kay eh day saan');
  });
});

describe('English', () => {
  it('is never changed', () => {
    const line = 'Karen, Megan, Susan, Ken, Naomi, Dakota, Arizona, Minnesota, Yosemite, Kate, Jane, Jose, Tokyo, Osaka, '
      + 'Someone, Anyone, Suede, Karate, Kimono, Sake, Tsunami, Toyota, Barbados, Monaco, Tomato, Potato, Banana.';
    expect(said(line)).toBe(line);
    expect(said(line.toLowerCase())).toBe(line.toLowerCase());
    expect(said(line.toUpperCase())).toBe(line.toUpperCase());
  });

  it('keeps a word with a number or a mark in it', () => {
    const line = '2Kaede, Kaede2, Kae\u0301de';
    expect(said(line)).toBe(line);
  });

  it('keeps every mark and space', () => {
    const line = '  “Well-known… twenty-one,” she said — (it’s Jean-Luc’s!) 3.5% * * *\n';
    expect(said(line)).toBe(line);
    expect(said('')).toBe('');
  });
});
