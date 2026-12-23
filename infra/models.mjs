#!/usr/bin/env node
/*
 * Brings every voice model and voice (shared/src/voice-files.json) into Breader's R2 bucket
 * `breader-models`, served at models.breader.site. Everything else fetches them from there: the
 * app's build (frontend/scripts/voices.mjs) and the servers (server/src/speech/files.ts). Each file
 * comes from its `source`, the pinned commit on Hugging Face, is checked against its SHA-256 and
 * put at its `path`. Files already there at the right size are skipped. Run it on the Mac after
 * adding a file to the manifest:
 *
 *   node infra/models.mjs
 *
 * Every language's model but English is gated (its terms are accepted on Hugging Face): it sends the token saved by
 * `hf auth login` (~/.cache/huggingface/token, or HF_TOKEN), and only to huggingface.co.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ACCOUNT = '84647e95d51947e4149cbfc398afc4e1';
const BUCKET = 'breader-models';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'shared/src/voice-files.json'), 'utf8'));

function hfToken() {
  if (process.env.HF_TOKEN) return process.env.HF_TOKEN;
  const saved = join(homedir(), '.cache/huggingface/token');
  if (existsSync(saved)) return readFileSync(saved, 'utf8').trim();
  return null;
}

/** The headers for a source: the token only for Hugging Face. */
function headersFor(url) {
  const token = hfToken();
  if (token && new URL(url).hostname === 'huggingface.co') return { Authorization: `Bearer ${token}` };
  return {};
}

/** True when R2 already serves the file at its full size. Not reachable counts as not there: putting it again does no harm. */
async function inR2(f) {
  let res;
  try {
    res = await fetch(f.from, { method: 'HEAD' });
  } catch {
    return false;
  }
  if (!res.ok) return false;
  return Number(res.headers.get('content-length')) === f.size;
}

const TYPES = { json: 'application/json', gguf: 'application/octet-stream', safetensors: 'application/octet-stream' };

async function copy(name, f, dir) {
  const res = await fetch(f.source, { headers: headersFor(f.source), redirect: 'follow' });
  if (!res.ok) throw new Error(`models: ${name}: ${f.source} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sum = createHash('sha256').update(bytes).digest('hex');
  if (sum !== f.sha256) throw new Error(`models: ${name}: checksum ${sum} is not ${f.sha256}`);
  const file = join(dir, 'file');
  await writeFile(file, bytes);
  const type = TYPES[f.path.split('.').pop()] ?? 'application/octet-stream';
  execFileSync('npx', ['--yes', 'wrangler@4', 'r2', 'object', 'put', `${BUCKET}/${f.path}`, '--file', file, '--remote', '--content-type', type, '--cache-control', 'public, max-age=31536000, immutable'], {
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

const dir = await mkdtemp(join(tmpdir(), 'breader-models-'));
let copied = 0;
try {
  for (const [name, f] of Object.entries(manifest.files)) {
    if (!f.source) continue;
    if (await inR2(f)) continue;
    await copy(name, f, dir);
    copied++;
    console.log(`models: ${name} ${(f.size / 1e6).toFixed(1)} MB`);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(copied ? `models: put ${copied} files in R2` : 'models: all in R2');
