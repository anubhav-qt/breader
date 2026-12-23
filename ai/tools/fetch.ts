import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { STORE_LIMITS } from '../../server/src/lib/storeLimits.ts';
import type { AiFile } from '../../shared/src/ai.ts';
import { prodEnv } from './env.ts';
import { current } from './jobs.ts';
import { bookDir, isFetched, loadBook, loadQueue, OUT, QUEUE, readJson, ROOT, writeJson, writeText, type Book, type QueueBook } from './lib.ts';
import type { Cast } from './validate.ts';

/*
 * Fetching a book: its file from R2 (read only), checked against what the server recorded, and
 * extracted into ai/work/<key>/ with everything the work starts from: the text in parts, a cast
 * with the generic speakers (and the cast of another volume in the series, when one exists),
 * empty notes, and the research and ledger templates. Never overwrites files already there.
 */

const EXT = { EPUB: 'epub', PDF: 'pdf', TXT: 'txt', MD: 'md', Text: 'txt' } as const;
/** A book's own file, in its folder. */
export const sourceName = (format: QueueBook['format']) => `source.${EXT[format]}`;

/** The memory a book may take to open, as much as Node gives a program by itself: a novel of 6 million words takes about 3 GB. */
const OPENER_HEAP_MB = 4096;
/** How many times a book may be open when the marker ends, or fail to open, before it's set aside. */
const MOST_OPENS = 2;

/** The file store (R2), with the production settings, and its bucket. */
export function fileStore() {
  const env = prodEnv();
  const s3 = new S3Client({
    region: env.S3_REGION || 'auto',
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: STORE_LIMITS,
  });
  return { s3, bucket: env.S3_BUCKET };
}

export async function download(b: QueueBook): Promise<Uint8Array> {
  if (b.sample) return new Uint8Array(readFileSync(join(ROOT, 'frontend/public', b.sample)));
  const { s3, bucket } = fileStore();
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: b.r2Key! }));
  if (!res.Body) throw new Error(`R2 sent nothing for ${b.title}.`);
  return res.Body.transformToByteArray();
}

export const GENERIC: Cast['people'] = [
  { id: 'unknown', name: 'A speaker the text doesn’t identify', gender: 'N', generic: true },
  { id: 'unknown-man', name: 'An unidentified man', gender: 'M', generic: true },
  { id: 'unknown-woman', name: 'An unidentified woman', gender: 'F', generic: true },
  { id: 'crowd', name: 'Several people at once', gender: 'N', generic: true },
  {
    id: 'author',
    name: 'The author in their own voice: forewords, notes, afterwords',
    gender: 'N',
    generic: true,
    evidence: 'Set M or F from research on the author, or leave N when unknown.',
  },
];

/** A cast.json from a book's file on the server, for a book marked somewhere else. */
export function castFromFile(f: AiFile): Cast {
  const generic = new Map(GENERIC.map((p) => [p.id, p]));
  const people = f.voices.cast.map((c) => {
    const g = generic.get(c.id);
    if (g) return { ...g, gender: c.g };
    const changes = (c.changes ?? []).map(([s, b, gender]) => ({ at: `${s}:${b}`, gender, why: 'As marked.' }));
    const voice = c.voice ? { voice: c.voice } : {};
    const names = (c.names ?? []).map(([s, b, name]) => ({ at: `${s}:${b}`, name }));
    return { id: c.id, name: c.name, gender: c.g, evidence: 'From its marks on the server.', ...(changes.length ? { changes } : {}), ...(names.length ? { names } : {}), ...voice };
  });
  return { people };
}

/** Everyone but the generic speakers in another volume's cast: its cast.json here, or its file from the server. */
function castOfVolume(o: QueueBook): Cast['people'] {
  const file = join(bookDir(o.key), 'cast.json');
  if (existsSync(file)) return readJson<Cast>(file).people.filter((p) => !p.generic);
  const out = join(OUT, `${o.sha256}.json`);
  if (existsSync(out)) return castFromFile(readJson<AiFile>(out)).people.filter((p) => !p.generic);
  return [];
}

/** The cast of another volume in the same series, nearest first, to keep everyone's id and voice. */
function seriesCast(b: QueueBook): { people: Cast['people']; from: QueueBook } | null {
  if (!b.series || !existsSync(QUEUE)) return null;
  const same = loadQueue().books.filter((o) => o.sha256 !== b.sha256 && o.series?.toLowerCase() === b.series!.toLowerCase());
  same.sort((x, y) => Math.abs((x.seriesIndex ?? 0) - (b.seriesIndex ?? 0)) - Math.abs((y.seriesIndex ?? 0) - (b.seriesIndex ?? 0)));
  for (const o of same) {
    try {
      const people = castOfVolume(o);
      if (people.length) return { people, from: o };
    } catch { /* an unreadable cast is no help */ }
  }
  return null;
}

const RESEARCH = (b: Book) => `# Research: ${b.title}

## The book
- Title and author:
- Series and volume:
- Original language, translator, edition:
- Genre, and fiction or not:
- Narration (first person by whom, third person limited, omniscient, mixed):
- Point of view by chapter:

## Cast
Everyone named, as this edition spells them. Gender with evidence: a paragraph id with a pronoun, or a source.

| id | name in this book | also called | gender | evidence | role |
|---|---|---|---|---|---|

## Traps
Hidden or changing genders, disguises, lookalikes and twins, shared names, unnamed narrators, letters and diaries, speakers who aren't human, honorifics that don't mark gender.

## Known from research, not yet revealed
Never in notes before the paragraph where the book shows it.

## Sources

## Unsure lines
The paragraph, the two readings, and why.

## Warnings kept
Each check warning left in, and why it's right.
`;

