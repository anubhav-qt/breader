/*
 * Cutting text at a length without cutting an emoji in two. An emoji (and a rare letter) is two
 * units of a string, and the server's database takes no half of one.
 */

const isFirstHalf = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isSecondHalf = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Where to cut a text at `at`: there, or one before it when that's the middle of an emoji. */
export function wholeCut(text: string, at: number): number {
  if (isFirstHalf(text.charCodeAt(at - 1)) && isSecondHalf(text.charCodeAt(at))) return at - 1;
  return at;
}

/** A text's first `most` units at most, an emoji at the cut left out whole. */
export function cutText(text: string, most: number): string {
  return text.slice(0, wholeCut(text, most));
}
