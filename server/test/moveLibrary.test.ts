import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { MOST_EXTENSIONS } from '@breader/shared';
import * as schema from '../src/db/schema.ts';
import { LIBRARY_COLUMNS, moveLibrary } from '../src/lib/moveLibrary.ts';
import { book, browser, primary, push, registered } from './helpers.ts';

vi.mock('../src/lib/mail.ts', () => ({ sendMail: async () => {} }));

/*
 * A key library's books moving into an account that has some of the same: `away` is the key library,
 * read last, `home` the account's.
 */

type B = ReturnType<typeof browser>;
const q = async (text: string, values: unknown[] = []) => (await primary.pool.query(text, values)).rows;
const DAY = 86_400_000;
const now = Date.now();

/** An account with its library open in one browser, and a key library in another, logged in to the same account. */
async function twoLibraries() {
  const home = browser();
  const email = `move-${Math.random().toString(36).slice(2, 10)}@example.com`;
  const login = { email, password: 'correct horse battery' };
  expect((await home.post('/v1/auth/sign-up/email', { ...login, name: 'Reader' })).status).toBe(200);
  const to = (await home.post('/v1/session/account')).body.library.id as string;
  const { b: away, key, libraryId: from } = await registered();
  expect((await away.post('/v1/auth/sign-in/email', login)).status).toBe(200);
  const move = async () => {
    const r = await away.post('/v1/session/account', { key, claim: true });
    expect(r.body.outcome, JSON.stringify(r.body)).toBe('claimed');
  };
  return { home, away, to, from, key, move };
}

async function send(b: B, ...muts: Array<Record<string, unknown>>) {
  const r = await b.post('/v1/sync/push', push('move', ...muts));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.rejected).toEqual([]);
}
const pull = async (b: B, since = 0) => (await b.get(`/v1/sync/pull?since=${since}`)).body;
const putBook = (b: ReturnType<typeof book>) => ({ type: 'book.put', book: b });
const readPut = (bookId: string, read: Record<string, unknown>) => ({ type: 'read.put', bookId, read: { line: '', progress: 0, lastOpened: now, ...read } });
const timePut = (bookId: string, device: string, seconds: number, day = '2026-12-20') => ({ type: 'time.put', bookId, day, device, seconds });
const seriesBook = (url: string, over = {}) => book({ source: 'remote', format: 'CBZ', url, ...over });
const extension = (pkg: string, over: { core?: boolean } = {}) =>
  q(`INSERT INTO extensions (pkg, name, lang, state, core) VALUES ($1, $1, 'en', 'approved', $2) ON CONFLICT DO NOTHING`, [pkg, !!over.core]);
/** A file's row, as if it had been uploaded; nothing here reads its words. */
async function file(owner: string, sha: string, size = 10, status = 'ready', kind = 'book') {
  const id = crypto.randomUUID();
  await q(`INSERT INTO blobs (id, sha256, size, mime, kind, r2_key, owner_library_id, status, ready_at) VALUES ($1, $2, $3, 'application/epub+zip', $4, $5, $6, $7, now())`, [id, sha, size, kind, `k/${id}`, owner, status]);
  return id;
}
const newSha = () => crypto.randomUUID().replaceAll('-', '').repeat(2);

