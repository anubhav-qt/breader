import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { repairVersions } from '../src/db/restored.ts';
import { restoreDrill } from '../src/jobs/drill.ts';
import { repairStorage } from '../src/jobs/repair.ts';
import { addCommand, asJob, listJobs, readAdminState, takeCommands } from '../src/lib/admin.ts';
import { clientIp } from '../src/lib/http.ts';
import { musicImportKey } from '@breader/shared';
import { aiFile } from './ai-fixture.ts';
import { app, book, deps, env, mirror, primary, push, registered } from './helpers.ts';
import { inMirror } from './pg-tools.ts';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const q = (sql: string, params: unknown[] = []) => primary.pool.query(sql, params);

async function upload(b: Awaited<ReturnType<typeof registered>>['b'], body: Buffer) {
  const ask = await b.post('/v1/uploads', { sha256: sha(body), size: body.length, mime: 'text/plain', kind: 'book' });
  if (ask.body.status === 'upload') {
    await fetch(ask.body.upload.url, { method: 'PUT', headers: ask.body.upload.headers, body });
    await b.post(`/v1/uploads/${ask.body.fileId}/complete`);
  }
  return ask.body as { fileId: string; status: string };
}

describe('restores', () => {
  it('starts a new sync timeline when the database was restored from a backup', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    const before = (await b.get('/v1/sync/pull?since=0')).body.timeline;
    expect(before).toMatch(/^[0-9a-f-]{36}$/);

    // Nothing to repair in normal running…
    expect(await repairVersions(primary.pool)).toBe(false);
    expect((await b.get('/v1/sync/pull?since=0')).body.timeline).toBe(before);
    // …but a restore from the copy leaves the version sequence behind the rows.
    await q(`SELECT setval('row_version_seq', 1)`);
    expect(await repairVersions(primary.pool)).toBe(true);
    const after = await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    expect(after.body.timeline).not.toBe(before);
    expect((await b.get('/v1/sync/pull?since=0')).body.timeline).toBe(after.body.timeline);
  });

  it('sends the whole library to a browser that is ahead of the server', async () => {
    const { b } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    const r = (await b.get('/v1/sync/pull?since=99')).body;
    expect(r).toMatchObject({ rev: 1, full: true });
    expect(r.books).toHaveLength(1);
  });

  it('takes back a file that is still in storage without uploading it again', async () => {
    const { b, libraryId } = await registered();
    const body = Buffer.from(`restored ${Math.random()}`);
    const first = await upload(b, body);
    // The row is lost (restored from last night's backup); the file is still in R2.
    await q('DELETE FROM blobs WHERE id = $1', [first.fileId]);
    await q('UPDATE libraries SET used_bytes = 0 WHERE id = $1', [libraryId]);
    const again = await b.post('/v1/uploads', { sha256: sha(body), size: body.length, mime: 'text/plain', kind: 'book' });
    expect(again.body.status).toBe('ready');
    expect(again.body.upload).toBeUndefined();
    expect((await b.get('/v1/me')).body.library.usedBytes).toBe(body.length);
    expect((await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book({ fileId: again.body.fileId }) }))).body.rejected).toEqual([]);
  });
});

describe('client address', () => {
  const seen = async (from: Parameters<typeof clientIp>[1], headers: Record<string, string>) => {
    const h = new Hono().get('/', (c) => c.text(clientIp(c, from)));
    return (await h.request('/', { headers })).text();
  };

  it('reads only the header the proxy in front writes', async () => {
    const forged = { 'cf-connecting-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.6, 203.0.113.9' };
    expect(await seen('x-forwarded-for', forged)).toBe('203.0.113.9');
    expect(await seen('cf-connecting-ip', { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '6.6.6.6' })).toBe('203.0.113.9');
    // Not behind a proxy: neither header counts.
    expect(await seen('none', forged)).toBe('unknown');
  });
});

