import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeApp } from '../src/app.ts';
import { checkLangs, imageSampler, UNDETERMINED, toldLang, Unreadable, type Sampler, type Storage } from '../src/jobs/langs.ts';
import { ModelsOffline, type Asking, type Tidier } from '../src/lib/tidier.ts';
import { newLibraryKey } from '@breader/shared';
import { book, browser, deps, primary, push, registered } from './helpers.ts';

/*
 * The language each book is in (jobs/langs.ts): asked once per file, kept, and copied into every
 * library holding that file. A book's "file" here is text naming its language, `lang:fr …`: the
 * sampler hands it on as the one passage, and the model reads the language off it.
 */

type Reader = Awaited<ReturnType<typeof registered>>['b'];
const pulled = async (b: Reader, id: string) => (await b.get('/v1/sync/pull?since=0')).body.books.find((x: { id: string }) => x.id === id);

/** Gives the language its passage names, counting the passages it's asked about and how hard it thinks. */
function model() {
  const m = { asked: [] as string[], thinking: [] as string[] } as Tidier & { asked: string[]; thinking: string[] };
  m.json = async <T,>(_s: string, prompt: string, o: Asking) => {
    m.asked.push(prompt);
    m.thinking.push(o.thinking);
    const said = /lang:(\S+)/.exec(prompt)?.[1] ?? '';
    if (said === 'down') throw new Error('Every model is down.');
    if (said === 'offline') throw new ModelsOffline('No model could be reached.');
    return { value: { lang: said } as T, model: 'gpt-6.1-terra:low' };
  };
  return m;
}

/** The book's text as its one passage, or none for a book with no words. */
const sampler: Sampler = async (bytes) => {
  const text = bytes.toString();
  if (text.startsWith('nowords')) return [];
  return [text];
};
const storage = deps.storage as Storage;

/** Runs until nothing in the test database is left to ask about: other tests' books are there too. */
async function tellAll(m: Tidier, s: Sampler = sampler) {
  for (let i = 0; i < 50; i++) {
    const r = await checkLangs(primary.pool, m, storage, s);
    if (r.asked === 0) return;
  }
}

async function upload(b: Reader, body: Buffer, mime = 'application/epub+zip', kind = 'book') {
  const ask = await b.post('/v1/uploads', { sha256: createHash('sha256').update(body).digest('hex'), size: body.length, mime, kind });
  await fetch(ask.body.upload.url, { method: 'PUT', headers: ask.body.upload.headers, body });
  await b.post(`/v1/uploads/${ask.body.fileId}/complete`);
  return ask.body.fileId as string;
}

const text = (lang: string) => Buffer.from(`lang:${lang} ${Math.random()}`);
const asking = (m: { asked: string[] }, body: Buffer) => m.asked.some((p) => p.includes(body.toString()));

