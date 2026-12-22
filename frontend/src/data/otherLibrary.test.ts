import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookRecord } from '../books/types';
import { ApiError, fileBook, makeLocks, makeServer, OfflineError, storeOver, UploadError } from './syncFixture';

/*
 * One browser, several libraries: its session may end up on another library than the one it holds
 * (a move that stopped half way). What it holds must never go into that one, or the other way round,
 * and a book whose file is only here moves along with the browser.
 */

const KEY_A = 'BRDR-AAAA-AAAA-AAAA-AAAA-AAAA';
const KEY_B = 'BRDR-BBBB-BBBB-BBBB-BBBB-BBBB';

const disk = new Map<string, unknown>();
let server = makeServer();
let locks = makeLocks();
const notices: string[] = [];
/** Files sent to storage, and what it says to one. */
const sent: string[] = [];
/** Whether saving these to the device fails. */
let saveFails: (entries: Record<string, unknown>) => boolean = () => false;
let refusesFile: (url: string) => Error | null = () => null;

// The library is a hook: here it's called once, outside React.
vi.mock('react', () => ({ useEffect: (fn: () => void) => { fn(); }, useState: (v: unknown) => [v, () => {}], useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(), useMemo: (make: () => unknown) => make() }));
vi.mock('../lib/api', () => ({
  ApiError,
  OfflineError,
  api: {
    via: 'http://api',
    onVia: () => {},
    get: (path: string) => server.ask('GET', path),
    post: (path: string, body?: Record<string, unknown>) => server.ask('POST', path, body),
    del: (path: string) => server.ask('DELETE', path),
  },
}));
vi.mock('../lib/store', () => ({
  store: {
    ...storeOver(disk),
    save: async (entries: Record<string, unknown>) => {
      if (saveFails(entries)) throw new Error('full');
      await storeOver(disk).save(entries);
    },
  },
  Cleared: class Cleared extends Error {},
  LIFE: 'life',
  readLocal: (_key: string, fallback: unknown) => fallback,
  clearLocal: () => {},
}));
vi.mock('../lib/tabs', () => ({
  withData: <T>(fn: () => Promise<T>) => locks.withData(fn),
  withSync: <T>(fn: () => Promise<T>) => locks.withSync(fn),
  tell: () => {},
  onNews: () => () => {},
}));
vi.mock('../lib/putFile', () => ({
  UploadError,
  putFile: async (url: string) => {
    sent.push(url);
    const error = refusesFile(url);
    if (error) throw error;
  },
}));
vi.mock('../lib/report', () => ({ report: () => {} }));
vi.mock('../lib/key', () => ({ newId: () => 'new', newLibraryKey: () => 'BRDR-CCCC-CCCC-CCCC-CCCC-CCCC' }));
vi.mock('@breader/shared/key', () => ({ normalizeKey: (k: string) => k }));
vi.mock('../books/load', () => ({ forget: () => {} }));
vi.mock('./shelf', () => ({ shelfCover: () => null, tokenForFile: () => null }));
vi.mock('./sharedAdds', () => ({ queueSharedAdd: async () => {}, sendSharedAdds: async () => {} }));

const synced = (b: BookRecord, over = {}) => ({ ...b, fileId: b.fileId ?? null, coverId: null, edit: {}, removedAt: null, ...over }) as never;
const titlesHere = () => (disk.get('records') as BookRecord[]).map((r) => r.title).sort();
const idHere = () => (disk.get('sync') as { libraryId: string }).libraryId;

/** The browser on library A, whose books these are, at rev 900; library B has a book of its own, at rev 5. */
async function browser(records: BookRecord[], opts: { key?: string | null; sync?: Record<string, unknown> } = {}) {
  const key = opts.key === undefined ? KEY_A : opts.key;
  disk.set('records', records);
  for (const r of records) disk.set(`file:${r.id}`, `the words of ${r.title}`);
  if (key) disk.set('libraryKey', key);
  disk.set('sync', { libraryId: 'lib-a', clientId: 'client-a', nextId: 1, rev: 900, fields: 99, registered: true, needsSnapshot: false, outbox: [], uploads: [], ...opts.sync });
  const a = server.library('lib-a', KEY_A, { rev: 900 });
  for (const r of records) a.books.set(r.id, synced(r));
  const b = server.library('lib-b', KEY_B, { rev: 5 });
  b.books.set('b1', synced(fileBook('b1', 'Only in B', { fileId: 'fb' })));
  server.cookie = 'lib-a';
  return open();
}

