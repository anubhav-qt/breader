import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extract } from '../extract.ts';
import { sourceName } from '../fetch.ts';
import { bookDir, main, type QueueBook } from '../lib.ts';

/*
 * node ai/dist/open.js < the book, as JSON
 *
 * Extracts one book's file into its folder (extract.ts). The marker runs it (fetch.ts), a process
 * of its own: a file made to fill the memory ends this one, not the marker.
 */

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

main(async () => {
  const b = JSON.parse(await readStdin()) as Pick<QueueBook, 'key' | 'sha256' | 'format' | 'title'>;
  const bytes = new Uint8Array(readFileSync(join(bookDir(b.key), sourceName(b.format))));
  await extract(b.key, b.sha256, bytes, b.format, b.title);
});
