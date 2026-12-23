import { HYPHENED, type Group } from './paragraphs';
import { FEWEST_LEADERS, type PageRead, type Word } from './page';
import { lastWhere } from './last';

/*
 * A group's lines as one text, with where each of its words is on the page. A word broken over two
 * lines is made whole, going by how the rest of the book writes it, and a note's raised number is
 * taken out of the words: it's shown, never said.
 */

/** A run of a page's words in a block's text: `count` words from the page's `first`, from character `start` on. */
export interface Piece {
  start: number;
  page: number;
  first: number;
  count: number;
}

export type Style = 'bold' | 'italic' | 'code' | 'raised' | 'lowered';

export interface Styled {
  start: number;
  end: number;
  style: Style;
}

/** A note's mark, or a source's number in brackets: shown after character `at`, and not part of the text. */
export interface Mark {
  at: number;
  text: string;
  /** The page it's on, where its note is too. */
  page: number;
}

export interface BlockText {
  text: string;
  pieces: Piece[];
  styles: Styled[];
  marks: Mark[];
}

/* Words broken over lines */

/** A word as it's counted: small letters, nothing around it. */
export const plainWord = (text: string) => text.toLowerCase().replace(/[\u00ad\u2010]/g, '-').replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');

export interface Vocabulary {
  /** How often each word is written whole, and with its hyphen, in the middle of a line. "well-" counts every word that starts so. */
  counts: Map<string, number>;
  /** Whether the book's lines end inside a Korean word, as well as after one. */
  cutsKorean: boolean;
}

const wordsOf = (reads: PageRead[], { page, line }: Group['lines'][number]) => line.runs.flatMap((run) => reads[page].words.slice(run.first, run.first + run.count));

export function vocabularyOf(groups: Group[], reads: PageRead[]): Vocabulary {
  const counts = new Map<string, number>();
  const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const group of groups) {
    for (const line of group.lines) {
      // A line's last word may be half of one, and its first the other half.
      for (const word of wordsOf(reads, line).slice(1, -1)) {
        const key = plainWord(word.text);
        if (key) count(key);
        if (key.includes('-')) count(key.slice(0, key.indexOf('-') + 1));
      }
    }
  }
  return { counts, cutsKorean: cutsKorean(groups, reads, counts) };
}

/* Korean words cut at a line's end */

const KOREAN = /[\uac00-\ud7a3]/;
/** This share of the lines that may end inside a word are plainly seen to, in a book whose lines do. */
const FEWEST_CUT = 0.1;

/** Whether a line's end and the next one's start are halves of a Korean word, by the words the book has. */
function isCut(before: string, after: string, counts: Map<string, number>): boolean {
  const seen = (word: string) => counts.get(word) ?? 0;
  const start = plainWord(before);
  const end = plainWord(after);
  const whole = seen(start + end);
  if (!whole) return !seen(start) && !seen(end);
  return seen(start) <= whole || seen(end) <= whole;
}

/** Whether a book cuts its words so: some lines' halves are a word it has, and aren't two that it has. */
function cutsKorean(groups: Group[], reads: PageRead[], counts: Map<string, number>): boolean {
  let ends = 0;
  let cut = 0;
  for (const { lines } of groups) {
    for (let i = 1; i < lines.length; i++) {
      const above = wordsOf(reads, lines[i - 1]);
      const before = above[above.length - 1].text;
      const after = wordsOf(reads, lines[i])[0].text;
      if (!KOREAN.test(before.slice(-1)) || !KOREAN.test(after[0])) continue;
      ends++;
      const start = plainWord(before);
      const end = plainWord(after);
      if (counts.has(start + end) && !(counts.has(start) && counts.has(end))) cut++;
    }
  }
  return cut > ends * FEWEST_CUT;
}

/* Hyphens */

/** What may be written with a hyphen or without: "multi-head" says nothing of "multi-plicative". */
const PREFIX = /^(?:.{1,2}|anti|auto|counter|extra|hyper|infra|inter|intra|macro|mega|micro|mid|mini|mis|mono|multi|neo|non|out|over|post|pre|pro|proto|pseudo|semi|sub|super|supra|trans|tri|ultra|under|uni)$/;

/** Whether a hyphen at a line's end is the word's own ("well-known"), or only broke it ("con-troller"). */
function keepsHyphen(before: string, after: string, vocabulary: Vocabulary): boolean {
  if (before.endsWith('\u00ad')) return false;
  if (!/^\p{Ll}/u.test(after)) return true;
  if (/\d.$/.test(before)) return true;
  const start = plainWord(before.split(/\s/).pop()!);
  const end = plainWord(after.split(/\s/)[0]);
  const seen = (word: string) => vocabulary.counts.get(word) ?? 0;
  const whole = seen(start + end);
  const hyphened = seen(`${start}-${end}`);
  if (whole || hyphened) return hyphened > whole;
  // Neither is seen. The book has others that start so ("self-taught"), or it has the two as words of their own.
  if (seen(`${start}-`) && !PREFIX.test(start)) return true;
  const chained = start.split('-');
  if (chained.length > 1) return seen(chained.pop()!) > 0;
  return start.length > 2 && end.length > 2 && seen(start) > 0 && seen(end) > 0;
}

/* Marks */

