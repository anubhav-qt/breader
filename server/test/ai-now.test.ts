import { createHash } from 'node:crypto';
import type { AiStatus } from '@breader/shared';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import { makeAiNow } from '../src/lib/ai-now.ts';
import { aiFile } from './ai-fixture.ts';
import { book, browser, deps, mirror, ORIGIN, primary, push, registered } from './helpers.ts';

/* What the AI marker is doing to a book, as its reader hears it: from the marker's live view in job_runs. */

type Reader = Awaited<ReturnType<typeof registered>>['b'];

async function upload(b: Reader, body: Buffer, sha256: string): Promise<string> {
  const ask = await b.post('/v1/uploads', { sha256, size: body.length, mime: 'application/epub+zip', kind: 'book' });
  if (ask.body.status === 'upload') {
    await fetch(ask.body.upload.url, { method: 'PUT', headers: ask.body.upload.headers, body });
    await b.post(`/v1/uploads/${ask.body.fileId}/complete`);
  }
  return ask.body.fileId;
}

/** A library holding a book whose file an AI may read, or not. */
async function reader(bytes = Buffer.from(`a book ${Math.random()}`), ai = true) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { b, libraryId } = await registered();
  const a = book({ fileId: await upload(b, bytes, sha256) });
  const changes: Array<Record<string, unknown>> = [{ type: 'book.put', book: a }];
  if (ai) changes.push({ type: 'edit.put', bookId: a.id, edit: { ai: true } });
  expect((await b.post('/v1/sync/push', push('n', ...changes))).body.rejected).toEqual([]);
  return { b, a, bytes, sha256, libraryId };
}

async function notes(sha256: string) {
  const f = aiFile(sha256);
  await primary.pool.query('INSERT INTO ai_notes (sha256, data, made, by) VALUES ($1, $2, $3, $4)', [sha256, JSON.stringify(f), f.made, f.by]);
}

/** A book being worked on, all the marker says of it (ai/tools/marker.ts, Working). */
function working(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title: 'A Secret Title',
    task: 'marks',
    step: 'mark',
    skipped: ['research'],
    since: new Date().toISOString(),
    stepSince: new Date().toISOString(),
    parts: ['done', 'backup', 'now', 'now', 'wait'],
    model: 'a-secret-model',
    account: 'a-secret-account',
    calls: 2,
    log: [{ at: '', text: 'a secret line' }],
    ...over,
  };
}

const MARKING = { task: 'marks', step: 'mark', skipped: ['research'], parts: 2, of: 5 };
const NOTHING = { made: null, revisit: false, voices: false, music: false, now: [] };

