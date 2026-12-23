import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMIC_HOME_DAYS } from '@breader/shared';
import { makeComicsBack, moveComicsHome } from '../src/jobs/comics.ts';
import { repairStorage } from '../src/jobs/repair.ts';
import { HOME_MACHINE } from '../src/lib/away.ts';
import type { Storage } from '../src/lib/storage.ts';
import { makeFileMirror } from '../src/mirror/files.ts';
import { sayUp } from '../src/mirror/standby.ts';
import { book, browser, deps, env, mirror, primary, push, registered } from './helpers.ts';

/*
 * Comics nobody opened for a while are kept only on the ThinkPad, and come back to R2 when one is
 * opened (jobs/comics.ts, lib/away.ts).
 */

const CBZ = 'application/vnd.comicbook+zip';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const q = (sql: string, params: unknown[] = []) => primary.pool.query(sql, params);
type Reader = Awaited<ReturnType<typeof registered>>['b'];

let dir = '';
let files: { primary: typeof primary.pool; storage: Storage; filesDir: string };
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'breader-comics-'));
  files = { primary: primary.pool, storage: deps.storage, filesDir: dir };
});
afterAll(() => rm(dir, { recursive: true, force: true }));
beforeEach(async () => {
  await sayUp(primary.pool, HOME_MACHINE);
});

async function upload(b: Reader, body: Buffer, mime = CBZ): Promise<string> {
  const ask = await b.post('/v1/uploads', { sha256: sha(body), size: body.length, mime, kind: 'book' });
  await fetch(ask.body.upload.url, { method: 'PUT', headers: ask.body.upload.headers, body });
  const done = await b.post(`/v1/uploads/${ask.body.fileId}/complete`);
  expect(done.body.status).toBe('ready');
  return ask.body.fileId;
}

const rowOf = async (id: string) => (await q('SELECT * FROM blobs WHERE id = $1', [id])).rows[0];
const isAway = async (id: string) => (await rowOf(id)).away_since !== null;
const inStore = async (id: string) => (await deps.storage.head((await rowOf(id)).r2_key)) !== null;

