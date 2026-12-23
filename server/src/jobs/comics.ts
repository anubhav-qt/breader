import { open } from 'node:fs/promises';
import type pg from 'pg';
import { COMIC_HOME_DAYS } from '@breader/shared';
import { report } from '../lib/report.ts';
import type { Storage } from '../lib/storage.ts';
import { log } from '../log.ts';
import { fileIn } from '../mirror/files.ts';
import { sha256File } from './backup.ts';

/*
 * R2 is free up to 10 GB, and readers' own comics (CBZ) take the most of it. One nobody opened for
 * COMIC_HOME_DAYS is kept only on the ThinkPad, whose worker has a copy of every file
 * (mirror/files.ts), and leaves R2 (moveComicsHome). When a reader opens it (lib/away.ts), the
 * worker puts it back within seconds (makeComicsBack), and it stays for as long again.
 */

export interface ComicFiles {
  primary: pg.Pool;
  storage: Storage;
  filesDir: string;
}

interface Comic {
  id: string;
  r2_key: string;
  size: number;
  sha256: string;
}

/** Comic b is in R2, and nobody opened it or asked for it lately, in any library. $1 is COMIC_HOME_DAYS. */
const DUE = `b.kind = 'book' AND b.mime = 'application/vnd.comicbook+zip' AND b.status = 'ready' AND b.away_since IS NULL
  AND greatest(b.created_at, b.ready_at, b.wanted_at) < now() - make_interval(days => $1)
  AND NOT EXISTS (
    SELECT 1 FROM library_items i
    LEFT JOIN reading_states r ON r.library_id = i.library_id AND r.book_id = i.book_id
    WHERE i.file_id = b.id AND greatest(i.added_at, i.last_opened, r.read_at) >= now() - make_interval(days => $1)
  )
  AND NOT EXISTS (SELECT 1 FROM blobs o WHERE o.r2_key = b.r2_key AND o.id <> b.id AND o.status <> 'deleted')`;

/** Whether the ThinkPad's copy of a comic is whole: the same bytes the reader uploaded. */
async function isWhole(path: string, comic: Comic): Promise<boolean> {
  try {
    return (await sha256File(path)) === comic.sha256;
  } catch {
    return false;
  }
}

/** Takes one comic out of R2, unless someone opened it meanwhile. True when it left. */
async function moveHome({ primary, storage }: ComicFiles, comic: Comic, path: string): Promise<boolean> {
  const c = await primary.connect();
  let removed = false;
  try {
    await c.query('BEGIN');
    // Held until it's gone, so a reader who asks for it now waits, then finds it away.
    const { rows } = await c.query(`SELECT 1 FROM blobs b WHERE b.id = $2 AND ${DUE} FOR UPDATE`, [COMIC_HOME_DAYS, comic.id]);
    if (rows.length > 0) {
      await c.query('UPDATE blobs SET away_since = now() WHERE id = $1', [comic.id]);
      removed = true;
      await storage.remove(comic.r2_key);
    }
    await c.query('COMMIT');
    return removed;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    // Its row says it's in R2 still, so it is.
    if (removed) await putBack(storage, comic, path);
    throw e;
  } finally {
    c.release();
  }
}

/** R2 takes it only if every byte is as uploaded. */
async function putBack(storage: Storage, comic: Comic, path: string) {
  // Opened first: a stream on a file that isn't there fails where nothing catches it, and ends the worker.
  const file = await open(path);
  try {
    await storage.put(comic.r2_key, file.createReadStream(), Number(comic.size), undefined, comic.sha256);
  } finally {
    await file.close();
  }
}

/** Takes every comic nobody opened lately out of R2, once the ThinkPad's copy of it is found whole. */
export async function moveComicsHome(files: ComicFiles) {
  const { rows } = await files.primary.query<Comic>(`SELECT b.id, b.r2_key, b.size, b.sha256 FROM blobs b WHERE ${DUE} ORDER BY b.created_at`, [COMIC_HOME_DAYS]);
  let moved = 0;
  let bytes = 0;
  let notCopied = 0;
  for (const comic of rows) {
    const path = fileIn(files.filesDir, comic.r2_key);
    if (!(await isWhole(path, comic))) {
      log.warn({ file: comic.id }, 'a comic stays in R2: the laptop has no whole copy of it');
      notCopied++;
      continue;
    }
    if (await moveHome(files, comic, path)) {
      moved++;
      bytes += Number(comic.size);
    }
  }
  if (moved) log.info({ moved, bytes }, 'comics nobody opened lately left R2, kept on the laptop');
  return { moved, bytes, notCopied };
}

/** This many comics go back to R2 at once. */
const AT_ONCE = 3;
/** One that couldn't go back is tried again this much later. */
const AGAIN_MS = 30_000;

/**
 * Puts comics readers opened back in R2. The worker calls it every few seconds; it never waits for
 * the uploads, so a large comic doesn't hold up a small one asked for after it.
 */
export function makeComicsBack({ primary, storage, filesDir }: ComicFiles, againMs = AGAIN_MS) {
  const going = new Set<string>();

  async function bringBack(comic: Comic) {
    await putBack(storage, comic, fileIn(filesDir, comic.r2_key));
    const { rowCount } = await primary.query(`UPDATE blobs SET away_since = NULL WHERE id = $1 AND status = 'ready'`, [comic.id]);
    // Deleted while it was on its way: nothing would ever remove it.
    if (!rowCount) await storage.remove(comic.r2_key);
    log.info({ file: comic.id, size: comic.size }, 'a comic is back in R2');
  }

  async function start(comic: Comic) {
    going.add(comic.id);
    try {
      await bringBack(comic);
      going.delete(comic.id);
    } catch (err) {
      log.error({ err, file: comic.id }, 'a comic could not go back to R2');
      report(err, { job: 'comics back' });
      setTimeout(() => going.delete(comic.id), againMs).unref();
    }
  }

  return async function look(): Promise<void> {
    if (going.size >= AT_ONCE) return;
    const { rows } = await primary.query<Comic>(
      `SELECT id, r2_key, size, sha256 FROM blobs WHERE status = 'ready' AND wanted_at > away_since AND id <> ALL($1) ORDER BY wanted_at LIMIT $2`,
      [[...going], AT_ONCE - going.size],
    );
    for (const comic of rows) {
      // Started by the look before this one, which was still asking.
      if (!going.has(comic.id)) void start(comic);
    }
  };
}
