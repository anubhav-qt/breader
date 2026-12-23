import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { READING } from '../../frontend/src/books/pdf/book.ts';
import type { AiFile } from '../../shared/src/ai.ts';
import { pageTexts, parse } from './extract.ts';
import { opening, startBook } from './fetch.ts';
import { checkFile, fileOnServer, replace } from './import.ts';
import { bookDir, cmp, fingerprint, isFetched, loadBook, OUT, writeJson, writeText, type Pos, type QueueBook } from './lib.ts';
import { openPdf } from './openPdf.ts';

/*
 * A PDF has no paragraphs of its own: they're read off its pages, and that gets better. Its marks,
 * notes and music name paragraphs and characters, so when it reads differently they're moved onto
 * the new text, with no model asked: each letter they were on is found again. Each PDF is moved
 * once for each way of reading (READING); those marked before there was one had a page for a paragraph.
 */

/** A book's text: each chapter's blocks. */
export type Text = string[][];

/** A book's letters and digits in reading order, small, and where each one is. */
interface Letters {
  text: string;
  /** Each one's block, by its place in `blocks`, and its character there. */
  block: number[];
  at: number[];
  blocks: Pos[];
  /** Each block's first one, by the block's "section:block". */
  from: Map<string, number>;
}

const LETTER = /[\p{L}\p{N}]/u;
const keyOf = (s: number, b: number) => `${s}:${b}`;

function lettersOf(text: Text): Letters {
  const out: Letters = { text: '', block: [], at: [], blocks: [], from: new Map() };
  const parts: string[] = [];
  text.forEach((blocks, s) => blocks.forEach((words, b) => {
    out.from.set(keyOf(s, b), out.at.length);
    out.blocks.push([s, b]);
    for (let i = 0; i < words.length; i++) {
      // One drawn joined ("ﬁ") counts as the letters it stands for.
      for (const letter of words[i].normalize('NFKC').toLowerCase()) {
        if (!LETTER.test(letter)) continue;
        parts.push(letter);
        out.block.push(out.blocks.length - 1);
        out.at.push(i);
      }
    }
  }));
  out.text = parts.join('');
  return out;
}

/** This many letters in a row are the same words, not a chance. */
const SAME = 16;
/** Every so many of the new text's letters are looked up by. */
const STEP = 8;
/** How far from where they're expected words may be: a few pages. */
const NEAR = 8000;
/** This many in a row are the same words wherever they are: a note moved to its chapter's end. */
const SURE = 64;

/** Where each run of letters is in a text, a run from every STEP letters. */
function runsOf(text: string): Map<string, number[]> {
  const runs = new Map<string, number[]>();
  for (let at = 0; at + SAME <= text.length; at += STEP) {
    const run = text.slice(at, at + SAME);
    const known = runs.get(run);
    if (known) known.push(at);
    else runs.set(run, [at]);
  }
  return runs;
}

/** For each letter of the old text, the same one in the new, or -1: a page's number that's left out now. */
export function sameLetters(was: string, now: string): Int32Array {
  const out = new Int32Array(was.length).fill(-1);
  const runs = runsOf(now);
  /** The letter of the new text expected next, and how many of the old one have been gone since the last found. */
  let next = 0;
  let gone = 0;

  const fits = (i: number, at: number) => {
    if (at >= next - NEAR && at <= next + NEAR + gone) return true;
    return was.slice(i, i + SURE) === now.slice(at, at + SURE);
  };
  const placeOf = (i: number): number => {
    let found = -1;
    for (const at of runs.get(was.slice(i, i + SAME)) ?? []) {
      if (found >= 0 && Math.abs(at - next) >= Math.abs(found - next)) continue;
      if (fits(i, at)) found = at;
    }
    return found;
  };

  for (let i = 0; i < was.length; i++) {
    if (gone > 0 || now[next] !== was[i]) {
      const found = placeOf(i);
      if (found < 0) {
        gone++;
        continue;
      }
      next = found;
      // The few before it, up to where the runs are looked up by.
      for (let back = 1; back < STEP && out[i - back] === -1 && was[i - back] === now[found - back]; back++) out[i - back] = found - back;
      gone = 0;
    }
    out[i] = next;
    next++;
  }
  return out;
}

type Span = AiFile['voices']['spans'][number];
type Pin = [number, number, ...unknown[]];

/** A part of a line in one new paragraph, and the first and last of the old paragraph's characters in it. */
interface Piece {
  line: Span;
  first: number;
  last: number;
}

