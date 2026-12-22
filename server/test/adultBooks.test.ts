import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkAdultBooks, toldAdult } from '../src/jobs/adultBooks.ts';
import { Unreadable, type Sampler, type Storage } from '../src/jobs/langs.ts';
import type { Asking, Tidier } from '../src/lib/tidier.ts';
import { book, browser, deps, primary, push, registered } from './helpers.ts';

/*
 * Whether each book is 18+ (jobs/adultBooks.ts): asked once per file, kept, copied into every
 * library holding that file, with a reader's own mark over it. A book's "file" here is text saying
 * what the model should answer, `adult:yes …`: the sampler hands it on as the one passage.
 */

type Reader = Awaited<ReturnType<typeof registered>>['b'];
const pulled = async (b: Reader, id: string) => (await b.get('/v1/sync/pull?since=0')).body.books.find((x: { id: string }) => x.id === id);

/** Answers as the passage says, counting the prompts it's asked and how hard it thinks. */
function model() {
  const m = { asked: [] as string[], thinking: [] as string[], later: [] as boolean[] } as Tidier & { asked: string[]; thinking: string[]; later: boolean[] };
  m.json = async <T,>(_s: string, prompt: string, o: Asking) => {
    m.asked.push(prompt);
    m.thinking.push(o.thinking);
    m.later.push(o.later === true);
    const said = /adult:(\S+)/.exec(prompt)?.[1] ?? '';
    if (said === 'down') throw new Error('Every model is down.');
    if (said === 'odd') return { value: { adult: 'maybe' } as T, model: 'gpt-6.1-terra:medium' };
    return { value: { adult: said === 'yes' } as T, model: 'gpt-6.1-terra:medium' };
  };
  return m;
}

const sampler: Sampler = async (bytes) => {
  const text = bytes.toString();
  if (text.startsWith('nowords')) return [];
  if (text.startsWith('broken')) throw new Unreadable('It filled the memory.');
  return [text];
};
const storage = deps.storage as Storage;

/** Runs until nothing in the test database is left to ask about: other tests' books are there too. */
async function tellAll(m: Tidier) {
  for (let i = 0; i < 50; i++) {
    const r = await checkAdultBooks(primary.pool, m, storage, sampler);
    if (r.asked === 0) return;
  }
}

async function upload(b: Reader, body: Buffer, mime = 'application/epub+zip') {
  const ask = await b.post('/v1/uploads', { sha256: createHash('sha256').update(body).digest('hex'), size: body.length, mime, kind: 'book' });
  await fetch(ask.body.upload.url, { method: 'PUT', headers: ask.body.upload.headers, body });
  await b.post(`/v1/uploads/${ask.body.fileId}/complete`);
  return ask.body.fileId as string;
}

const text = (said: string) => Buffer.from(`adult:${said} ${Math.random()}`);
const asking = (m: { asked: string[] }, body: Buffer) => m.asked.some((p) => p.includes(body.toString()));

