import { describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { ASKED, BACK } from './loginKeys';
import { backSite, backTo, challengeOf, finishLogin, loginUrl, MANGABAKA_SCOPES, startLogin, takeBack } from './trackers';

vi.hoisted(() => {
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'breader.site', origin: 'https://breader.site', assign: () => {} });
  // A tab's own store, as the browser keeps it.
  const kept = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { kept.set(k, v); },
    removeItem: (k: string) => { kept.delete(k); },
  });
});
// What finishing a login sends the server, caught here.
vi.mock('../../lib/api', async (original) => {
  const real = await original<typeof import('../../lib/api')>();
  return { ...real, api: { ...real.api, post: vi.fn(async () => ({})) } };
});

/* Each site's login page, as Connect Trackers sends the reader to it. */

const asked = (tracker: 'anilist' | 'mal' | 'mangabaka') => ({ tracker, state: 's'.repeat(64), verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' });

describe('a site’s login page', () => {
  it('makes the S256 challenge RFC 7636 gives for its example verifier', async () => {
    expect(await challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('asks MangaBaka with the S256 challenge, its scopes, and the app’s own page to come back to', async () => {
    const url = new URL(await loginUrl('mangabaka', 'b-client', asked('mangabaka')));
    expect(`${url.origin}${url.pathname}`).toBe('https://mangabaka.org/auth/oauth2/authorize');
    const q = url.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe('b-client');
    expect(q.get('redirect_uri')).toBe('https://breader.site/mangabaka');
    expect(q.get('scope')).toBe(MANGABAKA_SCOPES);
    expect(q.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['openid', 'library.write', 'offline_access']));
    expect(q.get('state')).toBe('s'.repeat(64));
    expect(q.get('code_challenge')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(q.get('code_challenge_method')).toBe('S256');
  });

  it('keeps AniList with no challenge and MyAnimeList with its plain one', async () => {
    const anilist = new URL(await loginUrl('anilist', 'a-client', asked('anilist')));
    expect(anilist.searchParams.get('code_challenge')).toBeNull();
    const mal = new URL(await loginUrl('mal', 'm-client', asked('mal')));
    expect(mal.searchParams.get('code_challenge')).toBe('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    expect(mal.searchParams.get('code_challenge_method')).toBe('plain');
  });
});

describe('finishing a login', () => {
  it('sends the verifier for MyAnimeList and MangaBaka, and none for AniList', async () => {
    const post = vi.mocked(api.post);
    for (const tracker of ['anilist', 'mal', 'mangabaka'] as const) {
      post.mockClear();
      await finishLogin({ tracker, code: 'c', verifier: 'v'.repeat(43) });
      const [path, body, timeout] = post.mock.calls[0];
      // Longer than the server waits for the site: the code can't be sent to a second server.
      expect(timeout).toBeGreaterThan(30_000);
      expect(path).toBe(`/v1/trackers/${tracker}/connect`);
      let verifier: string | undefined = 'v'.repeat(43);
      if (tracker === 'anilist') verifier = undefined;
      expect(body).toEqual({ code: 'c', redirect: `https://breader.site/${tracker}`, verifier });
    }
  });
});

describe('coming back from a login', () => {
  /** The site sends the reader back with this code and the state it was asked with. */
  const comeBack = (code: string | null) => {
    const asked = JSON.parse(sessionStorage.getItem(ASKED) ?? '{}') as { tracker: string; state: string };
    sessionStorage.setItem(BACK, JSON.stringify({ tracker: asked.tracker, code, state: asked.state }));
  };

  it('opens where the login was started: Import list’s Link, else Connect Trackers', async () => {
    expect(backTo()).toBeNull();
    expect(backSite()).toBeNull();
    await startLogin('mangabaka', 'b-client', 'import');
    // Leaving for the site isn't coming back.
    expect(backTo()).toBeNull();
    comeBack('c');
    expect(backTo()).toBe('import');
    expect(backSite()).toBe('mangabaka');
    // Only peeked at: still there to finish.
    expect(takeBack()).toMatchObject({ tracker: 'mangabaka', code: 'c' });
    expect(backTo()).toBeNull();
    await startLogin('mal', 'm-client');
    comeBack('c');
    expect(backTo()).toBe('settings');
    takeBack();
  });

  it('takes a login asked before Import list could link as Connect Trackers’, and a refused one as refused', async () => {
    sessionStorage.setItem(ASKED, JSON.stringify({ tracker: 'anilist', state: 's', verifier: 'v' }));
    sessionStorage.setItem(BACK, JSON.stringify({ tracker: 'anilist', code: null, state: 's' }));
    expect(backTo()).toBe('settings');
    expect(takeBack()).toBe('refused');
  });
});