/** Moves a file's places from the text it was made on to the text there is now. */
class Mover {
  private old: Letters;
  private new: Letters;
  private same: Int32Array;

  constructor(private was: Text, private now: Text) {
    this.old = lettersOf(was);
    this.new = lettersOf(now);
    this.same = sameLetters(this.old.text, this.new.text);
  }

  /**
   * The paragraph an old one starts at now: where its first long run of the same words is, as a
   * page's head may be the words of another place. When that's far into a paragraph that began
   * before it, it's the next: a note pinned there never shows earlier than it did.
   */
  private paragraph(s: number, b: number): Pos {
    const last = this.new.blocks.length - 1;
    let i = this.old.from.get(keyOf(s, b)) ?? this.same.length;
    while (i < this.same.length && !this.sure(i)) i++;
    if (i >= this.same.length) return this.new.blocks[last];
    const block = this.new.block[this.same[i]];
    const into = this.same[i] - this.new.from.get(keyOf(...this.new.blocks[block]))!;
    return this.new.blocks[into < SAME ? block : Math.min(block + 1, last)];
  }

  /** From this letter on, SURE of them are together in the new text, or as many as the book has left. */
  private sure(i: number): boolean {
    const last = Math.min(i + SURE, this.same.length) - 1;
    return this.same[i] >= 0 && this.same[last] - this.same[i] === last - i;
  }

  /** A list pinned to paragraphs, in order. `one` keeps a single thing at each, the latest. */
  pins<T extends Pin>(list: T[], one = false): T[] {
    const moved = list.map((item) => {
      const [s, b] = this.paragraph(item[0], item[1]);
      return [s, b, ...item.slice(2)] as T;
    });
    moved.sort((x, y) => cmp([x[0], x[1]], [y[0], y[1]]));
    if (!one) return moved;
    return moved.filter((item, i) => {
      const next = moved[i + 1];
      return !next || next[0] !== item[0] || next[1] !== item[1];
    });
  }

  /** A line of speech where its words are now: one for each paragraph they're in. */
  span(span: Span): Span[] {
    const [s, b, start, end, ...who] = span;
    const pieces: Piece[] = [];
    for (let i = this.old.from.get(keyOf(s, b)) ?? this.same.length; i < this.same.length; i++) {
      const [oldS, oldB] = this.old.blocks[this.old.block[i]];
      const oldAt = this.old.at[i];
      if (oldS !== s || oldB !== b || oldAt >= end) break;
      if (oldAt < start || this.same[i] < 0) continue;
      const [newS, newB] = this.new.blocks[this.new.block[this.same[i]]];
      const at = this.new.at[this.same[i]];
      const piece = pieces[pieces.length - 1];
      if (piece && piece.line[0] === newS && piece.line[1] === newB && at >= piece.line[2]) {
        piece.line[3] = Math.max(piece.line[3], at + 1);
        piece.last = oldAt;
      } else pieces.push({ line: [newS, newB, at, at + 1, ...who], first: oldAt, last: oldAt });
    }
    for (const piece of pieces) this.withMarks(span, piece);
    return pieces.map((piece) => piece.line);
  }

  /** The quote marks and stops at a piece's ends, which are no letters, taken in where they're the same. */
  private withMarks([s, b, start, end]: Span, { line, first, last }: Piece) {
    const old = this.was[s][b];
    const text = this.now[line[0]][line[1]];
    for (let i = first - 1; i >= start && line[2] > 0 && text[line[2] - 1] === old[i]; i--) line[2]--;
    for (let i = last + 1; i < end && line[3] < text.length && text[line[3]] === old[i]; i++) line[3]++;
  }
}

/** Lines in reading order, the two halves of one that ran over a page put back together. */
function inOrder(spans: Span[], now: Text): Span[] {
  const sorted = [...spans].sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const out: Span[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (!last || last[0] !== span[0] || last[1] !== span[1]) {
      out.push(span);
      continue;
    }
    const oneVoice = last.slice(4).join() === span.slice(4).join();
    const between = now[span[0]][span[1]].slice(last[3], span[2]);
    if (oneVoice && !between.trim()) last[3] = Math.max(last[3], span[3]);
    else if (span[2] >= last[3]) out.push(span);
  }
  return out;
}