/** Opens the app on what this browser holds, and waits for its first sync. */
async function open() {
  vi.resetModules();
  const sync = await import('./sync');
  const lib = (await import('./useLibrary')).useLibrary({ onNotice: (text) => notices.push(text) });
  let tried = false;
  sync.watchSync((s) => { tried = s.tried; });
  await vi.waitFor(() => expect(tried).toBe(true));
  return { sync, lib };
}

beforeEach(() => {
  disk.clear();
  notices.length = 0;
  sent.length = 0;
  refusesFile = () => null;
  server = makeServer();
  locks = makeLocks();
  vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval: () => 0, addEventListener: () => {}, dispatchEvent: () => {}, location: { hash: '' } });
  vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
  vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob() }));
  vi.stubGlobal('localStorage', { setItem: () => {}, getItem: () => null });
});
afterEach(() => { vi.unstubAllGlobals(); });

const inA = fileBook('a1', 'Only in A', { fileId: 'fa' });

describe('a session that moved to another library while this browser did not', () => {
  it('goes back to this browser’s own when the other’s books don’t come, before anything else syncs', async () => {
    const { sync } = await browser([inA]);
    let pulls = 0;
    server.fail = (_method, path) => {
      if (!path.includes('/sync/pull')) return null;
      pulls += 1;
      return pulls === 2 ? new OfflineError('away') : null;
    };
    await expect(sync.openWithKey(KEY_B)).rejects.toThrow('away');
    expect(server.cookie).toBe('lib-a');
    await sync.flush();
    expect(titlesHere()).toEqual(['Only in A']);
    expect(server.titles('lib-b')).toEqual(['Only in B']);
  });

  it('never sends this browser’s books there, and goes on with its own library quietly', async () => {
    const { sync } = await browser([inA]);
    server.cookie = 'lib-b';
    await sync.flush();
    expect(server.titles('lib-b')).toEqual(['Only in B']);
    expect(titlesHere()).toEqual(['Only in A']);
    expect(server.cookie).toBe('lib-a');
    let status = '';
    sync.watchSync((s) => { status = s.state; });
    await sync.flush();
    expect(status).toBe('synced');
  });

  it('never merges the other library in when that one is further on', async () => {
    const { sync } = await browser([inA], { sync: { rev: 900 } });
    server.library('lib-c', 'c', { rev: 2000 }).books.set('c1', synced(fileBook('c1', 'Only in C', { fileId: 'fc' })));
    server.cookie = 'lib-c';
    await sync.flush();
    expect(titlesHere()).toEqual(['Only in A']);
    expect(server.titles('lib-c')).toEqual(['Only in C']);
  });

  it('sends a change made meanwhile to its own library', async () => {
    const { sync, lib } = await browser([inA]);
    server.cookie = 'lib-b';
    lib.editBook('a1', { title: 'Renamed' });
    await vi.waitFor(() => expect((disk.get('sync') as { outbox: unknown[] }).outbox).toHaveLength(1));
    await sync.flush();
    expect(server.book('lib-a', 'a1')?.edit).toEqual({ title: 'Renamed' });
    expect(server.book('lib-b', 'a1')).toBeUndefined();
  });

  it('never uploads a book’s file there', async () => {
    const { sync } = await browser([fileBook('a2', 'Not sent yet')], { sync: { uploads: [] } });
    disk.set('sync', { ...(disk.get('sync') as object), uploads: ['a2'] });
    disk.set('records', [fileBook('a2', 'Not sent yet')]);
    server.cookie = 'lib-b';
    await sync.flush();
    expect(server.book('lib-a', 'a2')?.fileId).toMatch(/^lib-a-/);
    expect(server.titles('lib-b')).toEqual(['Only in B']);
  });

  it('asks for the account’s session again when it holds no key', async () => {
    const { sync } = await browser([inA], { key: null });
    server.account = 'lib-a';
    server.cookie = 'lib-b';
    await sync.flush();
    expect(server.cookie).toBe('lib-a');
    expect(titlesHere()).toEqual(['Only in A']);
    expect(server.titles('lib-b')).toEqual(['Only in B']);
    // Out of the other library first, or a login could take it over.
    const asked = server.log.indexOf('POST /v1/session/account');
    expect(server.log[asked - 1]).toBe('DELETE /v1/session');
  });

  it('opens the account’s library again after its session is lost, with no key to open it', async () => {
    const { sync } = await browser([inA], { key: null });
    server.account = 'lib-a';
    server.cookie = null;
    await sync.flush();
    expect(server.cookie).toBe('lib-a');
  });

  it('says so and sends nothing when the login is on another account', async () => {
    const { sync } = await browser([inA], { key: null });
    server.account = 'lib-b';
    server.cookie = 'lib-b';
    let state = '';
    sync.watchSync((s) => { state = s.state; });
    await sync.flush();
    expect(state).toBe('error');
    expect(server.titles('lib-b')).toEqual(['Only in B']);
    expect(titlesHere()).toEqual(['Only in A']);
  });

  it('goes back too when a login’s books don’t come', async () => {
    const { sync } = await browser([inA]);
    server.account = 'lib-b';
    let pulls = 0;
    server.fail = (_method, path) => {
      if (!path.includes('/sync/pull')) return null;
      pulls += 1;
      return pulls === 2 ? new OfflineError('away') : null;
    };
    await expect(sync.enterAccount(false)).rejects.toThrow('away');
    expect(server.cookie).toBe('lib-a');
    expect(titlesHere()).toEqual(['Only in A']);
  });

  it('carries on with the library its key opens when the page closed half way through a move', async () => {
    // B's books and key were saved, but not yet that this browser is on B.
    const b1 = fileBook('b1', 'Only in B', { fileId: 'fb' });
    disk.clear();
    const { sync } = await browser([b1], { key: KEY_B });
    server.cookie = 'lib-b';
    await sync.flush();
    expect(idHere()).toBe('lib-b');
    expect(titlesHere()).toEqual(['Only in B']);
    expect(server.titles('lib-b')).toEqual(['Only in B']);
  });

  it('opens the other library with its own books alone when all goes well', async () => {
    const { sync } = await browser([inA]);
    expect(await sync.openWithKey(KEY_B)).toBe('lib-b');
    expect(titlesHere()).toEqual(['Only in B']);
    expect(server.cookie).toBe('lib-b');
    await sync.flush();
    expect(server.titles('lib-b')).toEqual(['Only in B']);
    expect(server.titles('lib-a')).toEqual(['Only in A']);
  });
});