const NOTE_MARK = /^(?:\d{1,3}(?:[,–-]\d{1,3})*|[*†‡§¶∗]{1,3})$/;
/** What a power goes on: a number, a letter on its own, or a unit. */
const POWERED = /(?:\d|(?:^|[^\p{L}])\p{L}|(?:^|[^\p{L}])[kcmd]m|\))$/u;

type Raised = 'up' | 'down' | null;

/** Whether a word is small and stands above or below the line. */
function raisedOn(word: Word, size: number, y: number): Raised {
  if (word.size > size * 0.85) return null;
  if (y - word.y > size * 0.18) return 'up';
  if (word.y - y > size * 0.08) return 'down';
  return null;
}

/* Text */

const JAPANESE_OR_CHINESE = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Whether a line and the next are written with nothing between them. */
function runsTogether(before: string, after: string, { counts, cutsKorean }: Vocabulary): boolean {
  if (JAPANESE_OR_CHINESE.test(before.slice(-1)) && JAPANESE_OR_CHINESE.test(after[0])) return true;
  if (cutsKorean && KOREAN.test(before.slice(-1)) && KOREAN.test(after[0])) return isCut(before.slice(before.lastIndexOf(' ') + 1), after, counts);
  return /[—–/]$/.test(before) && !/\s[—–]$/.test(before);
}

/** The dots that lead from a name to its page in a list of contents, by their places among the page's words. */
function leadersIn(words: Word[], first: number, count: number): Set<number> {
  const leaders = new Set<number>();
  let from = first;
  for (let i = first; i <= first + count; i++) {
    if (i < first + count && /^[.·…_]+$/.test(words[i].text)) continue;
    const dots = words.slice(from, i).map((w) => w.text).join('');
    if (dots.length >= FEWEST_LEADERS) for (let k = from; k < i; k++) leaders.add(k);
    from = i + 1;
  }
  return leaders;
}

/** What no space comes before, though a small letter set lower leaves one: "d_k , and". */
const CLOSES = /^[,.)\]](?![\p{L}\p{N}.])/u;

/** `bullet`: its first word is only a list's dot, and is left out. */
export function blockText(group: Group, reads: PageRead[], vocabulary: Vocabulary, bullet = false): BlockText {
  let skip = bullet;
  let text = '';
  const pieces: Piece[] = [];
  const styles: Styled[] = [];
  const marks: Mark[] = [];

  const style = (name: Style, start: number, end: number) => {
    const before = lastWhere(styles, (s) => s.style === name);
    if (before && start - before.end <= 1) before.end = end;
    else styles.push({ start, end, style: name });
  };

  group.lines.forEach(({ page, line }, n) => {
    const { words } = reads[page];
    let lineStart = true;
    line.runs.forEach((run, r) => {
      const leaders = leadersIn(words, run.first, run.count);
      for (let i = run.first; i < run.first + run.count; i++) {
        const word = words[i];
        if (leaders.has(i)) continue;
        if (skip) {
          skip = false;
          continue;
        }
        const raised = raisedOn(word, line.size, line.y);
        const isNote = raised === 'up' && NOTE_MARK.test(word.text) && !POWERED.test(text);
        // The note's own number, at its start, stays.
        if (isNote && text && group.kind !== 'note') {
          marks.push({ at: text.length, text: word.text, page });
          lineStart = false;
          continue;
        }

        let between = ' ';
        if (!text) between = '';
        else if (word.glued && i > run.first) between = '';
        else if (line.capital === 'joined' && r === 1 && i === run.first) between = '';
        else if (CLOSES.test(word.text)) between = '';
        if (lineStart && n > 0 && text) {
          if (HYPHENED.test(text)) {
            if (!keepsHyphen(text, word.text, vocabulary)) text = text.slice(0, -1);
            between = '';
          } else if (runsTogether(text, word.text, vocabulary)) between = '';
        }
        lineStart = false;

        const start = text.length + between.length;
        text += between + word.text;
        const piece = pieces[pieces.length - 1];
        const follows = piece && piece.page === page && piece.first + piece.count === i && between === (word.glued ? '' : ' ');
        if (follows) piece.count++;
        else pieces.push({ start, page, first: i, count: 1 });

        if (word.bold && !line.bold) style('bold', start, text.length);
        if (word.italic) style('italic', start, text.length);
        if (word.mono && !line.mono) style('code', start, text.length);
        // A title's smaller words are only set around its bigger ones.
        if (raised === 'up' && group.kind !== 'heading') style('raised', start, text.length);
        if (raised === 'down' && group.kind !== 'heading') style('lowered', start, text.length);
      }
    });
  });
  return { text, pieces, styles, marks };
}

/** Code as it's set: line by line, each as far in as it stands. */
export function codeText(group: Group, reads: PageRead[]): BlockText {
  let text = '';
  const pieces: Piece[] = [];
  const left = Math.min(...group.lines.map(({ line }) => line.x0));
  for (const { page, line } of group.lines) {
    if (text) text += '\n';
    const lineStart = text.length;
    for (const run of line.runs) {
      for (let i = run.first; i < run.first + run.count; i++) {
        const word = reads[page].words[i];
        const letter = (word.x1 - word.x0) / word.text.length;
        if (text.length > lineStart && !word.glued) text += ' ';
        // A sign with no width says nothing of where it stands.
        if (letter > 0) text = text.padEnd(lineStart + Math.round((word.x0 - left) / letter), ' ');
        pieces.push({ start: text.length, page, first: i, count: 1 });
        text += word.text;
      }
    }
  }
  return { text, pieces, styles: [], marks: [] };
}
