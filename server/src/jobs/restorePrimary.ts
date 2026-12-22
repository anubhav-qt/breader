import type { Readable } from 'node:stream';
import pg from 'pg';
import { PRIMARY_TABLES } from '../db/kept.ts';
import { finished, type PgTools } from './pgTools.ts';

/** A table's rows, and a hash of all they hold. */
export type Prints = Record<string, { rows: number; hash: string }>;
type Query = (sql: string) => Promise<pg.QueryResult>;

/** What PRIMARY_TABLES hold, to tell whether every row came back. Two databases compared must both show times in UTC. */
export async function printsOf(q: Query): Promise<Prints> {
  const out: Prints = {};
  for (const t of PRIMARY_TABLES) {
    const { rows } = await q(`SELECT count(*)::int AS rows, md5(coalesce(string_agg(t::text, ',' ORDER BY t::text COLLATE "C"), '')) AS hash FROM "${t}" t`);
    out[t] = rows[0];
  }
  return out;
}

/** A foreign key of one of PRIMARY_TABLES. */
interface Link {
  name: string;
  tbl: string;
  col: string;
  parent: string;
  parentCol: string;
  /** What the row does when its parent goes: loses the link, or goes too. */
  setsNull: boolean;
  definition: string;
}

async function linksOf(client: pg.Client): Promise<Link[]> {
  const { rows } = await client.query<Link>(
    `SELECT quote_ident(c.conname) AS name, c.conrelid::regclass::text AS tbl, quote_ident(a.attname) AS col,
       c.confrelid::regclass::text AS parent, quote_ident(p.attname) AS "parentCol",
       c.confdeltype = 'n' AS "setsNull", pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c
     JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     JOIN pg_attribute p ON p.attrelid = c.confrelid AND p.attnum = c.confkey[1]
     WHERE c.contype = 'f' AND c.conrelid = ANY($1::regclass[])`,
    [PRIMARY_TABLES],
  );
  return rows;
}

/** Puts a foreign key back, first doing to rows whose parent is gone what its going would have done. Gives how many went. */
async function linkAgain(client: pg.Client, link: Link): Promise<number> {
  const orphan = `${link.col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${link.parent} p WHERE p.${link.parentCol} = ${link.tbl}.${link.col})`;
  let gone = 0;
  if (link.setsNull) {
    await client.query(`UPDATE ${link.tbl} SET ${link.col} = NULL WHERE ${orphan}`);
  } else {
    gone = (await client.query(`DELETE FROM ${link.tbl} WHERE ${orphan}`)).rowCount ?? 0;
  }
  await client.query(`ALTER TABLE ${link.tbl} ADD CONSTRAINT ${link.name} ${link.definition}`);
  return gone;
}

/**
 * Loads the nightly dump of the tables only Supabase has (db/kept.ts) into a database the copy's dump
 * was restored into. The two dumps aren't of one moment, so a row can name a library the other no
 * longer has. One such row would fail its whole table, so the foreign keys come off while it loads.
 * All of it loads or none does, and the foreign keys go back on either way.
 */
export async function restorePrimary(client: pg.Client, url: string, dump: Readable, tools: PgTools) {
  await client.query(`SET timezone TO 'UTC'`);
  const links = await linksOf(client);
  let loaded: Prints;
  let gone = 0;
  await client.query(links.map((l) => `ALTER TABLE ${l.tbl} DROP CONSTRAINT ${l.name}`).join(';'));
  try {
    const restore = tools.spawn('pg_restore', ['--data-only', '--no-owner', '--single-transaction', '--dbname', tools.url(url)]);
    // If pg_restore stops early, its error says why; the broken pipe on the way in doesn't.
    restore.stdin!.on('error', () => {});
    dump.pipe(restore.stdin!);
    await finished(restore, 'pg_restore');
    loaded = await printsOf((sql) => client.query(sql));
  } finally {
    for (const link of links) gone += await linkAgain(client, link);
  }
  return { loaded, gone };
}