describe('a book whose file is only in this browser', () => {
  const big = fileBook('a9', 'Too Big', { shared: true, sharedOnly: true, hasCover: true });

  /** On library A with a book the server said no to. */
  async function refused() {
    server.refusedSize = 'the words of Too Big'.length;
    const at = await browser([inA, big]);
    expect(notices.join(' ')).toContain('stays in this browser only');
    expect((disk.get('sync') as { uploads: string[] }).uploads).toEqual([]);
    disk.set('cover:a9', 'its cover');
    disk.set('reads', { a9: { progress: 0.4, line: 'Here.', lastOpened: 7 }, a1: { progress: 0.1, line: '', lastOpened: 3 } });
    disk.set('edits', { a9: { title: 'My Big One' } });
    server.book('lib-a', 'a9')!.edit = { title: 'My Big One' };
    return at;
  }

  it('comes along into the library a key opens, with its place and its name, and goes up there when it can', async () => {
    const { sync } = await refused();
    await sync.openWithKey(KEY_B);
    expect(titlesHere()).toEqual(['Only in B', 'Too Big']);
    expect(disk.get('file:a9')).toBe('the words of Too Big');
    expect(disk.get('cover:a9')).toBe('its cover');
    expect(disk.get('file:a1')).toBeUndefined();
    expect(disk.get('reads')).toEqual({ a9: { progress: 0.4, line: 'Here.', lastOpened: 7 } });
    expect(disk.get('edits')).toEqual({ a9: { title: 'My Big One' } });
    server.refusedSize = -1;
    await sync.flush();
    expect(server.book('lib-b', 'a9')?.fileId).toMatch(/^lib-b-/);
    expect(server.book('lib-b', 'a9')?.edit.title).toBe('My Big One');
    // It was shared with whoever holds the other library's key, not this one's.
    expect(server.book('lib-b', 'a9')?.shared).toBe(false);
    expect(server.book('lib-b', 'a1')).toBeUndefined();
  });

  it('comes along into the account at a login, once, even when its card moved there too', async () => {
    const { sync } = await refused();
    server.library('lib-x', 'x', { rev: 3 });
    server.account = 'lib-x';
    await sync.enterAccount(true);
    expect(titlesHere()).toEqual(['Only in A', 'Too Big']);
    expect(disk.get('file:a9')).toBe('the words of Too Big');
    server.refusedSize = -1;
    await sync.flush();
    expect(server.book('lib-x', 'a9')?.fileId).toMatch(/^lib-x-/);
  });

  it('comes back from the removed ones when that library had removed it', async () => {
    const { sync } = await refused();
    const removed = synced(big, { removedAt: 4 });
    const pullOf = server.library('lib-b', KEY_B, { rev: 6 });
    pullOf.books.set('a9', removed);
    await sync.openWithKey(KEY_B);
    await sync.flush();
    expect(titlesHere()).toEqual(['Too Big']);
    expect(server.titles('lib-b')).toEqual(['Too Big']);
    expect(disk.get('file:a9')).toBe('the words of Too Big');
  });

  it('isn’t carried when the library opened has its file already', async () => {
    const { sync } = await refused();
    server.library('lib-b', KEY_B, { rev: 6 }).books.set('a9', synced({ ...big, fileId: 'there' }));
    await sync.openWithKey(KEY_B);
    expect(titlesHere()).toEqual(['Too Big']);
    expect((disk.get('records') as BookRecord[])[0].fileId).toBe('there');
    expect(disk.get('file:a9')).toBeUndefined();
  });

  it('comes along when it was still on its way up', async () => {
    const { sync } = await browser([inA]);
    disk.set('records', [inA, fileBook('a3', 'On Its Way')]);
    disk.set('file:a3', 'words');
    disk.set('sync', { ...(disk.get('sync') as object), uploads: ['a3'], waits: { a3: { tries: 1, until: Date.now() + 60_000 } } });
    await sync.openWithKey(KEY_B);
    expect(titlesHere()).toEqual(['On Its Way', 'Only in B']);
    expect((disk.get('sync') as { uploads: string[] }).uploads).toEqual(['a3']);
  });

  it('comes along from a browser with no key of its own yet', async () => {
    server.library('lib-b', KEY_B, { rev: 5 });
    disk.set('records', [fileBook('n1', 'No Key Yet')]);
    disk.set('file:n1', 'words');
    const { sync } = await open();
    await sync.openWithKey(KEY_B);
    expect(titlesHere()).toEqual(['No Key Yet']);
    expect(disk.get('file:n1')).toBe('words');
  });

  it('keeps changes not sent yet from being thrown away: the move waits for them', async () => {
    const { sync, lib } = await browser([inA]);
    server.fail = (_method, path) => (path.includes('/sync/push') ? new ApiError(500, 'server_error') : null);
    lib.editBook('a1', { title: 'Renamed' });
    await vi.waitFor(() => expect((disk.get('sync') as { outbox: unknown[] }).outbox).toHaveLength(1));
    await expect(sync.openWithKey(KEY_B)).rejects.toThrow('couldn’t save');
    expect(titlesHere()).toEqual(['Only in A']);
    expect(server.cookie).toBe('lib-a');
  });

  it('is named, by the name the reader gave it, until the server has it', async () => {
    const { sync } = await refused();
    disk.set('edits', { a9: { title: 'My Big One' } });
    await sync.flush();
    expect(await sync.unsaved()).toEqual({ books: ['My Big One'], changes: 0 });
    server.refusedSize = -1;
    disk.set('sync', { ...(disk.get('sync') as object), uploads: ['a9'] });
    await sync.flush();
    expect(await sync.unsaved()).toEqual({ books: [], changes: 0 });
  });

  it('is asked about by count alone when this browser’s library can’t be read', async () => {
    const { sync } = await browser([inA]);
    locks.withData = async () => { throw new Error('closed'); };
    expect(await sync.unsaved()).toEqual({ books: [], changes: 0 });
  });

  it('comes along too when the server took its file but never its card', async () => {
    server.refusedCard = 'a5';
    const { sync } = await browser([]);
    disk.set('records', [fileBook('a5', 'Odd Name')]);
    disk.set('file:a5', 'words');
    disk.set('sync', { ...(disk.get('sync') as object), needsSnapshot: true });
    await sync.flush();
    expect((disk.get('records') as BookRecord[])[0].fileId).toMatch(/^lib-a-/);
    expect((await sync.unsaved()).books).toEqual(['Odd Name']);
    server.refusedCard = '';
    await sync.openWithKey(KEY_B);
    expect(titlesHere()).toEqual(['Odd Name', 'Only in B']);
    await sync.flush();
    expect(server.book('lib-b', 'a5')?.fileId).toMatch(/^lib-b-/);
    expect((await sync.unsaved()).books).toEqual([]);
  });

  it('keeps this browser as it was when the new library can’t be saved', async () => {
    const { sync } = await refused();
    const before = new Map(disk);
    saveFails = (entries) => 'libraryKey' in entries;
    await expect(sync.openWithKey(KEY_B)).rejects.toThrow('full');
    saveFails = () => false;
    expect(titlesHere()).toEqual(['Only in A', 'Too Big']);
    expect(disk.get('file:a1')).toBe(before.get('file:a1'));
    expect(idHere()).toBe('lib-a');
    expect(server.cookie).toBe('lib-a');
  });
});

