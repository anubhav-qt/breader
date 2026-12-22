import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { FeedbackItem } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import { connectPrimary } from '../src/db/client.ts';
import { DONE_KEEP_DAYS, purgeDone } from '../src/jobs/cleanup.ts';
import { browser, deps, env, primary, registered } from './helpers.ts';

/*
 * Something the app must not do twice (lib/once.ts): sent again with the same id, to the same
 * server or another one, it's done once and gives the first answer. The two servers here are two
 * apps with pools of their own on the one primary, as in production.
 */

const pools = [connectPrimary(env), connectPrimary(env)];
const [one, two] = pools.map((p) => makeApp({ ...deps, db: p.db, pool: p.pool }));
afterAll(async () => {
  for (const p of pools) await p.pool.end();
});

const newOnce = () => randomUUID();
const unique = (s: string) => `${s} ${randomUUID()}`;
const again = (path: string, id: string) => `${path}?once=${id}`;

async function feedbackSaying(body: string): Promise<number> {
  const { rows } = await primary.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM feedback WHERE body = $1', [body]);
  return rows[0].n;
}

async function librariesNamed(name: string): Promise<number> {
  const { rows } = await primary.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM library_settings WHERE prefs::text LIKE '%' || $1 || '%'`, [name]);
  return rows[0].n;
}

/** Runs `ask` while no one can write to `table`, so both servers are in the middle of it at once. */
async function whileHeld<T>(table: string, ask: () => Promise<T>): Promise<T> {
  const c = await primary.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`LOCK TABLE ${table} IN SHARE MODE`);
    const asked = ask();
    await new Promise((r) => setTimeout(r, 300));
    await c.query('COMMIT');
    return await asked;
  } finally {
    c.release();
  }
}

/** A public library of its owner's own, by its token in the feed. */
async function publicLibrary() {
  const { b: owner, libraryId } = await registered();
  expect((await owner.post('/v1/shared/public', { on: true })).status).toBe(200);
  const feed = (await owner.get('/v1/shared/feed')).body.libraries as { token: string; own: boolean }[];
  return { owner, libraryId, token: feed.find((l) => l.own)!.token };
}

async function copiesOf(libraryId: string): Promise<number> {
  const { rows } = await primary.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM libraries WHERE copy_of = $1', [libraryId]);
  return rows[0].n;
}

describe('sent to two servers at the same moment', () => {
  it('keeps feedback once', async () => {
    const body = unique('Zoom per series');
    const path = again('/v1/feedback', newOnce());
    const sent = { kind: 'feature', body };
    const [a, b] = await whileHeld('feedback', () => Promise.all([browser(undefined, one).post(path, sent), browser(undefined, two).post(path, sent)]));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await feedbackSaying(body)).toBe(1);
  });

  it('makes one library, and both answers open it', async () => {
    const name = unique('Club');
    const path = again('/v1/shared/create', newOnce());
    const [a, b] = await whileHeld('libraries', () => Promise.all([browser(undefined, one).post(path, { name }), browser(undefined, two).post(path, { name })]));
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(await librariesNamed(name)).toBe(1);
    expect((await browser().post('/v1/shared/open', { key: b.body.key })).body.name).toBe(name);
  });

  it('saves one copy of a public library', async () => {
    const { libraryId, token } = await publicLibrary();
    const path = again('/v1/shared/copy', newOnce());
    const [a, b] = await whileHeld('libraries', () => Promise.all([browser(undefined, one).post(path, { token }), browser(undefined, two).post(path, { token })]));
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(await copiesOf(libraryId)).toBe(1);
  });
});

describe('sent again after the first answer was lost', () => {
  it('gives the same library back from the other server', async () => {
    const name = unique('Book club');
    const path = again('/v1/shared/create', newOnce());
    const first = await browser(undefined, one).post(path, { name });
    const second = await browser(undefined, two).post(path, { name });
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await librariesNamed(name)).toBe(1);
  });

  it('still tells a reader what came of their feedback, once', async () => {
    const { b } = await registered();
    const body = unique('Hear me');
    await b.post('/v1/feedback', { kind: 'feature', body });
    const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}` };
    const items = (await browser().get('/admin/feedback', admin)).body.items as FeedbackItem[];
    const id = items.find((f) => f.body === body)!.id;
    await browser().post(`/admin/feedback/${id}/working`, { working: true }, admin);
    const path = again('/v1/feedback/replies', newOnce());
    const told = { replies: [{ id, kind: 'working' }] };
    expect((await b.post(path)).body).toEqual(told);
    expect((await b.post(path)).body).toEqual(told);
    expect((await b.post(again('/v1/feedback/replies', newOnce()))).body).toEqual({ replies: [] });
  });

  it('still says a note of what’s new is for this reader', async () => {
    const note = `2099-02-02-${Math.floor(Math.random() * 1e9)}`;
    const b = browser();
    const path = again('/v1/news/seen', newOnce());
    expect((await b.post(path, { note })).body).toEqual({ first: true });
    expect((await b.post(path, { note })).body).toEqual({ first: true });
    expect((await b.post(again('/v1/news/seen', newOnce()), { note })).body).toEqual({ first: false });
  });

  it('answers no to an ask once, and says so again', async () => {
    const { owner, token } = await publicLibrary();
    const { b: reader } = await registered();
    const copy = (await reader.post('/v1/shared/copy', { token })).body.token as string;
    await reader.post('/v1/shared/ask', { token: copy });
    const [ask] = (await owner.post('/v1/shared/asks')).body.asks as { id: string }[];
    const path = again('/v1/shared/answer', newOnce());
    expect((await owner.post(path, { id: ask.id, give: false })).body).toEqual({ state: 'refused' });
    expect((await owner.post(path, { id: ask.id, give: false })).body).toEqual({ state: 'refused' });
  });
});

