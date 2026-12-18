import { Console } from 'node:console';
import { main, type Format } from '../lib.ts';
import { paragraphsOf, passages } from '../sample.ts';

/*
 * node ai/dist/sample.js <format> < book-file
 *
 * The passages a book's language is told by (sample.ts), as JSON on stdout: {"passages": [...]}.
 * The server runs it for each book file (server/src/jobs/langs.ts), a process of its own, so the
 * reader's parsers run on jsdom (extract.ts) away from the API.
 */

// stdout is for the answer alone: pdf.js prints its warnings there, and one line of them spoils the JSON.
globalThis.console = new Console(process.stderr);

const FORMATS: Format[] = ['EPUB', 'PDF', 'TXT', 'MD', 'Text'];

async function readStdin(): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

main(async () => {
  const format = process.argv[2] as Format;
  if (!FORMATS.includes(format)) throw new Error(`Not a book format: ${format}`);
  const bytes = await readStdin();
  const out = passages(await paragraphsOf(bytes, format));
  process.stdout.write(JSON.stringify({ passages: out }));
});
