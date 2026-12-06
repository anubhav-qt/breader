import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Env } from '../env.ts';
import { seal, unseal } from '../lib/seal.ts';

/*
 * Breader's AniList, MyAnimeList and MangaBaka app keys, sealed so they can sit in the public repository and
 * reach the server inside its image (server/trackers-keys.enc), as the marker's NVIDIA key does:
 * AES-256-GCM, with a key drawn from the server's ADMIN_TOKEN, which only infra/.env holds. A key
 * set in the server's own settings always wins. `npm run seal-trackers -w server` makes the file.
 */

export const KEY_NAMES = ['MAL_CLIENT_ID', 'MAL_CLIENT_SECRET', 'ANILIST_CLIENT_ID', 'ANILIST_CLIENT_SECRET', 'MANGABAKA_CLIENT_ID', 'MANGABAKA_CLIENT_SECRET'] as const;
export type KeyName = (typeof KEY_NAMES)[number];
export type TrackerKeys = Partial<Record<KeyName, string>>;

const PURPOSE = 'tracker keys';
/** The sealed file is public, so the token is all that keeps the keys: it has to be a long one. */
export const MIN_TOKEN = 32;

/** Beside the bundle's folder in the image (/app), or the server's folder when run from its source. */
function sealedFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  if (here.endsWith(join('src', 'trackers'))) return join(here, '..', '..', 'trackers-keys.enc');
  return join(here, '..', 'trackers-keys.enc');
}

export const SEALED_FILE = sealedFile();

export function sealKeys(keys: TrackerKeys, token: string): string {
  if (token.length < MIN_TOKEN) throw new Error(`ADMIN_TOKEN is too short to seal with (fewer than ${MIN_TOKEN} characters).`);
  return seal(JSON.stringify(keys), token, PURPOSE);
}

/** The keys in the sealed text, or null when this token didn't seal it. */
export function openKeys(sealed: string, token: string): TrackerKeys | null {
  const text = unseal(sealed.trim(), token, PURPOSE);
  if (text === null) return null;
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) return null;
  const keys: TrackerKeys = {};
  for (const name of KEY_NAMES) {
    const value = (parsed as Record<string, unknown>)[name];
    if (typeof value === 'string' && value !== '') keys[name] = value;
  }
  return keys;
}

/** Where the settings leave a tracker key out, the sealed one; what the settings have stays. */
export function withKeys(env: Env, keys: TrackerKeys): Env {
  const out = { ...env };
  for (const name of KEY_NAMES) {
    if (out[name]) continue;
    const value = keys[name];
    if (value) out[name] = value;
  }
  return out;
}

/** What happened to the sealed keys as the server started, for its log. */
export type KeysFrom = 'settings' | 'sealed' | 'no file' | 'no token' | 'wrong token';

/** The server's settings with the sealed tracker keys filled in, in production only. */
export function withSealedKeys(env: Env, file = SEALED_FILE): { env: Env; from: KeysFrom } {
  const missing = KEY_NAMES.some((name) => !env[name]);
  if (!missing || env.NODE_ENV !== 'production') return { env, from: 'settings' };
  if (!existsSync(file)) return { env, from: 'no file' };
  if (!env.ADMIN_TOKEN) return { env, from: 'no token' };
  const keys = openKeys(readFileSync(file, 'utf8'), env.ADMIN_TOKEN);
  if (keys === null) return { env, from: 'wrong token' };
  return { env: withKeys(env, keys), from: 'sealed' };
}