describe('the model marks 18+ books', () => {
  it('asks once per file, in the background, with the title, and marks it in every library holding it', async () => {
    const { b } = await registered();
    const spicy = text('yes');
    const one = book({ title: 'A night in Paris', author: 'Someone', fileId: await upload(b, spicy) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }));
    expect((await pulled(b, one.id)).adult).toBeUndefined();

    const m = model();
    await tellAll(m);
    const prompt = m.asked.find((p) => p.includes(spicy.toString()))!;
    expect(prompt).toContain('Title: A night in Paris');
    expect(prompt).toContain('Author: Someone');
    expect(new Set(m.thinking)).toEqual(new Set(['medium']));
    expect(new Set(m.later)).toEqual(new Set([true]));
    expect((await pulled(b, one.id)).adult).toBe(true);

    // The same file in another library has it at once, from what's kept, without asking again.
    const other = await registered();
    const copy = book({ fileId: await upload(other.b, spicy) });
    await other.b.post('/v1/sync/push', push('c', { type: 'book.put', book: copy }));
    expect((await pulled(other.b, copy.id)).adult).toBe(true);
    const again = model();
    await tellAll(again);
    expect(asking(again, spicy)).toBe(false);
  });

  it('marks a book that isn’t 18+ as such, and a library that got the file before the answer', async () => {
    const { b } = await registered();
    const plain = text('no');
    const one = book({ fileId: await upload(b, plain) });
    const other = await registered();
    const two = book({ fileId: await upload(other.b, plain) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }));
    await other.b.post('/v1/sync/push', push('c', { type: 'book.put', book: two }));
    const m = model();
    await tellAll(m);
    expect(m.asked.filter((p) => p.includes(plain.toString()))).toHaveLength(1);
    expect((await pulled(b, one.id)).adult).toBe(false);
    expect((await pulled(other.b, two.id)).adult).toBe(false);
  });

  it('asks about a book with no words by its title alone', async () => {
    const { b } = await registered();
    const scanned = Buffer.from(`nowords ${Math.random()}`);
    const pdf = book({ title: `Scanned ${Math.random()}`, format: 'PDF', fileId: await upload(b, scanned, 'application/pdf') });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: pdf }));
    const m = model();
    await tellAll(m);
    expect(m.asked.some((p) => p.includes(pdf.title) && !p.includes('Passage'))).toBe(true);
    expect((await pulled(b, pdf.id)).adult).toBe(false);
  });

  it('waits before asking again about a book no model answered, or answered oddly', async () => {
    const { b } = await registered();
    const down = text('down');
    const odd = text('odd');
    const one = book({ fileId: await upload(b, down) });
    const two = book({ fileId: await upload(b, odd) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }, { type: 'book.put', book: two }));
    const first = model();
    await tellAll(first);
    expect(asking(first, down)).toBe(true);
    expect(asking(first, odd)).toBe(true);
    expect((await pulled(b, one.id)).adult).toBeUndefined();
    expect((await pulled(b, two.id)).adult).toBeUndefined();
    const soon = model();
    await tellAll(soon);
    expect(asking(soon, down)).toBe(false);
    expect(asking(soon, odd)).toBe(false);
  });

  it('gives a new file its own answer, and none until it is told', async () => {
    const { b } = await registered();
    const first = book({ fileId: await upload(b, text('yes')) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: first }));
    await tellAll(model());
    expect((await pulled(b, first.id)).adult).toBe(true);

    const clean = await upload(b, text('no'));
    await b.post('/v1/sync/push', push('c', { type: 'book.files', bookId: first.id, fileId: clean }));
    expect((await pulled(b, first.id)).adult).toBeUndefined();
    await tellAll(model());
    expect((await pulled(b, first.id)).adult).toBe(false);
  });

  it('asks about a book that can’t be read by its title and author', async () => {
    const { b } = await registered();
    const title = `Unreadable ${Math.random()}`;
    const bad = book({ title, author: 'Someone', fileId: await upload(b, Buffer.from(`broken ${title}`)) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: bad }));
    const m = model();
    await tellAll(m);
    const prompt = m.asked.find((p) => p.includes(title))!;
    expect(prompt).toContain('Author: Someone');
    expect(prompt).not.toContain('Passage');
    expect(await primary.pool.query('SELECT 1 FROM book_adult ba JOIN blobs f ON f.sha256 = ba.key WHERE f.id = $1', [bad.fileId])).toMatchObject({ rowCount: 1 });
  });

  it('never asks about manga, from Browse or uploaded, nor samples', async () => {
    const { b } = await registered();
    const comic = text('yes');
    const cbz = book({ format: 'CBZ', fileId: await upload(b, comic, 'application/vnd.comicbook+zip') });
    const manga = book({ source: 'remote', format: 'CBZ', url: `sw:12:m${Math.random().toString(16).slice(2)}` });
    const sample = book({ source: 'sample', url: '/samples/alice.epub' });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: cbz }, { type: 'book.put', book: manga }, { type: 'book.put', book: sample }));
    const m = model();
    await tellAll(m);
    expect(asking(m, comic)).toBe(false);
    expect((await pulled(b, cbz.id)).adult).toBeUndefined();
  });
});

describe('a reader’s own 18+ mark', () => {
  it('syncs as their own edit, false and cleared too, and leaves the model’s answer as it is', async () => {
    const { b } = await registered();
    const one = book({ fileId: await upload(b, text('yes')) });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: one }));
    await tellAll(model());

    await b.post('/v1/sync/push', push('c', { type: 'edit.put', bookId: one.id, edit: { adult: false } }));
    let got = await pulled(b, one.id);
    expect(got.adult).toBe(true);
    expect(got.edit.adult).toBe(false);

    await b.post('/v1/sync/push', push('c', { type: 'edit.put', bookId: one.id, edit: { adult: null } }));
    got = await pulled(b, one.id);
    expect('adult' in got.edit).toBe(false);
  });

  it('goes over the model’s answer for those a library is shared with, and in the feed’s counts', async () => {
    const { b, key } = await registered();
    const marked = book({ shared: true, fileId: await upload(b, text('no')) });
    const told = book({ shared: true, fileId: await upload(b, text('yes')) });
    const manga = book({ shared: true, source: 'remote', format: 'CBZ', url: `sw:12:m${Math.random().toString(16).slice(2)}`, adult: true });
    await b.post('/v1/sync/push', push('c', { type: 'book.put', book: marked }, { type: 'book.put', book: told }, { type: 'book.put', book: manga }));
    await tellAll(model());
    await b.post('/v1/sync/push', push('c', { type: 'edit.put', bookId: marked.id, edit: { adult: true } }, { type: 'edit.put', bookId: told.id, edit: { adult: false } }));

    const token = (await b.post('/v1/shared/open', { key })).body.token as string;
    const shared = (await browser().post('/v1/shared/books', { token })).body.books as Array<{ id: string; adult?: boolean }>;
    expect(shared.find((x) => x.id === marked.id)?.adult).toBe(true);
    expect(shared.find((x) => x.id === told.id)?.adult).toBe(false);

    await b.post('/v1/shared/public', { on: true });
    const mine = (await b.get('/v1/shared/feed')).body.libraries.find((l: { own: boolean }) => l.own) as { adult: number; adultBooks: number };
    expect(mine?.adult).toBe(1);
    expect(mine?.adultBooks).toBe(1);
  });
});

describe('the model’s answer', () => {
  it('is true or false, or nothing', () => {
    expect(toldAdult({ adult: true })).toBe(true);
    expect(toldAdult({ adult: false })).toBe(false);
    expect(toldAdult({ adult: 'yes' })).toBeNull();
    expect(toldAdult({})).toBeNull();
    expect(toldAdult(null)).toBeNull();
  });
});
