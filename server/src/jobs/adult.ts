import type pg from 'pg';
import { ADULT_RATINGS, withoutGoneCopies } from '@breader/shared';
import { log } from '../log.ts';
import type { Manga } from '../manga/index.ts';
import { copyOf } from '../manga/keeper.ts';

/*
 * Whether each manga series in a library is 18+, for the app's 18+ switch (Personal, Shared,
 * Public). The app says so as it adds a series; this asks MangaDex or the source once per series
 * for the rest (added before, by an older app or by a copy), and again a month on, as a site may
 * rate a series anew. A changed answer goes into every library's books read from it, in a new
 * revision of each library, so every browser of theirs has it on its next pull.
 */

/** Series asked about in one run at most: the rest wait for the next. */
const PER_RUN = 50;
/** A series that couldn't be asked about (gone, or its site down) waits this long before it's asked again. */
const RETRY_AFTER = 6 * 3_600_000;
/** A series asked about is asked again this long after. */
const RECHECK_DAYS = 30;

/** When each series that couldn't be asked about was last tried, by the url it's read from, on this server. */
const failedAt = new Map<string, number>();

/** Series tried lately without an answer: left out until RETRY_AFTER has gone by. */
function waitingUrls(now: number): string[] {
  const urls: string[] = [];
  for (const [url, at] of failedAt) {
    if (now - at < RETRY_AFTER) urls.push(url);
    else failedAt.delete(url);
  }
  return urls;
}

/** The urls of library manga this job hasn't asked about yet, or not for RECHECK_DAYS. */
async function due(pool: pg.Pool, limit: number, skip: string[]): Promise<string[]> {
  const { rows } = await pool.query<{ url: string }>(
    `SELECT DISTINCT url FROM library_items
      WHERE removed_at IS NULL AND source = 'remote' AND format = 'CBZ' AND url IS NOT NULL
        AND (adult_at IS NULL OR adult_at < now() - make_interval(days => $3))
        AND NOT (url = ANY($2::text[]))
      ORDER BY url
      LIMIT $1`,
    [limit, skip, RECHECK_DAYS],
  );
  return rows.map((r) => r.url);
}

/** Whether the series a url reads from is 18+, as MangaDex or its source says; null when the url isn't a series. */
export async function adultOf(manga: Pick<Manga, 'series' | 'sourceSeries'>, url: string): Promise<boolean | null> {
  // The first copy is the series; the ones after only fill in its chapters.
  const copy = copyOf(withoutGoneCopies(url).split('|')[0]);
  if (!copy) return null;
  if (copy.kind === 'mangadex') {
    const series = await manga.series(copy.series, true);
    return ADULT_RATINGS.includes(series.rating);
  }
  const series = await manga.sourceSeries(copy.id, true);
  return series.adult;
}

/**
 * Marks each library's books read from these urls where the answer is new, one library at a time,
 * each in a new revision; then notes them as asked about now, but in a library that couldn't be marked.
 */
async function mark(pool: pg.Pool, known: Map<string, boolean>): Promise<number> {
  if (known.size === 0) return 0;
  const urls = [...known.keys()];
  const adult = urls.map((url) => known.get(url)!);
  const { rows } = await pool.query<{ id: string }>(
    `SELECT DISTINCT li.library_id AS id
       FROM library_items li JOIN unnest($1::text[], $2::boolean[]) AS v(url, adult) ON li.url = v.url
      WHERE li.adult IS DISTINCT FROM v.adult`,
    [urls, adult],
  );
  let books = 0;
  const failed: string[] = [];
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
        `UPDATE library_items li SET adult = v.adult, rev = $2
           FROM unnest($3::text[], $4::boolean[]) AS v(url, adult)
          WHERE li.library_id = $1 AND li.url = v.url AND li.adult IS DISTINCT FROM v.adult`,
        [id, rev, urls, adult],
      );
      if (done.rowCount) await client.query('UPDATE libraries SET rev = $2 WHERE id = $1', [id, rev]);
      await client.query('COMMIT');
      books += done.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // The next run asks about its series again.
      failed.push(id);
      log.warn({ err, libraryId: id }, 'which manga are 18+ wasn’t marked in a library');
    } finally {
      client.release();
    }
  }
  // Asked about now, changed or not: not on the wire, so no new revision.
  await pool.query(`UPDATE library_items SET adult_at = now() WHERE url = ANY($1::text[]) AND NOT (library_id = ANY($2::text[]))`, [urls, failed]);
  return books;
}

export interface AdultRun {
  asked: number;
  known: number;
  books: number;
  /** More series wait to be asked about. */
  more: boolean;
}

/** Asks about the library manga due to be asked about, and marks them in every library. */
export async function markAdult(pool: pg.Pool, manga: Pick<Manga, 'series' | 'sourceSeries'>, signal?: AbortSignal): Promise<AdultRun> {
  const urls = await due(pool, PER_RUN + 1, waitingUrls(Date.now()));
  const asking = urls.slice(0, PER_RUN);
  const known = new Map<string, boolean>();
  for (const url of asking) {
    if (signal?.aborted) break;
    try {
      const adult = await adultOf(manga, url);
      if (adult === null) failedAt.set(url, Date.now());
      else known.set(url, adult);
    } catch (err) {
      failedAt.set(url, Date.now());
      log.warn({ err, url }, 'couldn’t tell whether a library manga is 18+');
    }
  }
  const books = await mark(pool, known);
  return { asked: asking.length, known: known.size, books, more: urls.length > PER_RUN };
}