/** The ThinkPad's copy of a file, as mirror/files.ts keeps it. */
async function keepCopy(id: string, body: Buffer) {
  const path = join(dir, (await rowOf(id)).r2_key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  return path;
}

/** Makes a file, and every book on it, untouched for this many days. */
async function untouched(id: string, days: number) {
  await q(`UPDATE blobs SET created_at = now() - make_interval(days => $2), ready_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
  await q(
    `UPDATE reading_states r SET read_at = now() - make_interval(days => $2) FROM library_items i
     WHERE i.file_id = $1 AND r.library_id = i.library_id AND r.book_id = i.book_id`,
    [id, days],
  );
  await q(`UPDATE library_items SET added_at = now() - make_interval(days => $2), last_opened = now() - make_interval(days => $2) WHERE file_id = $1`, [id, days]);
}

const OLD = COMIC_HOME_DAYS + 1;

/** A reader's comic in R2, with the ThinkPad's copy, untouched for `days`. */
async function comic({ days = OLD, mime = CBZ, shared = false } = {}) {
  const { b, key, libraryId } = await registered();
  const body = Buffer.from(`pages ${Math.random()}`);
  const id = await upload(b, body, mime);
  const card = book({ format: mime === CBZ ? 'CBZ' : 'EPUB', fileId: id, shared });
  expect((await b.post('/v1/sync/push', push('c', { type: 'book.put', book: card }))).body.rejected).toEqual([]);
  const path = await keepCopy(id, body);
  await untouched(id, days);
  return { b, key, libraryId, id, body, card, path };
}

/** The bytes behind a signed link. */
const bytesAt = async (url: string) => Buffer.from(await (await fetch(url)).arrayBuffer());

describe('a comic nobody opened for a while', () => {
  it('leaves R2, and comes back whole once it’s opened', async () => {
    const { b, id, body } = await comic();
    const out = await moveComicsHome(files);
    expect(out.moved).toBeGreaterThanOrEqual(1);
    expect(out.bytes).toBeGreaterThanOrEqual(body.length);
    expect(await isAway(id)).toBe(true);
    expect(await inStore(id)).toBe(false);

    // Opened: on its way, however often it's asked for.
    const first = await b.get(`/v1/files/${id}/link`);
    expect(first).toMatchObject({ status: 409, body: { code: 'coming_back' } });
    const { version } = await rowOf(id);
    expect((await b.get(`/v1/files/${id}`)).body.code).toBe('coming_back');
    expect((await rowOf(id)).version).toBe(version);

    await makeComicsBack(files)();
    await vi.waitFor(async () => expect(await isAway(id)).toBe(false), 5_000);
    const link = await b.get(`/v1/files/${id}/link`);
    expect(link.status).toBe(200);
    expect((await bytesAt(link.body.url)).equals(body)).toBe(true);

    // It stays for as long again, though its book still says it was opened long ago.
    await moveComicsHome(files);
    expect(await inStore(id)).toBe(true);
    await q(`UPDATE blobs SET wanted_at = now() - make_interval(days => $2) WHERE id = $1`, [id, OLD]);
    await moveComicsHome(files);
    expect(await inStore(id)).toBe(false);
    // And opened again, it comes back again.
    expect((await b.get(`/v1/files/${id}/link`)).body.code).toBe('coming_back');
    await makeComicsBack(files)();
    await vi.waitFor(async () => expect(await isAway(id)).toBe(false), 5_000);
    expect(await inStore(id)).toBe(true);
  });

  it('isn’t brought back until someone asks', async () => {
    const { id } = await comic();
    await moveComicsHome(files);
    const put = vi.fn(deps.storage.put);
    await makeComicsBack({ ...files, storage: { ...deps.storage, put } })();
    expect(put).not.toHaveBeenCalled();
    expect(await isAway(id)).toBe(true);
  });

  it('says the ThinkPad can’t be reached when it’s off, and comes back once it’s on', async () => {
    const { b, id } = await comic();
    await moveComicsHome(files);
    await q('DELETE FROM worker_seen WHERE machine = $1', [HOME_MACHINE]);
    expect(await b.get(`/v1/files/${id}/link`)).toMatchObject({ status: 409, body: { code: 'home_away' } });
    await makeComicsBack(files)();
    await vi.waitFor(async () => expect(await isAway(id)).toBe(false), 5_000);
  });

  it('comes back for a reader of a shared library with no library of their own', async () => {
    const { key, id, body } = await comic({ shared: true });
    await moveComicsHome(files);
    const visitor = browser();
    const { token } = (await visitor.post('/v1/shared/open', { key })).body;
    expect((await visitor.post('/v1/shared/link', { token, fileId: id })).body.code).toBe('coming_back');
    await makeComicsBack(files)();
    await vi.waitFor(async () => expect(await isAway(id)).toBe(false), 5_000);
    const link = await visitor.post('/v1/shared/link', { token, fileId: id });
    expect((await bytesAt(link.body.url)).equals(body)).toBe(true);
  });

  it('is never told to someone who can’t read it', async () => {
    const { id } = await comic();
    await moveComicsHome(files);
    const { b: stranger } = await registered();
    expect((await stranger.get(`/v1/files/${id}/link`)).status).toBe(404);
    expect((await rowOf(id)).wanted_at).toBeNull();
  });
});

describe('a file stays in R2', () => {
  const stays = async (id: string) => {
    await moveComicsHome(files);
    expect(await isAway(id)).toBe(false);
    expect(await inStore(id)).toBe(true);
  };

  it('when its comic was opened, read, added or uploaded lately', async () => {
    await stays((await comic({ days: COMIC_HOME_DAYS - 1 })).id);
    for (const lately of ['last_opened', 'added_at']) {
      const { id } = await comic();
      await q(`UPDATE library_items SET ${lately} = now() - interval '1 day' WHERE file_id = $1`, [id]);
      await stays(id);
    }
    for (const lately of ['created_at', 'ready_at']) {
      const { id } = await comic();
      await q(`UPDATE blobs SET ${lately} = now() - interval '1 day' WHERE id = $1`, [id]);
      await stays(id);
    }
    const { id, libraryId, card } = await comic();
    await q(
      `INSERT INTO reading_states (library_id, book_id, read_at, rev) VALUES ($1, $2, now() - interval '1 day', 1)
       ON CONFLICT (library_id, book_id) DO UPDATE SET read_at = EXCLUDED.read_at`,
      [libraryId, card.id],
    );
    await stays(id);
  });

  it('when a copy of its comic in another library was opened lately', async () => {
    const { id, card } = await comic({ shared: true });
    const { b: other } = await registered();
    const copy = { ...card, id: crypto.randomUUID(), origin: card.id, shared: false, addedAt: Date.now(), lastOpened: Date.now() };
    expect((await other.post('/v1/sync/push', push('o', { type: 'book.put', book: copy }))).body.rejected).toEqual([]);
    await stays(id);
  });

  it('when it isn’t a comic', async () => {
    await stays((await comic({ mime: 'application/epub+zip' })).id);
  });

  it('when another live row stores its file under the same key', async () => {
    const { id } = await comic();
    const twin = crypto.randomUUID();
    await q(
      `INSERT INTO blobs (id, sha256, size, mime, kind, r2_key, status, created_at, ready_at)
       SELECT $2, sha256, size, mime, kind, r2_key, status, now(), now() FROM blobs WHERE id = $1`,
      [id, twin],
    );
    await stays(id);
    await q('DELETE FROM blobs WHERE id = $1', [twin]);
  });

  it('when the ThinkPad has no whole copy of it', async () => {
    const missing = await comic();
    await rm(missing.path);
    const spoilt = await comic();
    const wrong = Buffer.from(spoilt.body);
    wrong[0] ^= 1;
    await writeFile(spoilt.path, wrong);
    const out = await moveComicsHome(files);
    expect(out.notCopied).toBeGreaterThanOrEqual(2);
    for (const { id } of [missing, spoilt]) {
      expect(await isAway(id)).toBe(false);
      expect(await inStore(id)).toBe(true);
    }
  });

  it('when taking it out goes wrong halfway', async () => {
    const { id, body } = await comic();
    const { r2_key } = await rowOf(id);
    const remove = async (key: string) => {
      await deps.storage.remove(key);
      if (key === r2_key) throw new Error('no answer');
    };
    await expect(moveComicsHome({ ...files, storage: { ...deps.storage, remove } })).rejects.toThrow('no answer');
    expect(await isAway(id)).toBe(false);
    expect((await deps.storage.read(r2_key))?.equals(body)).toBe(true);
    await q('UPDATE blobs SET created_at = now() WHERE id = $1', [id]);
  });
});

describe('a comic on its way back', () => {
  it('goes up once, and is tried again later when it couldn’t', async () => {
    const { b, id, body, path } = await comic();
    await moveComicsHome(files);
    await b.get(`/v1/files/${id}/link`);
    await rm(path);
    const put = vi.fn(deps.storage.put);
    const look = makeComicsBack({ ...files, storage: { ...deps.storage, put } }, 300);
    await Promise.all([look(), look()]);
    await look();
    const tries = () => put.mock.calls.filter(([key]) => path.endsWith(key)).length;
    // No copy to send, so nothing went up; a spoilt one R2 refuses.
    expect(tries()).toBe(0);
    const spoilt = Buffer.from(body);
    spoilt[0] ^= 1;
    await keepCopy(id, spoilt);
    await vi.waitFor(async () => {
      await Promise.all([look(), look()]);
      expect(tries()).toBe(1);
    }, { timeout: 5_000, interval: 50 });
    expect(await isAway(id)).toBe(true);
    expect(await inStore(id)).toBe(false);

    await keepCopy(id, body);
    await vi.waitFor(async () => {
      await look();
      expect(await isAway(id)).toBe(false);
    }, { timeout: 5_000, interval: 50 });
    expect(tries()).toBe(2);
    expect(await inStore(id)).toBe(true);
  });

  it('leaves nothing in R2 when it was deleted meanwhile', async () => {
    const { b, id } = await comic();
    await moveComicsHome(files);
    await b.get(`/v1/files/${id}/link`);
    const put: Storage['put'] = async (...args) => {
      await q(`UPDATE blobs SET status = 'deleted' WHERE id = $1`, [id]);
      await deps.storage.put(...args);
    };
    const remove = vi.fn(deps.storage.remove);
    await makeComicsBack({ ...files, storage: { ...deps.storage, put, remove } })();
    await vi.waitFor(() => expect(remove).toHaveBeenCalled(), 5_000);
    await vi.waitFor(async () => expect(await inStore(id)).toBe(false), 5_000);
  });
});

describe('a comic kept only on the ThinkPad', () => {
  it('is counted apart from what R2 holds on the admin page', async () => {
    const homeFiles = async () => {
      const { body } = await browser().get('/admin/status', { authorization: `Bearer ${env.ADMIN_TOKEN}` });
      const home = body.files.byStatus.find((f: { status: string }) => f.status === 'home');
      return home?.files ?? 0;
    };
    const { id } = await comic();
    const before = await homeFiles();
    await moveComicsHome(files);
    expect(await isAway(id)).toBe(true);
    expect(await homeFiles()).toBe(before + 1);
  });

  /** The ThinkPad's database has the row too. */
  const feed = async (id: string) => {
    await mirror.pool.query('DELETE FROM blobs WHERE id = $1', [id]);
    await mirror.pool.query('INSERT INTO blobs SELECT * FROM jsonb_populate_record(NULL::blobs, $1::jsonb)', [
      (await q('SELECT to_jsonb(b) - \'owner_library_id\' AS r FROM blobs b WHERE id = $1', [id])).rows[0].r,
    ]);
  };

  it('isn’t missing from R2 for the daily check, unless the ThinkPad lost it', async () => {
    const { id, path } = await comic();
    await feed(id);
    await moveComicsHome(files);
    const check = () => repairStorage({ mirror: mirror.pool, primary: primary.pool, storage: deps.storage, filesDir: dir });
    try {
      expect((await check()).restored).toBe(0);
      expect(await inStore(id)).toBe(false);
      await rm(path);
      await expect(check()).rejects.toThrow(/missing from R2/);
    } finally {
      await mirror.pool.query('DELETE FROM blobs WHERE id = $1', [id]);
      await q(`UPDATE blobs SET status = 'deleted' WHERE id = $1`, [id]);
    }
  });

  it('is never fetched from R2, nor its copy deleted while a live row still needs it', async () => {
    const { id, path } = await comic();
    await moveComicsHome(files);
    const get = vi.fn(deps.storage.get);
    const copies = makeFileMirror({ ...deps.storage, get }, dir, primary.pool);
    const settled = () => vi.waitFor(() => expect(copies.pending()).toBe(0), 5_000);
    const there = () => stat(path).then(() => true, () => false);
    const row = await rowOf(id);

    copies.enqueue({ ...row, size: Number(row.size) + 1 });
    await settled();
    expect(get).not.toHaveBeenCalled();
    // A library moved into an account leaves a deleted row behind on the same file.
    copies.enqueue({ ...row, id: crypto.randomUUID(), status: 'deleted' });
    await settled();
    expect(await there()).toBe(true);

    await q(`UPDATE blobs SET status = 'deleted' WHERE id = $1`, [id]);
    copies.enqueue(await rowOf(id));
    await settled();
    expect(await there()).toBe(false);
  });

  it('is in R2 again when a reader adds it anew after it was deleted', async () => {
    const { b, id, body } = await comic();
    await moveComicsHome(files);
    await q(`UPDATE blobs SET status = 'deleted' WHERE id = $1`, [id]);
    expect(await upload(b, body)).toBe(id);
    expect((await b.get(`/v1/files/${id}/link`)).status).toBe(200);
  });
});
