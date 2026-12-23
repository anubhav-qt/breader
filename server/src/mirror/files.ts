import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type pg from 'pg';
import { report } from '../lib/report.ts';
import type { Storage } from '../lib/storage.ts';
import { log } from '../log.ts';
import type { Row } from './feed.ts';

/** Where a stored file's copy is under `dir`. A key can't reach out of it. */
export function fileIn(dir: string, key: string): string {
  const root = resolve(dir);
  const path = resolve(join(root, key));
  if (!path.startsWith(root + sep)) throw new Error(`unsafe file key ${key}`);
  return path;
}

/**
 * Keeps a copy of every stored file on the laptop, so R2 isn't the only place a book lives.
 * Fed by the change feed: each blob row that turns ready is downloaded once. For a comic kept only
 * here (jobs/comics.ts) the copy is the file, so one is deleted only when no live row on `primary`
 * still stores its file under that key.
 */
export function makeFileMirror(storage: Storage, dir: string, primary: pg.Pool) {
  const queue = new Map<string, Row>();
  let running = false;

  async function stillUsed(key: string): Promise<boolean> {
    const { rows } = await primary.query(`SELECT 1 FROM blobs WHERE r2_key = $1 AND status <> 'deleted' LIMIT 1`, [key]);
    return rows.length > 0;
  }

  async function copy(row: Row) {
    const key = String(row.r2_key);
    const path = fileIn(dir, key);
    if (row.status === 'deleted') {
      if (!(await stillUsed(key))) await rm(path, { force: true });
      return;
    }
    // Not in R2: this copy is the only one.
    if (row.away_since) return;
    const have = await stat(path).catch(() => null);
    if (have && have.size === Number(row.size)) return;
    await mkdir(dirname(path), { recursive: true });
    const part = `${path}.part`;
    await pipeline(await storage.get(key), createWriteStream(part));
    await rename(part, path);
    log.debug({ key }, 'file copied');
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      for (const [id, row] of queue) {
        queue.delete(id);
        try {
          await copy(row);
        } catch (err) {
          log.warn({ err, key: row.r2_key }, 'file copy failed; retrying in a minute');
          report(err, { job: 'file copy' });
          setTimeout(() => enqueue(row), 60_000).unref();
        }
      }
    } finally {
      running = false;
    }
  }

  function enqueue(row: Row) {
    if (row.status !== 'ready' && row.status !== 'deleted') return;
    queue.set(String(row.id), row);
    void drain();
  }

  /** On start: queue every ready file, in case some arrived while the worker was stopped. */
  async function scan(mirror: pg.Pool) {
    const { rows } = await mirror.query<Row>("SELECT id, r2_key, size, status, away_since FROM blobs WHERE status = 'ready'");
    rows.forEach(enqueue);
  }

  return { enqueue, scan, pending: () => queue.size + (running ? 1 : 0) };
}
