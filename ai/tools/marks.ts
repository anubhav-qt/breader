import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fold } from '../../frontend/src/features/reader/search.ts';
import { blockAt, bookDir, cmp, inPart, partName, posText, type Book, type Pos, type Seg } from './lib.ts';

/*
 * The agent's voice marks (marks/NNNN.txt, one file per part), read into character spans. The
 * syntax is in procedure.md, part 7:
 *
 *   narrator third pov elena        who narrates from the top of this part
 *   12:40 narrator marlo            and from paragraph 12:40 on
 *   12:2.1 elena                    quote 1 of paragraph 12:2 is Elena's
 *   12:2.2 -                        quote 2 isn't speech
 *   12:7 "Get out of my head" elena think    speech the tool didn't number, by its exact words
 *   12:9@2 "No" marlo ?             the second "No" in 12:9, and unsure
 *   12:8 whole elena                the whole paragraph is hers, the tool numbered nothing in it
 *   rest -                          every quote in this part not marked above isn't speech
 */

export interface Span {
  s: number;
  b: number;
  start: number;
  end: number;
  who: string;
  think: boolean;
  unsure: boolean;
  via: 'quote' | 'words' | 'rest';
  where: string;
}

export interface Narration {
  at: Pos;
  /** A cast id, or "third" for a narrator who isn't a character. */
  who: string;
  pov?: string;
  where: string;
}

export interface Marks {
  spans: Span[];
  narration: Narration[];
  /** Quotes marked "-". */
  notSpeech: number;
  /** Parts with a marks file. */
  done: number[];
  errors: string[];
  /** The numbered quotes with no mark, like 12:2.1. */
  missing: string[];
}

const ID = '[a-z0-9]+(?:-[a-z0-9]+)*';
const FLAGS = '((?:\\s+(?:think|\\?))*)';
const NARRATOR = new RegExp(`^narrator\\s+(${ID})(?:\\s+pov\\s+(${ID}))?$`);
const NARRATOR_AT = new RegExp(`^(\\d+):(\\d+)\\s+narrator\\s+(${ID})(?:\\s+pov\\s+(${ID}))?$`);
const QUOTE = new RegExp(`^(\\d+):(\\d+)\\.(\\d+)\\s+(-|${ID})(\\?)?${FLAGS}$`);
const WORDS = new RegExp(`^(\\d+):(\\d+)(?:@(\\d+))?\\s+"(.*)"\\s+(${ID})(\\?)?${FLAGS}$`);
const SAYABLE = /[\p{L}\p{N}]/u;
const REST = new RegExp(`^rest\\s+(-|${ID})$`);
/** A line carried from the same book marked before (twins.ts), by its characters: `12:5[40-63] elena think`. Never asked of a model. */
const CARRIED = new RegExp(`^(\\d+):(\\d+)\\[(\\d+)-(\\d+)\\]\\s+(${ID})${FLAGS}$`);

/** A carried line as the model is shown it: by its words, the way it marks them itself. */
export function forModel(book: Book, marks: string): string {
  return marks.split('\n').map((line) => {
    const m = line.trim().match(CARRIED);
    if (!m) return line;
    const text = blockAt(book, [Number(m[1]), Number(m[2])])?.text ?? '';
    const words = onOneLine(text.slice(Number(m[3]), Number(m[4])));
    return `${m[1]}:${m[2]} "${words}" ${m[5]}${m[6]}`;
  }).join('\n');
}

/** Where some words are in a block's text, matched as the reader's search matches (search.ts). */
export function locate(text: string, words: string, nth: number): [number, number] | string {
  const hay = fold(text);
  const q = fold(words).folded.trim();
  if (!q) return 'has no words';
  const hits: number[] = [];
  for (let k = hay.folded.indexOf(q); k >= 0; k = hay.folded.indexOf(q, k + 1)) hits.push(k);
  if (!hits.length) return 'isn’t in that paragraph (copy the words exactly)';
  if (hits.length > 1 && !nth) return `is in that paragraph ${hits.length} times: say which with @2, @3…`;
  const k = hits[(nth || 1) - 1];
  if (k === undefined) return `is in that paragraph only ${hits.length} times`;
  return [hay.map[k], hay.map[k + q.length - 1] + 1];
}

const quotesIn = new WeakMap<Book, Map<number, Seg[]>>();

/** A book's numbered quotes, by the part they're in. Worked out once for a book. */
function quotesByPart(book: Book): Map<number, Seg[]> {
  const known = quotesIn.get(book);
  if (known) return known;
  const made = new Map<number, Seg[]>();
  for (const g of book.segs) {
    const p = book.parts.find((pt) => inPart(pt, [g.s, g.b]));
    if (!p) continue;
    const segs = made.get(p.n);
    if (segs) segs.push(g);
    else made.set(p.n, [g]);
  }
  quotesIn.set(book, made);
  return made;
}