describe('a file that doesn’t reach storage', () => {
  const books = [fileBook('u1', 'First'), fileBook('u2', 'Second One'), fileBook('u3', 'The Third One')];
  const sizeOf = (title: string) => `the words of ${title}`.length;
  const waits = () => (disk.get('sync') as { waits?: Record<string, { tries: number; until: number }> }).waits ?? {};
  const uploads = () => (disk.get('sync') as { uploads: string[] }).uploads;

  afterEach(() => { vi.useRealTimers(); });

  it('lets the books behind it go, says so at the end, and is tried again later', async () => {
    refusesFile = (url) => (url.endsWith(`/${sizeOf('First')}`) ? new UploadError(0) : null);
    const { sync } = await browser(books);
    let last = { state: '', message: undefined as string | undefined, pending: 0 };
    sync.watchSync((s) => { last = s as typeof last; });
    await sync.flush();
    expect(uploads()).toEqual(['u1']);
    expect(server.book('lib-a', 'u3')?.fileId).toMatch(/^lib-a-/);
    expect(last).toMatchObject({ state: 'error', message: '“First” hasn’t uploaded yet.', pending: 1 });
    expect(waits().u1.tries).toBe(1);

    // Not again before its time, and then it goes.
    const before = sent.length;
    await sync.flush();
    expect(sent).toHaveLength(before);
    refusesFile = () => null;
    vi.useFakeTimers({ toFake: ['Date'], now: waits().u1.until + 1 });
    await sync.flush();
    expect(uploads()).toEqual([]);
    expect(waits()).toEqual({});
    expect(last.state).toBe('synced');
  });

  it('is forgotten when its book is gone and the server asks for everything again', async () => {
    const later = Date.now() + 3_600_000;
    const { sync } = await browser([books[0]], { sync: { needsSnapshot: true, resend: true, waits: { gone: { tries: 3, until: later }, u1: { tries: 3, until: later } } } });
    let state = '';
    sync.watchSync((s) => { state = s.state; });
    await sync.flush();
    expect(server.book('lib-a', 'u1')?.fileId).toMatch(/^lib-a-/);
    expect(waits()).toEqual({});
    expect(state).toBe('synced');
  });

  it('waits longer each time, 6 hours at most', async () => {
    refusesFile = () => new UploadError(403);
    const { sync } = await browser([books[0]]);
    const gaps: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const { until } = waits().u1;
      gaps.push(Math.round((until - Date.now()) / 60_000));
      vi.useFakeTimers({ toFake: ['Date'], now: until + 1 });
      await sync.flush();
    }
    expect(gaps.slice(0, 4)).toEqual([2, 4, 8, 16]);
    expect(gaps[11]).toBe(360);
  });

  it('leaves the rest for the next sync when storage takes nothing, and still pulls', async () => {
    refusesFile = () => new UploadError(0);
    const { sync } = await browser(books);
    expect(sent).toHaveLength(2);
    expect(server.log[server.log.length - 1]).toMatch(/sync\/pull/);
    await sync.flush();
    expect(sent).toHaveLength(3);
    expect(Object.keys(waits()).sort()).toEqual(['u1', 'u2', 'u3']);
  });
});

describe('a sync that fails', () => {
  it('says so in words for a reader, never the browser’s own', async () => {
    const { sync } = await browser([fileBook('a1', 'Mine')]);
    let said: { state: string; message?: string } = { state: '' };
    sync.watchSync((s) => { said = s; });
    const ask = vi.spyOn(server, 'ask');
    ask.mockRejectedValue(new TypeError('Failed to fetch'));
    await sync.flush();
    expect(said.state).toBe('error');
    expect(said.message).toBeUndefined();

    ask.mockRejectedValue(new ApiError(413, 'too_large', 'That request is too large.'));
    await sync.flush();
    expect(said.message).toBe('That request is too large.');
  });
});
