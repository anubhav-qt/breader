import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openKeys, SEALED_FILE, sealKeys, type TrackerKeys } from './src/trackers/sealedKeys.ts';

/*
 * npm run seal-trackers -w server   Seals Breader's MyAnimeList, AniList and MangaBaka app keys from
 *                                   infra/.env.mal into server/trackers-keys.enc with the
 *                                   ADMIN_TOKEN in infra/.env, for the server's image. Run it
 *                                   again after either one changes, then commit the file and
 *                                   ship. No value is printed.
 */

const INFRA = join(import.meta.dirname, '..', 'infra');

/** The settings in an env file: NAME=value lines, blank ones left out. */
function settingsIn(file: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] !== '') out.set(m[1], m[2]);
  }
  return out;
}

const keysFile = settingsIn(join(INFRA, '.env.mal'));
const token = settingsIn(join(INFRA, '.env')).get('ADMIN_TOKEN');
if (!token) throw new Error('No ADMIN_TOKEN in infra/.env.');

// AniList's app for breader.site (its redirect is the site's), else the one for this machine.
const keys: TrackerKeys = {
  MAL_CLIENT_ID: keysFile.get('MAL_CLIENT_ID'),
  MAL_CLIENT_SECRET: keysFile.get('MAL_CLIENT_SECRET'),
  ANILIST_CLIENT_ID: keysFile.get('ANILIST_PROD_CLIENT_ID') ?? keysFile.get('ANILIST_CLIENT_ID'),
  ANILIST_CLIENT_SECRET: keysFile.get('ANILIST_PROD_CLIENT_SECRET') ?? keysFile.get('ANILIST_CLIENT_SECRET'),
};
const missing = Object.entries(keys).filter(([, value]) => !value).map(([name]) => name);
if (missing.length > 0) throw new Error(`Missing in infra/.env.mal: ${missing.join(', ')}`);

// MangaBaka's app may come later: without its pair, MangaBaka stays off.
const bakaId = keysFile.get('MANGABAKA_CLIENT_ID');
const bakaSecret = keysFile.get('MANGABAKA_CLIENT_SECRET');
if (bakaId && bakaSecret) {
  keys.MANGABAKA_CLIENT_ID = bakaId;
  keys.MANGABAKA_CLIENT_SECRET = bakaSecret;
} else {
  console.log('No MANGABAKA_CLIENT_ID and MANGABAKA_CLIENT_SECRET in infra/.env.mal: MangaBaka stays off.');
}

const sealed = sealKeys(keys, token);
if (JSON.stringify(openKeys(sealed, token)) !== JSON.stringify(keys)) throw new Error('The sealed keys didn’t open again. Nothing was written.');
writeFileSync(SEALED_FILE, `${sealed}\n`);
console.log('Sealed the tracker keys into server/trackers-keys.enc. Commit it, and the server picks them up with its next image.');
