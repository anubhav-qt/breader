import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import type { AiFile } from '../../shared/src/ai.ts';
import type { Balancer } from './balancer.ts';
import { prodClient } from './env.ts';
import { castFromFile } from './fetch.ts';
import { fileOnServer } from './import.ts';
import { castByFile, fitBy, marksLedger, marksLedgerFile, type Ledger } from './kimi.ts';
import { bookDir, cmp, hasText, inPart, OUT, partName, posText, readJson, writeJson, writeText, type Book, type Part, type Pos } from './lib.ts';

/*
 * The same book uploaded again as another file (another shop's copy, a fixed typo, a page added at
 * the front) is marked once. Before a book is marked, Codex (NVIDIA's models behind it) tells which
 * books marked before have the same title, in whatever language or script each is written. Of
 * those, the one whose chapters read word for word the same (their prints, lib.ts) for at least
 * SAME_SHARE of the book's words is its twin: a translation never is. Its marks, cast, voices,
 * Revisit notes and music carry over to the chapters they share, and only the parts with text the
 * twin doesn't have are marked by a model (mark.ts), with the twin's cast.
 */

/** How much of a book, by its words, has to read word for word as its twin does. */
export const SAME_SHARE = 0.9;
/** A part with fewer new words than this, and no quotes in them, still carries over whole. */
export const FEW_NEW_WORDS = 100;
/** The ledger's model for a part carried from the twin. */
export const CARRIED = 'carried';

/** A book marked before, as the server lists it: each chapter's print. */
export interface Marked {
  sha256: string;
  title: string;
  author: string;
  sections: string[];
}

/** What a book carried from its twin (carried.json): the twin's file moved onto this book's chapters. */
export interface Carry {
  from: string;
  title: string;
  share: number;
  /** The parts whose marks came over whole. */
  parts: number[];
  file: AiFile;
}

export const carriedFile = (book: { key: string }) => join(bookDir(book.key), 'carried.json');
/** Where a book that has no twin says so (twin.json), so its title isn't asked about again. */
export const noTwinFile = (book: { key: string }) => join(bookDir(book.key), 'twin.json');

