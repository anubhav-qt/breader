import pg from 'pg';
import { FED_TABLES } from '../db/schema.ts';
import type { Storage } from '../lib/storage.ts';
import type { Backup } from './backup.ts';
import { copyDump, finished, localTools, primaryDump, type PgTools } from './pgTools.ts';
import { printsOf, restorePrimary } from './restorePrimary.ts';

/*
 * The monthly restore test (backend design §12), run by the worker after a night's backup.
 *
 * The laptop can't read its own backups: they're encrypted to a key kept off it, so a stolen
 * laptop leaks nothing old. So the worker proves everything short of the key:
 *   - a dump of the copy restores into an empty database, and every table comes back with the
 *     same rows (counted, and summed by version, inside the snapshot the dump was taken from);
 *   - a dump of the tables only Supabase has (db/kept.ts) loads into it after that, by the same
 *     code a real restore runs (jobs/restorePrimary.ts), with every row as it was;
 *   - tonight's encrypted backups reached R2 whole (same size and SHA-256 as the files on disk).
 * Decrypting with the key stays a manual drill in infra/README.md, for a few times a year.
 */

type Query = (sql: string) => Promise<pg.QueryResult>;
type Counts = Record<string, { rows: number; versions: string }>;

async function count(q: Query): Promise<Counts> {
  const out: Counts = {};
  for (const t of Object.keys(FED_TABLES)) {
    const { rows } = await q(`SELECT count(*)::int AS rows, coalesce(sum(version), 0)::text AS versions FROM "${t}"`);
    out[t] = rows[0];
  }
  const { rows } = await q('SELECT count(*)::int AS rows, coalesce(max(created_at), 0)::text AS versions FROM drizzle.__drizzle_migrations');
  out.migrations = rows[0];
  return out;
}

/** Runs `fn` inside a snapshot of a database, so what's counted is what pg_dump, given its id, dumps. */
async function withSnapshot<T>(pool: pg.Pool, fn: (q: Query, id: string) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(`SET LOCAL timezone TO 'UTC'`);
    const { rows } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    return await fn((sql) => client.query(sql), rows[0].id);
  } finally {
    // Nothing was written; this only lets the snapshot go.
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

/** Fails unless every table came back as it was. */
function same(expected: Record<string, { rows: number }>, got: Record<string, { rows: number }>, what: string) {
  const wrong = Object.keys(expected).filter((t) => JSON.stringify(expected[t]) !== JSON.stringify(got[t]));
  if (wrong.length) {
    throw new Error(`${what} differs in ${wrong.map((t) => `${t} (${expected[t].rows} rows, got ${got[t]?.rows})`).join(', ')}.`);
  }
}

export async function restoreDrill(opts: {
  mirrorUrl: string;
  mirror: pg.Pool;
  /** Supabase, and its address for pg_dump (primaryToolUrl). */
  primary: pg.Pool;
  primaryUrl: string;
  storage?: Storage;
  backupBucket?: string;
  backups?: Backup[];
  tools?: PgTools;
}) {
  const tools = opts.tools ?? localTools;
  const src = new URL(opts.mirrorUrl);
  const dbName = `${src.pathname.slice(1)}_drill`;
  const dst = new URL(src);
  dst.pathname = `/${dbName}`;
  const counted: Record<string, number> = {};
  const note = (tables: Record<string, { rows: number }>) => {
    for (const [t, c] of Object.entries(tables)) counted[t] = c.rows;
  };

  await opts.mirror.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  // The usual template is refused once the image's glibc is newer than the one the data was made on; template0 never is.
  await opts.mirror.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
  const scratch = new pg.Client({ connectionString: dst.href });
  // A lost connection fails its query, never the process.
  scratch.on('error', () => {});
  try {
    await scratch.connect();
    await withSnapshot(opts.mirror, async (q, id) => {
      const expected = await count(q);
      const dump = tools.spawn('pg_dump', [...copyDump(tools.url(src.href)), `--snapshot=${id}`]);
      const restore = tools.spawn('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--dbname', tools.url(dst.href)]);
      // If pg_restore stops early, its error says why; the broken pipe on the way in doesn't.
      restore.stdin!.on('error', () => {});
      dump.stdout!.pipe(restore.stdin!);
      await Promise.all([finished(dump, 'pg_dump'), finished(restore, 'pg_restore')]);
      same(expected, await count((sql) => scratch.query(sql)), 'The restored copy');
      note(expected);
    });
    await withSnapshot(opts.primary, async (q, id) => {
      const expected = await printsOf(q);
      const dump = tools.spawn('pg_dump', [...primaryDump(tools.url(opts.primaryUrl)), `--snapshot=${id}`]);
      const [, { loaded }] = await Promise.all([finished(dump, 'pg_dump'), restorePrimary(scratch, dst.href, dump.stdout!, tools)]);
      same(expected, loaded, 'What was restored from Supabase');
      note(expected);
    });
  } finally {
    await scratch.end().catch(() => {});
    await opts.mirror.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  }

  for (const b of opts.backups ?? []) {
    if (!b.uploaded || !opts.storage || !opts.backupBucket) continue;
    const stored = await opts.storage.head(`daily/${b.name}`, opts.backupBucket);
    if (!stored) throw new Error(`Tonight’s backup ${b.name} isn’t in R2.`);
    if (stored.size !== b.size || (stored.sha256 && stored.sha256 !== b.sha256)) {
      throw new Error(`Tonight’s backup ${b.name} in R2 doesn’t match the one on the laptop.`);
    }
  }
  return { rows: counted, backups: (opts.backups ?? []).map((b) => b.name) };
}
