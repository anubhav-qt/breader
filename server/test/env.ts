import { readFileSync } from 'node:fs';

// Tests run against the local Docker stack (npm run stack), in their own databases and bucket.
const dev = Object.fromEntries(
  readFileSync(new URL('../../infra/dev.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);

/** TEST_DB: the databases' name, so several runs can go at once. */
const db = process.env.TEST_DB ?? 'breader_test';

export const testEnv: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  ROLE: 'laptop',
  // TEST_PRIMARY_URL: another Postgres, where something else has the stack's port (a local Supabase takes 54322 too).
  PRIMARY_URL: process.env.TEST_PRIMARY_URL ?? `postgres://postgres:postgres@localhost:54322/${db}`,
  MIRROR_URL: `postgres://breader:breader@localhost:54333/${db}`,
  KEY_PEPPER: dev.KEY_PEPPER,
  SESSION_SECRET: dev.SESSION_SECRET,
  COOKIE_SECURE: 'false',
  ALLOWED_ORIGINS: 'http://localhost:5173',
  // helpers.ts gives each simulated browser its own address in this header.
  CLIENT_IP_HEADER: 'x-forwarded-for',
  ADMIN_TOKEN: 'test-admin-token-0123456789abcdef0123456789',
  // Not 6379, where another project's Redis may answer.
  TEST_REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
  S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://localhost:9000',
  S3_BUCKET: 'breader-test',
  S3_BACKUP_BUCKET: 'breader-test-backups',
  S3_ACCESS_KEY_ID: dev.S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY: dev.S3_SECRET_ACCESS_KEY,
  S3_FORCE_PATH_STYLE: 'true',
};
