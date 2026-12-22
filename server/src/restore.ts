import { createReadStream } from 'node:fs';
import pg from 'pg';
import { databaseTls } from './db/tls.ts';
import { localTools, primaryToolUrl } from './jobs/pgTools.ts';
import { restorePrimary } from './jobs/restorePrimary.ts';
import { log } from './log.ts';

/*
 * The second half of getting Supabase back (infra/README.md, Supabase is lost), once the copy's
 * dump is restored into PRIMARY_URL: loads breader-primary-DATE.dump, the tables the copy never has.
 *   node dist/restore.js breader-primary.dump
 */
const { PRIMARY_URL, PRIMARY_SSL } = process.env;
const file = process.argv[2];
if (!PRIMARY_URL || !file) throw new Error('Usage: PRIMARY_URL=… node dist/restore.js breader-primary.dump');
const ssl = PRIMARY_SSL === 'require';

const client = new pg.Client({ connectionString: PRIMARY_URL, ssl: databaseTls(PRIMARY_URL, ssl) });
await client.connect();
try {
  const url = primaryToolUrl({ PRIMARY_URL, PRIMARY_SSL: ssl ? 'require' : 'off' });
  const { loaded, gone } = await restorePrimary(client, url, createReadStream(file), localTools);
  const rows = Object.fromEntries(Object.entries(loaded).map(([t, p]) => [t, p.rows]));
  log.info({ rows, gone }, 'the tables only Supabase has are back; gone: rows of a library or source that no longer is');
} finally {
  await client.end();
}
