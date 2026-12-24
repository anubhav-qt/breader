import { randomUUID } from 'node:crypto';
import sharp, { type Sharp } from 'sharp';
import { describe, expect, it } from 'vitest';
import { FEEDBACK_BYTES, FEEDBACK_CHARS, FEEDBACK_REPLY_CHARS, PICTURE_SIDE, type FeedbackItem } from '@breader/shared';
import { makeApp } from '../src/app.ts';
import type { KeptPicture } from '../src/db/schema.ts';
import { makeStorage } from '../src/lib/storage.ts';
import { app, browser, deps, env, primary, registered } from './helpers.ts';

const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}` };
const unique = (s: string) => `${s} ${Math.random().toString(36).slice(2, 10)}`;

async function list(): Promise<FeedbackItem[]> {
  const r = await browser().get('/admin/feedback', admin);
  expect(r.status).toBe(200);
  return r.body.items;
}

describe('feedback', () => {
  it('takes a request from someone signed in and shows it on the admin page, newest first', async () => {
    const { b, libraryId } = await registered();
    const first = unique('Dark mode for covers');
    const second = unique('Love the voices');
    expect((await b.post('/v1/feedback', { kind: 'feature', body: `  ${first}  `, release: 'abc123' })).status).toBe(201);
    expect((await b.post('/v1/feedback', { kind: 'feedback', body: second })).status).toBe(201);

    const items = await list();
    const a = items.findIndex((f) => f.body === first);
    const s = items.findIndex((f) => f.body === second);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThan(a);
    expect(items[a]).toMatchObject({ kind: 'feature', body: first, library: libraryId, release: 'abc123', done: false });
    expect(items[s]).toMatchObject({ kind: 'feedback', library: libraryId, release: null });
  });

  it('takes one from someone with no library', async () => {
    const body = unique('No key yet');
    expect((await browser().post('/v1/feedback', { kind: 'feedback', body })).status).toBe(201);
    expect((await list()).find((f) => f.body === body)).toMatchObject({ library: null });
  });

  it('turns away empty, too long, unknown kinds and extra fields', async () => {
    const b = browser();
    for (const bad of [
      { kind: 'feedback', body: '   ' },
      { kind: 'feedback', body: 'x'.repeat(FEEDBACK_CHARS + 1) },
      { kind: 'question', body: 'hi' },
      { kind: 'feedback' },
      { kind: 'feedback', body: 'hi', library: 'someone-else' },
    ]) {
      expect((await b.post('/v1/feedback', bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await b.post('/v1/feedback', { kind: 'feedback', body: 'x'.repeat(FEEDBACK_CHARS) })).status).toBe(201);
  });

  it('slows down someone sending a lot', async () => {
    const b = browser();
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await b.post('/v1/feedback', { kind: 'feedback', body: `spam ${i}` })).status);
    expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('is read and marked done only with the admin token', async () => {
    const body = unique('Mark me');
    await browser().post('/v1/feedback', { kind: 'feature', body });
    const id = (await list()).find((f) => f.body === body)!.id;

    const b = browser();
    expect((await b.get('/admin/feedback')).status).toBe(401);
    expect((await b.get('/admin/feedback', { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await b.post(`/admin/feedback/${id}/done`, { done: true })).status).toBe(401);

    expect((await b.post(`/admin/feedback/${id}/done`, { done: true }, admin)).status).toBe(200);
    expect((await list()).find((f) => f.id === id)?.done).toBe(true);
    expect((await b.post(`/admin/feedback/${id}/done`, { done: false }, admin)).status).toBe(200);
    expect((await list()).find((f) => f.id === id)?.done).toBe(false);

    expect((await b.post('/admin/feedback/999999999/done', { done: true }, admin)).status).toBe(404);
    expect((await b.post('/admin/feedback/abc/done', { done: true }, admin)).status).toBe(400);
    expect((await b.post(`/admin/feedback/${id}/done`, { done: 'yes' }, admin)).status).toBe(400);
  });

  it('tells the library that sent it, once, that it’s being worked on', async () => {
    const { b } = await registered();
    const body = unique('Bigger pause button');
    await b.post('/v1/feedback', { kind: 'feature', body });
    const id = (await list()).find((f) => f.body === body)!.id;

    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [] });
    expect((await browser().post(`/admin/feedback/${id}/working`, { working: true }, admin)).status).toBe(200);
    expect((await list()).find((f) => f.id === id)).toMatchObject({ working: true, toldWorking: false });

    // Someone else, and no library at all, are told nothing.
    const other = await registered();
    expect((await other.b.post('/v1/feedback/replies')).body).toEqual({ replies: [] });
    expect((await browser().post('/v1/feedback/replies')).body).toEqual({ replies: [] });

    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [{ id, kind: 'working' }] });
    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [] });
    expect((await list()).find((f) => f.id === id)).toMatchObject({ working: true, toldWorking: true });

    // Working off and on again doesn't tell them twice.
    await browser().post(`/admin/feedback/${id}/working`, { working: false }, admin);
    await browser().post(`/admin/feedback/${id}/working`, { working: true }, admin);
    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [] });
  });

  it('tells a browser with no library by its sender id, and no one else', async () => {
    const sender = `s${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const body = unique('No key, still curious');
    expect((await browser().post('/v1/feedback', { kind: 'feature', body, sender })).status).toBe(201);
    const id = (await list()).find((f) => f.body === body)!.id;
    expect((await list()).find((f) => f.id === id)).toMatchObject({ library: null });

    await browser().post(`/admin/feedback/${id}/working`, { working: true }, admin);
    // Another sender, and none at all, are told nothing.
    expect((await browser().post('/v1/feedback/replies', { sender: 'someone-else-0000000' })).body).toEqual({ replies: [] });
    expect((await browser().post('/v1/feedback/replies')).body).toEqual({ replies: [] });

    // A new visit from the same browser, with no cookie: told once.
    expect((await browser().post('/v1/feedback/replies', { sender })).body).toEqual({ replies: [{ id, kind: 'working' }] });
    expect((await browser().post('/v1/feedback/replies', { sender })).body).toEqual({ replies: [] });

    const line = 'It’s in now.';
    await browser().post(`/admin/feedback/${id}/done`, { done: true, reply: line }, admin);
    // Once the browser has a library too, its sender id still finds what it sent before.
    const { b } = await registered();
    expect((await b.post('/v1/feedback/replies', { sender })).body).toEqual({ replies: [{ id, kind: 'done', reply: line }] });
  });

  it('turns away a sender id that isn’t one', async () => {
    const b = browser();
    for (const sender of ['short', 'x'.repeat(65), 'has spaces in it here', 'dots.are.not.ok.here', 42]) {
      expect((await b.post('/v1/feedback', { kind: 'feedback', body: 'hi', sender })).status, String(sender)).toBe(400);
      expect((await b.post('/v1/feedback/replies', { sender })).status, String(sender)).toBe(400);
    }
    expect((await b.post('/v1/feedback/replies', { library: 'someone' })).status).toBe(400);
  });

  it('tells it once that it’s done, with the admin’s line, and done says more than working', async () => {
    const { b } = await registered();
    const body = unique('Two voices for Devils');
    await b.post('/v1/feedback', { kind: 'feedback', body });
    const id = (await list()).find((f) => f.body === body)!.id;

    await browser().post(`/admin/feedback/${id}/working`, { working: true }, admin);
    const line = 'With two voices on, women’s words in Devils now read in a woman’s voice.';
    expect((await browser().post(`/admin/feedback/${id}/done`, { done: true, reply: `  ${line}\n ` }, admin)).status).toBe(200);
    expect((await list()).find((f) => f.id === id)).toMatchObject({ done: true, reply: line, toldDone: false });

    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [{ id, kind: 'done', reply: line }] });
    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [] });
    expect((await list()).find((f) => f.id === id)).toMatchObject({ toldDone: true, toldWorking: false });
  });

  it('keeps the line when Done comes again with none, and tells nothing for done without one', async () => {
    const { b } = await registered();
    const kept = unique('Keep my line');
    const bare = unique('Done, no line');
    await b.post('/v1/feedback', { kind: 'feature', body: kept });
    await b.post('/v1/feedback', { kind: 'feature', body: bare });
    const items = await list();
    const keptId = items.find((f) => f.body === kept)!.id;
    const bareId = items.find((f) => f.body === bare)!.id;

    await browser().post(`/admin/feedback/${keptId}/done`, { done: true, reply: 'It’s there now.' }, admin);
    await browser().post(`/admin/feedback/${keptId}/done`, { done: false }, admin);
    await browser().post(`/admin/feedback/${keptId}/done`, { done: true, reply: '   ' }, admin);
    expect((await list()).find((f) => f.id === keptId)).toMatchObject({ done: true, reply: 'It’s there now.' });

    await browser().post(`/admin/feedback/${bareId}/done`, { done: true }, admin);
    expect((await b.post('/v1/feedback/replies')).body).toEqual({ replies: [{ id: keptId, kind: 'done', reply: 'It’s there now.' }] });
  });

  it('turns away a line too long, and working or a line without the admin token', async () => {
    const body = unique('Too long a line');
    await browser().post('/v1/feedback', { kind: 'feature', body });
    const id = (await list()).find((f) => f.body === body)!.id;
    const b = browser();
    expect((await b.post(`/admin/feedback/${id}/working`, { working: true })).status).toBe(401);
    expect((await b.post(`/admin/feedback/${id}/done`, { done: true, reply: 'x'.repeat(FEEDBACK_REPLY_CHARS + 1) }, admin)).status).toBe(400);
    expect((await b.post(`/admin/feedback/${id}/done`, { done: true, reply: 'x'.repeat(FEEDBACK_REPLY_CHARS) }, admin)).status).toBe(200);
    expect((await b.post(`/admin/feedback/${id}/working`, { working: 'yes' }, admin)).status).toBe(400);
    expect((await b.post('/admin/feedback/999999999/working', { working: true }, admin)).status).toBe(404);
  });
});