async function live(detail: unknown) {
  await primary.pool.query(
    `INSERT INTO job_runs (name, detail) VALUES ('ai-marker', $1) ON CONFLICT (name) DO UPDATE SET detail = EXCLUDED.detail`,
    [JSON.stringify(detail)],
  );
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
/** The marker at work on these now. */
const liveOn = (...on: unknown[]) => live({ at: ago(0), books: 9, finished: 1, working: on, queue: [{ id: 'q', title: 'A Secret Queue' }], readers: [] });

const noLive = () => primary.pool.query("DELETE FROM job_runs WHERE name = 'ai-marker'");
/** What a server that has heard nothing of the marker yet says. */
async function asked(who: Reader, bookId: string, to = makeApp(deps)): Promise<AiStatus> {
  const res = await to.request(`/v1/books/${bookId}/ai`, { headers: { origin: ORIGIN, cookie: who.cookie, 'x-forwarded-for': '10.1.2.3' } });
  expect(res.status).toBe(200);
  return (await res.json()) as AiStatus;
}

beforeEach(noLive);
afterEach(async () => {
  vi.restoreAllMocks();
  await noLive();
});

describe('what the AI is doing to a book', () => {
  it('is told of one being marked, before it has any notes', async () => {
    const { b, a, sha256 } = await reader();
    await liveOn(working('another-book', { step: 'cast' }), working(sha256));
    // Everything said, so nothing of the marker's own or of another book gets out.
    expect(await asked(b, a.id)).toEqual({ ...NOTHING, now: [MARKING] });
  });

  it('is told beside what’s done already, one entry a task', async () => {
    const { b, a, sha256 } = await reader();
    await notes(sha256);
    await liveOn(
      working(sha256, { task: 'music', step: 'gather', parts: [] }),
      working(sha256, { task: 'notes', step: 'write', skipped: [], parts: ['done', 'now'] }),
    );
    expect(await asked(b, a.id)).toEqual({
      made: '2026-09-29T08:00:00.000Z',
      revisit: true,
      voices: true,
      music: false,
      done: ['marks', 'notes'],
      now: [
        { task: 'music', step: 'gather', skipped: ['research'], parts: 0, of: 0 },
        { task: 'notes', step: 'write', skipped: [], parts: 1, of: 2 },
      ],
    });
  });

  it('is told to every library with the switch on for the same file', async () => {
    const one = await reader();
    const two = await reader(one.bytes, false);
    await liveOn(working(one.sha256));
    expect((await asked(two.b, two.a.id)).now).toEqual([MARKING]);
  });

  it('is nothing while the book waits its turn, or before the marker ever ran', async () => {
    const { b, a } = await reader();
    expect(await asked(b, a.id)).toEqual(NOTHING);
    await liveOn(working('another-book'));
    expect(await asked(b, a.id)).toEqual(NOTHING);
  });

  it('is kept from a reader whose switch is off', async () => {
    const { b, a, sha256 } = await reader(undefined, false);
    await liveOn(working(sha256));
    expect(await asked(b, a.id)).toEqual(NOTHING);
  });

  it('is kept from another library, and for a book taken off the shelf or only shared', async () => {
    const { b, a, sha256, libraryId } = await reader();
    await liveOn(working(sha256));
    const other = await registered();
    expect(await asked(other.b, a.id)).toEqual(NOTHING);
    expect((await browser().get(`/v1/books/${a.id}/ai`)).status).toBe(401);

    const onlyShared = (on: boolean) => primary.pool.query('UPDATE library_items SET shared_only = $3 WHERE library_id = $1 AND book_id = $2', [libraryId, a.id, on]);
    await onlyShared(true);
    expect(await asked(b, a.id)).toEqual(NOTHING);
    await onlyShared(false);
    expect((await asked(b, a.id)).now).toEqual([MARKING]);

    await b.post('/v1/sync/push', push('n', { type: 'book.remove', bookId: a.id }));
    expect(await asked(b, a.id)).toEqual(NOTHING);
  });

  it('leaves the rest of the book’s parts not found until there are notes', async () => {
    const { b, a, sha256 } = await reader();
    await liveOn(working(sha256));
    for (const part of ['revisit', 'voices', 'cast', 'music', 'music/0']) {
      expect((await b.get(`/v1/books/${a.id}/${part}`)).status).toBe(404);
    }
  });

  it('is nothing once the marker has said nothing for 3 minutes', async () => {
    const { b, a, sha256 } = await reader();
    await live({ at: ago(2.5 * 60_000), working: [working(sha256)] });
    expect((await asked(b, a.id)).now).toEqual([MARKING]);
    await live({ at: ago(3.5 * 60_000), working: [working(sha256)] });
    expect(await asked(b, a.id)).toEqual(NOTHING);
  });

  it('asks Mumbai once for all the readers asking close together', async () => {
    const one = await reader();
    const two = await reader();
    await liveOn(working(one.sha256), working(two.sha256, { step: 'cast', parts: [] }));
    const query = vi.spyOn(primary.pool, 'query');
    const app = makeApp(deps);
    const asks = [1, 2, 3].flatMap(() => [asked(one.b, one.a.id, app), asked(two.b, two.a.id, app)]);
    const said = await Promise.all(asks);
    await asked(one.b, one.a.id, app);
    expect(said[0].now).toEqual([MARKING]);
    expect(said[1].now).toEqual([{ task: 'marks', step: 'cast', skipped: ['research'], parts: 0, of: 0 }]);
    expect(query.mock.calls.filter((c) => String(c[0]).includes('job_runs'))).toHaveLength(1);
  });

  it('answers all the same when the marker’s live view can’t be read', async () => {
    const { b, a, sha256 } = await reader();
    await notes(sha256);
    await liveOn(working(sha256));
    const query = primary.pool.query.bind(primary.pool) as (...args: unknown[]) => unknown;
    vi.spyOn(primary.pool, 'query').mockImplementation(((...args: unknown[]) => {
      if (String(args[0]).includes('job_runs')) return Promise.reject(new Error('away'));
      return query(...args);
    }) as never);
    expect(await asked(b, a.id)).toMatchObject({ voices: true, now: [] });
  });
});

describe('on a server with a read copy', () => {
  /** The library's book on the copy too, as the feed brings it. */
  async function fed(libraryId: string) {
    const client = await mirror.pool.connect();
    const { rows: [item] } = await primary.pool.query('SELECT to_jsonb(li) AS r, li.file_id FROM library_items li WHERE library_id = $1', [libraryId]);
    const { rows: [file] } = await primary.pool.query('SELECT to_jsonb(b) AS r FROM blobs b WHERE id = $1', [item.file_id]);
    await client.query("SET session_replication_role = 'replica'");
    await client.query('INSERT INTO blobs SELECT * FROM jsonb_populate_record(null::blobs, $1)', [file.r]);
    await client.query('INSERT INTO library_items SELECT * FROM jsonb_populate_record(null::library_items, $1)', [item.r]);
    await client.query('RESET session_replication_role');
    client.release();
  }
  /** Taken off the copy again: other tests want each row there with its library. */
  async function takeBack(libraryId: string) {
    await mirror.pool.query('DELETE FROM library_items WHERE library_id = $1', [libraryId]);
    await mirror.pool.query('DELETE FROM blobs WHERE owner_library_id = $1', [libraryId]);
  }
  /** How many times the book was looked for there. */
  const asksOf = (query: { mock: { calls: unknown[][] } }) =>
    query.mock.calls.filter((c) => {
      const text = typeof c[0] === 'string' ? c[0] : (c[0] as { text: string }).text;
      return text.includes('LEFT JOIN ai_notes');
    }).length;

  it('asks Mumbai for a book with no notes on the copy, but not while its marks are being done', async () => {
    const { b, a, sha256, libraryId } = await reader();
    await fed(libraryId);
    onTestFinished(() => takeBack(libraryId));
    const onCopy = makeApp({ ...deps, reads: { pick: async () => mirror } });
    const query = vi.spyOn(primary.pool, 'query');
    await liveOn(working(sha256));
    expect((await asked(b, a.id, onCopy)).now).toEqual([MARKING]);
    expect(asksOf(query)).toBe(0);

    // Marked, and at the next task, before the copy has the notes.
    await notes(sha256);
    await liveOn(working(sha256, { task: 'music', step: 'plan', parts: [] }));
    const later = makeApp({ ...deps, reads: { pick: async () => mirror } });
    expect(await asked(b, a.id, later)).toMatchObject({ voices: true, now: [{ task: 'music', step: 'plan' }] });
    expect(asksOf(query)).toBe(1);
  });
});

describe('the marker’s live view', () => {
  afterEach(() => vi.useRealTimers());

  it('gives what fits, whatever shape the rest is in', async () => {
    const good = working('it');
    await liveOn(
      good,
      null,
      'words',
      7,
      [],
      working('it', { task: 'paint' }),
      working('it', { step: 4 }),
      working('it', { step: undefined }),
      working('it', { task: 'music', step: 'new', skipped: 'none', parts: 'done' }),
      working('it', { task: 'notes', step: 'write', skipped: undefined, parts: undefined }),
    );
    expect(await makeAiNow(primary.pool)('it')).toEqual([
      MARKING,
      { task: 'music', step: 'new', skipped: [], parts: 0, of: 0 },
      { task: 'notes', step: 'write', skipped: [], parts: 0, of: 0 },
    ]);
  });

  it('gives nothing for one that’s no live view at all', async () => {
    const work = [working('it')];
    const views = [null, 'words', 5, [], {}, { at: ago(0) }, { at: ago(0), working: 'it' }, { at: ago(0), working: null }, { working: work }, { at: 'soon', working: work }, { at: {}, working: work }];
    for (const view of views) {
      await live(view);
      expect(await makeAiNow(primary.pool)('it')).toEqual([]);
    }
  });

  it('is asked for again after a few seconds, and stands while Mumbai can’t be reached, till it’s too old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const row = { at: ago(0), working: [{ id: 'it', ...MARKING }] };
    const query = vi.fn(async () => ({ rows: [row] }));
    const workOn = makeAiNow({ query } as unknown as pg.Pool);
    expect(await workOn('it')).toEqual([MARKING]);
    vi.advanceTimersByTime(2_900);
    await workOn('it');
    expect(query).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(200);
    await workOn('it');
    expect(query).toHaveBeenCalledTimes(2);

    query.mockRejectedValue(new Error('away'));
    vi.advanceTimersByTime(60_000);
    expect(await workOn('it')).toEqual([MARKING]);
    vi.advanceTimersByTime(120_000);
    expect(await workOn('it')).toEqual([]);
  });

  it('is waited for 2 seconds at most', async () => {
    const silent = { query: () => new Promise(() => {}) } as unknown as pg.Pool;
    const from = Date.now();
    expect(await makeAiNow(silent)('it')).toEqual([]);
    expect(Date.now() - from).toBeLessThan(3_000);
  });
});