/** A line about a quote, but for its number or with its gender, the way Nemotron now and then writes one. */
const NEAR_QUOTE = new RegExp(`^(\\d+:\\d+)(\\.\\d+)?\\s+(-|${ID})((?:\\s+(?:M|F|N|minor|think|\\?))*)$`, 'i');
/** A line that gives a whole paragraph to someone: "12:7 whole elena think". */
const WHOLE = new RegExp(`^(\\d+):(\\d+)\\s+whole\\s+(${ID}\\??${FLAGS})$`);
/** A line about some words, which may have a quote's number it shouldn't. */
const NEAR_WORDS = new RegExp(`^(\\d+):(\\d+)(?:\\.\\d+)?\\s+"(.*)"\\s+(${ID}\\??${FLAGS})$`);

/** The words of a paragraph on one line, as a mark can have them. */
export const onOneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

/** A text's letters and digits only, and where each one is in it. */
function letters(text: string): { only: string; at: number[] } {
  const { folded, map } = fold(text);
  let only = '';
  const at: number[] = [];
  for (let i = 0; i < folded.length; i++) {
    if (!SAYABLE.test(folded[i])) continue;
    only += folded[i];
    at.push(map[i]);
  }
  return { only, at };
}

/** The paragraph's own words for ones copied with other punctuation, when they're there just once. */
function ownWords(text: string, words: string): string | null {
  const hay = letters(text);
  const want = letters(words).only;
  if (!want) return null;
  const from = hay.only.indexOf(want);
  if (from < 0 || hay.only.indexOf(want, from + 1) >= 0) return null;
  return onOneLine(text.slice(hay.at[from], hay.at[from + want.length - 1] + 1));
}

/** A line about some words, with the words as the paragraph has them, and no quote's number. */
function mendWords(book: Book, line: string): string {
  const m = line.match(NEAR_WORDS);
  if (!m) return line;
  const text = blockAt(book, [Number(m[1]), Number(m[2])])?.text ?? '';
  const there = typeof locate(text, m[3], 1) !== 'string';
  const words = there ? m[3] : ownWords(text, m[3]);
  if (!words) return line;
  return `${m[1]}:${m[2]} "${words}" ${m[4]}`;
}

/**
 * A line of marks with what's plainly meant put right: the gender after a speaker goes ("12:2.1
 * elena F"), a paragraph's only quote gets its number ("12:40 elena"), an id loses its capitals, a
 * quote the narrator is given isn't speech, a whole paragraph's line gets its words ("12:7 whole elena"), and words copied with other
 * punctuation are the paragraph's own. Any other stays as it is.
 */
export function mend(book: Book, n: number, line: string): string {
  const whole = line.match(WHOLE);
  if (whole) {
    const text = blockAt(book, [Number(whole[1]), Number(whole[2])])?.text ?? '';
    return `${whole[1]}:${whole[2]} "${onOneLine(text)}" ${whole[3]}`;
  }
  const m = line.match(NEAR_QUOTE);
  if (!m) return mendWords(book, line);
  const [, at, given] = m;
  let who = m[3].toLowerCase();
  if (who === 'narrator') {
    if (!given) return line;
    who = '-';
  }
  let flags = m[4].replace(/\s+(?:M|F|N|minor)(?=\s|$)/gi, '');
  if (who === '-') flags = '';
  let number = given;
  if (!number) {
    const here = (quotesByPart(book).get(n) ?? []).filter((g) => `${g.s}:${g.b}` === at);
    if (here.length !== 1) return line;
    number = `.${here[0].n}`;
  }
  return `${at}${number} ${who}${flags}`;
}

/** Whether a line of a marks file has anything in it to read. */
const isMark = (line: string) => line.trim() !== '' && !line.trim().startsWith('#');

/** Part n's marks with every line mended, and its first line a narrator. */
export function mendPart(book: Book, n: number, marks: string): string {
  const lines = marks.split(/\r?\n/).map((line) => mend(book, n, line.trim()));
  const top = lines.findIndex(isMark);
  if (top >= 0 && NARRATOR.test(lines[top])) return lines.join('\n');
  const placed = lines[top]?.match(NARRATOR_AT);
  const part = book.parts[n - 1];
  if (placed && cmp([Number(placed[1]), Number(placed[2])], part.from) === 0) {
    lines[top] = lines[top].slice(lines[top].indexOf('narrator'));
  } else {
    lines.unshift('narrator third');
  }
  return lines.join('\n');
}