/** A picture unlike any other test's: noise, so it's as heavy as a real one. */
const noise = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 120, sigma: 40 } } });
const base64 = async (picture: Sharp) => (await picture.toBuffer()).toString('base64');

async function itemSaying(body: string): Promise<FeedbackItem | undefined> {
  return (await list()).find((f) => f.body === body);
}

async function keptWith(body: string): Promise<KeptPicture[][]> {
  const { rows } = await primary.pool.query<{ pictures: KeptPicture[] }>('SELECT pictures FROM feedback WHERE body = $1', [body]);
  return rows.map((r) => r.pictures);
}

const pictureOf = (id: number, n: number | string, headers: Record<string, string> = admin, to = app) =>
  to.request(`/admin/feedback/${id}/pictures/${n}`, { headers });

describe('feedback with pictures and picks', () => {
  it('keeps them, and gives the pictures back to the admin alone', async () => {
    const body = unique('The page is cut');
    const pictures = [await base64(noise(320, 200).png()), await base64(noise(60, 90).jpeg()), await base64(noise(40, 40).webp())];
    const picks = { where: 'reading', what: 'looks', often: 'always' };
    expect((await browser().post('/v1/feedback', { kind: 'bug', body, picks, pictures })).status).toBe(201);
    const item = (await itemSaying(body))!;
    expect(item).toMatchObject({ kind: 'bug', picks });
    expect(item.pictures).toEqual([{ w: 320, h: 200 }, { w: 60, h: 90 }, { w: 40, h: 40 }]);

    const r = await pictureOf(item.id, 1);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect(r.headers.get('cache-control')).toMatch(/^private/);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 60, height: 90 });

    for (const headers of [{}, { authorization: 'Bearer wrong' }]) {
      const refused = await pictureOf(item.id, 0, headers as Record<string, string>);
      expect(refused.status).toBe(401);
      expect(refused.headers.get('cache-control')).toBe('no-store');
    }
    expect((await pictureOf(item.id, 3)).status).toBe(404);
    expect((await pictureOf(999_999_999, 0)).status).toBe(404);
    expect((await pictureOf(item.id, -1)).status).toBe(400);
    expect((await pictureOf(item.id, 'first')).status).toBe(400);
  });

  it('keeps them under feedback/ as WebP, and says 404 for one the store lost', async () => {
    const body = unique('Kept where');
    await browser().post('/v1/feedback', { kind: 'bug', body, pictures: [await base64(noise(50, 50).png())] });
    const [[picture]] = await keptWith(body);
    expect(picture.key).toMatch(/^feedback\/[0-9a-f]{64}\.webp$/);
    const stored = await fetch((await deps.storage.downloadLink(picture.key)).url);
    expect(stored.headers.get('content-type')).toBe('image/webp');
    expect((await stored.arrayBuffer()).byteLength).toBe(picture.bytes);

    await deps.storage.remove(picture.key);
    expect((await pictureOf((await itemSaying(body))!.id, 0)).status).toBe(404);
  });

  it('keeps nothing a camera wrote beside the picture, and turns it the way the camera meant', async () => {
    const body = unique('From my phone');
    const redOnTheLeft = Buffer.from('<svg width="400" height="200"><rect width="400" height="200" fill="blue"/><rect width="200" height="200" fill="red"/></svg>');
    const photo = sharp(redOnTheLeft)
      .withExif({ IFD0: { Model: 'Pocket 3' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '19/1 4/1 0/1' } })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><place>Home</place></x:xmpmeta>')
      .withIccProfile('p3')
      .withMetadata({ orientation: 6 })
      .jpeg();
    const sent = await photo.toBuffer();
    expect((await sharp(sent).metadata()).exif?.toString('latin1')).toContain('Pocket 3');
    await browser().post('/v1/feedback', { kind: 'bug', body, pictures: [sent.toString('base64')] });

    const item = (await itemSaying(body))!;
    expect(item.pictures).toEqual([{ w: 200, h: 400 }]);
    const kept = Buffer.from(await (await pictureOf(item.id, 0)).arrayBuffer());
    const meta = await sharp(kept).metadata();
    for (const beside of ['exif', 'xmp', 'icc', 'iptc', 'orientation'] as const) expect(meta[beside], beside).toBeUndefined();
    // Turned a quarter to the right, what was on the left is on top.
    const top = await sharp(kept).extract({ left: 100, top: 50, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect(top[0]).toBeGreaterThan(150);
    expect(top[2]).toBeLessThan(100);
  });

  it('makes one that’s too big smaller, and never a small one bigger', async () => {
    const body = unique('A tall one');
    const tall = await base64(noise(PICTURE_SIDE / 4, PICTURE_SIDE * 2).jpeg());
    const small = await base64(noise(30, 20).png());
    expect((await browser().post('/v1/feedback', { kind: 'bug', body, pictures: [tall, small] })).status).toBe(201);
    expect((await itemSaying(body))!.pictures).toEqual([{ w: PICTURE_SIDE / 8, h: PICTURE_SIDE }, { w: 30, h: 20 }]);
  });

  it('takes a picture with no words, and turns away neither', async () => {
    const b = browser();
    const pictures = [await base64(noise(77, 33).png())];
    expect((await b.post('/v1/feedback', { kind: 'bug', body: '  ', pictures })).status).toBe(201);
    const [newest] = await list();
    expect(newest).toMatchObject({ body: '', pictures: [{ w: 77, h: 33 }], picks: {} });
    for (const none of [{}, { pictures: [] }, { picks: { where: 'manga' } }]) {
      expect((await b.post('/v1/feedback', { kind: 'bug', body: '', ...none })).status, JSON.stringify(none)).toBe(400);
    }
  });

  it('turns away what isn’t a PNG, JPEG or WebP, or opens to something huge, and stores nothing of the ask', async () => {
    const stored: string[] = [];
    const storage = { ...deps.storage, write: async (key: string) => { stored.push(key); } };
    const counting = makeApp({ ...deps, storage });
    const good = await base64(noise(20, 20).png());
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>';
    const png = await noise(200, 200).png().toBuffer();
    // More than the app ever sends: a few bytes that would fill a small server.
    const huge = sharp({ create: { width: PICTURE_SIDE + 1, height: PICTURE_SIDE, channels: 3, background: '#fff' } }).png();
    const bad = {
      words: Buffer.from('not a picture at all').toString('base64'),
      svg: Buffer.from(svg).toString('base64'),
      'svg after a WebP’s first bytes': Buffer.from(`RIFF0000WEBP${svg}`).toString('base64'),
      gif: await base64(noise(20, 20).gif()),
      tiff: await base64(noise(20, 20).tiff()),
      'half a png': png.subarray(0, png.length / 2).toString('base64'),
      huge: await base64(huge),
    };
    for (const [name, picture] of Object.entries(bad)) {
      const body = unique(name);
      const r = await browser(undefined, counting).post('/v1/feedback', { kind: 'bug', body, pictures: [good, picture] });
      expect(r.status, name).toBe(400);
      expect(r.body.code, name).toBe('bad_picture');
      expect(await keptWith(body), name).toEqual([]);
    }
    expect(stored).toEqual([]);
    for (const picture of ['', 'not base64!', 42]) {
      expect((await browser().post('/v1/feedback', { kind: 'bug', body: 'hi', pictures: [picture] })).status, String(picture)).toBe(400);
    }
  });

  it('turns away picks that aren’t on offer', async () => {
    const b = browser();
    for (const picks of [{ where: 'moon' }, { what: 'always' }, { often: '' }, { why: 'new' }, 'reading']) {
      expect((await b.post('/v1/feedback', { kind: 'bug', body: 'hi', picks })).status, JSON.stringify(picks)).toBe(400);
    }
  });

  it('may weigh more than any other ask, up to its own limit', async () => {
    const body = unique('Heavy');
    const heavy = await base64(noise(1000, 1000).png());
    expect(heavy.length).toBeGreaterThan(1024 * 1024);
    expect((await browser().post('/v1/feedback', { kind: 'bug', body, pictures: [heavy] })).status).toBe(201);
    expect((await itemSaying(body))!.pictures).toEqual([{ w: 1000, h: 1000 }]);

    const over = await browser().post('/v1/feedback', { kind: 'bug', body: 'x'.repeat(FEEDBACK_BYTES) });
    expect(over.status).toBe(413);
    const elsewhere = { name: 'x'.repeat(1024 * 1024) };
    for (const path of ['/v1/feedback/replies', '/v1/shared/create', '/v1/sync/push']) {
      expect((await browser().post(path, elsewhere)).status, path).toBe(413);
    }
  });

  it('is kept once, under the same names, when the app sends it again', async () => {
    const body = unique('Twice');
    const sent = { kind: 'bug', body, pictures: [await base64(noise(90, 90).png())] };
    const written: string[] = [];
    const write: typeof deps.storage.write = (key, ...rest) => {
      written.push(key);
      return deps.storage.write(key, ...rest);
    };
    const watched = makeApp({ ...deps, storage: { ...deps.storage, write } });
    const path = `/v1/feedback?once=${randomUUID()}`;
    for (const to of [watched, watched]) {
      const r = await browser(undefined, to).post(path, sent);
      expect([r.status, r.body]).toEqual([201, { ok: true }]);
    }
    expect(await keptWith(body)).toHaveLength(1);
    expect(written).toHaveLength(2);
    expect(written[1]).toBe(written[0]);
  });

  it('takes in two big asks at once, and sends the next to another server without reading it', async () => {
    let letGo = () => {};
    const held = new Promise<void>((done) => { letGo = done; });
    let writing = 0;
    const write = async () => { writing += 1; await held; };
    const slow = makeApp({ ...deps, storage: { ...deps.storage, write } });
    const pictures = [await base64(noise(30, 30).png())];
    const big = { 'content-length': String(FEEDBACK_BYTES) };
    const send = (body: string, headers: Record<string, string>) => browser(undefined, slow).post('/v1/feedback', { kind: 'bug', body, pictures }, headers);

    const two = [send('one', big), send('two', big)];
    await expect.poll(() => writing).toBe(2);
    const third = await send('three', big);
    expect([third.status, third.body.code]).toEqual([503, 'pictures_away']);
    // One that doesn't say its length may be as big.
    expect((await send('four', {})).status).toBe(503);
    const words = await browser(undefined, slow).post('/v1/feedback', { kind: 'bug', body: 'Only words' }, { 'content-length': '60' });
    expect(words.status).toBe(201);

    letGo();
    expect((await Promise.all(two)).map((r) => r.status)).toEqual([201, 201]);
    expect((await send('five', big)).status).toBe(201);
  });

  it('counts an ask before reading it', async () => {
    const b = browser();
    for (let i = 0; i < 10; i++) await b.post('/v1/feedback', { kind: 'bug', body: `ask ${i}` });
    expect((await b.post('/v1/feedback', { kind: 'bug', body: 'x'.repeat(FEEDBACK_BYTES) })).status).toBe(429);
  });

  it('stores a picture sent twice in one ask once', async () => {
    const written: string[] = [];
    const storage = { ...deps.storage, write: async (key: string) => { written.push(key); } };
    const body = unique('The same one');
    const picture = await base64(noise(50, 40).png());
    expect((await browser(undefined, makeApp({ ...deps, storage })).post('/v1/feedback', { kind: 'bug', body, pictures: [picture, picture] })).status).toBe(201);
    expect(written).toHaveLength(1);
    expect((await itemSaying(body))!.pictures).toEqual([{ w: 50, h: 40 }, { w: 50, h: 40 }]);
  });

  it('takes words while the file store is away, and says so of pictures, keeping neither half', async () => {
    const away = makeApp({ ...deps, storage: makeStorage({ ...env, S3_ENDPOINT: 'http://127.0.0.1:1' }) });
    const words = unique('Only words');
    expect((await browser(undefined, away).post('/v1/feedback', { kind: 'bug', body: words })).status).toBe(201);
    expect(await keptWith(words)).toEqual([[]]);

    const body = unique('With a picture');
    const sent = { kind: 'bug', body, pictures: [await base64(noise(40, 30).png())] };
    const path = `/v1/feedback?once=${randomUUID()}`;
    const r = await browser(undefined, away).post(path, sent);
    // The app asks its next server on a 503 (frontend lib/api.ts), with the same id.
    expect([r.status, r.body.code]).toEqual([503, 'pictures_away']);
    expect(await keptWith(body)).toEqual([]);
    expect((await browser().post(path, sent)).status).toBe(201);
    const item = (await itemSaying(body))!;
    expect((await pictureOf(item.id, 0, admin, away)).status).toBe(503);
    expect((await pictureOf(item.id, 0)).status).toBe(200);
  });

  it('is taken by a server that sends JSON alone', async () => {
    const jsonOnly = makeApp({ ...deps, env: { ...env, JSON_ONLY: true } });
    const body = unique('By way of Oregon');
    const sent = { kind: 'bug', body, pictures: [await base64(noise(40, 30).png())] };
    expect((await browser(undefined, jsonOnly).post('/v1/feedback', sent)).status).toBe(201);
    expect((await itemSaying(body))!.pictures).toEqual([{ w: 40, h: 30 }]);
  });

  it('takes what an older app sends, and shows rows from before pictures', async () => {
    const body = unique('Old app');
    expect((await browser().post('/v1/feedback', { kind: 'feedback', body, release: 'old1', sender: 'an-older-browser-01' })).status).toBe(201);
    expect(await itemSaying(body)).toMatchObject({ kind: 'feedback', body, release: 'old1', picks: {}, pictures: [] });

    const before = unique('Old row');
    await primary.pool.query(`INSERT INTO feedback (kind, body) VALUES ('feedback', $1)`, [before]);
    const item = (await itemSaying(before))!;
    expect(item).toMatchObject({ picks: {}, pictures: [] });
    expect((await pictureOf(item.id, 0)).status).toBe(404);
  });
});
