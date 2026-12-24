import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { ADMIN_URL, API, API_LOG, API_PORT, DATABASE, DATABASE_URL, devSettings, FILES, OUT, ROOT, WEB } from './places.ts';

/* The real API on an empty database of its own. Manga is off: the tests pretend its answers (help/manga.ts). */

const dev = devSettings();
const data = path.join(OUT, 'data');
mkdirSync(data, { recursive: true });

const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: 'development',
  // Account emails aren't sent here: their links are in this log (account.spec.ts reads them).
  LOG_LEVEL: 'info',
  ROLE: 'laptop',
  MACHINE: 'e2e',
  PORT: API_PORT,
  PUBLIC_URL: API,
  ALLOWED_ORIGINS: WEB,
  COOKIE_SECURE: 'false',
  KEY_PEPPER: dev.KEY_PEPPER,
  SESSION_SECRET: dev.SESSION_SECRET,
  // The admin page is there too (feedback.spec.ts reads what was sent).
  ADMIN_TOKEN: dev.ADMIN_TOKEN,
  PRIMARY_URL: DATABASE_URL,
  S3_ENDPOINT: FILES,
  S3_BUCKET: 'breader-browser-tests',
  S3_ACCESS_KEY_ID: dev.S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY: dev.S3_SECRET_ACCESS_KEY,
  S3_FORCE_PATH_STYLE: 'true',
  S3_CREATE_BUCKETS: 'true',
  FILES_DIR: path.join(data, 'files'),
  SPEECH_DIR: path.join(data, 'voices'),
  MANGA_CACHE_DIR: path.join(data, 'manga'),
  MANGA_ARCHIVE_DIR: path.join(data, 'manga/archive'),
  MANGADEX: 'false',
  // What a test seeds comes from an address of its own (help/address.ts).
  CLIENT_IP_HEADER: 'cf-connecting-ip',
};

async function freshDatabase() {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DATABASE}`);
  await admin.end();
}

await freshDatabase();
const tsx = path.join(ROOT, 'node_modules/.bin/tsx');
const server = path.join(ROOT, 'server');
const migrated = spawnSync(tsx, ['src/migrate.ts'], { cwd: server, env, stdio: 'inherit' });
if (migrated.status !== 0) process.exit(1);

const log = openSync(API_LOG, 'w');
const api = spawn(tsx, ['src/api.ts'], { cwd: server, env, stdio: ['ignore', log, log] });
api.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGTERM', () => api.kill('SIGTERM'));
process.on('SIGINT', () => api.kill('SIGINT'));
