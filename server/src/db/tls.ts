import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConnectionOptions } from 'node:tls';

/*
 * How a connection to a database is encrypted. Supabase signs its servers' certificates with an
 * authority of its own, which this machine doesn't know, so its certificate has to be beside the
 * server (server/certs/README.md). With it, the other end must be Supabase, under the name that
 * was asked for. Without it, or for a database elsewhere, the connection is encrypted and not checked.
 */

/** Where the authority's certificate is, from the folder a server runs in: the image's, or a checkout's. */
const PLACES = ['certs/supabase-ca.crt', 'server/certs/supabase-ca.crt', '../server/certs/supabase-ca.crt'];

const isSupabase = (host: string) => /(^|\.)supabase\.(com|co)$/i.test(host);

export interface Trust {
  /** The authority's certificate file, when it's here. */
  file: string | null;
  /** The databases it vouches for. */
  vouchesFor: (host: string) => boolean;
}

/** What this server trusts. DATABASE_CA_FILE names the certificate when it's somewhere else. */
export function trustNow(env: Record<string, string | undefined> = process.env): Trust {
  const named = env.DATABASE_CA_FILE;
  // One asked for by name must be there: never quietly left out.
  const file = named ?? PLACES.find((place) => existsSync(place)) ?? null;
  return { file: file && resolve(file), vouchesFor: isSupabase };
}

/** The file that says a database at `url` is the one it says it is; null when there's none for it. */
export function authorityFor(url: string, trust = trustNow()): string | null {
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  if (!trust.file || !trust.vouchesFor(host)) return null;
  return trust.file;
}

/** The TLS settings to connect to a database with; none for one reached in the clear (`on` false). */
export function databaseTls(url: string, on: boolean, trust = trustNow()): ConnectionOptions | undefined {
  if (!on) return undefined;
  const file = authorityFor(url, trust);
  if (!file) return { rejectUnauthorized: false };
  return { ca: readFileSync(file, 'utf8'), rejectUnauthorized: true };
}