const LEDGER = (b: Book) => `# Ledger: ${b.title}

Last part marked: none yet, of ${b.parts.length}.

## The story so far
What a reader knows at the end of the last part marked.

## On stage now
Who is in the current scene, and where.

## Open questions, as the reader sees them

## Voices to remember
Speech habits, who calls whom what, who is disguised as what.
`;

/**
 * Starts a book's cast.json afresh: the generic speakers, and everyone from another volume in its
 * series when there is one. Says where they came from, or ''.
 */
export function startCast(b: QueueBook): string {
  const earlier = seriesCast(b);
  // Where another volume named them is that volume's; here they start with the name they have.
  const carried: Cast['people'] = [];
  for (const p of earlier?.people ?? []) {
    const copy = { ...p };
    delete copy.names;
    carried.push(copy);
  }
  writeJson(join(bookDir(b.key), 'cast.json'), { people: [...GENERIC, ...carried] });
  if (!earlier) return '';
  return `cast.json starts with ${carried.length} people from ${earlier.from.title}. Check each one still fits this book.`;
}

/**
 * The files a book's work needs, made where they're missing: what's there stays as it is. Looked
 * at each time a book is opened, so one left without some (a stop partway, a step done again)
 * carries on.
 */
export function startFiles(b: QueueBook, book: Book): string {
  const dir = bookDir(b.key);
  let seeded = '';
  if (!existsSync(join(dir, 'meta.json'))) writeJson(join(dir, 'meta.json'), { parts: book.parts.length, words: book.words, style: book.style });
  if (!existsSync(join(dir, 'cast.json'))) seeded = startCast(b);
  if (!existsSync(join(dir, 'notes.json'))) writeJson(join(dir, 'notes.json'), { earlier: [], people: [], places: [], terms: [] });
  if (!existsSync(join(dir, 'research.md'))) writeText(join(dir, 'research.md'), RESEARCH(book));
  if (!existsSync(join(dir, 'ledger.md'))) writeText(join(dir, 'ledger.md'), LEDGER(book));
  mkdirSync(join(dir, 'marks'), { recursive: true });
  return seeded;
}

/**
 * Extracts a book's file into its folder and starts the files the work needs. `seeded` says where
 * its cast came from, when it came from another volume.
 */
export async function startBook(b: QueueBook, bytes: Uint8Array): Promise<{ book: Book; seeded: string }> {
  const dir = bookDir(b.key);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== b.sha256) throw new Error(`The file for ${b.title} doesn’t match what the server recorded. Stop and tell the owner.`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sourceName(b.format)), bytes);
  return opening(b, async () => {
    await extractApart(b);
    const book = loadBook(b.key);
    return { book, seeded: startFiles(b, book) };
  });
}

/** Extracts a book in a process of its own (cli/open.ts), so one that fills its memory ends that and not the marker. */
function extractApart(b: QueueBook): Promise<void> {
  const built = import.meta.url.endsWith('.js');
  const script = fileURLToPath(new URL(built ? 'open.js' : 'cli/open.ts', import.meta.url));
  // Run from its source, it needs what this process reads TypeScript with.
  const loader = built ? [] : process.execArgv.filter((arg) => !arg.startsWith('--test'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...loader, `--max-old-space-size=${OPENER_HEAP_MB}`, script], {
      stdio: ['pipe', 'ignore', 'pipe'],
      signal: current()?.controller.signal,
    });
    let said = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { said = (said + chunk).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else if (said.includes('heap out of memory')) reject(new Error('Opening it filled the memory.'));
      else reject(new Error(said.trim().slice(-300) || `The opener stopped (${code}).`));
    });
    // One that stopped before it read this: its error is the one to keep.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ key: b.key, sha256: b.sha256, format: b.format, title: b.title }));
  });
}

interface Opens { times: number; why?: string }
const opensFile = (key: string) => join(bookDir(key), 'opening.json');

/** Books being opened now: each one's note, as it was before. */
const openNow = new Map<string, Opens>();

/** The marker was told to end, by an update for one: what it has open isn't why. */
export function uncountOpens() {
  for (const [file, before] of openNow) writeJson(file, before);
}

/**
 * Opens a book with a note on disk that it's being opened. The note stays when it fails or the
 * marker ends with it open, and past MOST_OPENS the book is set aside: a file that ends the marker
 * would otherwise be the first it opens each time it starts, and no other book would get its turn.
 */
export async function opening<T>(b: QueueBook, open: () => Promise<T>): Promise<T> {
  const file = opensFile(b.key);
  const before: Opens = existsSync(file) ? readJson<Opens>(file) : { times: 0 };
  if (before.times >= MOST_OPENS) throw new Error(`It can’t be opened, so it’s set aside. ${before.why ?? 'The marker ended each time it was open.'}`);
  const times = before.times + 1;
  writeJson(file, { times });
  openNow.set(file, before);
  try {
    const opened = await open();
    rmSync(file);
    return opened;
  } catch (e) {
    if (current()?.controller.signal.aborted) writeJson(file, before);
    else writeJson(file, { times, why: e instanceof Error ? e.message : String(e) });
    throw e;
  } finally {
    openNow.delete(file);
  }
}

/** Lets a book set aside be opened again. */
export function openAgain(key: string) {
  rmSync(opensFile(key), { force: true });
}

/** Downloads a book from R2 and starts its folder (startBook). */
export async function fetchBook(b: QueueBook): Promise<{ book: Book; seeded: string }> {
  return startBook(b, await download(b));
}

/** A book ready to work on: fetched when it isn't here yet, with every file its work starts from. */
export async function openBook(b: QueueBook): Promise<Book> {
  if (!isFetched(b.key)) return (await fetchBook(b)).book;
  return opening(b, async () => {
    const book = loadBook(b.key);
    startFiles(b, book);
    return book;
  });
}
