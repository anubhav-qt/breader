import type pg from 'pg';
import type { Tidier } from '../lib/tidier.ts';
import { log } from '../log.ts';
import { Unreadable, type Sampler, type Storage } from './langs.ts';

/*
 * Whether each book is 18+, for the app's 18+ switch (Personal, Shared, Public). Asked of the model
 * (Codex's Terra at medium, lib/tidier.ts) as soon as a book's file is in a library, and of every
 * book from before too, a run at a time. The model is sent the book's title and author and a few
 * passages from it (the same sampler as languages, jobs/langs.ts), never the book. Each file is
 * asked about once, by its SHA-256, whichever libraries hold it, and the answer kept (book_adult).
 * Then it's copied into each library's books as `adult`, in a new revision of that library, so
 * every browser of theirs has it on its next pull. A reader's own mark (`edit_adult`) goes over it.
 * Books only: manga are marked by their site (jobs/adult.ts).
 */

/** Books asked about in one run at most: the rest wait for the next. */
const PER_RUN = 50;
const CALL_TIMEOUT = 120_000;
/** A book the model couldn't answer about waits this long before it's asked again. */
const RETRY_AFTER = 30 * 60_000;

/** When each book the model couldn't answer about was last tried, by its SHA-256, on this server. */
const failedAt = new Map<string, number>();

function waitingKeys(now: number): string[] {
  const keys: string[] = [];
  for (const [key, at] of failedAt) {
    if (now - at < RETRY_AFTER) keys.push(key);
    else failedAt.delete(key);
  }
  return keys;
}

export interface AdultWanted {
  key: string;
  r2Key: string;
  format: string;
  title: string;
  author: string;
}

const SYSTEM = `You tell whether a book is for adults only (18+). You're given its title, its author and a few passages from it: one from near its start and some from further in.
It's 18+ when it has explicit sex scenes, or it's erotica. Sex kept off the page, violence, swearing or dark themes alone don't make it 18+.
You may know the book by its title and author: go by the whole book as you know it, not only these passages.
Answer JSON only: {"adult": true} or {"adult": false}`;

/** The model's answer, or null when it gave none. */
export function toldAdult(answer: unknown): boolean | null {
  const adult = (answer as { adult?: unknown })?.adult;
  if (typeof adult !== 'boolean') return null;
  return adult;
}

/** Book files the model hasn't answered about yet, one per file, newest first, so a new upload comes first. */
async function wanted(pool: pg.Pool, limit: number, skip: string[]): Promise<AdultWanted[]> {
  const { rows } = await pool.query<AdultWanted & { at: Date }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (b.sha256) b.sha256 AS key, b.r2_key AS "r2Key", li.format, li.title, li.author, li.added_at AS at
         FROM library_items li
         JOIN libraries l ON l.id = li.library_id AND l.retired_at IS NULL
         JOIN blobs b ON b.id = li.file_id AND b.status = 'ready'
        WHERE li.removed_at IS NULL AND li.source = 'file' AND li.format <> 'CBZ'
          AND NOT EXISTS (SELECT 1 FROM book_adult ba WHERE ba.key = b.sha256)
          AND NOT (b.sha256 = ANY($2::text[]))
        ORDER BY b.sha256, li.added_at DESC
     ) x
     ORDER BY at DESC
     LIMIT $1`,
    [limit, skip],
  );
  return rows.map(({ key, r2Key, format, title, author }) => ({ key, r2Key, format, title, author }));
}

/** The books whose file's answer is kept but whose library doesn't have it yet. */
const UNMARKED = `li.removed_at IS NULL AND li.file_id IS NOT NULL AND li.format <> 'CBZ'
  AND EXISTS (SELECT 1 FROM blobs b JOIN book_adult ba ON ba.key = b.sha256 WHERE b.id = li.file_id AND ba.adult IS DISTINCT FROM li.adult)`;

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
            SET adult = (SELECT ba.adult FROM blobs b JOIN book_adult ba ON ba.key = b.sha256 WHERE b.id = li.file_id), rev = $2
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
      log.warn({ err, libraryId: id }, 'which books are 18+ wasn’t marked in a library');
    } finally {
      client.release();
    }
  }
  return books;
}

/** What the model is told a book by, beside its passages. */
export type AskedAbout = Pick<AdultWanted, 'title' | 'author'>;

/** The prompt: the book's title and author, then its passages. */
function promptFor(w: AskedAbout, passages: string[]): string {
  const lines = [`Title: ${w.title}`];
  if (w.author) lines.push(`Author: ${w.author}`);
  for (const [i, p] of passages.entries()) lines.push('', `Passage ${i + 1}:`, p);
  return lines.join('\n');
}

/** What the model says of a book, and which model: null when it gave no answer. The golden set asks through here too (evals/adult). */
export async function askAdult(tidier: Tidier, w: AskedAbout, passages: string[]): Promise<{ adult: boolean | null; by: string }> {
  const told = await tidier.json<unknown>(SYSTEM, promptFor(w, passages), { timeout: CALL_TIMEOUT, thinking: 'medium', later: true });
  return { adult: toldAdult(told.value), by: told.model };
}

/** A book's passages. None for one with no words (a scanned PDF) or one that can't be read: its title and author are still asked about. */
async function passagesOf(sample: Sampler, bytes: Buffer, w: AdultWanted, signal?: AbortSignal): Promise<string[]> {
  try {
    return await sample(bytes, w.format, signal);
  } catch (err) {
    if (err instanceof Unreadable) return [];
    throw err;
  }
}

/** Whether one book is 18+ and who said it, or null when it can't be had now: it's asked about again later. */
async function ask(tidier: Tidier, storage: Storage, sample: Sampler, w: AdultWanted, signal?: AbortSignal): Promise<{ adult: boolean; by: string } | null> {
  try {
    const bytes = await storage.read(w.r2Key, signal);
    if (!bytes) return null;
    const passages = await passagesOf(sample, bytes, w, signal);
    const { adult, by } = await askAdult(tidier, w, passages);
    if (adult === null) return null;
    return { adult, by };
  } catch (err) {
    log.warn({ err, key: w.key }, 'No model could tell whether a book is 18+');
    return null;
  }
}

export interface AdultBooksRun {
  asked: number;
  told: number;
  books: number;
  /** A full run the model answered in: more books may be waiting, so the next run comes soon. */
  more: boolean;
}

/** Asks the model about books not asked about yet, keeps its answers, and marks the books they're for. */
export async function checkAdultBooks(pool: pg.Pool, tidier: Tidier, storage: Storage, sample: Sampler, signal?: AbortSignal): Promise<AdultBooksRun> {
  const all = await wanted(pool, PER_RUN, waitingKeys(Date.now()));
  let told = 0;
  for (const w of all) {
    if (signal?.aborted) break;
    const answer = await ask(tidier, storage, sample, w, signal);
    if (!answer) {
      failedAt.set(w.key, Date.now());
      continue;
    }
    await pool.query(`INSERT INTO book_adult (key, adult, by) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING`, [w.key, answer.adult, answer.by]);
    told += 1;
  }
  const books = await spread(pool);
  const more = all.length === PER_RUN && told > 0;
  return { asked: all.length, told, books, more };
}