describe('moving a key library into an account', () => {
  it('has decided on every column that names a library', () => {
    const named: string[] = [];
    for (const table of Object.values(schema)) {
      if (!(table instanceof PgTable)) continue;
      const { name, columns, foreignKeys } = getTableConfig(table);
      const pointing = foreignKeys.map((key) => key.reference()).filter((r) => getTableConfig(r.foreignTable).name === 'libraries').map((r) => r.columns[0].name);
      for (const { name: column } of columns) {
        if (pointing.includes(column) || column.endsWith('library_id')) named.push(`${name}.${column}`);
      }
    }
    // These name one without saying so.
    named.push('libraries.copy_of', 'news_seen.who');
    expect(named.sort()).toEqual(Object.keys(LIBRARY_COLUMNS).sort());
  });

  it('keeps the later place, the further mark, the most words and all the time read', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const b = book({ id: 'sample-both', title: 'Both' });
    const mark = (progress: number, n = 0) => ({ pos: { section: Math.round(progress * 100), block: 0, offset: 0 }, progress, line: `at ${progress}`, n });
    await send(home, putBook(b), readPut(b.id, { progress: 0.02, line: 'Old.', lastOpened: now - DAY, words: 1000, wordsRead: 20, mark: mark(0.02) }), timePut(b.id, 'device-shared', 60), timePut(b.id, 'device-home', 30));
    await send(away, putBook(b), readPut(b.id, { progress: 0.8, line: 'New.', lastOpened: now, wordsRead: 800, mark: mark(0.8) }), timePut(b.id, 'device-shared', 7200), timePut(b.id, 'device-away', 100), timePut(b.id, 'device-away', 5, '2026-12-19'));
    await move();
    const all = await pull(home);
    expect(all.reads).toHaveLength(1);
    expect(all.reads[0].read).toMatchObject({ progress: 0.8, line: 'New.', lastOpened: now, words: 1000, wordsRead: 800, mark: { progress: 0.8 } });
    const [{ total }] = await q('SELECT sum(seconds)::int AS total FROM reading_time WHERE library_id = $1', [to]);
    expect(total).toBe(7200 + 30 + 100 + 5);
    expect(await q('SELECT 1 FROM reading_time WHERE library_id = $1', [from])).toEqual([]);
  });

  it('never takes the account back: its later place stays, with the key library’s further mark', async () => {
    const { home, away, move } = await twoLibraries();
    const b = book();
    await send(home, putBook(b), readPut(b.id, { pos: { section: 3, block: 0, offset: 0 }, progress: 0.3, line: 'Mine.', lastOpened: now, wordsRead: 500, mark: { pos: { section: 3, block: 0, offset: 0 }, progress: 0.3, line: '' } }));
    await send(away, putBook(b), readPut(b.id, { pos: { section: 6, block: 0, offset: 0 }, progress: 0.6, line: 'Theirs.', lastOpened: now - DAY, wordsRead: 90, mark: { pos: { section: 6, block: 0, offset: 0 }, progress: 0.6, line: '' } }));
    await move();
    const [{ read }] = (await pull(home)).reads;
    expect(read.pos).toMatchObject({ section: 3 });
    expect(read).toMatchObject({ progress: 0.3, line: 'Mine.', wordsRead: 500, mark: { progress: 0.6 } });
  });

  it('gives back a book the account removed and this one still reads, and keeps one only the account has', async () => {
    const { home, away, move } = await twoLibraries();
    const read = book({ title: 'Read here' });
    const stays = book({ title: 'Removed here only' });
    const gone = book({ title: 'Removed in both' });
    await send(home, putBook(read), putBook(stays), putBook(gone), { type: 'edit.put', bookId: read.id, edit: { color: 'sage' } }, { type: 'book.remove', bookId: read.id }, { type: 'book.remove', bookId: gone.id });
    await send(away, putBook({ ...read, title: 'Read here' }), putBook(stays), putBook(gone), readPut(read.id, { progress: 0.5 }), { type: 'edit.put', bookId: read.id, edit: { title: 'My name for it' } }, { type: 'book.remove', bookId: stays.id }, { type: 'book.remove', bookId: gone.id });
    await move();
    const books = (await pull(home)).books as Array<{ id: string; removedAt: number | null; edit: Record<string, unknown> }>;
    const by = (id: string) => books.find((x) => x.id === id)!;
    expect(by(read.id)).toMatchObject({ removedAt: null, edit: { title: 'My name for it', color: 'sage' } });
    expect(by(stays.id).removedAt).toBeNull();
    expect(by(gone.id)?.removedAt).not.toBeNull();
  });

  it('fills in the reader’s own edits where the account has none', async () => {
    const { home, away, move } = await twoLibraries();
    const b = seriesBook(`mangadex:${crypto.randomUUID()}:en`);
    await send(home, putBook(b), { type: 'edit.put', bookId: b.id, edit: { title: 'Home name', series: 'Home series', seriesIndex: 2 } });
    await send(away, putBook(b), { type: 'edit.put', bookId: b.id, edit: { title: 'Away name', color: 'sage', series: 'Away series', seriesIndex: 9, genre: 'fantasy', favorite: true, adult: true, status: 'paused', track: false } });
    await move();
    const [{ edit }] = (await pull(home)).books;
    expect(edit).toMatchObject({ title: 'Home name', series: 'Home series', seriesIndex: 2, color: 'sage', genre: 'fantasy', favorite: true, adult: true, status: 'paused', track: false });
  });

  it('never gives the account’s series the other library’s number', async () => {
    const { home, away, move } = await twoLibraries();
    const b = book();
    await send(home, putBook(b), { type: 'edit.put', bookId: b.id, edit: { series: 'Home series' } });
    await send(away, putBook(b), { type: 'edit.put', bookId: b.id, edit: { series: 'Away series', seriesIndex: 9 } });
    await move();
    const [{ edit }] = (await pull(home)).books;
    expect(edit.series).toBe('Home series');
    expect(edit.seriesIndex ?? null).toBeNull();
  });

  it('knows the same file or the same series under another id, and keeps the rest apart', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const sha = newSha();
    const manga = crypto.randomUUID();
    const mineFile = book({ title: 'File', fileId: await file(to, sha) });
    const theirFile = book({ title: 'File again', fileId: await file(from, sha) });
    const mineSeries = seriesBook(`mangadex:${manga}:en`, { title: 'Series' });
    const theirSeries = seriesBook(`mangadex:${manga}:fr`, { title: 'Series in French' });
    const other = seriesBook(`mangadex:${crypto.randomUUID()}:en`, { title: 'Series' });
    await send(home, putBook(mineFile), putBook(mineSeries), timePut(mineFile.id, 'device-shared', 50));
    await send(away, putBook(theirFile), putBook(theirSeries), putBook(other), readPut(theirFile.id, { progress: 0.4 }), readPut(theirSeries.id, { progress: 0.7 }), timePut(theirFile.id, 'device-shared', 70), { type: 'tracker.put', series: [{ bookId: theirSeries.id, anilist: 5, mal: null, sure: true, listed: 'S' }] });
    await move();
    const all = await pull(home);
    expect(all.books.map((x: { id: string }) => x.id).sort()).toEqual([mineFile.id, mineSeries.id, other.id].sort());
    const reads = Object.fromEntries(all.reads.map((r: { bookId: string; read: { progress: number } }) => [r.bookId, r.read.progress]));
    expect(reads).toEqual({ [mineFile.id]: 0.4, [mineSeries.id]: 0.7 });
    // One device counted it under two ids: both counts stand.
    const [{ total }] = await q('SELECT sum(seconds)::int AS total FROM reading_time WHERE library_id = $1 AND book_id = $2', [to, mineFile.id]);
    expect(total).toBe(120);
    expect(await q('SELECT book_id, anilist_id FROM tracker_series WHERE library_id = $1', [to])).toEqual([{ book_id: mineSeries.id, anilist_id: 5 }]);
  });

  it('keeps two cards of one file two', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const sha = newSha();
    await send(home, putBook(book({ title: 'One', fileId: await file(to, sha) })));
    const fileId = await file(from, sha);
    await send(away, putBook(book({ title: 'Two', fileId })), putBook(book({ title: 'Three', fileId })));
    await move();
    expect((await pull(home)).books).toHaveLength(2);
  });

  it('joins a book both have under one id to itself, not to the account’s other card of the file', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const sha = newSha();
    const fileId = await file(to, sha);
    const both = book({ title: 'Both', fileId });
    const other = book({ title: 'Other card', fileId });
    await send(home, putBook(both), putBook(other));
    await send(away, putBook({ ...both, fileId: await file(from, sha) }), readPut(both.id, { progress: 0.4 }));
    await move();
    const { reads } = await pull(home);
    expect(reads.map((r: { bookId: string }) => r.bookId)).toEqual([both.id]);
  });

  it('counts a file both have once, takes one the account lost, and drops no book for want of room', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const [same, lost, cover] = [newSha(), newSha(), newSha()];
    const kept = await file(to, same, 100);
    const back = await file(to, lost, 30, 'deleted');
    await q('UPDATE libraries SET used_bytes = 100, quota_bytes = 110 WHERE id = $1', [to]);
    const [b1, b2, b3] = [book({ fileId: await file(from, same, 100) }), book({ fileId: await file(from, lost, 30) }), book({ fileId: await file(from, newSha(), 500), coverId: await file(from, cover, 7, 'ready', 'cover') })];
    await q('UPDATE libraries SET used_bytes = 637 WHERE id = $1', [from]);
    await send(away, putBook(b1), putBook(b2), putBook(b3));
    await move();
    const books = (await pull(home)).books as Array<{ id: string; fileId: string; coverId: string }>;
    const fileOf = (id: string) => books.find((x) => x.id === id)?.fileId;
    expect([fileOf(b1.id), fileOf(b2.id), fileOf(b3.id)]).toEqual([kept, back, b3.fileId]);
    expect(books.find((x) => x.id === b3.id)?.coverId).toBe(b3.coverId);
    expect(await q('SELECT used_bytes::int AS n FROM libraries WHERE id = $1', [to])).toEqual([{ n: 100 + 30 + 500 + 7 }]);
    expect(await q('SELECT status FROM blobs WHERE id = $1', [back])).toEqual([{ status: 'ready' }]);
  });

  it('knows a comic kept only on the ThinkPad still is, when the account takes its file', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const sha = newSha();
    const back = await file(to, sha, 30, 'deleted');
    const comic = await file(from, sha, 30);
    await q(`UPDATE blobs SET away_since = '2026-12-01', wanted_at = '2026-11-01' WHERE id = $1`, [comic]);
    await send(away, putBook(book({ fileId: comic })));
    await move();
    expect((await pull(home)).books[0].fileId).toBe(back);
    const [row] = await q('SELECT away_since, wanted_at FROM blobs WHERE id = $1', [back]);
    expect(row).toEqual({ away_since: new Date('2026-12-01'), wanted_at: new Date('2026-11-01') });
  });

  it('brings every list id, sent again from the start, and a working login over a broken one', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const [onlyBaka, both, guessed] = [1, 2, 3].map(() => seriesBook(`mangadex:${crypto.randomUUID()}:en`));
    await send(home, putBook(both), putBook(guessed));
    await send(away, putBook(onlyBaka), putBook(both), putBook(guessed));
    const track = (lib: string, id: string, ids: Array<number | null>, sure: boolean, sent = {}) =>
      q('INSERT INTO tracker_series (library_id, book_id, anilist_id, mal_id, mangabaka_id, sure, sent) VALUES ($1, $2, $3, $4, $5, $6, $7)', [lib, id, ...ids, sure, JSON.stringify(sent)]);
    await track(from, onlyBaka.id, [null, null, 77], true, { mangabaka: { read: 3 } });
    await track(to, both.id, [1, null, null], true, { anilist: { read: 9 } });
    await track(from, both.id, [1, 2, 3], true, { anilist: { read: 5 } });
    await track(to, guessed.id, [8, null, null], false);
    await track(from, guessed.id, [9, null, null], true);
    const login = (lib: string, tracker: string, name: string, broken = false) =>
      q(`INSERT INTO tracker_links (library_id, tracker, user_name, access_sealed, broken_at) VALUES ($1, $2, $3, 'x', CASE WHEN $4 THEN now() END)`, [lib, tracker, name, broken]);
    await login(to, 'mal', 'broken', true);
    await login(from, 'mal', 'works');
    await login(to, 'anilist', 'mine');
    await login(from, 'anilist', 'theirs');
    await move();
    const rows = Object.fromEntries((await q('SELECT book_id, anilist_id, mal_id, mangabaka_id, sure, sent FROM tracker_series WHERE library_id = $1', [to])).map((r) => [r.book_id, r]));
    expect(rows[onlyBaka.id]).toMatchObject({ mangabaka_id: 77, sent: {} });
    expect(rows[both.id]).toMatchObject({ anilist_id: 1, mal_id: 2, mangabaka_id: 3, sent: { anilist: { read: 9 } } });
    expect(rows[guessed.id]).toMatchObject({ anilist_id: 9, sure: true });
    expect(await q('SELECT tracker, user_name FROM tracker_links WHERE library_id = $1 ORDER BY tracker', [to])).toEqual([{ tracker: 'anilist', user_name: 'mine' }, { tracker: 'mal', user_name: 'works' }]);
  });

  it('merges the settings, one kept by book under its id now, and both lists of shared libraries', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const url = `mangadex:${crypto.randomUUID()}:en`;
    const [mine, theirs] = [seriesBook(url), seriesBook(url)];
    const token = (lib: string) => `${lib}.abc`;
    await send(home, putBook(mine), { type: 'settings.put', prefs: { size: 20, sharedLibraries: [{ token: token('lib-1'), n: 1 }] } });
    await send(away, putBook(theirs), { type: 'settings.put', prefs: { size: 12, theme: 'dark', perBook: { [theirs.id]: 'x' }, sharedLibraries: [{ token: token('lib-1'), n: 2 }, { token: token('lib-2'), n: 1 }, { token: token(to), n: 3 }, { token: token('lib-4'), n: 4 }] } });
    await move();
    const { settings } = await pull(home);
    expect(settings).toEqual({ size: 20, theme: 'dark', perBook: { [mine.id]: 'x' }, sharedLibraries: [{ token: token('lib-1'), n: 1 }, { token: token('lib-2') }, { token: token('lib-4'), n: 4 }] });
    expect(await q('SELECT 1 FROM library_settings WHERE library_id = $1', [from])).toEqual([]);
  });

  it('brings the sources added and turned off, as many as a library may have, one always on', async () => {
    const { away, to, from, move } = await twoLibraries();
    await send(away, putBook(book()));
    const many = Array.from({ length: MOST_EXTENSIONS + 3 }, (_, i) => `test.move.${i}`);
    for (const pkg of many) await extension(pkg);
    for (const pkg of many.slice(0, MOST_EXTENSIONS - 2)) await q('INSERT INTO library_extensions (library_id, pkg) VALUES ($1, $2)', [to, pkg]);
    for (const pkg of many.slice(MOST_EXTENSIONS - 4)) await q('INSERT INTO library_extensions (library_id, pkg) VALUES ($1, $2)', [from, pkg]);
    await q(`INSERT INTO library_sources_off (library_id, pkg) VALUES ($1, 'mangadex')`, [from]);
    await move();
    expect((await q('SELECT count(*)::int AS n FROM library_extensions WHERE library_id = $1', [to]))[0].n).toBe(MOST_EXTENSIONS);
    expect(await q('SELECT pkg FROM library_sources_off WHERE library_id = $1', [to])).toEqual([{ pkg: 'mangadex' }]);
  });

  it('leaves a source on when both lists of those off would turn off every one', async () => {
    const { away, to, from, move } = await twoLibraries();
    await send(away, putBook(book()));
    const core = (await q('SELECT pkg FROM extensions WHERE core')).map((r) => r.pkg as string);
    for (const pkg of core) await q('INSERT INTO library_sources_off (library_id, pkg) VALUES ($1, $2)', [to, pkg]);
    await q(`INSERT INTO library_sources_off (library_id, pkg) VALUES ($1, 'mangadex')`, [from]);
    await move();
    expect(await q(`SELECT 1 FROM library_sources_off WHERE library_id = $1 AND pkg = 'mangadex'`, [to])).toEqual([]);
  });

  it('keeps a yes the reader was given, asks again for one they gave, and copies follow', async () => {
    const { away, to, from, move } = await twoLibraries();
    await send(away, putBook(book()));
    const [open, copy, asker, theirCopy, saved] = await Promise.all([0, 1, 2, 3, 4].map(async () => (await registered()).libraryId));
    await q('UPDATE libraries SET public_at = now() WHERE id = ANY($1)', [[open, from]]);
    await q('UPDATE libraries SET copy_of = $2 WHERE id = $1', [saved, from]);
    await q('INSERT INTO copied_books (copy_id, book_id) VALUES ($1, $2)', [from, 'from-public']);
    const grant = (lib: string, copyId: string, by: string, state: string) => q('INSERT INTO library_grants (id, library_id, copy_id, asker_id, state) VALUES ($1, $2, $3, $4, $5)', [crypto.randomUUID(), lib, copyId, by, state]);
    await grant(open, copy, from, 'given');
    await grant(open, copy, to, 'refused');
    await grant(from, theirCopy, asker, 'given');
    await move();
    expect(await q('SELECT asker_id, state FROM library_grants WHERE library_id = $1', [open])).toEqual([{ asker_id: to, state: 'given' }]);
    // The account's library isn't in Public: the yes ends, and never opens it.
    expect(await q('SELECT library_id, state FROM library_grants WHERE asker_id = $1', [asker])).toEqual([{ library_id: to, state: 'taken' }]);
    expect(await q('SELECT copy_of FROM libraries WHERE id = $1', [saved])).toEqual([{ copy_of: to }]);
    expect(await q('SELECT copy_id FROM copied_books WHERE book_id = $1 AND copy_id = ANY($2)', ['from-public', [from, to]])).toEqual([{ copy_id: to }]);
  });

  it('brings what was asked for and heard, each once, and the notes already seen', async () => {
    const { away, to, from, move } = await twoLibraries();
    await send(away, putBook(book()));
    for (const lib of [to, from]) {
      await q(`INSERT INTO tracker_asks (library_id, key, name) VALUES ($1, 'kitsu', 'Kitsu')`, [lib]);
    }
    await q(`INSERT INTO language_asks (library_id, key, name) VALUES ($1, 'latin', 'Latin')`, [from]);
    await q(`INSERT INTO page_panel_offers (library_id, chapter, n, round, data, network) VALUES ($1, 'md:moved', 1, 7, '{}', 'home-1')`, [from]);
    await q(`INSERT INTO news_seen (who, note) VALUES ('lib:' || $1, 'note-1')`, [from]);
    await q(`INSERT INTO feedback (kind, body, library_id) VALUES ('idea', 'More', $1)`, [from]);
    await move();
    const count = async (table: string) => (await q(`SELECT count(*)::int AS n FROM ${table} WHERE library_id = $1`, [to]))[0].n;
    expect([await count('tracker_asks'), await count('language_asks'), await count('feedback')]).toEqual([1, 1, 1]);
    expect(await q('SELECT network FROM page_panel_offers WHERE library_id = $1', [to])).toEqual([{ network: 'home-1' }]);
    expect(await q(`SELECT note FROM news_seen WHERE who = 'lib:' || $1`, [to])).toEqual([{ note: 'note-1' }]);
  });

  it('reaches a device that has the account already, in its next pull', async () => {
    const { home, away, move } = await twoLibraries();
    const both = book();
    await send(home, putBook(both));
    const { rev } = await pull(home);
    await send(away, putBook(both), putBook(book({ title: 'New' })), readPut(both.id, { progress: 0.9 }));
    await move();
    const next = await pull(home, rev);
    expect(next.books).toHaveLength(2);
    expect(next.reads).toHaveLength(1);
  });

  it('changes nothing when it’s asked twice, and undoes everything when it stops half way', async () => {
    const { home, away, to, from, move } = await twoLibraries();
    const b = book({ title: 'Once' });
    await send(away, putBook(b), readPut(b.id, { progress: 0.5 }));
    const [{ owner }] = await q('SELECT owner_account_id AS owner FROM libraries WHERE id = $1', [to]);
    // The last step fails: nothing moved.
    const connect = primary.pool.connect.bind(primary.pool);
    const pool = { connect: async () => {
      const c = await connect();
      const query = c.query.bind(c);
      return { query: (text: string, values?: unknown[]) => (text.includes('DELETE FROM sync_clients') ? Promise.reject(new Error('stopped')) : query(text, values)), release: () => c.release() };
    } };
    await expect(moveLibrary(pool as never, from, to, owner)).rejects.toThrow('stopped');
    expect((await pull(home)).books).toEqual([]);
    expect((await pull(away)).books).toHaveLength(1);

    // Not into a library that isn't that account's.
    await expect(moveLibrary(primary.pool, from, to, 'someone')).rejects.toMatchObject({ code: 'try_again' });

    await move();
    const before = await pull(home);
    await moveLibrary(primary.pool, from, to, owner);
    expect(await pull(home)).toEqual(before);
    // Nor one that became another account's as it was asked for.
    const other = await twoLibraries();
    const [{ theirs }] = await q('SELECT owner_account_id AS theirs FROM libraries WHERE id = $1', [other.to]);
    await q('UPDATE libraries SET owner_account_id = NULL WHERE id = $1', [other.to]);
    await q('UPDATE libraries SET owner_account_id = $2 WHERE id = $1', [other.from, theirs]);
    await expect(moveLibrary(primary.pool, other.from, to, owner)).rejects.toMatchObject({ code: 'try_again' });
    // Someone else's account never gets it.
    await expect(moveLibrary(primary.pool, from, to, 'someone')).rejects.toMatchObject({ code: 'try_again' });
  });
});
