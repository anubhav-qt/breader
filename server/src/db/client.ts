import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';
import type { Env } from '../env.ts';
import { noteLinkError } from '../lib/lostConnection.ts';
import { log } from '../log.ts';
import { authorityFor, databaseTls } from './tls.ts';

export type Db = NodePgDatabase<typeof schema>;

// Postgres bigint and numeric come back as strings by default; every bigint here fits a JS number.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

/*
 * How long a question may wait for its answer. A link can go silent with nobody told (home's internet
 * back on a new address, a pooler replaced), and without a limit the question waits for good, holding
 * one of the pool's few places.
 */
/** A reader's request: longer than the app waits for nearly anything. */
export const REQUEST_MS = 15_000;
/** A job's: the feed's batch of changes may be megabytes over a slow line. */
export const JOB_MS = 2 * 60_000;
/** One that goes through whole tables: a copy's reload, clean-up, the restore test. */
export const SLOW_MS = 10 * 60_000;

/** A quiet link is asked whether it's still there after this long, so one that's gone is let go of. */
export const LINK = { keepAlive: true, keepAliveInitialDelayMillis: 30_000 };

const QUERY_LATE = 'Query read timeout';

/** A connection that ends itself when an answer doesn't come in time, so nobody uses it again. */
class OwnClient extends pg.Client {
  constructor(config?: string | pg.ClientConfig) {
    super(config);
    this.connection.on('error', noteLinkError);
  }

  /** As pg's own. A question asked with a callback is the pool's, which ends the connection itself. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- it must take and give back what every one of pg's own shapes does
  override query(...args: any[]): any {
    const asked = (super.query as (...a: unknown[]) => unknown)(...args);
    if (asked instanceof Promise) {
      asked.catch((err: Error) => {
        if (err.message === QUERY_LATE) void this.end();
      });
    }
    return asked;
  }
}

/** Sets how long each question on this connection may wait, until it goes back to its pool. 0: for good. */
function allow(client: pg.PoolClient, ms: number) {
  // pg reads its own query_timeout from here as each question is asked.
  (client as unknown as { connectionParameters: { query_timeout: number } }).connectionParameters.query_timeout = ms;
}

/** The same pool for longer work: its questions, and its connections until they're released, may take `ms`. */
export function patient(pool: pg.Pool, ms = JOB_MS): pg.Pool {
  const view = Object.create(pool) as pg.Pool;
  const query = (asked: string | pg.QueryConfig, values?: unknown[]) => {
    const config = typeof asked === 'string' ? { text: asked } : asked;
    return pool.query({ ...config, values: values ?? (config as pg.QueryConfig).values, query_timeout: ms } as pg.QueryConfig);
  };
  const connect = async () => {
    const client = await pool.connect();
    allow(client, ms);
    return client;
  };
  return Object.assign(view, { query, connect });
}

export interface PoolOptions {
  ssl?: boolean;
  max?: number;
  name: string;
  /** How long each question may wait for its answer, in ms: REQUEST_MS unless said, 0 for good. */
  limitMs?: number;
  /** The laptop's copy: no change-log triggers and no FK checks, as a superuser can ask. */
  replica?: boolean;
  /**
   * Any read copy: rows go in as the primary wrote them, the triggers standing aside (breader.replay,
   * 0031_copies.sql). For a copy whose user can't ask for replica, as on most hosted Postgres.
   */
  replay?: boolean;
}

export function makePool(url: string, opts: PoolOptions) {
  const limitMs = opts.limitMs ?? REQUEST_MS;
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? 5,
    ssl: databaseTls(url, opts.ssl === true),
    Client: OwnClient,
    ...LINK,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: `breader-${opts.name}`,
    // The copy replays rows exactly as Supabase wrote them: no change-log triggers, no FK checks.
    options: opts.replica ? '-c session_replication_role=replica' : undefined,
  });
  pool.on('error', (err) => log.warn({ err, pool: opts.name }, 'idle database connection failed'));
  // Lent out again, a connection has the pool's own limit, whatever the last to have it was allowed.
  pool.on('acquire', (client) => allow(client, limitMs));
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

export function connectPrimary(env: Env, max = 5, limitMs = REQUEST_MS) {
  if (env.PRIMARY_SSL === 'require' && !authorityFor(env.PRIMARY_URL)) {
    log.warn('The database’s certificate isn’t checked: its authority’s isn’t here (server/certs/README.md)');
  }
  const pool = makePool(env.PRIMARY_URL, { ssl: env.PRIMARY_SSL === 'require', max, name: 'primary', limitMs });
  return { pool, db: drizzle(pool, { schema }) };
}

export function connectMirror(env: Env, max = 3, limitMs = REQUEST_MS) {
  if (!env.MIRROR_URL) return null;
  const pool = makePool(env.MIRROR_URL, { max, name: 'mirror', replica: true, replay: true, limitMs });
  return { pool, db: drizzle(pool, { schema }) };
}