/** A book's file with everything in it moved from the text it was made on to the text there is now. */
export function reread(file: AiFile, was: Text, now: Text, pdf: AiFile['pdf']): AiFile {
  const mover = new Mover(was, now);
  const entries = (list: AiFile['revisit']['people']) =>
    list.map((e) => {
      const entry = { ...e, names: mover.pins(e.names), about: mover.pins(e.about), events: mover.pins(e.events) };
      if (e.merge) entry.merge = mover.pins([e.merge])[0];
      return entry;
    });
  const cast = file.voices.cast.map((p) => {
    const person = { ...p };
    if (p.names) person.names = mover.pins(p.names);
    if (p.changes) person.changes = mover.pins(p.changes);
    return person;
  });
  const out: AiFile = {
    ...file,
    made: new Date().toISOString(),
    sections: now.map(fingerprint),
    pdf,
    revisit: { people: entries(file.revisit.people), places: entries(file.revisit.places), terms: entries(file.revisit.terms) },
    voices: {
      cast,
      narration: mover.pins(file.voices.narration, true),
      spans: inOrder(file.voices.spans.flatMap((s) => mover.span(s)), now),
    },
  };
  if (file.music) out.music = { tracks: file.music.tracks, cues: mover.pins(file.music.cues, true) };
  return out;
}

const readsAs = (text: Text, sections: string[]) => text.map(fingerprint).join() === sections.join();

/** The text a file was made on: the book as it's kept here, or its pages as they were read at first. Null when it's neither. */
async function textOf(file: AiFile, b: QueueBook, bytes: Uint8Array): Promise<Text | null> {
  if (isFetched(b.key)) {
    const here = loadBook(b.key).sections.map((s) => s.blocks.map((block) => block.text));
    if (readsAs(here, file.sections)) return here;
  }
  const doc = await openPdf(bytes);
  try {
    const pages = (await pageTexts(doc)).map((page) => [page]);
    return readsAs(pages, file.sections) ? pages : null;
  } finally {
    await doc.destroy();
  }
}

/** Of these books, the PDFs whose marks are on text read another way than PDFs are now. */
export async function readBefore(db: pg.Client, books: QueueBook[]): Promise<QueueBook[]> {
  const pdfs = books.filter((b) => b.format === 'PDF');
  if (!pdfs.length) return [];
  const { rows } = await db.query<{ sha256: string }>(
    `SELECT sha256 FROM ai_notes WHERE sha256 = ANY($1) AND coalesce((data->'pdf'->>'reading')::int, 0) < $2`,
    [pdfs.map((b) => b.sha256), READING],
  );
  const found = new Set(rows.map((r) => r.sha256));
  return pdfs.filter((b) => found.has(b.sha256));
}

/** What a book's folder keeps when it starts again: what was found on the web names no paragraph. */
const KEPT = ['research.md', 'research-by.json', 'web.md'];

/** A book's folder started again from its file, as its text reads now. */
async function startAgain(b: QueueBook, bytes: Uint8Array) {
  const dir = bookDir(b.key);
  const kept = KEPT.filter((name) => existsSync(join(dir, name))).map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
  rmSync(dir, { recursive: true, force: true });
  await startBook(b, bytes);
  for (const { name, text } of kept) writeText(join(dir, name), text);
}

/**
 * Moves one PDF's file on the server onto its text as it reads now, and starts its folder here
 * again. False when there's nothing to move: only its pages can be read, as before.
 */
export async function rereadBook(db: pg.Client, b: QueueBook, bytes: Uint8Array): Promise<boolean> {
  const row = await fileOnServer(db, b.sha256);
  if (!row) return false;
  // Read with a note on disk, as a book being opened is: one that ends the marker is set aside, not read at each start.
  const parsed = await opening(b, () => parse(bytes, 'PDF', b.title));
  if (!parsed.pdf) return false;
  const was = await textOf(row, b, bytes);
  if (!was) throw new Error('it was marked on a text that can’t be read again');
  const now = parsed.sections.map((s) => s.blocks.map((block) => block.text));
  const file = reread(row, was, now, parsed.pdf);
  const { problems } = checkFile(`${file.sha256}.json`, file);
  if (problems.length) throw new Error(`its moved file has problems. The first: ${problems[0]}`);
  // The folder first: were it left as it was, the book's notes and music would land on its old text.
  await startAgain(b, bytes);
  if (!(await replace(db, file, row.made))) throw new Error('its file on the server changed meanwhile');
  writeJson(join(OUT, `${file.sha256}.json`), file);
  return true;
}
