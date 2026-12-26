import { ENDING, HONORIFICS } from './honorifics.ts';
import { ENDED_NAMES, NAMES, BEST_AS_WRITTEN } from './japanese-spellings.ts';

/*
 * Japanese names in an English book, given to the voice so it says them right. As written it reads
 * them as English: "Kaede" is heard as "K-day", "Saori" as "sorry", "Ayanokoji-san" as "Ayanokoji
 * dash san". Each spelling was measured on the real voices (docs/voice-eval.md, Japanese names).
 *
 * A name is Japanese when it's one of the known ones, or carries an ending ("-san"). Any other word is
 * left as written: "Arizona" and "Yosemite" look as Japanese as "Kirishima" does.
 */

/** One Japanese syllable in our letters: what it starts with, its vowel, and an n or a doubled letter closing it. */
const SYLLABLE = /((?:[kghmnrbp]y|sh|ch|ts|[kgsztdnhbpmyrwjf])?)(ou|oo|uu|ei|ai|aa|ii|[aiueo])(n(?![aiueoy])|([kstp])(?=\4)|t(?=ch))?/g;

/** Letters no Japanese name in an English book has: a word with some isn't Japanese. */
const FOREIGN = /(?<!t)si|ti|tu|(?<![sc])hu|zi|di|du|ye|yi|wi|wu|we|f(?!u)|ts(?!u)|ee|.oo|nn[ei]|tte$/;

/** Western names, and English words someone is called by ("Penguin-san"), made of the same syllables. */
const ENGLISH = new Set([
  'angie', 'antoine', 'chase', 'damone', 'dane', 'eugene', 'eugenie', 'gabe', 'gage', 'gene', 'gideon', 'gigi',
  'gina', 'gino', 'guido', 'hein', 'hope', 'irene', 'jade', 'jae', 'jaime', 'jake', 'jamie', 'jane', 'janine',
  'jenine', 'jerome', 'jesse', 'joe', 'jose', 'joshua', 'juan', 'jude', 'june', 'kate', 'kite', 'mae', 'marie',
  'maude', 'mike', 'moe', 'naomi', 'nate', 'page', 'paige', 'pete', 'rae', 'regina', 'rene', 'romain', 'rose',
  'rune', 'sage', 'shai', 'shane', 'simone', 'sue', 'tate', 'wade', 'zane', 'zeke', 'zoe',
  'chaperone', 'daemon', 'dame', 'genie', 'guide', 'heroine', 'iguana', 'inmate', 'machine', 'madame', 'mage',
  'maiden', 'marine', 'mouse', 'muse', 'penguin', 'pie', 'pigeon', 'pirate', 'rain', 'renegade', 'rogue',
  'someone', 'sunshine',
]);

/** Letters an English reader says another way than Japanese does: the "e" of "Ichinose", the "ou" of "Sudou". */
const MISREAD = /ou|oo|uu|ei|ai|e$|g[ie]|a[eo]|^u|suke|u[aeio]/;

/** Vowels as the voice says them right. */
const VOWELS: Record<string, string> = { a: 'ah', i: 'ee', u: 'oo', e: 'eh', o: 'oh' };

/** One syllable, spelled for an English voice. */
function spelled(start: string, vowel: string, close: string): string {
  let first = start;
  // Before "i" and "e", an English "g" is a "j".
  if (start === 'g' && /^[ie]/.test(vowel)) first = 'gh';
  if (vowel === 'ei') return `${first}ay${close}`;
  if (vowel === 'ai' && start === '') return `eye${close}`;
  if (vowel === 'ai') return `${first}ye${close}`;
  if (vowel === 'e' && close) return `${first}e${close}`;
  // A long vowel sounds as its first letter does.
  return first + VOWELS[vowel[0]] + close;
}

/** Whether a word, in small letters, is made of Japanese syllables alone. */
function isJapanese(word: string): boolean {
  return word.replace(SYLLABLE, '') === '' && !FOREIGN.test(word) && !ENGLISH.has(word);
}

/** A name nobody measured, a syllable at a time: "Kurosagi" is "Koo roh sah ghee". */
function bySyllable(word: string): string {
  const syllables = [...word.matchAll(SYLLABLE)].map(([, start, vowel, close = '']) => spelled(start, vowel, close));
  // The "u" of "suke" is hardly said: "Kyousuke" is "Kyoh skeh".
  const name = syllables.join(' ').replace(/\bsoo k/g, 'sk');
  return name[0].toUpperCase() + name.slice(1);
}

/** A long vowel's line over it, in letters. */
const LONG: Record<string, string> = { ā: 'aa', ī: 'ii', ū: 'uu', ē: 'ei', ō: 'ou' };
const small = (name: string) => name.normalize('NFC').toLowerCase().replace(/[āīūēō]/g, (vowel) => LONG[vowel]);

/** A name as it's looked up, however a book spells it: Ryuuen, Ryuen and Ryūen are one. */
const plain = (name: string) => small(name).replace(/o[ou]/g, 'o').replace(/uu/g, 'u');

const byPlain = (names: Record<string, string>) => new Map(Object.entries(names).map(([name, said]) => [plain(name), said]));
const known = byPlain(NAMES);
const knownEnded = byPlain(ENDED_NAMES);
const bestAsWritten = new Set(BEST_AS_WRITTEN.map(plain));

/** A capital starts a name. Shouted, it has to be long: "REI" may be letters that stand for something. */
const CAPITAL = /^\p{Lu}(?:\p{Ll}|\p{Lu}{4})/u;

/** A name with an ending ("Ike" of "Ike-san") as the voice should be given it, alone. */
export function endedSaid(word: string): string {
  const said = knownEnded.get(plain(word));
  if (said) return said;
  // One in small letters may be the reader's own way of saying a name (voice/sayas.ts): it's theirs.
  if (!/^\p{Lu}/u.test(word)) return word;
  const measured = known.get(plain(word));
  if (measured) return measured;
  if (bestAsWritten.has(plain(word))) return word;
  const letters = small(word);
  if (isJapanese(letters) && MISREAD.test(letters)) return bySyllable(letters);
  return word;
}

/** A word with no ending: only a known name is changed. */
function nameSaid(word: string): string {
  if (!CAPITAL.test(word)) return word;
  return known.get(plain(word)) ?? word;
}

/** A word, and the endings it carries. */
const WORD = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(\\p{L}[\\p{L}\\p{M}]*)((?:${ENDING})*)(?![\\p{L}\\p{N}\\p{M}])`, 'giu');

/** An English line with its Japanese names, and their endings, spelled so the voice says them right. */
export function withNamesSaid(text: string): string {
  return text.replace(WORD, (_, word: string, endings: string) => {
    if (!endings) return nameSaid(word);
    // A space where each hyphen was: the voice says a hyphen aloud there.
    const [, ...after] = endings.toLowerCase().split(/[-\u2010\u2011]/);
    return [endedSaid(word), ...after.map((ending) => HONORIFICS[ending])].join(' ');
  });
}
