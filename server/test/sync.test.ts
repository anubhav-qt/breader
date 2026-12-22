import { describe, expect, it, vi } from 'vitest';
import { book, primary, push, registered } from './helpers.ts';

describe('sync', () => {
  it('applies a batch under one new rev and pulls it back', async () => {
    const { b } = await registered();
    const a = book({ title: 'Emma' });
    const r = await b.post(
      '/v1/sync/push',
      push(
        'client-one',
        { type: 'book.put', book: a },
        { type: 'read.put', bookId: a.id, read: { pos: { section: 3, block: 12, offset: 40 }, progress: 0.31, line: 'A line.', lastOpened: Date.now() - 1000 } },
        { type: 'edit.put', bookId: a.id, edit: { title: 'Emma (annotated)', favorite: true } },
        { type: 'settings.put', prefs: { theme: 'night', style: 'book' } },
      ),
    );
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ rev: 1, rejected: [] });

    const p = await b.get('/v1/sync/pull?since=0');
    expect(p.body.rev).toBe(1);
    expect(p.body.books).toHaveLength(1);
    expect(p.body.books[0]).toMatchObject({ id: a.id, title: 'Emma', edit: { title: 'Emma (annotated)', color: null, favorite: true }, removedAt: null });
    expect(p.body.reads[0]).toMatchObject({ bookId: a.id, read: { pos: { section: 3, block: 12, offset: 40 }, progress: 0.31 } });
    expect(p.body.settings).toEqual({ theme: 'night', style: 'book' });

    expect((await b.get('/v1/sync/pull?since=1')).body).toEqual({ rev: 1, books: [], reads: [], settings: null, timeline: expect.any(String), lapsed: [] });
  });

  it('answers a browser already up to date in one trip, with no transaction', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    const transaction = vi.spyOn(primary.db, 'transaction');
    try {
      const behind = await b.get('/v1/sync/pull?since=0');
      expect(transaction).toHaveBeenCalledTimes(1);
      const same = await b.get(`/v1/sync/pull?since=${behind.body.rev}`);
      expect(same.body).toEqual({ rev: behind.body.rev, books: [], reads: [], settings: null, timeline: behind.body.timeline, lapsed: [] });
      expect(transaction).toHaveBeenCalledTimes(1);
    } finally {
      transaction.mockRestore();
    }
  });

  it('ignores a retried push', async () => {
    const { b } = await registered();
    const body = push('client-retry', { type: 'book.put', book: book() });
    const first = await b.post('/v1/sync/push', body);
    const again = await b.post('/v1/sync/push', body);
    expect(again.body).toEqual({ rev: first.body.rev, lastMutationId: first.body.lastMutationId, rejected: [], timeline: first.body.timeline });
    expect((await b.get('/v1/me')).body.library.rev).toBe(1);
  });

  it('keeps the most recent reading session, capped at the server’s clock', async () => {
    const { b } = await registered();
    const a = book();
    const read = (progress: number, lastOpened: number) => ({ type: 'read.put', bookId: a.id, read: { progress, line: '', lastOpened } });
    await b.post('/v1/sync/push', push('c1', { type: 'book.put', book: a }, read(0.5, Date.now() - 1000)));
    await b.post('/v1/sync/push', push('c2', read(0.2, Date.now() - 60_000))); // an older session arrives late
    expect((await b.get('/v1/sync/pull?since=0')).body.reads[0].read.progress).toBe(0.5);

    await b.post('/v1/sync/push', push('c2', read(0.9, Date.now() + 86_400_000))); // a clock a day fast
    const after = (await b.get('/v1/sync/pull?since=0')).body.reads[0].read;
    expect(after.progress).toBe(0.9);
    expect(after.lastOpened).toBeLessThanOrEqual(Date.now());
    // …so it can't block honest sessions from a correct clock for the next day.
    await b.post('/v1/sync/push', push('c1', read(0.95, Date.now() + 5)));
    expect((await b.get('/v1/sync/pull?since=0')).body.reads[0].read.progress).toBe(0.95);
  });

  it('only moves the read mark forward, or on to a new reading', async () => {
    const { b } = await registered();
    const a = book();
    const mark = (progress: number, n?: number) => ({ pos: { section: Math.floor(progress * 10), block: 0, offset: 0 }, progress, line: `At ${progress}`, ...(n ? { n } : {}) });
    const read = (id: string, progress: number, m: ReturnType<typeof mark>, lastOpened = Date.now()) =>
      push(id, { type: 'read.put', bookId: a.id, read: { progress, line: '', lastOpened, mark: m } });
    const pulled = async () => (await b.get('/v1/sync/pull?since=0')).body.reads[0].read;

    await b.post('/v1/sync/push', push('m0', { type: 'book.put', book: a }));
    await b.post('/v1/sync/push', read('m1', 0.3, mark(0.3)));
    // A jump ahead to look: the place moves, the mark stays.
    await b.post('/v1/sync/push', read('m2', 0.9, mark(0.3)));
    expect(await pulled()).toMatchObject({ progress: 0.9, mark: mark(0.3) });
    // Another device, newer, whose mark is behind: its place wins, the mark doesn't go back.
    await b.post('/v1/sync/push', read('m3', 0.2, mark(0.2), Date.now() + 1));
    expect(await pulled()).toMatchObject({ progress: 0.2, mark: mark(0.3) });
    // An older session further in still carries the mark on.
    await b.post('/v1/sync/push', read('m4', 0.4, mark(0.4), Date.now() - 60_000));
    expect(await pulled()).toMatchObject({ progress: 0.2, mark: mark(0.4) });
    // Read again from the start: the new reading wins though it's not as far in.
    await b.post('/v1/sync/push', read('m5', 0.05, mark(0.05, 1), Date.now() + 2));
    expect((await pulled()).mark).toEqual(mark(0.05, 1));
  });

  it('merges card edits field by field', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('laptop', { type: 'book.put', book: a }));
    await b.post('/v1/sync/push', push('laptop', { type: 'edit.put', bookId: a.id, edit: { title: 'Renamed' } }));
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { color: 'teal' } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).toEqual({ title: 'Renamed', color: 'teal', favorite: false, series: null, seriesIndex: null, genre: null, ai: false });
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { title: null } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit.title).toBeNull();
    // The AI switch rides with the edits, and another device's rename leaves it alone.
    await b.post('/v1/sync/push', push('laptop', { type: 'edit.put', bookId: a.id, edit: { ai: true } }));
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { title: 'Again' } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).toMatchObject({ title: 'Again', ai: true });
  });

  it('keeps where a series is on the reader’s list, set apart from the other edits, and clears it', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('laptop', { type: 'book.put', book: a }));
    await b.post('/v1/sync/push', push('laptop', { type: 'edit.put', bookId: a.id, edit: { status: 'planning' } }));
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { title: 'Renamed' } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).toMatchObject({ title: 'Renamed', status: 'planning' });
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { status: null } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).not.toHaveProperty('status');
    const bad = await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { status: 'watching' } }));
    expect(bad.body.rejected).toHaveLength(1);
  });

  it('keeps a series off the reader’s trackers when told, and sends it again once cleared', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('laptop', { type: 'book.put', book: a }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).not.toHaveProperty('track');
    await b.post('/v1/sync/push', push('laptop', { type: 'edit.put', bookId: a.id, edit: { track: false } }));
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { title: 'Renamed' } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).toMatchObject({ title: 'Renamed', track: false });
    await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { track: null } }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].edit).not.toHaveProperty('track');
    const bad = await b.post('/v1/sync/push', push('phone', { type: 'edit.put', bookId: a.id, edit: { track: 'no' } }));
    expect(bad.body.rejected).toHaveLength(1);
  });

  it('removes with a tombstone, so Undo works across browsers', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: a }));
    const removed = await b.post('/v1/sync/push', push('c', { type: 'book.remove', bookId: a.id }));
    const p = await b.get(`/v1/sync/pull?since=${removed.body.rev - 1}`);
    expect(p.body.books[0].removedAt).toBeGreaterThan(0);
    await b.post('/v1/sync/push', push('c', { type: 'book.restore', bookId: a.id }));
    expect((await b.get('/v1/sync/pull?since=0')).body.books[0].removedAt).toBeNull();
  });

  it('rejects a bad change without losing the rest of the batch', async () => {
    const { b } = await registered();
    const a = book();
    const r = await b.post(
      '/v1/sync/push',
      push('c', { type: 'edit.put', bookId: 'nope', edit: { favorite: true } }, { type: 'book.put', book: a }, { type: 'book.files', bookId: a.id, fileId: 'not-a-file' }),
    );
    expect(r.body.rejected.map((x: { code: string }) => x.code)).toEqual(['not_found', 'file_missing']);
    expect((await b.get('/v1/sync/pull?since=0')).body.books.map((x: { id: string }) => x.id)).toEqual([a.id]);
  });

  it('syncs bundled samples by url, and refuses urls on uploaded books', async () => {
    const { b } = await registered();
    const r = await b.post(
      '/v1/sync/push',
      push('c', { type: 'book.put', book: book({ id: 'alice', source: 'sample', url: '/samples/alice.epub' }) }, { type: 'book.put', book: book({ url: '/samples/x.txt' }) }),
    );
    expect(r.body.rejected).toHaveLength(1);
    expect(r.body.rejected[0].code).toBe('bad_book');
  });

  it('syncs remote books by their series, without a file', async () => {
    const { b } = await registered();
    const series = 'mangadex:a1c7c817-4e59-43b7-9365-09675a149a6f';
    const r = await b.post(
      '/v1/sync/push',
      push(
        'c',
        { type: 'book.put', book: book({ id: 'md-frieren', format: 'CBZ', source: 'remote', url: series }) },
        { type: 'book.put', book: book({ id: 'md-pt', format: 'CBZ', source: 'remote', url: `${series}:pt-br` }) },
        { type: 'book.put', book: book({ source: 'remote' }) },
        { type: 'book.put', book: book({ source: 'remote', url: '/samples/alice.epub' }) },
        { type: 'book.put', book: book({ url: series }) },
        { type: 'book.put', book: book({ source: 'remote', url: series, fileId: 'f1' }) },
      ),
    );
    expect(r.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_book', 'bad_book', 'bad_book', 'bad_book']);
    const books = (await b.get('/v1/sync/pull?since=0')).body.books;
    expect(books.map((x: { id: string; source: string; url: string }) => [x.id, x.source, x.url]).sort()).toEqual([
      ['md-frieren', 'remote', series],
      ['md-pt', 'remote', `${series}:pt-br`],
    ]);
    // Anything else after the colon isn't a language.
    const odd = await b.post('/v1/sync/push', push('c2', { type: 'book.put', book: book({ source: 'remote', url: `${series}:../x` }) }));
    expect(odd.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_change']);
  });

  it('syncs a series read from one copy with others filling in its missing chapters', async () => {
    const { b } = await registered();
    const url = 'mangadex:a1c7c817-4e59-43b7-9365-09675a149a6f#9bd4c3a7-4bd4-4aa6-b2f5-0a8b7e0d0c6e|sw:42#Asura%20Scans%20%26%20Friends|sw:7';
    const long = `sw:42#${'%E3%81%82'.repeat(100)}`;
    const r = await b.post(
      '/v1/sync/push',
      push(
        'c',
        { type: 'book.put', book: book({ id: 'md-also', format: 'CBZ', source: 'remote', url }) },
        { type: 'book.put', book: book({ id: 'sw-long', format: 'CBZ', source: 'remote', url: long }) },
        { type: 'book.put', book: book({ source: 'remote', url: `${url}|` }) },
      ),
    );
    expect(r.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_change']);
    const books = (await b.get('/v1/sync/pull?since=0')).body.books;
    expect(books.map((x: { id: string; url: string }) => [x.id, x.url]).sort()).toEqual([['md-also', url], ['sw-long', long]]);
  });

  it('syncs a series on one of Breader’s Suwayomi sources by its site and address there, or its old number', async () => {
    const { b } = await registered();
    const id = 'sw:6084907896154116083:L3RpdGxlL2Rrdy1vbmUtcGllY2U';
    const r = await b.post(
      '/v1/sync/push',
      push(
        'c',
        { type: 'book.put', book: book({ id: 'sw-op', format: 'CBZ', source: 'remote', url: `${id}#official` }) },
        { type: 'book.put', book: book({ id: 'sw-42', format: 'CBZ', source: 'remote', url: 'sw:42' }) },
        { type: 'book.put', book: book({ url: id }) },
      ),
    );
    expect(r.body.rejected.map((x: { code: string }) => x.code)).toEqual(['bad_book']);
    const urls = (await b.get('/v1/sync/pull?since=0')).body.books.map((x: { url: string }) => x.url);
    expect(urls.sort()).toEqual(['sw:42', `${id}#official`]);
    const bad = ['suwayomi:42', 'sw:0', 'sw:abc', 'sw:12345678901', 'sw:', 'kg:0RVCY8NST343X', 'sw:1:a/b', 'sw:x:abc', `${id}:`, `${id}:L2NoYXB0ZXIvMQ`];
    for (const url of bad) {
      const no = await b.post('/v1/sync/push', push('c3', { type: 'book.put', book: book({ source: 'remote', url }) }));
      expect(no.body.rejected.map((x: { code: string }) => x.code), url).toEqual(['bad_change']);
    }
  });

  it('never takes a source’s series named the old way back over one named by its site and address', async () => {
    const { b } = await registered();
    const moved = 'sw:6084907896154116083:L3RpdGxlL2Rrdy1vbmUtcGllY2U#official';
    const op = book({ format: 'CBZ', source: 'remote', url: 'sw:511#official' });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: op }));
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: { ...op, url: moved } }));
    // A device that hasn't pulled since the move pushes the old one back, renamed.
    const r = await b.post('/v1/sync/push', push('d', { type: 'book.put', book: { ...op, title: 'One Piece!' } }));
    expect(r.body.rejected).toEqual([]);
    const [one] = (await b.get('/v1/sync/pull?since=0')).body.books;
    expect([one.url, one.title]).toEqual([moved, 'One Piece!']);
  });

  it('keeps libraries apart, even for the same sample ids', async () => {
    const one = await registered();
    const two = await registered();
    await one.b.post('/v1/sync/push', push('c', { type: 'book.put', book: book({ id: 'alice', source: 'sample', url: '/samples/alice.epub', title: 'Mine' }) }));
    await two.b.post('/v1/sync/push', push('c', { type: 'book.put', book: book({ id: 'alice', source: 'sample', url: '/samples/alice.epub', title: 'Theirs' }) }));
    expect((await one.b.get('/v1/sync/pull?since=0')).body.books.map((x: { title: string }) => x.title)).toEqual(['Mine']);
    expect((await two.b.get('/v1/sync/pull?since=0')).body.books.map((x: { title: string }) => x.title)).toEqual(['Theirs']);
  });

  it('validates the push body', async () => {
    const { b } = await registered();
    for (const body of [{ mutations: [{ id: 1, type: 'settings.put', prefs: {} }] }, { clientId: 'c-valid', mutations: [] }, { clientId: 'c-valid', mutations: [{ type: 'settings.put', prefs: {} }] }]) {
      const r = await b.post('/v1/sync/push', body);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('bad_request');
    }
  });

  it('rejects a change it can’t read on its own, and takes the rest of the batch', async () => {
    const { b } = await registered();
    const a = book({ title: 'Kept' });
    const r = await b.post('/v1/sync/push', {
      clientId: 'client-mixed',
      mutations: [
        { id: 1, type: 'book.put', book: { id: 'x' } },
        { id: 2, type: 'book.put', book: a },
        { id: 3, type: 'read.put', bookId: a.id, read: { progress: Number.NaN, line: '', lastOpened: 1 } },
        { id: 4, type: 'no.such.thing' },
        { id: 5, type: 'read.put', bookId: a.id, read: { progress: 0.4, line: 'Here.', lastOpened: Date.now() - 1000 } },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.lastMutationId).toBe(5);
    expect(r.body.rejected.map((x: { id: number; code: string }) => [x.id, x.code])).toEqual([[1, 'bad_change'], [3, 'bad_change'], [4, 'bad_change']]);
    const p = (await b.get('/v1/sync/pull?since=0')).body;
    expect(p.books.map((x: { title: string }) => x.title)).toEqual(['Kept']);
    expect(p.reads[0].read.progress).toBe(0.4);
  });

  it('serialises concurrent pushes so revs never repeat', async () => {
    const { b } = await registered();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => b.post('/v1/sync/push', push(`para-${i}`, { type: 'book.put', book: book() }))));
    expect(results.map((r) => r.body.rev).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await b.get('/v1/sync/pull?since=0')).body.books).toHaveLength(8);
  });

  it('runs hot-path batches in a single database query with no transaction', async () => {
    const { b, libraryId } = await registered();
    const a = book({ title: 'Dune' });
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }));

    const querySpy = vi.spyOn(primary.pool, 'query');
    const txSpy = vi.spyOn(primary.db, 'transaction');
    try {
      const r = await b.post(
        '/v1/sync/push',
        push(
          'hot',
          { type: 'read.put', bookId: a.id, read: { pos: { section: 1, block: 2, offset: 3 }, progress: 0.4, line: 'Spice.', lastOpened: Date.now() - 500, words: 500, wordsRead: 200 } },
          { type: 'time.put', bookId: a.id, day: '2026-12-07', device: 'laptop', seconds: 120 },
          { type: 'edit.put', bookId: a.id, edit: { title: '\u00A0Dune\u00A0', series: '', genre: '', adult: false, favorite: true } },
        ),
      );
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ rev: 2, rejected: [], timeline: expect.any(String) });
      expect(txSpy).not.toHaveBeenCalled();
      expect(querySpy).toHaveBeenCalledTimes(1);
    } finally {
      querySpy.mockRestore();
      txSpy.mockRestore();
    }

    const pulled = (await b.get('/v1/sync/pull?since=0')).body;
    expect(pulled.books[0].edit).toMatchObject({ title: 'Dune', series: '', genre: '', adult: false, favorite: true });
    expect(pulled.reads[0].read).toMatchObject({ progress: 0.4, words: 500, wordsRead: 200 });
    const timeRow = await primary.pool.query('SELECT seconds FROM reading_time WHERE library_id = $1 AND book_id = $2', [libraryId, a.id]);
    expect(timeRow.rows[0].seconds).toBe(120);
    // Monotonic time.put ignores smaller count arriving late, and raises on a larger count.
    await b.post('/v1/sync/push', push('hot', { type: 'time.put', bookId: a.id, day: '2026-12-07', device: 'laptop', seconds: 60 }));
    const afterTime = await primary.pool.query('SELECT seconds FROM reading_time WHERE library_id = $1 AND book_id = $2', [libraryId, a.id]);
    expect(afterTime.rows[0].seconds).toBe(120);
    await b.post('/v1/sync/push', push('hot', { type: 'time.put', bookId: a.id, day: '2026-12-07', device: 'laptop', seconds: 180 }));
    const raisedTime = await primary.pool.query('SELECT seconds FROM reading_time WHERE library_id = $1 AND book_id = $2', [libraryId, a.id]);
    expect(raisedTime.rows[0].seconds).toBe(180);
  });

  it('ignores duplicate mutation ids on the hot path without bumping rev', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }));
    const body = push('hot-retry', { type: 'read.put', bookId: a.id, read: { progress: 0.25, line: 'Start.', lastOpened: Date.now() - 100 } });
    const first = await b.post('/v1/sync/push', body);
    const second = await b.post('/v1/sync/push', body);
    expect(first.body.rev).toBe(2);
    expect(second.body).toEqual(first.body);
    expect((await b.get('/v1/me')).body.library.rev).toBe(2);
  });

  it('handles mixed valid and rejected changes and all-rejected batches on the hot path', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }));

    const mixed = await b.post('/v1/sync/push', {
      clientId: 'client-hot-mix',
      mutations: [
        { id: 3, type: 'read.put', bookId: a.id, read: { progress: 0.5, line: 'Mid.', lastOpened: Date.now() - 100 } },
        { id: 1, type: 'edit.put', bookId: 'missing-book', edit: { favorite: true } },
        { id: 2, type: 'no.such.type' },
      ],
    });
    expect(mixed.status).toBe(200);
    expect(mixed.body.rev).toBe(2);
    expect(mixed.body.lastMutationId).toBe(3);
    expect(mixed.body.rejected.map((x: { id: number; code: string }) => [x.id, x.code])).toEqual([[1, 'not_found'], [2, 'bad_change']]);

    const allBad = await b.post('/v1/sync/push', {
      clientId: 'client-hot-mix',
      mutations: [
        { id: 4, type: 'edit.put', bookId: 'missing-book', edit: { color: 'blue' } },
      ],
    });
    expect(allBad.status).toBe(200);
    expect(allBad.body.rev).toBe(2);
    expect(allBad.body.lastMutationId).toBe(4);
    expect(allBad.body.rejected).toHaveLength(1);
  });

  it('keeps monotonic wordsRead, mark, and words when an older readAt arrives on the hot path', async () => {
    const { b } = await registered();
    const a = book();
    const now = Date.now();
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }));
    await b.post(
      '/v1/sync/push',
      push('d1', {
        type: 'read.put',
        bookId: a.id,
        read: {
          pos: { section: 2, block: 0, offset: 0 },
          progress: 0.2,
          line: 'Newer place.',
          lastOpened: now - 1000,
          words: 1000,
          wordsRead: 200,
          mark: { pos: { section: 2, block: 0, offset: 0 }, progress: 0.2, line: 'M2' },
        },
      }),
    );
    // Older readAt with higher wordsRead and further mark: place stays, wordsRead and mark advance.
    await b.post(
      '/v1/sync/push',
      push('d2', {
        type: 'read.put',
        bookId: a.id,
        read: {
          pos: { section: 6, block: 0, offset: 0 },
          progress: 0.6,
          line: 'Older place.',
          lastOpened: now - 60_000,
          words: 9999,
          wordsRead: 600,
          mark: { pos: { section: 6, block: 0, offset: 0 }, progress: 0.6, line: 'M6' },
        },
      }),
    );
    const mid = (await b.get('/v1/sync/pull?since=0')).body.reads[0].read;
    expect(mid.progress).toBe(0.2);
    expect(mid.line).toBe('Newer place.');
    expect(mid.words).toBe(1000);
    expect(mid.wordsRead).toBe(600);
    expect(mid.mark.progress).toBe(0.6);

    // Newer readAt omitting words preserves previous words and never drops wordsRead.
    await b.post(
      '/v1/sync/push',
      push('d1', {
        type: 'read.put',
        bookId: a.id,
        read: { progress: 0.3, line: 'Later.', lastOpened: now - 100, wordsRead: 100 },
      }),
    );
    const end = (await b.get('/v1/sync/pull?since=0')).body.reads[0].read;
    expect(end.progress).toBe(0.3);
    expect(end.words).toBe(1000);
    expect(end.wordsRead).toBe(600);
    expect(end.pos).toBeUndefined();
  });

  it('rejects stale keyEpoch, disabled key, and retired library with 401 on the hot path', async () => {
    for (const sqlUpdate of [
      'UPDATE libraries SET key_epoch = key_epoch + 1 WHERE id = $1',
      'UPDATE libraries SET key_enabled = false WHERE id = $1',
      'UPDATE libraries SET retired_at = now() WHERE id = $1',
    ]) {
      const { b, libraryId } = await registered();
      expect(b.cookie).not.toBe('');
      await primary.pool.query(sqlUpdate, [libraryId]);
      const r = await b.post(
        '/v1/sync/push',
        push('revoked', { type: 'read.put', bookId: 'b1', read: { progress: 0.1, line: '', lastOpened: Date.now() } }),
      );
      expect(r.status).toBe(401);
      expect(b.cookie).toBe('');
    }
  });

  describe('from a browser holding another library than its session is on', () => {
    /** A browser holding library A whose session is on library B. */
    async function moved() {
      const a = await registered();
      const b = await registered();
      const inB = book({ title: 'Only in B' });
      await b.b.post('/v1/sync/push', push('seed', { type: 'book.put', book: inB }));
      return { b: b.b, held: a.libraryId, heldKey: a.key, session: b.libraryId, inB };
    }
    /** Everything a push may change of a library. */
    async function rows(libraryId: string) {
      const out: unknown[] = [];
      for (const table of ['libraries', 'library_items', 'reading_states', 'reading_time', 'library_settings', 'sync_clients', 'blobs']) {
        let column = 'library_id';
        if (table === 'libraries') column = 'id';
        if (table === 'blobs') column = 'owner_library_id';
        out.push((await primary.pool.query(`SELECT * FROM ${table} WHERE ${column} = $1`, [libraryId])).rows);
      }
      return out;
    }

    it.each([
      ['in one Postgres call', (id: string) => ({ type: 'read.put', bookId: id, read: { progress: 0.9, line: '', lastOpened: Date.now() } })],
      ['change by change', () => ({ type: 'book.put', book: book({ title: 'Only in A' }) })],
    ])('refuses a push that would go %s, and changes nothing', async (_way, change) => {
      const { b, held, session, inB } = await moved();
      const before = await rows(session);
      const r = await b.post('/v1/sync/push', { ...push('held', change(inB.id)), libraryId: held });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('other_library');
      expect(await rows(session)).toEqual(before);
      expect(b.cookie).not.toBe('');
      // The same change is taken from a browser that holds this library, or doesn't say.
      for (const libraryId of [session, undefined]) {
        const ok = await b.post('/v1/sync/push', { ...push('right', change(inB.id)), libraryId });
        expect(ok.body.rejected).toEqual([]);
      }
    });

    it('refuses a pull, and gives the books to a browser that holds them or doesn’t say', async () => {
      const { b, held, session } = await moved();
      for (const since of [0, 1, 900]) {
        const r = await b.get(`/v1/sync/pull?since=${since}&library=${held}`);
        expect([r.status, r.body.code]).toEqual([409, 'other_library']);
      }
      expect((await b.get(`/v1/sync/pull?since=0&library=${session}`)).body.books).toHaveLength(1);
      expect((await b.get('/v1/sync/pull?since=0')).body.books).toHaveLength(1);
    });

    it('refuses an upload', async () => {
      const { b, held, session } = await moved();
      const before = await rows(session);
      const file = { sha256: 'ab'.repeat(32), size: 5, mime: 'text/plain', kind: 'book' };
      const r = await b.post('/v1/uploads', { ...file, libraryId: held });
      expect([r.status, r.body.code]).toEqual([409, 'other_library']);
      expect(await rows(session)).toEqual(before);
      expect((await b.post('/v1/uploads', { ...file, libraryId: session })).status).toBe(200);
    });

    it('takes its changes once its own library is open again', async () => {
      const { b, held, heldKey } = await moved();
      await b.post('/v1/session/key', { key: heldKey });
      const r = await b.post('/v1/sync/push', { ...push('back', { type: 'book.put', book: book({ title: 'Only in A' }) }), libraryId: held });
      expect(r.status).toBe(200);
      expect((await b.get(`/v1/sync/pull?since=0&library=${held}`)).body.books.map((x: { title: string }) => x.title)).toEqual(['Only in A']);
    });
  });

  it('refreshes last_active_at on the hot path once a day', async () => {
    const { b, libraryId } = await registered();
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    await primary.pool.query('UPDATE libraries SET last_active_at = $2 WHERE id = $1', [libraryId, twoDaysAgo]);
    await b.post('/v1/sync/push', push('act', { type: 'read.put', bookId: 'b1', read: { progress: 0.1, line: '', lastOpened: Date.now() } }));
    const { rows } = await primary.pool.query<{ last_active_at: Date }>('SELECT last_active_at FROM libraries WHERE id = $1', [libraryId]);
    expect(rows[0].last_active_at.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('saves a line holding a NUL byte without it', async () => {
    const { b } = await registered();
    const a = book();
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }));
    const r = await b.post(
      '/v1/sync/push',
      push(
        'nul',
        { type: 'read.put', bookId: a.id, read: { progress: 0.1, line: 'bad\u0000line', lastOpened: Date.now() - 200 } },
        { type: 'read.put', bookId: a.id, read: { progress: 0.7, line: 'good line', lastOpened: Date.now() - 100 } },
      ),
    );
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    expect((await b.get('/v1/sync/pull?since=0')).body.reads[0].read.progress).toBe(0.7);
  });

  it('takes half an emoji in a line, so the rest of the push is saved too', async () => {
    const { b } = await registered();
    const [a, other] = [book(), book()];
    await b.post('/v1/sync/push', push('seed', { type: 'book.put', book: a }, { type: 'book.put', book: other }));
    const line = 'The cat smiled 😀'.slice(0, -1);
    const read = (text: string) => ({ progress: 0.4, line: text, lastOpened: Date.now() - 100, mark: { pos: { section: 0, block: 1, offset: 2 }, progress: 0.4, line: text } });
    const r = await b.post(
      '/v1/sync/push',
      push('half', { type: 'read.put', bookId: a.id, read: read(line) }, { type: 'read.put', bookId: other.id, read: read('Whole 😀.') }),
    );
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    const { reads } = (await b.get('/v1/sync/pull?since=0')).body;
    const lineOf = (id: string) => reads.find((x: { bookId: string }) => x.bookId === id).read;
    expect(lineOf(a.id)).toMatchObject({ line: 'The cat smiled \ufffd', mark: { line: 'The cat smiled \ufffd' } });
    expect(lineOf(other.id)).toMatchObject({ line: 'Whole 😀.', mark: { line: 'Whole 😀.' } });
  });

  it('takes half an emoji in a push that isn’t all quick changes', async () => {
    const { b } = await registered();
    const a = book({ title: 'Cut \ud83d' });
    const r = await b.post(
      '/v1/sync/push',
      push(
        'slow',
        { type: 'book.put', book: a },
        { type: 'settings.put', prefs: { libraryName: 'Mine \ud83d', ['say \ud83d']: 'x\u0000y' } },
        { type: 'read.put', bookId: a.id, read: { progress: 0.2, line: '', lastOpened: Date.now(), mark: { pos: { section: 0, block: 0, offset: 0 }, progress: 0.2, line: '\ude00 begins' } } },
      ),
    );
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    const pulled = (await b.get('/v1/sync/pull?since=0')).body;
    expect(pulled.books[0].title).toBe('Cut \ufffd');
    expect(pulled.settings).toMatchObject({ libraryName: 'Mine \ufffd', ['say \ufffd']: 'xy' });
    expect(pulled.reads[0].read.mark.line).toBe('\ufffd begins');
  });
});
