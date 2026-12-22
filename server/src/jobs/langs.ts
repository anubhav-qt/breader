import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import type { Tidier } from '../lib/tidier.ts';
import { log } from '../log.ts';

/*
 * The language each book is in (ADR 0006), so it reads aloud in its own language's voices. Asked
 * of the model as soon as a book's file is in a library, whether or not its AI switch is on, and of
 * every book from before too, a run at a time. The model is sent a few passages from the book
 * (ai/tools/sample.ts: past its first pages, then a few places further in), never the book. Each
 * file is asked about once, by its SHA-256, whichever libraries hold it, and the answer kept
 * (book_langs). Then it's copied into each library's books as `lang`, in a new revision of that
 * library, so every browser of theirs has it on its next pull. Books only, never manga.
 *
 * A book that can't be told now is kept as undetermined all the same, so the app asks its reader
 * (frontend voice/lang.ts) and none waits for good: no model answered, or its file couldn't be
 * read. It's asked about again later, and the model's answer then takes the place of that.
 */

/** Books asked about in one run at most: the rest wait for the next. */
const PER_RUN = 50;
const CALL_TIMEOUT = 60_000;
/** How long the sampler may take over one book before it's left for the next run. */
const SAMPLE_TIMEOUT = 60_000;
/** The memory it may take: a novel of 2 million words takes about 1 GB, and a file made to fill the memory gets no more. */
const SAMPLER_HEAP_MB = 3072;
/** How long a book's file may take to come: a connection that hangs mustn't hold up every other book. */
const FILE_TIMEOUT = 5 * 60_000;
/**
 * Kept for a book with no words to tell it by (a scanned PDF), or one that can't be told now:
 * undetermined, in ISO 639. The app asks the reader.
 */
export const UNDETERMINED = 'und';
/** Who said a book is undetermined because no model answered, and because its file couldn't be read. */
const OFFLINE = 'offline';
const UNREAD = 'unread';
/** How long each waits before it's asked about again. A file is fetched whole each time, and one that can't be read seldom changes. */
const OFFLINE_AGAIN_S = 30 * 60;
const UNREAD_AGAIN_S = 24 * 60 * 60;

export interface LangWanted {
  key: string;
  r2Key: string;
  format: string;
}

export interface Storage {
  read(key: string, signal?: AbortSignal): Promise<Buffer | null>;
}

/** The sampler couldn't read a book: broken, or made to fill the memory. */
export class Unreadable extends Error {}

/** A book file's passages, from its bytes and format. Unreadable when the file can't be read. */
export type Sampler = (bytes: Buffer, format: string, signal?: AbortSignal) => Promise<string[]>;

const SYSTEM = `You tell which language a book is written in. You're given a few passages from it: one from near its start and some from further in.
Give the language most of the story is told in, even when a few words or names are in another.
Answer JSON only, with its ISO 639-1 code (ISO 639-3 for a language with none): {"lang": "fr"}`;

/** The model's code, in small letters (ISO 639-1, or 639-3 for a language with none), or null when it gave none. */
export function toldLang(answer: unknown): string | null {
  const lang = (answer as { lang?: unknown })?.lang;
  if (typeof lang !== 'string') return null;
  const code = lang.trim().toLowerCase();
  if (!/^[a-z]{2,3}$/.test(code)) return null;
  return code;
}

/**
 * Book files the model hasn't told yet, one per file: those never asked about, newest first, so a
 * new upload comes first, then those that couldn't be told a while ago.
 */