/** What a line is about: its quote, its words, or where its narrator starts. Two lines about the same don't go together. */
export function aboutOf(line: string): string | null {
  const quote = line.match(/^(\d+:\d+\.\d+)\s/);
  if (quote) return quote[1];
  const words = line.match(/^(\d+:\d+(?:@\d+)?)\s+"(.*)"/);
  if (words) return `${words[1]} ${letters(words[2]).only}`;
  const narrator = line.match(/^(\d+:\d+)\s+narrator\s/);
  if (narrator) return `${narrator[1]} narrator`;
  return null;
}

/** Part n's marks without the lines numbered in `out`. */
export function without(marks: string, out: number[]): string {
  return marks.split(/\r?\n/).filter((_, i) => !out.includes(i + 1)).join('\n');
}

/**
 * Part n's marks with the lines of a fix in them: a line about the same quote or words as one
 * there takes its place, and any other is added. Lines that are about nothing are left out.
 */
export function withFixes(book: Book, n: number, marks: string, fix: string): string {
  const added = new Map<string, string>();
  for (const raw of fix.split(/\r?\n/)) {
    const line = mend(book, n, raw.trim());
    const about = aboutOf(line);
    if (about) added.set(about, line);
  }
  const kept = marks.split(/\r?\n/).filter((line) => {
    const about = aboutOf(line.trim());
    return line.trim() && (!about || !added.has(about));
  });
  return `${[...kept, ...added.values()].join('\n')}\n`;
}

/** The marks of every part, or only of `only`'s. */
export function readMarks(book: Book, only?: number[]): Marks {
  const out: Marks = { spans: [], narration: [], notSpeech: 0, done: [], errors: [], missing: [] };
  const segsIn = quotesByPart(book);

  for (const part of book.parts) {
    if (only && !only.includes(part.n)) continue;
    const file = join(bookDir(book.key), 'marks', `${partName(part.n)}.txt`);
    if (!existsSync(file)) continue;
    out.done.push(part.n);
    const name = `marks/${partName(part.n)}.txt`;
    const err = (line: number, msg: string) => out.errors.push(`${name}:${line}: ${msg}`);
    const segs = segsIn.get(part.n) ?? [];
    const byId = new Map(segs.map((g) => [`${g.s}:${g.b}.${g.n}`, g]));
    const marked = new Map<string, number>();
    let rest: { who: string; line: number } | null = null;
    let first = true;

    const here = (line: number, at: Pos) => {
      if (!inPart(part, at)) { err(line, `${posText(at)} isn’t in part ${part.n} (${posText(part.from)} to ${posText(part.to)})`); return false; }
      if (!blockAt(book, at)?.text.trim()) { err(line, `${posText(at)} has no text`); return false; }
      return true;
    };

    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = i + 1;
      const t = lines[i].trim();
      if (!t || t.startsWith('#')) continue;
      const where = `${name}:${line}`;
      let m = t.match(NARRATOR);
      if (first) {
        first = false;
        if (m) {
          out.narration.push({ at: part.from, who: m[1], pov: m[2], where });
          continue;
        }
        err(line, 'the file has to start with the narrator, like "narrator third" or "narrator elena"');
      } else if (m) {
        err(line, 'only the first line names the narrator without a paragraph; a change starts with the paragraph, like "12:40 narrator marlo"');
        continue;
      }

      if ((m = t.match(NARRATOR_AT))) {
        const at: Pos = [Number(m[1]), Number(m[2])];
        if (here(line, at)) out.narration.push({ at, who: m[3], pov: m[4], where });
      } else if ((m = t.match(QUOTE))) {
        const id = `${m[1]}:${m[2]}.${m[3]}`;
        const g = byId.get(id);
        if (!g) {
          const here = segs.filter((x) => x.s === Number(m![1]) && x.b === Number(m![2])).map((x) => x.n);
          const has = here.length ? `only ${here.join(', ')}` : 'no numbered quotes';
          err(line, `there’s no quote ${id}: that paragraph has ${has}`);
          continue;
        }
        if (marked.has(id)) { err(line, `quote ${id} is already marked on line ${marked.get(id)}`); continue; }
        marked.set(id, line);
        const flags = m[6];
        if (m[4] === '-') {
          if (m[5] || flags.trim()) err(line, 'a quote marked "-" takes no flags');
          out.notSpeech++;
          continue;
        }
        out.spans.push({ s: g.s, b: g.b, start: g.start, end: g.end, who: m[4], think: /think/.test(flags), unsure: !!m[5] || /\?/.test(flags), via: 'quote', where });
      } else if ((m = t.match(WORDS))) {
        const at: Pos = [Number(m[1]), Number(m[2])];
        if (!here(line, at)) continue;
        const found = locate(blockAt(book, at)!.text, m[4], m[3] ? Number(m[3]) : 0);
        if (typeof found === 'string') { err(line, `"${m[4]}" ${found}`); continue; }
        const flags = m[7];
        out.spans.push({ s: at[0], b: at[1], start: found[0], end: found[1], who: m[5], think: /think/.test(flags), unsure: !!m[6] || /\?/.test(flags), via: 'words', where });
      } else if ((m = t.match(CARRIED))) {
        const at: Pos = [Number(m[1]), Number(m[2])];
        if (!here(line, at)) continue;
        const start = Number(m[3]);
        const end = Number(m[4]);
        if (start >= end || end > blockAt(book, at)!.text.length) { err(line, `[${start}-${end}] isn’t inside ${posText(at)}`); continue; }
        const flags = m[6];
        out.spans.push({ s: at[0], b: at[1], start, end, who: m[5], think: /think/.test(flags), unsure: /\?/.test(flags), via: 'words', where });
      } else if ((m = t.match(REST))) {
        if (rest) err(line, `"rest" is already on line ${rest.line}`);
        rest = { who: m[1], line };
      } else {
        err(line, `can’t read "${t.length > 80 ? `${t.slice(0, 77)}…` : t}" (see procedure.md, part 7)`);
      }
    }

    const left = segs.filter((g) => !marked.has(`${g.s}:${g.b}.${g.n}`));
    if (rest && left.length) {
      for (const g of left) {
        if (rest.who === '-') out.notSpeech++;
        else out.spans.push({ s: g.s, b: g.b, start: g.start, end: g.end, who: rest.who, think: false, unsure: false, via: 'rest', where: `${name}:${rest.line}` });
      }
    } else if (left.length) {
      const ids = left.map((g) => `${g.s}:${g.b}.${g.n}`);
      out.missing.push(...ids);
      out.errors.push(`${name}: ${ids.length} quote${ids.length > 1 ? 's have' : ' has'} no mark: ${ids.join(', ')}`);
    }
  }

  // A line before the words inside it: the longer of two that start together goes first.
  out.spans.sort((a, b) => cmp([a.s, a.b], [b.s, b.b]) || a.start - b.start || b.end - a.end);
  out.spans = nest(out.spans, (sp) => blockAt(book, [sp.s, sp.b])?.text ?? '', out.errors);
  out.narration.sort((a, b) => cmp(a.at, b.at));
  return out;
}

