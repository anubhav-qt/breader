import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * A write the server may have done already, sent again (api.ts): the slow server here does the
 * work and answers too late, as a real one in trouble does, and the next one has the same
 * database, so an id it has seen gives the first answer (server lib/once.ts).
 */

const HOME = 'https://home.example';
const EU = 'https://eu.example';
const KEPT = { 'content-type': 'application/json' };

/** Every ask that reached a server. */
let asked: URL[];
/** What was done, by its id, on the database both servers share. */
let done: Map<string, unknown>;
let works: number;
/** How a server answers: 'late' does the work but says so after the app stopped waiting. */
let how: Map<string, 'well' | 'late' | 'away' | 'broken' | 'refuses'>;

function doOnce(id: string | null): unknown {
  if (id !== null && done.has(id)) return done.get(id);
  works += 1;
  const answer = { token: `library-${works}` };
  if (id !== null) done.set(id, answer);
  return answer;
}

async function serve(address: string, init: RequestInit): Promise<Response> {
  const url = new URL(address);
  asked.push(url);
  const state = how.get(url.origin) ?? 'well';
  if (state === 'away') return new Response(null, { status: 530 });
  if (state === 'broken') return new Response('{"code":"server_error"}', { status: 500, headers: KEPT });
  if (state === 'refuses') return new Response('{"code":"too_many"}', { status: 429, headers: KEPT });
  const answer = doOnce(url.searchParams.get('once'));
  if (state === 'late') {
    return new Promise((_, fail) => {
      init.signal?.addEventListener('abort', () => fail(new DOMException('Aborted', 'AbortError')));
    });
  }
  return new Response(JSON.stringify(answer), { status: 200, headers: KEPT });
}

async function loadApi() {
  vi.resetModules();
  vi.stubEnv('VITE_API_SERVERS', `${HOME},${EU}`);
  vi.stubEnv('VITE_API_STANDBY', '');
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'app.example' });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', { setTimeout, clearTimeout, dispatchEvent: () => true });
  vi.stubGlobal('fetch', serve);
  return import('./api.ts');
}

const ids = () => asked.map((url) => url.searchParams.get('once'));

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  done = new Map();
  works = 0;
  how = new Map();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a write that mustn’t happen twice', () => {
  it('is done once when the first server is too slow to say so', async () => {
    const { api } = await loadApi();
    how.set(HOME, 'late');
    const saving = api.post('/v1/shared/create', { name: 'Club' });
    await vi.advanceTimersByTimeAsync(4100);
    expect(await saving).toEqual({ token: 'library-1' });
    expect(asked.map((url) => url.origin)).toEqual([HOME, EU]);
    expect(works).toBe(1);
  });

  it('carries an id of its own each time, long enough that no one guesses it', async () => {
    const { api } = await loadApi();
    const paths = ['/v1/feedback', '/v1/feedback/replies', '/v1/news/seen', '/v1/shared/answer', '/v1/shared/copy', '/v1/shared/create'];
    for (const path of paths) {
      await api.post(path, { same: true });
      await api.post(path, { same: true });
    }
    expect(asked.map((url) => url.pathname)).toEqual(paths.flatMap((path) => [path, path]));
    for (const id of ids()) expect(id).toMatch(/^[A-Za-z0-9_-]{32,64}$/);
    expect(new Set(ids()).size).toBe(paths.length * 2);
  });

  it('keeps its id when the reader sends it again after no server answered', async () => {
    const { api, OfflineError } = await loadApi();
    how.set(HOME, 'late');
    how.set(EU, 'away');
    const sending = expect(api.post('/v1/feedback', { body: 'Hi' })).rejects.toBeInstanceOf(OfflineError);
    await vi.advanceTimersByTimeAsync(4100);
    await sending;
    how.clear();
    expect(await api.post('/v1/feedback', { body: 'Hi' })).toEqual({ token: 'library-1' });
    expect(works).toBe(1);
    // Answered now: the same words again are a new one.
    await api.post('/v1/feedback', { body: 'Hi' });
    expect(works).toBe(2);
  });

  it('keeps its id after the server broke down, which may have been after the work', async () => {
    const { api } = await loadApi();
    how.set(HOME, 'broken');
    await expect(api.post('/v1/feedback', { body: 'Hi' })).rejects.toMatchObject({ status: 500 });
    how.clear();
    await api.post('/v1/feedback', { body: 'Hi' });
    expect(ids()[0]).not.toBeNull();
    expect(ids()[1]).toBe(ids()[0]);
  });

  it('starts over after the server said no, and for other words', async () => {
    const { api } = await loadApi();
    how.set(HOME, 'refuses');
    await expect(api.post('/v1/feedback', { body: 'Hi' })).rejects.toMatchObject({ status: 429 });
    how.set(HOME, 'broken');
    await expect(api.post('/v1/feedback', { body: 'Hi' })).rejects.toMatchObject({ status: 500 });
    await expect(api.post('/v1/feedback', { body: 'Hello' })).rejects.toMatchObject({ status: 500 });
    expect(new Set(ids()).size).toBe(3);
  });

  it('is told apart from the same one sent beside it', async () => {
    const { api } = await loadApi();
    await Promise.all([api.post('/v1/shared/create', { name: 'A' }), api.post('/v1/shared/create', { name: 'A' })]);
    expect(works).toBe(2);
  });
});

describe('every other write', () => {
  it('goes with no id, as it’s the same done twice', async () => {
    const { api } = await loadApi();
    await api.post('/v1/sync/push', { mutations: [] });
    await api.post('/v1/shared/add', { token: 't' });
    await api.del('/v1/session');
    expect(ids()).toEqual([null, null, null]);
  });
});
