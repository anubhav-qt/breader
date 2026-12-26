import { withNamesSaid } from './japanese-names.ts';
import type { Lang } from './voices.ts';

/*
 * A line made ready for Phonon in the ten newer languages (ADR 0006), for the few things their
 * models read wrong (found by the voice eval, evals/voice/). Phonon still does the rest: numbers,
 * dates, money, titles. The first five languages are said as they're written, but for the Japanese
 * names in an English book (japanese-names.ts).
 */

const AS_WRITTEN = new Set<Lang>(['fr', 'de', 'es', 'pt']);

/**
 * Marks with no sound at the start of a line, after a quote's own mark or not: "… I don't know",
 * ", she said". Several voices say such a line twice. Not a minus or a point before a number.
 */
const OPENING_MARKS = /^(["“”„‘’«»「『（(]*)(?:[\s,;:…‥・、。–—―]|[.-](?!\d))+/u;

/** A wave or a low line, read as its name or as babble after the words. */
const NO_SOUND = /[~～〜_]+/g;

/** Dots and brackets in a Japanese line: read as "dotto", or as words that aren't there. A pause instead. */
const JAPANESE_PAUSES = /(?:…|‥|・{2,}|。{2,}|\.{2,}|[（(【】〈《〔[、\u3000])+/g;
const JAPANESE_CLOSERS = /[）)〉》〕\]]+/g;

/** Common Japanese words every voice, or some, read wrong in kanji and right in kana. */
const IN_KANA: Array<[RegExp, string]> = [
  [/今朝/g, 'けさ'],
  [/急(?=[いがぎぐげ])/g, 'いそ'],
  [/真夜中/g, 'まよなか'],
  [/台所/g, 'だいどころ'],
  [/下手(?!人)/g, 'へた'],
  [/頷/g, 'うなず'],
  [/瞬き/g, 'まばたき'],
  [/瞬く間/g, 'またたくま'],
  [/三日後/g, 'みっかご'],
  [/一月一日/g, 'いちがつついたち'],
  [/元日/g, 'がんじつ'],
  [/雪崩/g, 'なだれ'],
  [/八百屋/g, 'やおや'],
  [/玄人/g, 'くろうと'],
  [/[吾我]輩/g, 'わがはい'],
  [/空が(?=真)/g, 'そらが'],
  [/云(?!々)/g, 'い'],
];

/** The fewest letters a Japanese line has to be given a comma first: a shorter one would be said twice. */
const ROOM_FROM = 6;

function spokenJapanese(text: string): string {
  let out = text.replace(JAPANESE_CLOSERS, '').replace(JAPANESE_PAUSES, '、');
  // No pause to start with, nor beside a mark that has one of its own.
  out = out.replace(/^[「『、]+|(?<=[。！？!?])、|、(?=[。！？!?])/g, '');
  for (const [kanji, kana] of IN_KANA) {
    out = out.replace(kanji, kana);
  }
  const letters = out.match(/\p{L}/gu) ?? [];
  if (letters.length < ROOM_FROM) return out;
  // A comma first gives the voice room: straight at its start, "kyo" is heard as "cho".
  return `、${out}`;
}

/** `text` as Phonon should read it in a language. */
export function spokenIn(lang: Lang, text: string): string {
  if (lang === 'en') return withNamesSaid(text);
  if (AS_WRITTEN.has(lang)) return text;
  const line = text.replace(NO_SOUND, ' ').trimStart().replace(OPENING_MARKS, '$1');
  if (lang === 'ja') return spokenJapanese(line);
  return line;
}