/**
 * A quote's or words' line without its unsure mark ("marlo?" or a "?" among its flags): the words
 * in quotes stay as they are, "?" and all. Any other line comes back as it was.
 */
export function withoutDoubt(line: string): string {
  if (!QUOTE.test(line) && !WORDS.test(line)) return line;
  const about = line.match(/^\d+:\d+(?:\.\d+|(?:@\d+)?\s+".*")\s+/)![0];
  const mark = line.slice(about.length);
  // A sure line stays exactly as it was, its spacing too.
  if (!mark.includes('?')) return line;
  return about + mark.replace(/\?/g, ' ').trim().split(/\s+/).join(' ');
}

/**
 * Someone else's words quoted inside a line ("She told me, ‘never come back’"), added by their
 * words with that person's id (procedure.md, 5.2): the line is cut around them, so they're read in
 * that person's voice and the rest stays with the speaker. A piece left with nothing to say (just
 * the opening quote mark) goes. Any other two marks over each other are an error.
 */
export function nest(spans: Span[], textOf: (sp: Span) => string, errors: string[]): Span[] {
  const out: Span[] = [];
  const keep = (sp: Span) => {
    if (SAYABLE.test(textOf(sp).slice(sp.start, sp.end))) out.push(sp);
  };
  for (const sp of spans) {
    const line = out[out.length - 1];
    const sameBlock = line !== undefined && line.s === sp.s && line.b === sp.b;
    if (!sameBlock || sp.start >= line.end) {
      out.push(sp);
      continue;
    }
    const whole = sp.start === line.start && sp.end === line.end;
    const inside = sp.via === 'words' && sp.start >= line.start && sp.end <= line.end && !whole;
    if (!inside) {
      errors.push(`${sp.where}: overlaps ${line.where} in ${sp.s}:${sp.b}; words added inside a line have to sit wholly inside it, or mark the numbered quote "-" first`);
      out.push(sp);
      continue;
    }
    out.pop();
    keep({ ...line, end: sp.start });
    out.push(sp);
    keep({ ...line, start: sp.end });
  }
  return out;
}
