import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { QueueBook } from '../lib.ts';
import { epub } from './lantern.ts';

/*
 * Opening a book's file: in a process of its own, so a file that can't be opened never ends the
 * marker, and one that keeps failing is set aside until the admin page asks for it again.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
const { openAgain, openBook, startBook, uncountOpens } = await import('../fetch.ts');
const { bookDir, isFetched, readJson, writeJson } = await import('../lib.ts');
const { newJob, runIn } = await import('../jobs.ts');

function bookOf(name: string, bytes: Uint8Array): QueueBook {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    rank: 1, key: `${name}-${sha256.slice(0, 8)}`, sha256, title: name, author: '', format: 'EPUB', size: bytes.length, r2Key: 'x',
    started: false, progress: 0, lastRead: '2026-01-01T00:00:00.000Z', added: '2026-01-01T00:00:00.000Z', readers: 1,
  };
}
const note = (b: QueueBook) => join(bookDir(b.key), 'opening.json');

/** An EPUB of 200 KB whose one chapter unpacks to 90 MB. */
async function bomb(): Promise<Uint8Array> {
  const JSZip = createRequire(new URL('../../../frontend/package.json', import.meta.url))('jszip');
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="b.opf"/></rootfiles></container>');
  zip.file('b.opf', '<package><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>');
  zip.file('c.xhtml', '<p>a b</p>'.repeat(9_000_000));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

test('a book opens, and leaves no note that it was open', async () => {
  const bytes = await epub();
  const b = bookOf('lantern', bytes);
  const { book } = await startBook(b, bytes);
  assert.equal(book.title, 'The Test Lantern');
  assert.ok(book.parts.length > 0);
  assert.equal(existsSync(note(b)), false);
  await openBook(b);
  assert.equal(existsSync(note(b)), false);
});

test('a file that unpacks past any book is refused, and set aside the third time, until it’s asked for again', async () => {
  const bytes = await bomb();
  const b = bookOf('bomb', bytes);
  for (let i = 0; i < 2; i++) await assert.rejects(startBook(b, bytes), /unpacks to more than a book can hold/);
  assert.equal(isFetched(b.key), false);
  await assert.rejects(startBook(b, bytes), /set aside.*unpacks to more than a book can hold/);
  assert.equal(readJson<{ times: number }>(note(b)).times, 2);
  openAgain(b.key);
  await assert.rejects(startBook(b, bytes), (e: Error) => !e.message.includes('set aside'));
});

test('a book the marker ended with open twice is set aside', async () => {
  const bytes = await epub();
  const b = bookOf('ended', bytes);
  await startBook(b, bytes);
  writeJson(note(b), { times: 2 });
  await assert.rejects(openBook(b), /set aside. The marker ended each time/);
  writeJson(note(b), { times: 1 });
  await openBook(b);
  assert.equal(existsSync(note(b)), false);
});

test('a book stopped from the admin page while it opens isn’t counted against it', async () => {
  const bytes = await epub();
  const b = bookOf('stopped', bytes);
  const job = newJob(b.key, b.title, 'marks', b.sha256);
  const going = runIn(job, () => startBook(b, bytes));
  job.controller.abort();
  await assert.rejects(going);
  assert.equal(readJson<{ times: number }>(note(b)).times, 0);
});

test('a marker that’s told to end counts no book it has open against it', async () => {
  const bytes = await epub();
  const b = bookOf('told', bytes);
  const going = startBook(b, bytes);
  assert.equal(readJson<{ times: number }>(note(b)).times, 1);
  uncountOpens();
  assert.equal(readJson<{ times: number }>(note(b)).times, 0);
  await going;
  assert.equal(existsSync(note(b)), false);
  uncountOpens();
  assert.equal(existsSync(note(b)), false);
});