/** Each of this book's chapters that reads the same as one of the twin's (new index to old), in order. */
export function sectionMap(now: string[], was: string[]): Map<number, number> {
  const cols = was.length + 1;
  // best[i][j]: the most chapters now[i..] and was[j..] share in order.
  const best = new Uint32Array((now.length + 1) * cols);
  for (let i = now.length - 1; i >= 0; i--) {
    for (let j = was.length - 1; j >= 0; j--) {
      const here = i * cols + j;
      if (now[i] === was[j]) {
        best[here] = best[(i + 1) * cols + j + 1] + 1;
      } else {
        best[here] = Math.max(best[(i + 1) * cols + j], best[i * cols + j + 1]);
      }
    }
  }
  const map = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < now.length && j < was.length) {
    if (now[i] === was[j]) {
      map.set(i, j);
      i++;
      j++;
    } else if (best[(i + 1) * cols + j] >= best[i * cols + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return map;
}

/** The share of the book's words in chapters the twin has word for word. */
export function sameShare(book: Book, map: Map<number, number>): number {
  if (!book.words) return 0;
  let same = 0;
  for (const s of map.keys()) same += book.sections[s].words;
  return same / book.words;
}

/** The twin among books with the same title: the one most of this book reads the same as, if any reads the same enough. */
export function pickTwin(book: Book, named: Marked[]): { sha256: string; title: string; map: Map<number, number>; share: number } | null {
  let found: { sha256: string; title: string; map: Map<number, number>; share: number } | null = null;
  const prints = book.sections.map((s) => s.print);
  for (const m of named) {
    if (m.sha256 === book.sha256) continue;
    const map = sectionMap(prints, m.sections);
    const share = sameShare(book, map);
    if (share < SAME_SHARE) continue;
    if (found && found.share >= share) continue;
    found = { sha256: m.sha256, title: m.title, map, share };
  }
  return found;
}

/* ---- The title, asked of a model ---- */

const TITLES_SYSTEM = 'You match book titles for an e-reader’s library. You know books, series and their titles in every language and script. Answer only in the form asked.';

/** Books marked before, one line per title and author, numbered from 1. */
function titleGroups(marked: Marked[]): Marked[][] {
  const groups = new Map<string, Marked[]>();
  for (const m of marked) {
    const key = `${m.title.trim().toLowerCase()}\n${m.author.trim().toLowerCase()}`;
    const group = groups.get(key);
    if (group) group.push(m);
    else groups.set(key, [m]);
  }
  return [...groups.values()];
}

export function titlesPrompt(book: Book, groups: Marked[][]): string {
  const list = groups.map((g, i) => `${i + 1} | ${g[0].title} | ${g[0].author || 'unknown'}`);
  return [
    `# The new book\n\n${book.title} | ${book.author || 'unknown'}`,
    `# Books marked before (number | title | author)\n\n${list.join('\n')}`,
    '# Your task\n\nWhich of the books marked before have the same title as the new book: the same work and the same volume, even when a title is in another language or script, romanized or spelled differently, or has a subtitle, an edition or a publisher’s words added or left out? Another volume, part, side story or spin-off of the same series is a different book. Answer with their numbers, one to a line and nothing else, or with the one word none.',
  ].join('\n\n');
}

/** The numbers an answer gives, those in 1 to `count` only. */
export function numbersIn(reply: string, count: number): number[] {
  const out = new Set<number>();
  for (const raw of reply.split(/\r?\n/)) {
    const m = raw.trim().replace(/^[-*#]\s*/, '').match(/^(\d+)\b/);
    if (!m) continue;
    const n = Number(m[1]);
    if (n >= 1 && n <= count) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** The books marked before that a model says have this book's title: Codex first, NVIDIA's models behind it. */
export async function sameTitled(book: Book, marked: Marked[], lb: Balancer): Promise<Marked[]> {
  const groups = titleGroups(marked.filter((m) => m.sha256 !== book.sha256));
  if (!groups.length) return [];
  const prompt = titlesPrompt(book, groups);
  const { reply } = await lb.chat([{ role: 'system', content: TITLES_SYSTEM }, { role: 'user', content: prompt }], { book: book.key, twin: 'titles', lead: 'codex' });
  return numbersIn(reply.text, groups.length).flatMap((n) => groups[n - 1]);
}

/* ---- The twin's file, moved onto this book ---- */

/** The first paragraph with words in a chapter, or -1. */
function firstText(book: Book, s: number): number {
  return book.sections[s].blocks.findIndex((b) => hasText(b.text));
}

/** Narration moved chapter by chapter: each shared chapter starts with whoever narrated there in the twin. */
function movedNarration(was: AiFile['voices']['narration'], book: Book, map: Map<number, number>): AiFile['voices']['narration'] {
  const out: AiFile['voices']['narration'] = [];
  let now: string | null = null;
  const add = (at: Pos, who: number, pov: number) => {
    const key = `${who} ${pov}`;
    if (key === now) return;
    out.push([at[0], at[1], who, pov]);
    now = key;
  };
  for (const [s, old] of [...map].sort((a, b) => a[0] - b[0])) {
    const first = firstText(book, s);
    if (first < 0) continue;
    const before = was.filter((n) => cmp([n[0], n[1]], [old, first]) <= 0).at(-1);
    if (before) add([s, first], before[2], before[3]);
    for (const n of was) {
      if (n[0] === old && n[1] > first) add([s, n[1]], n[2], n[3]);
    }
  }
  return out;
}

/** The twin's file with every position moved onto this book's chapters; what's in chapters this book lacks is left out. */
export function moved(twin: AiFile, book: Book, map: Map<number, number>): AiFile {
  const back = new Map([...map].map(([now, was]) => [was, now]));
  const pinned = <T extends [number, number, ...unknown[]]>(list: T[]): T[] => {
    const out: T[] = [];
    for (const item of list) {
      const s = back.get(item[0]);
      if (s === undefined) continue;
      out.push([s, ...item.slice(1)] as T);
    }
    return out;
  };

  const revisit = {} as AiFile['revisit'];
  for (const kind of ['people', 'places', 'terms'] as const) {
    const kept: AiFile['revisit'][typeof kind] = [];
    for (const e of twin.revisit[kind]) {
      const names = pinned(e.names);
      const about = pinned(e.about);
      if (!names.length || !about.length) continue;
      const entry = { ...e, names, about, events: pinned(e.events) };
      delete entry.merge;
      if (e.merge) {
        const [merge] = pinned([e.merge]);
        if (merge) entry.merge = merge;
      }
      kept.push(entry);
    }
    revisit[kind] = kept;
  }
  // A merge into an entry left out goes too.
  const ids = new Set(Object.values(revisit).flat().map((e) => e.id));
  for (const e of Object.values(revisit).flat()) {
    if (e.merge && !ids.has(e.merge[2])) delete e.merge;
  }

  const cast = twin.voices.cast.map((p) => {
    const person = { ...p };
    delete person.names;
    delete person.changes;
    const names = pinned(p.names ?? []);
    const changes = pinned(p.changes ?? []);
    if (names.length) person.names = names;
    if (changes.length) person.changes = changes;
    return person;
  });

  const file: AiFile = {
    ...twin,
    sha256: book.sha256,
    title: book.title,
    author: book.author,
    format: book.format,
    words: book.words,
    made: new Date().toISOString(),
    sections: book.sections.map((s) => s.print),
    revisit,
    voices: { cast, narration: movedNarration(twin.voices.narration, book, map), spans: pinned(twin.voices.spans) },
  };
  delete file.pdf;
  if (book.pdf) file.pdf = book.pdf;
  delete file.music;
  if (twin.music) file.music = { tracks: twin.music.tracks, cues: pinned(twin.music.cues) };
  return file;
}

/* ---- Its marks files ---- */

/**
 * Parts with words whose marks carry over whole: every paragraph with text is in a chapter the twin
 * has, but for a few words with no quotes (a title page another shop wrote its own way), which the
 * narrator before them reads.
 */
export function carriedParts(book: Book, map: Map<number, number>): number[] {
  const out: number[] = [];
  for (const part of book.parts) {
    if (part.words <= 0) continue;
    let newWords = 0;
    let newQuotes = 0;
    for (let s = part.from[0]; s <= part.to[0]; s++) {
      if (map.has(s)) continue;
      book.sections[s].blocks.forEach((b, i) => {
        if (inPart(part, [s, i])) newWords += b.words;
      });
      newQuotes += book.segs.filter((g) => g.s === s && inPart(part, [g.s, g.b])).length;
    }
    if (newQuotes === 0 && newWords < FEW_NEW_WORDS) out.push(part.n);
  }
  return out;
}

/** The first paragraph with text at or after `at` in the part, or null. */
function textFrom(book: Book, part: Part, at: Pos): Pos | null {
  for (let s = at[0]; s <= part.to[0]; s++) {
    const blocks = book.sections[s]?.blocks ?? [];
    const from = s === at[0] ? at[1] : 0;
    for (let b = from; b < blocks.length; b++) {
      if (!inPart(part, [s, b])) continue;
      if (blocks[b].text.trim()) return [s, b];
    }
  }
  return null;
}

/** A part's marks file, as marks.ts reads it, from the moved file: numbered quotes by number, the rest by their characters. */
export function marksText(book: Book, f: AiFile, part: Part): string {
  const ids = f.voices.cast.map((p) => p.id);
  const narrator = (who: number, pov: number) => {
    const name = who < 0 ? 'third' : ids[who];
    if (pov < 0) return `narrator ${name}`;
    return `narrator ${name} pov ${ids[pov]}`;
  };
  const first = textFrom(book, part, part.from) ?? part.from;
  const before = f.voices.narration.filter((n) => cmp([n[0], n[1]], first) <= 0).at(-1);
  const lines: Array<{ at: Pos; start: number; line: string }> = [];
  for (const n of f.voices.narration) {
    if (cmp([n[0], n[1]], first) <= 0 || !inPart(part, [n[0], n[1]])) continue;
    const at = textFrom(book, part, [n[0], n[1]]);
    if (at) lines.push({ at, start: -1, line: `${posText(at)} ${narrator(n[2], n[3])}` });
  }

  const spans = f.voices.spans.filter((sp) => inPart(part, [sp[0], sp[1]]));
  const used = new Set<number>();
  for (const g of book.segs.filter((x) => inPart(part, [x.s, x.b]))) {
    const k = spans.findIndex((sp) => sp[0] === g.s && sp[1] === g.b && sp[2] === g.start && sp[3] === g.end);
    let line = `${g.s}:${g.b}.${g.n} -`;
    if (k >= 0) {
      used.add(k);
      line = `${g.s}:${g.b}.${g.n} ${ids[spans[k][5]]}${spans[k][6] ? ' think' : ''}`;
    }
    lines.push({ at: [g.s, g.b], start: g.start, line });
  }
  spans.forEach((sp, k) => {
    if (used.has(k)) return;
    lines.push({ at: [sp[0], sp[1]], start: sp[2], line: `${sp[0]}:${sp[1]}[${sp[2]}-${sp[3]}] ${ids[sp[5]]}${sp[6] ? ' think' : ''}` });
  });
  lines.sort((a, b) => cmp(a.at, b.at) || a.start - b.start);

  const head = before ? narrator(before[2], before[3]) : 'narrator third';
  return `# carried from the same book marked before\n${head}\n${lines.map((l) => l.line).join('\n')}\n`;
}

/** The book's work folder set to go on from the twin: its cast, and the marks of the parts it shares whole. */
export function seed(book: Book, carry: Carry) {
  const at = new Date().toISOString();
  // Marks a model made before the twin was found (a book stopped halfway) give way to the twin's.
  for (const name of ['marks', 'failed']) rmSync(join(bookDir(book.key), name), { recursive: true, force: true });
  writeJson(join(bookDir(book.key), 'cast.json'), castFromFile(carry.file));
  // The cast is the twin's, so no cast pass reads the book again (marker.ts).
  writeJson(castByFile(book), { model: CARRIED, rounds: 0, secs: 0, at });
  const ledger: Ledger = {};
  for (const n of carry.parts) {
    const part = book.parts[n - 1];
    writeText(join(bookDir(book.key), 'marks', `${partName(n)}.txt`), marksText(book, carry.file, part));
    ledger[n] = { model: CARRIED, rounds: 0, secs: 0, at };
  }
  writeJson(marksLedgerFile(book), ledger);
  writeJson(carriedFile(book), carry);
}

/** Redo from the admin page: the book stops being its twin's copy and is marked anew, by the models. */
export function dropCarry(book: { key: string }) {
  if (!existsSync(carriedFile(book))) return;
  rmSync(carriedFile(book));
  writeJson(noTwinFile(book), { redo: true, at: new Date().toISOString() });
}

/** The server's "by" for a carried book: the twin's, and the parts marked anew. */
export function carriedBy(book: Book, carry: Carry): string {
  const led = marksLedger(book);
  const fresh = Object.entries(led).filter(([, d]) => d.model !== CARRIED).map(([n]) => n);
  if (!fresh.length) return carry.file.by;
  return fitBy([carry.file.by, `parts ${fresh.join(', ')} marked anew`]);
}

/** The packed file (ai/out) with the twin's Revisit notes and music, and its credit. */
export function finishCarry(book: Book, carry: Carry): AiFile {
  const file = join(OUT, `${book.sha256}.json`);
  const packed = readJson<AiFile>(file);
  const out: AiFile = { ...packed, by: carriedBy(book, carry), revisit: carry.file.revisit };
  if (carry.file.music) out.music = carry.file.music;
  writeJson(file, out);
  return out;
}

/* ---- Finding it ---- */

/** Every book marked on the server but this one, with its chapters' prints. */
export async function markedBooks(db: pg.Client, sha256: string): Promise<Marked[]> {
  const { rows } = await db.query<Marked>(
    `SELECT sha256, coalesce(data->>'title', '') AS title, coalesce(data->>'author', '') AS author, data->'sections' AS sections
       FROM ai_notes WHERE sha256 <> $1`,
    [sha256],
  );
  return rows;
}

/**
 * The twin this book carries its marks from, once it's found: seeded into its work folder the first
 * time, read back after a restart. Null for a book with no twin, or one already being marked the usual way.
 */
export async function carryFromTwin(book: Book, lb: Balancer): Promise<Carry | null> {
  if (existsSync(carriedFile(book))) return readJson<Carry>(carriedFile(book));
  if (existsSync(noTwinFile(book))) return null;

  const list = await prodClient('breader-ai-marker');
  let marked: Marked[];
  try {
    marked = await markedBooks(list, book.sha256);
  } finally {
    await list.end();
  }
  const named = await sameTitled(book, marked, lb);
  const twin = pickTwin(book, named);
  if (!twin) {
    if (named.length) console.log(`${book.title}: ${named.length} marked before by the same title, none reads the same, so it's marked anew`);
    writeJson(noTwinFile(book), { titles: named.length, at: new Date().toISOString() });
    return null;
  }

  const db = await prodClient('breader-ai-marker');
  let file: AiFile | null;
  try {
    file = await fileOnServer(db, twin.sha256);
  } finally {
    await db.end();
  }
  if (!file) return null;
  const carry: Carry = { from: twin.sha256, title: twin.title, share: twin.share, parts: carriedParts(book, twin.map), file: moved(file, book, twin.map) };
  seed(book, carry);
  const fresh = book.parts.filter((p) => p.words > 0 && !carry.parts.includes(p.n)).map((p) => p.n);
  const left = fresh.length ? `parts ${fresh.join(', ')} are marked anew` : 'nothing is marked anew';
  console.log(`${book.title}: ${Math.round(twin.share * 100)}% reads word for word as ${twin.title} (${twin.sha256.slice(0, 12)}), so its marks carry over; ${left}`);
  return carry;
}