describe('the model tells books’ languages', () => {
  it('asks once per file, at low thinking, and marks it in every library holding it', async () => {
    const { b } = await registered();
    const french = text('fr');
    const fr = book({ fileId: await upload(b, french) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: fr }));
    expect((await pulled(b, fr.id)).lang).toBeUndefined();

    const m = model();
    await tellAll(m);
    expect(asking(m, french)).toBe(true);
    expect(new Set(m.thinking)).toEqual(new Set(['low']));
    expect((await pulled(b, fr.id)).lang).toBe('fr');

    // The same file in another library has it at once, from what's kept, without asking again.
    const other = await registered();
    const copy = book({ fileId: await upload(other.b, french) });
    await other.b.post('/v1/sync/push', push('c', { type: 'book.put', book: copy }));
    expect((await pulled(other.b, copy.id)).lang).toBe('fr');
    const again = model();
    await tellAll(again);
    expect(asking(again, french)).toBe(false);
  });

  it('marks a book whose library got the file before the answer came', async () => {
    const { b } = await registered();
    const german = text('de');
    const one = book({ fileId: await upload(b, german) });
    const other = await registered();
    const two = book({ fileId: await upload(other.b, german) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }));
    await other.b.post('/v1/sync/push', push('c', { type: 'book.put', book: two }));
    const m = model();
    await tellAll(m);
    expect(m.asked.filter((p) => p.includes(german.toString()))).toHaveLength(1);
    expect((await pulled(b, one.id)).lang).toBe('de');
    expect((await pulled(other.b, two.id)).lang).toBe('de');
  });

  it('gives a new file its own language, and none until it is told', async () => {
    const { b } = await registered();
    const first = book({ fileId: await upload(b, text('es')) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: first }));
    await tellAll(model());
    expect((await pulled(b, first.id)).lang).toBe('es');

    const portuguese = await upload(b, text('pt'));
    await b.post('/v1/sync/push', push('c', { type: 'book.files', bookId: first.id, fileId: portuguese }));
    expect((await pulled(b, first.id)).lang).toBeUndefined();
    await tellAll(model());
    expect((await pulled(b, first.id)).lang).toBe('pt');

    // Its cover alone changing keeps the language.
    const cover = await upload(b, Buffer.from(`cover ${Math.random()}`), 'image/png', 'cover');
    await b.post('/v1/sync/push', push('c', { type: 'book.files', bookId: first.id, coverId: cover }));
    expect((await pulled(b, first.id)).lang).toBe('pt');
  });

  it('keeps `und` for a book with no words, without asking the model', async () => {
    const { b } = await registered();
    const scanned = Buffer.from(`nowords ${Math.random()}`);
    const pdf = book({ format: 'PDF', fileId: await upload(b, scanned, 'application/pdf') });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: pdf }));
    const m = model();
    await tellAll(m);
    expect(asking(m, scanned)).toBe(false);
    expect((await pulled(b, pdf.id)).lang).toBe(UNDETERMINED);
  });

  it('keeps `und` while no model can be reached, then takes the model’s answer once one can', async () => {
    const { b } = await registered();
    const body = Buffer.from(`lang:offline ${Math.random()}`);
    const sha = createHash('sha256').update(body).digest('hex');
    const one = book({ fileId: await upload(b, body) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }));
    const m = model();
    await tellAll(m);
    expect(asking(m, body)).toBe(true);
    expect((await pulled(b, one.id)).lang).toBe(UNDETERMINED);

    // Not asked again straight away.
    const soon = model();
    await tellAll(soon);
    expect(asking(soon, body)).toBe(false);

    // Half an hour on, the model is there again and says French.
    await primary.pool.query(`UPDATE book_langs SET at = now() - interval '31 minutes' WHERE key = $1`, [sha]);
    const back = model();
    back.json = async <T,>(_s: string, prompt: string) => {
      back.asked.push(prompt);
      return { value: { lang: 'fr' } as T, model: 'gpt-6.1-terra:low' };
    };
    await tellAll(back);
    expect(asking(back, body)).toBe(true);
    expect((await pulled(b, one.id)).lang).toBe('fr');
    const { rows } = await primary.pool.query('SELECT lang, by FROM book_langs WHERE key = $1', [sha]);
    expect(rows[0]).toEqual({ lang: 'fr', by: 'gpt-6.1-terra:low' });
  });

  it('waits before asking again about a book no model answered, or answered oddly', async () => {
    const { b } = await registered();
    const down = text('down');
    const odd = text('French');
    const lost = book({ fileId: await upload(b, down) });
    const strange = book({ fileId: await upload(b, odd) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: lost }, { type: 'book.put', book: strange }));
    const m = model();
    await tellAll(m);
    expect(asking(m, down)).toBe(true);
    expect(asking(m, odd)).toBe(true);
    const again = model();
    await tellAll(again);
    expect(asking(again, down)).toBe(false);
    expect(asking(again, odd)).toBe(false);
    expect((await pulled(b, lost.id)).lang).toBeUndefined();
    expect((await pulled(b, strange.id)).lang).toBeUndefined();
  });

  it('leaves out a book the sampler couldn’t read, and asks again later', async () => {
    const { b } = await registered();
    const broken = text('it');
    const bad = book({ fileId: await upload(b, broken) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: bad }));
    const failing: Sampler = async (bytes) => {
      if (bytes.toString() === broken.toString()) throw new Error('Not a book.');
      return sampler(bytes, 'EPUB');
    };
    const m = model();
    await tellAll(m, failing);
    expect(asking(m, broken)).toBe(false);
    expect((await pulled(b, bad.id)).lang).toBeUndefined();
  });

  it('asks the reader of a book the sampler can never read, and tries it no more', async () => {
    const { b } = await registered();
    const broken = text('it');
    const bad = book({ fileId: await upload(b, broken) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: bad }));
    let tries = 0;
    const failing: Sampler = async (bytes) => {
      expect(bytes).toBe(broken);
      tries += 1;
      throw new Unreadable('It filled the memory.');
    };
    // Its file alone, and not from the store, which goes by the clock moved on below.
    const { rows: [{ key }] } = await primary.pool.query('SELECT r2_key AS key FROM blobs WHERE id = $1', [bad.fileId]);
    const alone: Storage = { read: async (asked) => (asked === key ? broken : null) };
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      for (let i = 0; i < 5; i++) {
        vi.setSystemTime(now + i * 60 * 60_000);
        await checkLangs(primary.pool, model(), alone, failing);
        if (i < 2) expect((await pulled(b, bad.id)).lang).toBeUndefined();
      }
    } finally {
      vi.useRealTimers();
    }
    expect(tries).toBe(3);
    expect((await pulled(b, bad.id)).lang).toBe(UNDETERMINED);
  });

  it('never asks about manga, from Browse or uploaded, nor samples', async () => {
    const { b } = await registered();
    const comic = text('ja');
    const cbz = book({ format: 'CBZ', fileId: await upload(b, comic, 'application/vnd.comicbook+zip') });
    const manga = book({ source: 'remote', format: 'CBZ', url: `sw:12:m${Math.random().toString(16).slice(2)}` });
    const sample = book({ source: 'sample', url: '/samples/alice.epub' });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: cbz }, { type: 'book.put', book: manga }, { type: 'book.put', book: sample }));
    const m = model();
    await tellAll(m);
    expect(asking(m, comic)).toBe(false);
    expect((await pulled(b, cbz.id)).lang).toBeUndefined();
  });

  it('shows the language to those a library is shared with', async () => {
    const { b, key } = await registered();
    const fr = book({ shared: true, fileId: await upload(b, text('fr')) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: fr }));
    await tellAll(model());
    const token = (await b.post('/v1/shared/open', { key })).body.token as string;
    const shared = (await browser().post('/v1/shared/books', { token })).body.books.find((x: { id: string }) => x.id === fr.id);
    expect(shared.lang).toBe('fr');
  });

  it('is asked to run soon when a push gives a book its file, and only then', async () => {
    let pokes = 0;
    const app = makeApp({ ...deps, bookFiles: { poke: () => { pokes += 1; } } });
    const via = browser(undefined, app);
    const r = await via.post('/v1/libraries', { libraryId: crypto.randomUUID(), key: newLibraryKey() });
    expect(r.status).toBe(201);
    const fileId = await upload(via, text('fr'));
    const noFile = book();
    await via.post('/v1/sync/push', push('p', { type: 'book.put', book: noFile }));
    expect(pokes).toBe(0);
    await via.post('/v1/sync/push', push('p', { type: 'book.put', book: book({ fileId }) }));
    expect(pokes).toBe(1);
    await via.post('/v1/sync/push', push('p', { type: 'book.files', bookId: noFile.id, fileId }));
    expect(pokes).toBe(2);
  });
});

