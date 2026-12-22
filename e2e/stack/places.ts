import { readFileSync } from 'node:fs';
import path from 'node:path';

/*
 * Where the browser tests' own API, app and databases are. Each can be moved by an E2E_ setting,
 * so two runs can go at once; the containers are the dev stack's (infra/compose.dev.yml).
 */
const settings = process.env;

export const ROOT = path.resolve(import.meta.dirname, '../..');
/** What a run leaves behind: the built app, the API's log and files. Never committed. */
export const OUT = path.join(ROOT, 'e2e/.out');
export const API_LOG = path.join(OUT, 'api.log');
export const BUILT_APP = path.join(OUT, 'app');

export const API_PORT = settings.E2E_API_PORT ?? '18921';
export const WEB_PORT = settings.E2E_WEB_PORT ?? '5321';
export const API = `http://localhost:${API_PORT}`;
export const WEB = `http://localhost:${WEB_PORT}`;

const POSTGRES = settings.E2E_POSTGRES ?? 'postgres://postgres:postgres@localhost:54322';
export const DATABASE = settings.E2E_DB ?? 'breader_e2e';
export const DATABASE_URL = `${POSTGRES}/${DATABASE}`;
export const ADMIN_URL = `${POSTGRES}/postgres`;
export const FILES = settings.E2E_S3 ?? 'http://localhost:9000';

/** The dev stack's throwaway keys. */
export function devSettings(): Record<string, string> {
  const lines = readFileSync(path.join(ROOT, 'infra/dev.env'), 'utf8').split(/\r?\n/);
  const found: Record<string, string> = {};
  for (const line of lines) {
    const pair = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (pair) found[pair[1]] = pair[2];
  }
  return found;
}
