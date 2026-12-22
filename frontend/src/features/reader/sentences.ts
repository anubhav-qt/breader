import { wholeCut } from '../../lib/cutText';

/* Sentences: a paragraph cut into the pieces a voice says one at a time. */

/** Long sentences wait longer for their sound, so a long one is cut at a comma or so. */
const LONGEST = 220;
const ABBREV = /(?:^|[\s"“‘([])(?:mr|mrs|ms|dr|st|jr|sr|vs|etc|e\.g|i\.e|no|p|pp|vol|ch|fig)\.$/i;
/**
 * One capital and a full stop is an initial, as in "O. Henry", so it doesn't end the sentence. Not
 * "I", which ends a sentence far more often ("So did I."). Gets "Plan B. Then" and "I. M. Pei" wrong.
 */
const INITIAL = /(?:^|[\s"“‘([])(?!I\.)\p{Lu}\.$/u;
const SAYABLE = /[\p{L}\p{N}]/u;

/** Splits text into sentences from `from` on, as [start, end) character ranges. */
export function sentencesIn(text: string, from: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const push = (a: number, b: number) => {
    if (!SAYABLE.test(text.slice(a, b))) return;
    // Long ones break at a comma or semicolon, or failing that a space.
    while (b - a > LONGEST) {
      const part = text.slice(a, a + LONGEST);
      const cut = Math.max(part.search(/[,;:—–][^,;:—–]*$/), part.lastIndexOf(' '));
      const at = cut > LONGEST / 3 ? a + cut + 1 : wholeCut(text, a + LONGEST);
      out.push([a, at]);
      a = at;
    }
    if (SAYABLE.test(text.slice(a, b))) out.push([a, b]);
  };
  const re = /[.!?…]+["”’)\]]*(?:\s+|$)/g;
  re.lastIndex = from;
  let start = from;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length;
    const upTo = text.slice(start, m.index + 1);
    if (ABBREV.test(upTo)) continue;
    if (INITIAL.test(upTo)) continue;
    push(start, end);
    start = end;
    if (end >= text.length) break;
  }
  if (start < text.length) push(start, text.length);
  return out;
}
