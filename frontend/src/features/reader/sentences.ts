import { langFor, type Lang } from '@breader/shared/voices';
import { wholeCut } from '../../lib/cutText';
import { UNSPACED } from '../../lib/words';

/*
 * Sentences: a paragraph cut into the pieces a voice says one at a time. Most of it goes by the
 * text's own marks and letters, whatever its language. What a full stop can also mean (a short
 * form, an ordinal) goes by the language.
 */

/** Long sentences wait longer for their sound, so a long one is cut at a comma or so. */
const LONGEST = 220;
/** The same time in Japanese and in Korean, whose every letter is a sound or two. */
const LONGEST_JAPANESE = 90;
const LONGEST_KOREAN = 110;
const HANGUL = /\p{Script=Hangul}/u;

const SAYABLE = /[\p{L}\p{N}]/u;
/** Marks that may end a sentence. */
const MARKS = /[.!?…؟۔。！？｡।॥]+/g;
/** Those that end one with no space after them: Japanese's and Hindi's. */
const NEEDS_NO_SPACE = /[。！？｡।॥]/;
/** What closes after the mark, still part of the sentence. */
const CLOSERS = /["”’)\]]*/y;
const CLOSERS_NEW = /["”’“)\]»›」』）】〉》]*/y;
const SPACES = /\s*/y;

const ABBREV = /(?:^|[\s"“‘([])(?:mr|mrs|ms|dr|st|jr|sr|vs|etc|e\.g|i\.e|no|p|pp|vol|ch|fig)\.$/i;
/**
 * One capital and a full stop is an initial, as in "O. Henry", so it doesn't end the sentence. Not
 * "I", which ends a sentence far more often ("So did I."). Gets "Plan B. Then" and "I. M. Pei" wrong.
 */
const INITIAL = /(?:^|[\s"“‘([])(?!I\.)\p{Lu}\.$/u;

/** Short forms that a name or a number may follow, in the languages with rules of their own here. */
const SHORT: Partial<Record<Lang, string>> = {
  it: 'sig|sigg|sig\\.ra|sig\\.na|dott|dott\\.ssa|prof|prof\\.ssa|avv|ing|arch|on|mons|gen|cap|pag|pagg|vol|art|fig|nr',
  nl: 'dhr|mevr|mej|mw|mr|dr|drs|ir|ing|prof|ds|st|nr|blz|pag|ca|bijv|jhr|kapt|gen|art|fig',
  pl: 'p|pp|dr|prof|mgr|inż|hab|ks|św|ul|al|pl|godz|nr|str|gen|płk|kpt|por|tzw|np|tel',
  sv: 'hr|fr|frk|dr|prof|nr|kl|ca|st|s|sid|kap|resp|tel',
  no: 'hr|fr|frk|dr|prof|nr|kl|ca|st|s|kap|tlf',
  fi: 'hra|rva|nti|tri|prof|nro|klo|n|s|esim|ks|puh',
  ar: '\\p{L}',
  hi: 'डॉ|डा|प्रो|पं|श्री|मि|मु|मो|सं|रु|कु|ए|बी|डी|ई|एफ|एच|जे|के|एल|एम|एन|ओ|आर|एस|यू|वी',
  ja: 'mr|mrs|dr|no|vol',
  ko: 'mr|mrs|dr|no|vol',
};

/** How a language tells a full stop that ends no sentence. */
interface Rules {
  short: RegExp;
  closers: RegExp;
  /** A small letter, or a number after a number, goes on with the sentence: "3. mai", "f.eks. en". */
  goesOn: boolean;
  /** A long sentence is cut at its last comma, a space only failing that. */
  commaFirst: boolean;
}

const FIRST_RULES: Rules = { short: ABBREV, closers: CLOSERS, goesOn: false, commaFirst: false };

/** Letters with full stops between, as in "t.ex." and "d.w.z.". */
const DOTTED = '(?:\\p{L}{1,3}\\.)+\\p{L}{1,3}';

function rulesOf(short: string): Rules {
  return { short: new RegExp(`(?:^|[^\\p{L}\\p{N}\\p{M}.])(?:${short}|${DOTTED})\\.$`, 'iu'), closers: CLOSERS_NEW, goesOn: true, commaFirst: true };
}

const RULES = new Map<Lang, Rules>();
for (const [lang, short] of Object.entries(SHORT)) RULES.set(lang as Lang, rulesOf(short));

/** What a language goes by. English, French, German, Spanish and Portuguese go by the first rules, and so does any other. */
function rulesFor(code: string | undefined): Rules {
  const lang = code ? langFor(code) : null;
  if (!lang) return FIRST_RULES;
  return RULES.get(lang) ?? FIRST_RULES;
}

/** Where `find`, a sticky pattern, stops matching from `at` on. */
function past(find: RegExp, text: string, at: number): number {
  find.lastIndex = at;
  return at + (find.exec(text)?.[0].length ?? 0);
}

/** Whether Japanese goes on after a closing mark: 「行くの？」と彼は言った。 */
const JAPANESE_GOES_ON = /[ぁ-ゖ、，]/;

/**
 * Where the sentence whose marks stand at [`from`, `to`) ends, its closing marks and the spaces
 * after it taken in, or null when it goes on.
 */
function endOf(text: string, from: number, to: number, rules: Rules): number | null {
  const marks = text.slice(from, to);
  const closed = past(rules.closers, text, to);
  const end = past(SPACES, text, closed);
  if (end >= text.length || end > closed) return end;
  // No space after it. Japanese and Hindi need none; nor do ! and ? after a Japanese letter.
  const own = NEEDS_NO_SPACE.test(marks) || (/[!?]/.test(marks) && UNSPACED.test(text[from - 1] ?? ''));
  if (!own) return null;
  const shut = past(CLOSERS_NEW, text, to);
  if (shut > to && JAPANESE_GOES_ON.test(text[shut])) return null;
  if (shut === to && /[!?！？]/.test(marks) && text[to] === 'と') return null;
  return past(SPACES, text, shut);
}

/** A small letter, after a dash or not: "Come! — he called." */
const SMALL = /^(?:[—–-]\s*)?\p{Ll}/u;

/** Whether a mark's sentence goes on, by what follows it: a small letter, or a number after a number. */
function followedOn(text: string, from: number, end: number): boolean {
  if (SMALL.test(text.slice(end, end + 4))) return true;
  return text[from] === '.' && /\d/.test(text[from - 1] ?? '') && /\d/.test(text[end] ?? '');
}

/** Whether most of a text is in these letters: a word quoted in a story in others doesn't count. */
function mostlyIn(letters: RegExp, text: string): boolean {
  const own = [...text].filter((c) => letters.test(c));
  return own.length * 2 > text.length;
}

/** The longest a piece may be, by the letters most of it is written in. */
function longestFor(text: string): number {
  if (mostlyIn(UNSPACED, text)) return LONGEST_JAPANESE;
  if (mostlyIn(HANGUL, text)) return LONGEST_KOREAN;
  return LONGEST;
}

/** Where to cut a piece too long, from `a`: after a comma or so, a space, or a word in Japanese. */
function cutAt(text: string, a: number, longest: number, rules: Rules): number {
  const part = text.slice(a, a + longest);
  const least = longest / 3;
  const comma = part.search(/[,;:—–、，；：،؛][^,;:—–、，；：،؛]*$/);
  const space = part.lastIndexOf(' ');
  if (rules.commaFirst && comma > least) return a + comma + 1;
  if (Math.max(comma, space) > least) return a + Math.max(comma, space) + 1;
  if (UNSPACED.test(part)) {
    // Between a word's last kana and the next word's first other letter: 走って|家へ.
    const word = part.search(/[ぁ-ゖ][^ぁ-ゖ]+[ぁ-ゖ]*$/);
    if (word > least) return a + word + 1;
  }
  return wholeCut(text, a + longest);
}

/** Splits text in a language (its code) into sentences from `from` on, as [start, end) character ranges. */
export function sentencesIn(text: string, from: number, lang?: string): Array<[number, number]> {
  const rules = rulesFor(lang);
  const out: Array<[number, number]> = [];
  const push = (a: number, b: number) => {
    if (!SAYABLE.test(text.slice(a, b))) return;
    const longest = longestFor(text.slice(a, b));
    while (b - a > longest) {
      const at = cutAt(text, a, longest, rules);
      out.push([a, at]);
      a = at;
    }
    if (SAYABLE.test(text.slice(a, b))) out.push([a, b]);
  };
  MARKS.lastIndex = from;
  let start = from;
  for (let m = MARKS.exec(text); m; m = MARKS.exec(text)) {
    const end = endOf(text, m.index, m.index + m[0].length, rules);
    if (end === null) continue;
    const upTo = text.slice(start, m.index + 1);
    if (rules.short.test(upTo) || INITIAL.test(upTo)) continue;
    if (rules.goesOn && followedOn(text, m.index, end)) continue;
    push(start, end);
    start = end;
    if (end >= text.length) break;
  }
  if (start < text.length) push(start, text.length);
  return out;
}