async function wanted(pool: pg.Pool, limit: number): Promise<LangWanted[]> {
  const { rows } = await pool.query<LangWanted & { at: Date; again: boolean }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (b.sha256) b.sha256 AS key, b.r2_key AS "r2Key", li.format, li.added_at AS at, bl.key IS NOT NULL AS again
         FROM library_items li
         JOIN libraries l ON l.id = li.library_id AND l.retired_at IS NULL
         JOIN blobs b ON b.id = li.file_id AND b.status = 'ready'
         LEFT JOIN book_langs bl ON bl.key = b.sha256
        WHERE li.removed_at IS NULL AND li.source = 'file' AND li.format <> 'CBZ'
          AND (bl.key IS NULL
            OR (bl.by = $2 AND bl.at < now() - make_interval(secs => $3))
            OR (bl.by = $4 AND bl.at < now() - make_interval(secs => $5)))
        ORDER BY b.sha256, li.added_at DESC
     ) x
     ORDER BY again, at DESC
     LIMIT $1`,
    [limit, OFFLINE, OFFLINE_AGAIN_S, UNREAD, UNREAD_AGAIN_S],
  );
  return rows.map(({ key, r2Key, format }) => ({ key, r2Key, format }));
}

/** The books whose file's language is known but whose library doesn't have it yet. */
const UNMARKED = `li.removed_at IS NULL AND li.file_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM blobs b JOIN book_langs bl ON bl.key = b.sha256 WHERE b.id = li.file_id AND bl.lang IS DISTINCT FROM li.lang)`;

/** Copies each answer into the books it's for, one library at a time, each in a new revision. */
async function spread(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(`SELECT DISTINCT li.library_id AS id FROM library_items li WHERE ${UNMARKED}`);
  let books = 0;
  for (const { id } of rows) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [lib] } = await client.query<{ rev: string }>('SELECT rev FROM libraries WHERE id = $1 FOR UPDATE', [id]);
      if (!lib) {
        await client.query('ROLLBACK');
        continue;
      }
      const rev = Number(lib.rev) + 1;
      const done = await client.query(
        `UPDATE library_items li
            SET lang = (SELECT bl.lang FROM blobs b JOIN book_langs bl ON bl.key = b.sha256 WHERE b.id = li.file_id), rev = $2
          WHERE li.library_id = $1 AND ${UNMARKED}`,
        [id, rev],
      );
      const marked = done.rowCount ?? 0;
      if (marked > 0) await client.query('UPDATE libraries SET rev = $2 WHERE id = $1', [id, rev]);
      await client.query('COMMIT');
      books += marked;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // Its next run tries that library again.
      log.warn({ err, libraryId: id }, 'books’ languages weren’t marked in a library');
    } finally {
      client.release();
    }
  }
  return books;
}

interface Told {
  lang: string;
  by: string;
}

/** A book's passages, or null when its file can't be had or read. */
async function passagesOf(storage: Storage, sample: Sampler, w: LangWanted, fileTimeout: number, signal?: AbortSignal): Promise<string[] | null> {
  const inTime = AbortSignal.timeout(fileTimeout);
  const stop = signal ? AbortSignal.any([signal, inTime]) : inTime;
  try {
    const bytes = await storage.read(w.r2Key, stop);
    if (!bytes) {
      log.warn({ key: w.key }, 'A book’s file isn’t in storage, so its language can’t be told: its readers are asked');
      return null;
    }
    return await sample(bytes, w.format, signal);
  } catch (err) {
    log.warn({ err, key: w.key }, 'A book’s file couldn’t be read to tell its language: its readers are asked');
    return null;
  }
}

/** What the model says of a book's passages, and which model: null when it named no language. The golden set asks through here too (evals/lang). */
export async function askLang(tidier: Tidier, passages: string[]): Promise<{ lang: string | null; by: string }> {
  const prompt = passages.map((p, i) => `Passage ${i + 1}:\n${p}`).join('\n\n');
  const told = await tidier.json<unknown>(SYSTEM, prompt, { timeout: CALL_TIMEOUT, thinking: 'low' });
  return { lang: toldLang(told.value), by: told.model };
}

/** The language of one book and who said it: undetermined when it can't be told now. */
async function ask(tidier: Tidier, storage: Storage, sample: Sampler, w: LangWanted, fileTimeout: number, signal?: AbortSignal): Promise<Told> {
  const passages = await passagesOf(storage, sample, w, fileTimeout, signal);
  if (!passages) return { lang: UNDETERMINED, by: UNREAD };
  if (passages.length === 0) return { lang: UNDETERMINED, by: 'none' };
  try {
    const { lang, by } = await askLang(tidier, passages);
    if (lang) return { lang, by };
    log.warn({ key: w.key, model: by }, 'The model named no language for a book: its readers are asked');
  } catch (err) {
    log.warn({ err, key: w.key }, 'No model could tell a book’s language: its readers are asked');
  }
  return { lang: UNDETERMINED, by: OFFLINE };
}

export interface LangRun {
  asked: number;
  told: number;
  /** Kept undetermined for now, to ask about again later: their readers are asked. */
  later: number;
  books: number;
  /** A full run the model answered in: more books may be waiting, so the next run comes soon. */
  more: boolean;
}

/** Asks the model about books not asked about yet, keeps its answers, and marks the books they're for. */
export async function checkLangs(pool: pg.Pool, tidier: Tidier, storage: Storage, sample: Sampler, signal?: AbortSignal, fileTimeout = FILE_TIMEOUT): Promise<LangRun> {
  const all = await wanted(pool, PER_RUN);
  let told = 0;
  let later = 0;
  for (const w of all) {
    if (signal?.aborted) break;
    const answer = await ask(tidier, storage, sample, w, fileTimeout, signal);
    // Cut off as the server stops: that says nothing about the book, and the next start asks again.
    if (signal?.aborted) break;
    const again = [OFFLINE, UNREAD];
    // Only an answer that's to be asked again gives way, to a later one.
    await pool.query(
      `INSERT INTO book_langs (key, lang, by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET lang = excluded.lang, by = excluded.by, at = now()
        WHERE book_langs.by = ANY($4)`,
      [w.key, answer.lang, answer.by, again],
    );
    if (again.includes(answer.by)) later += 1;
    else told += 1;
  }
  const books = await spread(pool);
  const more = all.length === PER_RUN && told > 0;
  return { asked: all.length, told, later, books, more };
}

/**
 * The sampler in the image (ai/dist/sample.js), a process of its own: the reader's parsers need a
 * page's DOM (jsdom), kept away from the API's. Null where the build has none, as in a stack for
 * development; tests pass their own.
 */
export function imageSampler(script = join(process.cwd(), 'ai/dist/sample.js')): Sampler | null {
  if (!existsSync(script)) return null;
  return (bytes, format, signal) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [`--max-old-space-size=${SAMPLER_HEAP_MB}`, script, format], { stdio: ['pipe', 'pipe', 'pipe'], signal, timeout: SAMPLE_TIMEOUT });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.stderr.on('data', (d: Buffer) => err.push(d));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          // Why it stopped comes last, after any warnings.
          reject(new Unreadable(`The sampler stopped (${code}): ${Buffer.concat(err).toString().trim().slice(-300)}`));
          return;
        }
        try {
          const { passages } = JSON.parse(Buffer.concat(out).toString()) as { passages: string[] };
          resolve(passages);
        } catch (e) {
          reject(e);
        }
      });
      // A book the sampler stopped reading early: its error, not this one, is the one to keep.
      child.stdin.on('error', () => {});
      child.stdin.end(bytes);
    });
}
