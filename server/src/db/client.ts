import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { authorityFor, databaseTls } from './tls.ts';

export type Db = NodePgDatabase<typeof schema>;

// Postgres bigint and numeric come back as strings by default; every bigint here fits a JS number.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export interface PoolOptions {
  ssl?: boolean;
  max?: number;
  name: string;
  /** The laptop's copy: no change-log triggers and no FK checks, as a superuser can ask. */
  replica?: boolean;
  /**
   * Any read copy: rows go in as the primary wrote them, the triggers standing aside (breader.replay,
   * 0031_copies.sql). For a copy whose user can't ask for replica, as on most hosted Postgres.
   */
  replay?: boolean;
}

export function makePool(url: string, opts: PoolOptions) {
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? 5,
    ssl: databaseTls(url, opts.ssl === true),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: `breader-${opts.name}`,
    // The copy replays rows exactly as Supabase wrote them: no change-log triggers, no FK checks.
    options: opts.replica ? '-c session_replication_role=replica' : undefined,
  });
  pool.on('error', (err) => log.warn({ err, pool: opts.name }, 'idle database connection failed'));
  // A connection lent out has no listener of its own, and a lost one (the server killed, the
  // network gone) would crash the process. Its query fails instead, and the caller handles that.
  pool.on('connect', (client) => {
    client.on('error', (err) => log.warn({ err, pool: opts.name }, 'a database connection in use was lost'));
  });
  if (opts.replay) {
    // Queued on the connection before anything asked of it.
    pool.on('connect', (client) => {
      client.query("SET breader.replay = 'on'").catch((err) => log.warn({ err, pool: opts.name }, 'couldn’t mark a copy’s connection as replaying'));
    });
  }
  return pool;
}

export function connectPrimary(env: Env, max = 5) {
  if (env.PRIMARY_SSL === 'require' && !authorityFor(env.PRIMARY_URL)) {
    log.warn('The database’s certificate isn’t checked: its authority’s isn’t here (server/certs/README.md)');
  }
  const pool = makePool(env.PRIMARY_URL, { ssl: env.PRIMARY_SSL === 'require', max, name: 'primary' });
  return { pool, db: drizzle(pool, { schema }) };
}

export function connectMirror(env: Env, max = 3) {
  if (!env.MIRROR_URL) return null;
  const pool = makePool(env.MIRROR_URL, { max, name: 'mirror', replica: true, replay: true });
  return { pool, db: drizzle(pool, { schema }) };
}
