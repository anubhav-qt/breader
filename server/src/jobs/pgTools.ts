import { spawn, type ChildProcess } from 'node:child_process';
import { PRIMARY_TABLES } from '../db/kept.ts';
import { authorityFor, trustNow } from '../db/tls.ts';
import type { Env } from '../env.ts';

/** How pg_dump and pg_restore are started, and how they reach the databases. */
export interface PgTools {
  spawn(cmd: 'pg_dump' | 'pg_restore', args: string[]): ChildProcess;
  /** A database URL as the tools see it. */
  url(u: string): string;
}

/** The worker image has both tools, at the databases' major version. */
export const localTools: PgTools = {
  spawn: (cmd, args) => spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }),
  url: (u) => u,
};

/** Settles once a tool ends: well, or with what it said went wrong. */
export function finished(p: ChildProcess, name: string): Promise<void> {
  let stderr = '';
  p.stderr?.on('data', (d) => (stderr += d));
  return new Promise((ok, fail) => {
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok() : fail(new Error(`${name} exited ${code}: ${stderr.trim().slice(0, 500)}`))));
  });
}

/** Supabase's address for the tools: a session, as a dump needs one, and encrypted where the server's own connections are. */
export function primaryToolUrl(env: Pick<Env, 'PRIMARY_URL' | 'PRIMARY_SESSION_URL' | 'PRIMARY_SSL'>, trust = trustNow()): string {
  const url = new URL(env.PRIMARY_SESSION_URL ?? env.PRIMARY_URL);
  if (env.PRIMARY_SSL !== 'require') return url.href;
  const authority = authorityFor(url.href, trust);
  url.searchParams.set('sslmode', authority ? 'verify-full' : 'require');
  if (authority) url.searchParams.set('sslrootcert', authority);
  return url.href;
}

/** pg_dump's arguments for the whole copy. */
export const copyDump = (url: string) => ['--format=custom', '--no-owner', '--dbname', url];

/** pg_dump's arguments for the rows only Supabase has (db/kept.ts). A table that isn't there fails the dump. */
export const primaryDump = (url: string) => [
  '--format=custom',
  '--no-owner',
  '--data-only',
  '--strict-names',
  ...PRIMARY_TABLES.map((t) => `--table=public.${t}`),
  '--dbname',
  url,
];
