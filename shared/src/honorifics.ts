/*
 * The endings Japanese names carry in an English book ("Ayanokoji-san"): each on its own, apart from
 * the name before it, and how the voice is given it. As written, "san" rhymes with "can", and the
 * hyphen is said aloud ("dash san").
 */

/** An ending, in small letters, and how the voice should be given it. */
export const HONORIFICS: Record<string, string> = {
  san: 'saan',
  kun: 'kuhn',
  chan: 'chahn',
  sama: 'sama',
  senpai: 'senpai',
  sempai: 'sempai',
  sensei: 'sensay',
  dono: 'dohno',
};

/** One ending with its hyphen: the plain one, or two that look the same. */
export const ENDING = `[-\\u2010\\u2011](?:${Object.keys(HONORIFICS).join('|')})`;

/** Finds each ending with its hyphen, right after a name's last letter and at the end of the word. */
export function honorificsIn(): RegExp {
  return new RegExp(`(?<=\\p{L})${ENDING}(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
}
