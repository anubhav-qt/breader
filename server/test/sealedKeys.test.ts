import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnv, type Env } from '../src/env.ts';
import { openKeys, sealKeys, withSealedKeys, type TrackerKeys } from '../src/trackers/sealedKeys.ts';
import { seal } from '../src/lib/seal.ts';

const TOKEN = 'a-test-admin-token-that-is-long-enough-1234';
const KEYS: TrackerKeys = {
  MAL_CLIENT_ID: 'mal-id',
  MAL_CLIENT_SECRET: 'mal-secret',
  ANILIST_CLIENT_ID: '12345',
  ANILIST_CLIENT_SECRET: 'anilist-secret',
};

/** A server's settings as production has them, with nothing for the trackers. */
function prodEnv(over: Partial<Env> = {}): Env {
  const base = loadEnv();
  return { ...base, NODE_ENV: 'production', ADMIN_TOKEN: TOKEN, MAL_CLIENT_ID: undefined, MAL_CLIENT_SECRET: undefined, ANILIST_CLIENT_ID: undefined, ANILIST_CLIENT_SECRET: undefined, ...over };
}

function sealedFile(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'keys-')), 'trackers-keys.enc');
  writeFileSync(file, `${text}\n`);
  return file;
}

describe('the tracker keys sealed in the image', () => {
  it('open again with the token that sealed them', () => {
    expect(openKeys(sealKeys(KEYS, TOKEN), TOKEN)).toEqual(KEYS);
  });

  it('stay shut with another token, or as a library key sealed with the same one', () => {
    const sealed = sealKeys(KEYS, TOKEN);
    expect(openKeys(sealed, `${TOKEN}x`)).toBeNull();
    expect(openKeys(seal(JSON.stringify(KEYS), TOKEN), TOKEN)).toBeNull();
  });

  it('are never sealed with a short token', () => {
    expect(() => sealKeys(KEYS, 'short')).toThrow(/too short/);
  });

  it('fill in the keys production’s settings leave out', () => {
    const { env, from } = withSealedKeys(prodEnv(), sealedFile(sealKeys(KEYS, TOKEN)));
    expect(from).toBe('sealed');
    expect(env.MAL_CLIENT_ID).toBe('mal-id');
    expect(env.ANILIST_CLIENT_SECRET).toBe('anilist-secret');
  });

  it('never replace one the settings have', () => {
    const { env } = withSealedKeys(prodEnv({ MAL_CLIENT_ID: 'own-id' }), sealedFile(sealKeys(KEYS, TOKEN)));
    expect(env.MAL_CLIENT_ID).toBe('own-id');
    expect(env.MAL_CLIENT_SECRET).toBe('mal-secret');
  });

  it('leave the settings as they are with the wrong token, no token, or no file', () => {
    const file = sealedFile(sealKeys(KEYS, TOKEN));
    const wrong = withSealedKeys(prodEnv({ ADMIN_TOKEN: `${TOKEN}x` }), file);
    expect(wrong.from).toBe('wrong token');
    expect(wrong.env.MAL_CLIENT_ID).toBeUndefined();
    expect(withSealedKeys({ ...prodEnv(), ADMIN_TOKEN: undefined }, file).from).toBe('no token');
    expect(withSealedKeys(prodEnv(), join(tmpdir(), 'no-such-keys.enc')).from).toBe('no file');
  });

  it('are left alone outside production, so development keeps its own apps', () => {
    const { env, from } = withSealedKeys(prodEnv({ NODE_ENV: 'development' }), sealedFile(sealKeys(KEYS, TOKEN)));
    expect(from).toBe('settings');
    expect(env.MAL_CLIENT_ID).toBeUndefined();
  });
});