describe('status page', () => {
  it('needs the admin token, and sends the page itself to the app', async () => {
    expect((await app.request('/admin/status')).status).toBe(401);
    expect((await app.request('/admin/status', { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await app.request('/admin/stream')).status).toBe(401);
    expect((await app.request('/admin/settings', { method: 'POST', body: '{}' })).status).toBe(401);
    const page = await app.request('/admin');
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe('http://localhost:5173/admin');
  });

  it('shows the servers, the databases, the files and the jobs', async () => {
    await q(`INSERT INTO job_runs (name, last_ok_at, detail) VALUES ('clean-up', now(), '{"files":1}') ON CONFLICT (name) DO UPDATE SET last_ok_at = now()`);
    const r = await app.request('/admin/status', { headers: { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'x-forwarded-for': '203.0.113.5' } });
    expect(r.status).toBe(200);
    const s: any = await r.json();
    expect(s.server.role).toBe('laptop');
    expect(s.supabase.bytes).toBeGreaterThan(0);
    expect(s.copy.lag).toBeGreaterThanOrEqual(0);
    expect(s.libraries.total).toBeGreaterThan(0);
    expect(s.jobs.map((j: { name: string }) => j.name)).toContain('clean-up');
    expect(s.request).toMatchObject({ ip: '203.0.113.5', from: 'x-forwarded-for' });
  });
});

describe('admin controls', () => {
  const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' };
  const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: admin, body: JSON.stringify(body) });
  const id = 'a'.repeat(64);
  const commands = async () => (await q('SELECT kind, args FROM admin_commands WHERE done_at IS NULL ORDER BY id')).rows;
  const fresh = async () => {
    await q('DELETE FROM admin_state');
    await q('DELETE FROM admin_commands');
  };

  it('pushes everything down the stream the moment it starts', async () => {
    await q(`INSERT INTO job_runs (name, last_ok_at, detail) VALUES ('ai-marker', now(), $1) ON CONFLICT (name) DO UPDATE SET detail = EXCLUDED.detail`, [
      JSON.stringify({ at: new Date().toISOString(), books: 2, finished: 0, working: [], queue: [{ id, title: 'One', task: 'marks' }, { id: 'b'.repeat(64), title: 'Two', task: 'marks' }] }),
    ]);
    const res = await app.request('/admin/stream', { headers: { authorization: admin.authorization } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    while (!text.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
    }
    await reader.cancel();
    expect(text).toMatch(/^event: snapshot\n/);
    const s = JSON.parse(text.split('\ndata: ')[1].split('\n\n')[0]);
    expect(s.request.from).toBe('x-forwarded-for');
    expect(s.status.jobs.map((j: { name: string }) => j.name)).toContain('ai-marker');
    expect(s.marker.settings.atOnce.marks).toBeGreaterThan(0);
    expect(s.marker.queue.map((x: { title: string }) => x.title)).toEqual(['One', 'Two']);
  });

  it('changes the marker’s settings, and only the ones it knows, in range', async () => {
    await fresh();
    const r = await post('/admin/settings', { paused: true, atOnce: { marks: 6, music: 1, notes: 2 } });
    expect(r.status).toBe(200);
    const s = await readAdminState(primary.pool);
    expect(s.marker.paused).toBe(true);
    expect(s.marker.atOnce.marks).toBe(6);
    expect(s.marker.first).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    await post('/admin/settings', { first: 'z-ai/glm-5.3', second: 'nvidia/nemotron-3-ultra-550b-a55b' });
    expect((await readAdminState(primary.pool)).marker).toMatchObject({ first: 'z-ai/glm-5.3', second: 'nvidia/nemotron-3-ultra-550b-a55b' });
    expect((await post('/admin/settings', { first: 'not a model' })).status).toBe(400);
    expect((await post('/admin/settings', { atOnce: { marks: 99, music: 1, notes: 1 } })).status).toBe(400);
    expect((await post('/admin/settings', { color: 'red' })).status).toBe(400);
    await post('/admin/settings', { paused: false });
    expect((await readAdminState(primary.pool)).marker).toMatchObject({ paused: false, atOnce: { marks: 6 } });
  });

  it('picks who does a stage, for books to come or some books, and asks the marker to check the models', async () => {
    await fresh();
    await post('/admin/stages', { picks: { 'marks.mark': { provider: 'nim', model: 'qwen/qwen3.5-397b' }, research: { provider: 'nim' } } });
    await post('/admin/stages', { ids: [id], picks: { 'notes.write': { provider: 'nim', model: 'z-ai/glm-5.3' } } });
    let s = await readAdminState(primary.pool);
    expect(s.stages).toEqual({ 'marks.mark': { provider: 'nim', model: 'qwen/qwen3.5-397b' }, research: { provider: 'nim' } });
    expect(s.stagesFor[id]).toEqual({ 'notes.write': { provider: 'nim', model: 'z-ai/glm-5.3' } });
    await post('/admin/stages', { picks: { research: null } });
    await post('/admin/stages', { ids: [id], picks: { 'notes.write': null } });
    s = await readAdminState(primary.pool);
    expect(s.stages).toEqual({ 'marks.mark': { provider: 'nim', model: 'qwen/qwen3.5-397b' } });
    expect(s.stagesFor[id]).toBeUndefined();
    expect((await post('/admin/stages', { picks: { 'marks.mark': { provider: 'gemini' } } })).status).toBe(400);
    expect((await post('/admin/stages', { picks: { 'marks.mark': { provider: 'nim', model: 'not a model' } } })).status).toBe(400);
    expect((await post('/admin/stages', { picks: { 'marks.nope': { provider: 'nim' } } })).status).toBe(400);
    expect((await post('/admin/models/check', {})).status).toBe(202);
    expect((await post('/admin/models/check', { id: 'z-ai/glm-5.3' })).status).toBe(202);
    expect(await commands()).toEqual([
      { kind: 'models', args: {} },
      { kind: 'models', args: { id: 'z-ai/glm-5.3' } },
    ]);
  });

  it('puts a book next, keeps it back, lets it go, and asks the marker to retry, stop or redo it', async () => {
    await fresh();
    await post('/admin/queue', { action: 'next', id, task: 'notes' });
    expect((await readAdminState(primary.pool)).next).toEqual([`${id}:notes`]);
    await post('/admin/queue', { action: 'hold', id, task: 'notes', held: true });
    expect((await readAdminState(primary.pool)).held).toEqual([`${id}:notes`]);
    await post('/admin/queue', { action: 'hold', id, task: 'notes', held: false });
    expect((await readAdminState(primary.pool)).held).toEqual([]);
    await post('/admin/queue', { action: 'stop', id, task: 'marks' });
    expect((await readAdminState(primary.pool)).held).toEqual([`${id}:marks`]);
    await post('/admin/queue', { action: 'retry', id, task: 'marks' });
    expect((await readAdminState(primary.pool)).held).toEqual([]);
    await post('/admin/queue', { action: 'redo', id, task: 'music' });
    expect(await commands()).toEqual([
      { kind: 'stop', args: { id, task: 'marks' } },
      { kind: 'retry', args: { id, task: 'marks' } },
      { kind: 'redo', args: { id, task: 'music' } },
    ]);
    expect((await post('/admin/queue', { action: 'next', id: 'not-a-book', task: 'notes' })).status).toBe(400);
  });

  it('asks the marker to stop a call by its key, and takes nothing else for one', async () => {
    await fresh();
    expect((await post('/admin/calls/stop', { key: '4242.17' })).status).toBe(202);
    expect(await commands()).toEqual([{ kind: 'stop-call', args: { key: '4242.17' } }]);
    for (const key of ['', '17', '42.', '.17', '42.17.1', 'a.b', ' 42.17', '42.17\n', '12345678901.1', '1.1234567890123456', 42.17, null]) {
      expect((await post('/admin/calls/stop', { key })).status, JSON.stringify(key)).toBe(400);
    }
    expect((await post('/admin/calls/stop', {})).status).toBe(400);
    expect(await commands()).toHaveLength(1);
  });

  it('runs a job now, and switches it off and on', async () => {
    await fresh();
    expect((await post('/admin/jobs/backup/run', {})).status).toBe(202);
    expect(await commands()).toEqual([{ kind: 'run:backup', args: { name: 'backup' } }]);
    await post('/admin/jobs/clean-up/on', { on: false });
    expect((await readAdminState(primary.pool)).jobsOff).toEqual(['clean-up']);
    await post('/admin/jobs/clean-up/on', { on: true });
    expect((await readAdminState(primary.pool)).jobsOff).toEqual([]);
    expect((await post('/admin/jobs/rm-rf/run', {})).status).toBe(400);
    // The lists' sync is one of the API's jobs.
    expect((await post('/admin/jobs/trackers/run', {})).status).toBe(202);
    await post('/admin/jobs/trackers/on', { on: false });
    expect((await readAdminState(primary.pool)).jobsOff).toEqual(['trackers']);
    await post('/admin/jobs/trackers/on', { on: true });
  });

  it('lists a job that never ran, so it can be run now, and leaves the others as they are', async () => {
    await q(`DELETE FROM job_runs WHERE name = 'comics-home'`);
    await q(`INSERT INTO job_runs (name, last_ok_at) VALUES ('clean-up', '2026-12-01') ON CONFLICT (name) DO UPDATE SET last_ok_at = '2026-12-01'`);
    await listJobs(primary.pool, ['clean-up', 'comics-home']);
    await listJobs(primary.pool, ['clean-up', 'comics-home']);
    const s = await (await app.request('/admin/status', { headers: admin })).json() as { jobs: { name: string; last_ok_at: string | null; running: boolean }[] };
    const named = (name: string) => s.jobs.filter((j) => j.name === name);
    expect(named('comics-home')).toMatchObject([{ last_ok_at: null, running: false }]);
    expect(named('clean-up')).toHaveLength(1);
    expect((await q(`SELECT last_ok_at = '2026-12-01' AS kept FROM job_runs WHERE name = 'clean-up'`)).rows[0].kept).toBe(true);
  });

  it('hands each command to one taker, and lets old ones go', async () => {
    await fresh();
    await addCommand(primary.pool, 'run:backup');
    await addCommand(primary.pool, 'stop', { id });
    await q(`INSERT INTO admin_commands (kind, args, at) VALUES ('run:backup', '{}', now() - interval '1 hour')`);
    const taken = await takeCommands(primary.pool, ['run:backup']);
    expect(taken.map((c) => c.kind)).toEqual(['run:backup']);
    expect(await takeCommands(primary.pool, ['run:backup'])).toEqual([]);
    expect((await takeCommands(primary.pool, ['stop']))[0].args).toEqual({ id });
  });

  it('skips a job switched off, unless it’s asked for now, and says when one is running', async () => {
    await fresh();
    await post('/admin/jobs/storage-check/on', { on: false });
    let ran = 0;
    expect(await asJob(primary.pool, 'storage-check', async () => { ran++; })).toBeNull();
    expect(ran).toBe(0);
    await asJob(primary.pool, 'storage-check', async () => {
      ran++;
      const row = (await q(`SELECT running_since FROM job_runs WHERE name = 'storage-check'`)).rows[0];
      expect(row.running_since).not.toBeNull();
    }, { evenIfOff: true });
    expect(ran).toBe(1);
    expect((await q(`SELECT running_since FROM job_runs WHERE name = 'storage-check'`)).rows[0].running_since).toBeNull();
    await fresh();
  });
});

describe('music scored somewhere else', () => {
  const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}`, 'content-type': 'application/json' };
  const send = (body: unknown, headers: Record<string, string> = admin) =>
    app.request('/admin/music', { method: 'POST', headers, body: JSON.stringify(body) });
  const tracks = [
    { id: 'aaaaaaaaaaa', title: 'Opening', source: 'A channel', seconds: 90, role: 'The main theme.' },
    { id: 'bbbbbbbbbbb', title: 'Rain', source: 'A channel', seconds: 150, role: 'Sad scenes.' },
  ];
  /** Music for aiFile's three chapters of ten paragraphs. */
  const music = (sha256: string) => ({
    sha256,
    sections: ['10:0000000a', '10:0000000b', '10:0000000c'],
    by: 'Gemini and Kimi K3 (reasoning high, NVIDIA)',
    score: { tracks, cues: [[0, 1, 0], [1, 4, -1], [2, 2, 1]] },
    soundtrack: {
      name: 'The Station',
      made: '2026-10-10T00:00:00.000Z',
      summary: 'Alternates.',
      tracks: tracks.map((t) => ({ id: t.id, title: t.title, source: t.source, seconds: t.seconds, album: 'An album', use: t.role, official: false, sound: 'Quiet.' })),
    },
  });
  const marked = async () => {
    const sha256 = sha(Buffer.from(crypto.randomUUID()));
    const f = aiFile(sha256);
    await q('INSERT INTO ai_notes (sha256, data, made, by) VALUES ($1, $2, $3, $4)', [sha256, JSON.stringify(f), f.made, f.by]);
    return sha256;
  };

  it('needs the admin token', async () => {
    const sha256 = await marked();
    expect((await send(music(sha256), { 'content-type': 'application/json' })).status).toBe(401);
    expect(await deps.storage.head(musicImportKey(sha256))).toBeNull();
  });

  it('waits in the file store for the AI marker, once it fits a marked book file', async () => {
    const sha256 = await marked();
    const r = await send(music(sha256));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ cues: 3, tracks: 2, soundtrack: 2 });
    const chunks: Buffer[] = [];
    for await (const chunk of await deps.storage.get(musicImportKey(sha256))) chunks.push(Buffer.from(chunk));
    expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toEqual(music(sha256));
    await deps.storage.remove(musicImportKey(sha256));
  });

  it('is turned away for a book file with no marks, one that reads differently, or music with problems', async () => {
    const unmarked = sha(Buffer.from(crypto.randomUUID()));
    expect((await send(music(unmarked))).status).toBe(404);

    const sha256 = await marked();
    const other = { ...music(sha256), sections: ['10:0000000a', '10:0000000b', '10:0000000d'] };
    expect((await send(other)).status).toBe(409);

    const past = music(sha256);
    past.score.cues.push([5, 0, 0]);
    const bad = await send(past);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(/a cue at 5:0, which isn.t a paragraph/);

    const text = await send({ ...music(sha256), text: 'a whole chapter' });
    expect(text.status).toBe(400);
    expect(await deps.storage.head(musicImportKey(sha256))).toBeNull();
  });
});

describe('restore test', () => {
  const drill = { mirrorUrl: env.MIRROR_URL!, mirror: mirror.pool, primary: primary.pool, primaryUrl: env.PRIMARY_URL, tools: inMirror };

  it('restores a dump of the copy and one of what only Supabase has, with every row', async () => {
    const { b, libraryId } = await registered();
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: book() }));
    // The copy hasn't got this library yet, so its rows have nobody to belong to once restored.
    await q(`INSERT INTO tracker_asks (library_id, key, name) VALUES ($1, 'kitsu', 'Kitsu')`, [libraryId]);

    const out = await restoreDrill(drill);
    expect(out.rows.library_items).toBeGreaterThanOrEqual(0);
    expect(out.rows.migrations).toBeGreaterThanOrEqual(3);
    expect(out.rows.tracker_asks).toBeGreaterThanOrEqual(1);
    expect((await primary.pool.query('SELECT 1 FROM tracker_asks WHERE library_id = $1', [libraryId])).rowCount).toBe(1);
  }, 60_000);

  it('starts from the clean template, which a newer image never refuses', async () => {
    // Told by its SQL: making the usual template refused would stop every other run on this Postgres.
    const asked = vi.spyOn(mirror.pool, 'query');
    try {
      await restoreDrill(drill);
      const sent = asked.mock.calls.map(([sql]) => String(sql));
      const creates = sent.filter((sql) => sql.startsWith('CREATE DATABASE'));
      expect(creates).toHaveLength(1);
      expect(creates[0]).toMatch(/ TEMPLATE template0$/);
    } finally {
      asked.mockRestore();
    }
  }, 60_000);

  it('fails when a table only Supabase has doesn’t come back whole', async () => {
    await q(`INSERT INTO feedback (kind, body) VALUES ('feedback', 'More dots.')`);
    // Stands for a table left out of the nightly dump by mistake.
    const forgetful = { ...inMirror, spawn: (cmd: 'pg_dump' | 'pg_restore', args: string[]) => inMirror.spawn(cmd, args.filter((a) => a !== '--table=public.feedback')) };
    await expect(restoreDrill({ ...drill, tools: forgetful })).rejects.toThrow(/restored from Supabase differs in feedback \(\d+ rows, got 0\)/);
  }, 60_000);

  it('checks every backup of the night in R2', async () => {
    const bucket = env.S3_BACKUP_BUCKET!;
    const file = Buffer.from(`sealed ${Math.random()}`);
    const one = { name: `drill-${Date.now()}.dump.age`, path: '', size: file.length, sha256: sha(file), uploaded: true };
    const two = { ...one, name: `drill-primary-${Date.now()}.dump.age` };
    const upload = (name: string) => deps.storage.put(`daily/${name}`, file, file.length, bucket, one.sha256);
    const check = (backups: typeof one[]) => restoreDrill({ ...drill, storage: deps.storage, backupBucket: bucket, backups });

    await upload(one.name);
    await expect(check([one, two])).rejects.toThrow(`${two.name} isn’t in R2`);
    await upload(two.name);
    expect((await check([one, two])).backups).toEqual([one.name, two.name]);
    await expect(check([one, { ...two, size: two.size + 1 }])).rejects.toThrow(/doesn’t match/);
  }, 60_000);
});

describe('R2 check', () => {
  it('puts back a file missing from R2 from the laptop’s copy, and says when it can’t', async () => {
    const { b } = await registered();
    const body = Buffer.from(`precious ${Math.random()}`);
    const { fileId } = await upload(b, body);
    const { rows: [row] } = await q('SELECT r2_key FROM blobs WHERE id = $1', [fileId]);
    // The laptop's copy of the file, as mirror/files.ts keeps it, and the copy's row.
    const dir = await mkdtemp(join(tmpdir(), 'breader-files-'));
    await mkdir(dirname(join(dir, row.r2_key)), { recursive: true });
    await writeFile(join(dir, row.r2_key), body);
    await mirror.pool.query(`INSERT INTO blobs SELECT * FROM jsonb_populate_record(NULL::blobs, $1::jsonb) ON CONFLICT (id) DO NOTHING`, [
      (await q('SELECT to_jsonb(b) AS r FROM blobs b WHERE id = $1', [fileId])).rows[0].r,
    ]);

    try {
      await deps.storage.remove(row.r2_key);
      const out = await repairStorage({ mirror: mirror.pool, primary: primary.pool, storage: deps.storage, filesDir: dir });
      expect(out.restored).toBe(1);
      expect(await deps.storage.head(row.r2_key)).toMatchObject({ size: body.length });

      // Gone from both places: nothing to put back, and the job fails so someone notices.
      await deps.storage.remove(row.r2_key);
      await rm(join(dir, row.r2_key));
      await expect(repairStorage({ mirror: mirror.pool, primary: primary.pool, storage: deps.storage, filesDir: dir })).rejects.toThrow(/missing from R2/);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await mirror.pool.query('DELETE FROM blobs WHERE id = $1', [fileId]);
      await q(`UPDATE blobs SET status = 'deleted' WHERE id = $1`, [fileId]);
    }
  });
});