describe('the model’s answer', () => {
  it('is two or three small letters, or nothing', () => {
    expect(toldLang({ lang: 'fr' })).toBe('fr');
    expect(toldLang({ lang: ' DE ' })).toBe('de');
    expect(toldLang({ lang: 'fil' })).toBe('fil');
    expect(toldLang({ lang: 'und' })).toBe('und');
    expect(toldLang({ lang: 'fren' })).toBeNull();
    expect(toldLang({ lang: 'French' })).toBeNull();
    expect(toldLang({ lang: 'pt-BR' })).toBeNull();
    expect(toldLang({ lang: '' })).toBeNull();
    expect(toldLang({ lang: 3 })).toBeNull();
    expect(toldLang({})).toBeNull();
    expect(toldLang(null)).toBeNull();
    expect(toldLang('fr')).toBeNull();
  });
});

describe('the image’s sampler', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sampler-'));
  /** A sampler script that does what `body` says with the book it's handed on stdin. */
  const script = (name: string, body: string) => {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(path, `let s = ''; process.stdin.on('data', (d) => (s += d)).on('end', () => { const format = process.argv[2]; ${body} });`);
    return imageSampler(path)!;
  };

  it('is missing where the build has none', () => {
    expect(imageSampler(join(dir, 'none.js'))).toBeNull();
  });

  it('hands the book and its format to the script and reads its passages back', async () => {
    const echo = script('echo', `process.stdout.write(JSON.stringify({ passages: [format, s] }));`);
    const big = Buffer.alloc(3_000_000, 'a');
    const out = await echo(big, 'EPUB');
    expect(out[0]).toBe('EPUB');
    expect(out[1]).toHaveLength(big.length);
  });

  it('throws when the script fails, with what it said, or answers with no JSON', async () => {
    const fails = script('fails', `process.stderr.write('Not a book.'); process.exit(1);`);
    await expect(fails(Buffer.from('x'), 'EPUB')).rejects.toThrow('Not a book.');
    await expect(fails(Buffer.from('x'), 'EPUB')).rejects.toBeInstanceOf(Unreadable);
    const garbled = script('garbled', `process.stdout.write('{passages');`);
    await expect(garbled(Buffer.from('x'), 'EPUB')).rejects.toThrow();
  });

  it('says why the script failed, however many warnings came first', async () => {
    const warns = script('warns', `process.stderr.write('Warning: no canvas. '.repeat(50) + 'Not a book.'); process.exit(1);`);
    await expect(warns(Buffer.from('x'), 'PDF')).rejects.toThrow('Not a book.');
  });

  it('stops when asked to', async () => {
    const stuck = script('stuck', `setInterval(() => {}, 1000);`);
    const stop = new AbortController();
    const going = stuck(Buffer.from('x'), 'EPUB', stop.signal);
    stop.abort();
    await expect(going).rejects.not.toBeInstanceOf(Unreadable);
  });

  it('gives a book only so much memory', async () => {
    const heap = script('heap', `process.stdout.write(JSON.stringify({ passages: [String(process.getBuiltinModule('v8').getHeapStatistics().heap_size_limit)] }));`);
    const [limit] = await heap(Buffer.from('x'), 'EPUB');
    expect(Number(limit)).toBeLessThan(3500 * 1024 * 1024);
  });
});
