/*
 * Hindi, and what else is written in its letters, in the order it's drawn: a Mac's PDFs have it so.
 * The short i is drawn before the letters it's said after, and the r said before some letters is
 * drawn over the last of them.
 */

const LETTER = '[\\u0915-\\u0939\\u0958-\\u095f]\\u093c?';
/** Letters said as one, each but the last with its vowel taken off. */
const LETTERS = `(?:${LETTER}\\u094d)*${LETTER}`;
const SHORT_I = '\\u093f';
const VOWEL_SIGNS = '[\\u093e-\\u094c]*';
const R_OVER = '\\u0930\\u094d';

/** A short i with no letter before it: no one writes that, it's only drawn so. */
const DRAWN = new RegExp(`(?<!${LETTER})${SHORT_I}${LETTER}`);
const EARLY_I = new RegExp(`${SHORT_I}(${LETTERS})`, 'g');
const LATE_R = new RegExp(`(${LETTERS})(${VOWEL_SIGNS})${R_OVER}`, 'g');

/** Whether a page's words are in the order they're drawn. */
export const isAsDrawn = (words: string[]) => words.some((word) => DRAWN.test(word));

/** A word drawn so, as it's written. */
export const asWritten = (word: string) => word.replace(EARLY_I, '$1\u093f').replace(LATE_R, '\u0930\u094d$1$2');
