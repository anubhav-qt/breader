// Each service in compose.yml gets only the settings it reads. This reads the code each one runs and
// fails when it reads a setting its list in compose.yml doesn't give it.
//   node --test infra/compose.test.mjs        (needs Docker Compose, starts nothing)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const infra = import.meta.dirname;
const root = dirname(infra);

/** What each service runs, and what it reads that isn't given to it on purpose. */
const SERVICES = {
  worker: {
    runs: ['server/src/worker.ts', 'ai/tools/cli/marker.ts', 'ai/tools/cli/open.ts', 'ai/tools/cli/sample.ts'],
    // Its PRIMARY_URL is the session one already; COPY_URL and COPY_NAME are an API's own read copy;
    // the proxy is its own, and it gives the marker that one's keys; the rest have a value in the code, for a developer to change.
    without: [
      'PRIMARY_SESSION_URL', 'COPY_URL', 'COPY_NAME', 'CLIPROXY_URL', 'CLIPROXY_API_KEY', 'CLIPROXY_MANAGEMENT_KEY', 'FILES_DIR', 'BACKUP_DIR',
      'AI_ENV_FILE', 'AI_OUT', 'AI_WORK', 'FFMPEG', 'NIM_BASE', 'MIGRATIONS_DIR',
    ],
  },
  migrate: {
    runs: ['server/src/migrate.ts'],
    // Only a local stack makes its buckets (S3_CREATE_BUCKETS).
    without: [
      'MIGRATIONS_DIR', 'ALLOWED_ORIGINS', 'S3_CREATE_BUCKETS', 'S3_BACKUP_BUCKET', 'S3_BUCKET', 'S3_REGION',
      'S3_ENDPOINT', 'S3_PUBLIC_ENDPOINT', 'S3_FORCE_PATH_STYLE', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY',
    ],
  },
  engine: { runs: ['server/src/engine/main.ts'], without: ['ENGINE_PORT'] },
};

/** What the image sets itself (server/Dockerfile). */
const imageSets = [...readFileSync(join(root, 'server/Dockerfile'), 'utf8').matchAll(/^ENV ([A-Z_]+)=/gm)].map((m) => m[1]);

/** compose.yml as Docker reads it, with an .env of the settings it can't do without. */
function composed() {
  const work = mkdtempSync(join(tmpdir(), 'breader-compose-'));
  try {
    cpSync(join(infra, 'compose.yml'), join(work, 'compose.yml'));
    const needed = ['IMAGE=x', 'MIRROR_PASSWORD=x', 'PRIMARY_SESSION_URL=x', 'TUNNEL_TOKEN=x'];
    writeFileSync(join(work, '.env'), needed.join('\n'));
    const args = ['compose', '-f', join(work, 'compose.yml'), 'config', '--format', 'json'];
    return JSON.parse(execFileSync('docker', args, { encoding: 'utf8' })).services;
  } finally {
    rmSync(work, { recursive: true });
  }
}

/** Every file `entry` runs, by its imports. */
function filesFrom(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const code = readFileSync(entry, 'utf8');
  for (const [, wanted] of code.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+\.(?:ts|js|mjs))'/g)) {
    const file = resolve(dirname(entry), wanted);
    if (existsSync(file)) filesFrom(file, seen);
  }
  return seen;
}

/** The settings those files name: process.env.X, env.X, and { X } taken out of either. */
function settingsRead(...entries) {
  const read = new Set();
  for (const entry of entries) {
    for (const file of filesFrom(join(root, entry))) {
      if (file.endsWith('/env.ts') && file.includes('/server/')) continue;
      const code = readFileSync(file, 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '');
      for (const [, name] of code.matchAll(/\benv\??\.([A-Z][A-Z0-9_]+)/g)) read.add(name);
      for (const [, name] of code.matchAll(/\bsetting\('([A-Z][A-Z0-9_]+)'/g)) read.add(name);
      for (const [, names] of code.matchAll(/\{([A-Z0-9_,:\s\w]+)\}\s*=\s*(?:process\.|deps\.|this\.)?env\b/g)) {
        for (const [name] of names.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)) read.add(name);
      }
    }
  }
  return read;
}
const services = composed();

for (const [name, { runs, without }] of Object.entries(SERVICES)) {
  const given = services[name].environment;
  const read = settingsRead(...runs);

  test(`${name} is given every setting it reads`, () => {
    const missing = [...read].filter((s) => !(s in given) && !without.includes(s) && !imageSets.includes(s));
    assert.deepEqual(missing, []);
  });

  test(`${name}: what it goes without, it does read`, () => {
    assert.deepEqual(without.filter((s) => !read.has(s) || s in given), []);
  });

  test(`${name} keeps what its image sets`, () => {
    assert.deepEqual(imageSets.filter((s) => s in given && !given[s]), []);
  });
}

test('every service keeps its log small', () => {
  const kept = Object.entries(services).filter(([, s]) => s.logging?.options?.['max-size'] && s.logging.options['max-file']);
  assert.deepEqual(kept.map(([n]) => n), Object.keys(services));
});

test('nothing listens on the home network', () => {
  const open = Object.values(services).flatMap((s) => s.ports ?? []);
  assert.deepEqual(open, []);
});
