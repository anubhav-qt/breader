import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Book } from '../../ai/tools/lib.ts';
import { readerOf, type Heard, type Line } from './grade.ts';

/*
 * A passage marked as the marker marks a book (ai/tools/mark.ts): made into a book of its own,
 * its quotes found and numbered, its people put in the cast, its one part marked, what's wrong
 * fixed, and unsure lines settled. Left out: reading the cast from the book (the case gives it),
 * casting the voices and packing.
 */

export interface Passage {
  id: string;
  paras: string[];
  /** The marker's own cast lines: cast elena F | Elena | A courier */
  cast: string[];
  lines: Line[];
}

/** Where a line's words are: the block's place in the book and its text, and the words in it. */
export interface Place {
  s: number;
  b: number;
  text: string;
  start: number;
  end: number;
}

const TITLE = 'A Passage';

/** The marker's tools, their files kept in a folder that goes when the process does. */
async function load() {
  const work = mkdtempSync(join(tmpdir(), 'breader-speakers-'));
  process.on('exit', () => rmSync(work, { recursive: true, force: true }));
  // Read once, as the tools load.
  process.env.AI_WORK = join(work, 'work');
  process.env.AI_OUT = join(work, 'out');
  const [{ Balancer }, { extract }, fetching, kimi, lib, mark, marks] = await Promise.all([
    import('../../ai/tools/balancer.ts'),
    import('../../ai/tools/extract.ts'),
    import('../../ai/tools/fetch.ts'),
    import('../../ai/tools/kimi.ts'),
    import('../../ai/tools/lib.ts'),
    import('../../ai/tools/mark.ts'),
    import('../../ai/tools/marks.ts'),
  ]);
  return { Balancer, extract, ...fetching, ...kimi, ...lib, ...mark, ...marks };
}

type Tools = Awaited<ReturnType<typeof load>>;
let loaded: Promise<Tools> | undefined;

export function tools(): Promise<Tools> {
  loaded ??= load();
  return loaded;
}

/** The passage as a book, new each time, with its people in the cast. */
export async function bookOf(p: Passage): Promise<Book> {
  const t = await tools();
  rmSync(t.bookDir(p.id), { recursive: true, force: true });
  const bytes = new TextEncoder().encode(p.paras.join('\n\n'));
  const book = await t.extract(p.id, p.id, bytes, 'TXT', TITLE);
  t.startFiles(
    { rank: 1, key: p.id, sha256: p.id, title: TITLE, author: '', format: 'TXT', size: bytes.length, started: false, progress: 0, lastRead: '', added: '', readers: 1 },
    book,
  );
  t.mergeCast(book, p.cast, 'the case');
  return book;
}

/** Where some words are in the book: they have to be in it just once. */
export function placeOf(book: Book, words: string): Place {
  const found: Place[] = [];
  book.sections.forEach((section, s) => section.blocks.forEach(({ text }, b) => {
    for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
      found.push({ s, b, text, start: at, end: at + words.length });
    }
  }));
  if (found.length !== 1) throw new Error(`“${words}” is in the passage ${found.length} times, not once`);
  return found[0];
}

/** What the tools print, kept instead of shown: a run has its own report. */
async function printed(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const { log } = console;
  const { write } = process.stdout;
  console.log = (...said: unknown[]) => void lines.push(said.join(' '));
  // Each call's start and end go straight there.
  process.stdout.write = () => true;
  try {
    await run();
  } finally {
    console.log = log;
    process.stdout.write = write;
  }
  return lines;
}

/** Marks a passage: who reads each of its lines, and the model that marked it. Throws when no model answered. */
export async function markPassage(p: Passage): Promise<{ heard: Heard[]; by: string }> {
  const t = await tools();
  const book = await bookOf(p);
  const lb = new t.Balancer(t.LADDER, { waitForTopS: 300, strikesToFall: 3, maxTries: 6 });
  let failed: number[] = [];
  const said = await printed(async () => {
    failed = await t.markParts(book, [1], lb);
    if (failed.length === 0) await t.settleTwice(book, lb);
  });
  if (failed.length > 0) throw new Error(said.find((line) => line.includes('no answer'))?.trim() ?? 'its marks stayed wrong');
  const { spans } = t.readMarks(book);
  const heard = p.lines.map((line) => {
    const at = placeOf(book, line.words);
    const here = spans.filter((span) => span.s === at.s && span.b === at.b);
    return readerOf(at.text, here, at.start, at.end);
  });
  return { heard, by: t.marksLedger(book)[1].model };
}
