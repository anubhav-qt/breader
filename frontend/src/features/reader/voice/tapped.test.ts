import { describe, expect, it } from 'vitest';
import { HONORIFICS } from '@breader/shared/honorifics';
import { endingAt, runAt, wordWithin } from './tapped';

/** What a tap on the letter marked by | picks. */
function tapped(marked: string): string | null {
  const at = marked.indexOf('|');
  const text = marked.replace('|', '');
  const run = runAt(text, at);
  if (!run) return null;
  return text.slice(...wordWithin(text, run, at));
}

/** A name's ending at the letter marked by |. */
function ending(marked: string): string | null {
  const text = marked.replace('|', '');
  const found = endingAt(text, marked.indexOf('|'));
  return found && text.slice(...found);
}

describe('the word a tap is on', () => {
  it('is a name alone, or its ending alone with the hyphen', () => {
    for (const on of ['|Ayanokoji-san', 'Ayano|koji-san', 'Ayanokoj|i-san']) expect(tapped(`“${on}, wait”`), on).toBe('Ayanokoji');
    for (const on of ['Ayanokoji|-san', 'Ayanokoji-|san', 'Ayanokoji-sa|n']) expect(tapped(`“${on}, wait”`), on).toBe('-san');
  });

  it('is the ending just past its last letter, as at the end of any word', () => {
    expect(tapped('Ayanokoji-san| said')).toBe('-san');
    expect(tapped('Ayanokoji| said')).toBe('Ayanokoji');
  });

  it('is the ending of every honorific, however it’s written', () => {
    for (const end of Object.keys(HONORIFICS)) {
      expect(tapped(`Ayanokoji-|${end} said`)).toBe(`-${end}`);
      expect(tapped(`Ayano|koji-${end} said`)).toBe('Ayanokoji');
    }
    expect(tapped('AYANOKOJI-S|AN')).toBe('-SAN');
    expect(tapped('Ayanokoji\u2011s|an')).toBe('\u2011san');
    expect(tapped('Ayanokoji|\u2010san')).toBe('\u2010san');
    expect(tapped('Ayano|koji\u2011san')).toBe('Ayanokoji');
  });

  it('is the ending alone when the name is someone’s', () => {
    for (const on of ['|-san’s', '-s|an’s', '-san|’s', '-san’|s']) expect(tapped(`Ayanokoji${on} desk`), on).toBe('-san');
    expect(tapped('Ayano|koji-san’s desk')).toBe('Ayanokoji');
  });

  it('is the one of two endings that was tapped', () => {
    expect(tapped('Ka|i-san-san')).toBe('Kai');
    expect(tapped('Kai-s|an-san')).toBe('-san');
    expect(endingAt('Kai-san-san', 5)).toEqual([3, 7]);
    expect(endingAt('Kai-san-san', 7)).toEqual([7, 11]);
    expect(wordWithin('Kai-san-san', [0, 11], 5)).toEqual([3, 7]);
    expect(wordWithin('Kai-san-san', [0, 11], 9)).toEqual([7, 11]);
  });

  it('is all of any other word with a hyphen or an apostrophe', () => {
    for (const word of ['well-known', 'Jean-Luc', 'Ayanokoji-sandwich', 'san-serif', 'don’t', 'rock-’n’-roll']) {
      for (let i = 0; i < word.length; i++) expect(tapped(`a ${word.slice(0, i)}|${word.slice(i)}.`), `${word} ${i}`).toBe(word);
    }
    expect(tapped('S|an Francisco')).toBe('San');
    expect(tapped("he said 'S|an' to her")).toBe('San');
    expect(tapped("he said |'San-' to her")).toBe('San');
  });

  it('is nothing between words', () => {
    expect(tapped('one |— two')).toBeNull();
    expect(tapped('one | -')).toBeNull();
    expect(tapped('|')).toBeNull();
  });

  it('is one of a Japanese sentence’s words', () => {
    expect(tapped('時計|が鳴り')).toBe('が');
  });
});

describe('a name’s ending', () => {
  it('stands right after a name, at the end of its word', () => {
    expect(ending('Ayanokoji-|san')).toBe('-san');
    expect(ending('Ayanokoji-san| said')).toBe('-san');
    expect(ending('Ayanokoji-san |said')).toBeNull();
    expect(ending('Ayano|koji-san')).toBeNull();
    expect(ending('San| Francisco')).toBeNull();
    expect(ending('a -|san')).toBeNull();
    expect(ending('Ayanokoji-|sandwich')).toBeNull();
  });
});