describe('what counts as the same', () => {
  it('runs again after it failed', async () => {
    const { owner, libraryId, token } = await publicLibrary();
    const { b: reader } = await registered();
    const copy = (await reader.post('/v1/shared/copy', { token })).body.token as string;
    await reader.post('/v1/shared/ask', { token: copy });
    const [ask] = (await owner.post('/v1/shared/asks')).body.asks as { id: string }[];
    // A yes is refused inside its own work while the library isn't public.
    await primary.pool.query('UPDATE libraries SET public_at = NULL WHERE id = $1', [libraryId]);
    const path = again('/v1/shared/answer', newOnce());
    expect((await owner.post(path, { id: ask.id, give: true })).body.code).toBe('not_public');
    await primary.pool.query('UPDATE libraries SET public_at = now() WHERE id = $1', [libraryId]);
    expect((await owner.post(path, { id: ask.id, give: true })).body).toEqual({ state: 'given' });
  });

  it('runs once for each id, and every time with none, as older apps send', async () => {
    const body = unique('Same words');
    const b = browser();
    await b.post(again('/v1/feedback', newOnce()), { kind: 'feature', body });
    await b.post(again('/v1/feedback', newOnce()), { kind: 'feature', body });
    await b.post('/v1/feedback', { kind: 'feature', body });
    await b.post('/v1/feedback', { kind: 'feature', body });
    expect(await feedbackSaying(body)).toBe(4);
  });

  it('keeps one id apart between two kinds of asks', async () => {
    const id = newOnce();
    const name = unique('Apart');
    const b = browser();
    expect((await b.post(again('/v1/feedback', id), { kind: 'feature', body: name })).body).toEqual({ ok: true });
    expect((await b.post(again('/v1/shared/create', id), { name })).body.name).toBe(name);
  });

  it('turns away an id that could be guessed', async () => {
    const r = await browser().post(again('/v1/feedback', '1'), { kind: 'feature', body: 'hi' });
    expect(r.status).toBe(400);
  });
});

describe('what’s kept of it', () => {
  it('holds neither the id nor a library’s key in the open', async () => {
    const id = newOnce();
    const made = await browser().post(again('/v1/shared/create', id), { name: unique('Sealed') });
    const { rows } = await primary.pool.query<{ kept: string }>(`SELECT d::text AS kept FROM done_once d WHERE at > now() - interval '1 minute'`);
    expect(rows.length).toBeGreaterThan(0);
    const all = rows.map((r) => r.kept).join('\n');
    expect(all).not.toContain(id);
    expect(all).not.toContain(made.body.key);
  });

  it('goes after some days, and a fresh one stays', async () => {
    const body = unique('Old one');
    const old = again('/v1/feedback', newOnce());
    await browser().post(old, { kind: 'feature', body });
    await primary.pool.query(`UPDATE done_once SET at = now() - make_interval(days => $1)`, [DONE_KEEP_DAYS + 1]);
    const fresh = again('/v1/feedback', newOnce());
    await browser().post(fresh, { kind: 'feature', body });
    expect(await purgeDone(primary.pool)).toBeGreaterThan(0);
    await browser().post(fresh, { kind: 'feature', body });
    expect(await feedbackSaying(body)).toBe(2);
    expect((await primary.pool.query('SELECT 1 FROM done_once')).rowCount).toBe(1);
  });
});
