import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type pg from 'pg';
import type { AiFile } from '../../../shared/src/ai.ts';
import type { QueueBook } from '../lib.ts';
import type { Text } from '../reread.ts';

/*
 * A PDF that reads differently has its marks, notes and music moved onto its new text (reread.ts),
 * with no model. The texts and marks here are made by hand, so they hold however paragraphs are
 * found; the database is played by the test.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
// No production settings: a test that reached for the database fails at once.
process.env.AI_ENV_FILE = join(work, 'none.env');
const { pageTexts, parse } = await import('../extract.ts');
const { openPdf } = await import('../openPdf.ts');
const { checkFile } = await import('../import.ts');
const { bookDir, fingerprint, loadBook, OUT, readJson, writeText } = await import('../lib.ts');
const { startBook } = await import('../fetch.ts');
const { readBefore, reread, rereadBook, sameLetters } = await import('../reread.ts');
const { READING } = await import('../../../frontend/src/books/pdf/book.ts');

/* The same letters */

/** `n` letters in no order, always the same ones for a seed, so no run of them comes twice. */
function letters(seed: number, n: number, from = 'abcdefghijklmnopqrstuvwxyz'): string {
  let state = seed * 2654435761;
  let out = '';
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out += from[(state >>> 16) % from.length];
  }
  return out;
}

/** Where each old letter is expected: `runs` of [how many, where they start in the new text, or -1]. */
function places(...runs: Array<[number, number]>): number[] {
  const out: number[] = [];
  for (const [n, start] of runs) {
    for (let i = 0; i < n; i++) out.push(start < 0 ? -1 : start + i);
  }
  return out;
}

const found = (was: string, now: string) => [...sameLetters(was, now)];

test('the same text is the same letter for letter, however short', () => {
  const text = letters(1, 300);
  assert.deepEqual(found(text, text), places([300, 0]));
  assert.deepEqual(found('abc', 'abc'), places([3, 0]));
});

test('empty texts have nothing to find', () => {
  assert.deepEqual(found('', ''), []);
  assert.deepEqual(found('', 'abc'), []);
  assert.deepEqual(found('abc', ''), places([3, -1]));
});

test('page numbers left out now are lost, and everything round them is found', () => {
  const [a, b, c] = [letters(2, 83), letters(3, 90), letters(4, 101)];
  assert.deepEqual(found(`${a}12${b}13${c}`, a + b + c), places([83, 0], [2, -1], [90, 83], [2, -1], [101, 173]));
});

test('running heads left out now are lost, and the words after each are found from the first', () => {
  // No letter of a head is one of the text's, so none is taken for one.
  const head = letters(5, 30, 'nopqrstuvwxyz');
  const [a, b, c] = [6, 7, 8].map((seed) => letters(seed, 121, 'abcdefghijklm'));
  assert.deepEqual(found(head + a + head + b + head + c, a + b + c), places([30, -1], [121, 0], [30, -1], [121, 121], [30, -1], [121, 242]));
});

test('a phrase said twice is found where it is expected, the first or the second time', () => {
  const [a, x, b, c] = [letters(9, 80), letters(10, 40), letters(11, 80), letters(12, 80)];
  const now = a + x + b + x + c;
  // Each one after something left out, so it is looked up.
  assert.deepEqual(found(`${a}7${x}${b}${x}${c}`, now), places([80, 0], [1, -1], [240, 80]));
  assert.deepEqual(found(`${a}${x}${b}7${x}${c}`, now), places([200, 0], [1, -1], [120, 200]));
});

test('words moved far are believed only when there are many of them in a row', () => {
  const [a, b] = [letters(13, 200), letters(14, 9000)];
  // A note that now ends its chapter.
  const long = letters(15, 120);
  assert.deepEqual(found(a + long + b, a + b + long), places([200, 0], [120, 9200], [9000, 200]));
  const short = letters(16, 40);
  assert.deepEqual(found(a + short + b, a + b + short), places([200, 0], [40, -1], [9000, 200]));
});

test('as much new as was left out moves what follows that far, and it is still found', () => {
  const [a, b] = [letters(17, 80), letters(18, 40)];
  const [gone, added] = [letters(19, 9000), letters(20, 8500)];
  // Each ends its own way, so the words between aren't long enough to be believed on their own.
  const [one, other] = [letters(21, 100, 'abcdefghijklm'), letters(22, 100, 'nopqrstuvwxyz')];
  assert.deepEqual(found(a + gone + b + one, a + added + b + other), places([80, 0], [9000, -1], [40, 8580], [100, -1]));
});

/* A book */

const P1 = 'The harbour lamps were lit long before the boats came home that evening.';
const P2 = '“Who goes there at this hour of the night?” called the old porter from his door.';
const P3 = 'She walked on past the chandlery, “and I will not stop for anyone,” she told herself, not while the tide was still turning under the bridge and the wind smelled of rain.';
const P4 = 'By morning the whole town knew that the ferry had not sailed, and nobody would say why.';
const P5 = 'The second chapter opens on a different shore, where the gulls quarrel over nets.';
const P6 = '“The first flight is over,” said the keeper, folding his long grey coat.';

const HEAD = 'THE QUIET HARBOUR';
/** Where the first page ends, in the middle of P3. */
const BREAK = P3.indexOf('not while');
const PAGE_1 = `${HEAD} 1 ${P1} ${P2} ${P3.slice(0, BREAK).trim()}`;
const PAGE_2 = `${HEAD} 2 ${P3.slice(BREAK)} ${P4}`;
/** The third page: P6 drawn with joined letters. */
const PAGE_3 = `${P5} ${P6.replace('first flight', 'ﬁrst ﬂight')}`;

/** As it was marked: each page one paragraph. */
const WAS: Text = [[PAGE_1], [PAGE_2], [PAGE_3]];
/** As it reads now: two chapters of paragraphs. */
const NOW: Text = [['Chapter One', P1, P2, P3, P4], ['Chapter Two', P5, P6]];
const PDF = { reading: READING, pages: [[0, 0], [0, 3], [1, 0]] as Array<[number, number]> };

type Span = AiFile['voices']['spans'][number];

/** A spoken line over these words of an old page. */
function line(page: number, words: string, who: number, gender: 'M' | 'F' = 'F'): Span {
  const start = WAS[page][0].indexOf(words);
  assert.ok(start >= 0, words);
  return [page, 0, start, start + words.length, gender, who, 0];
}

const said = (text: Text, [s, b, start, end]: Span) => text[s][b].slice(start, end);
const at = (spans: Span[], text: Text) => spans.map((sp) => [sp[0], sp[1], said(text, sp), sp[5]]);

const QUOTE_1 = '“Who goes there at this hour of the night?”';
const QUOTE_2 = '“and I will not stop for anyone,”';
const QUOTE_3 = '“The ﬁrst ﬂight is over,”';

function file(over: Partial<AiFile> = {}): AiFile {
  return {
    v: 1,
    sha256: 'a'.repeat(64),
    title: 'The Quiet Harbour',
    author: 'A. Tester',
    format: 'PDF',
    words: 120,
    made: '2026-01-01T00:00:00.000Z',
    by: 'a test',
    sections: WAS.map(fingerprint),
    revisit: { people: [], places: [], terms: [] },
    voices: {
      cast: [
        { id: 'porter', name: 'The porter', g: 'M' },
        { id: 'keeper', name: 'The keeper', g: 'F' },
      ],
      narration: [],
      spans: [],
    },
    ...over,
  };
}

const moved = (over: Partial<AiFile>) => reread(file(over), WAS, NOW, PDF);
const spoken = (spans: Span[]) => moved({ voices: { ...file().voices, spans } }).voices.spans;

test('a line lands on the same words, its quote marks and stops with it', () => {
  const out = spoken([line(0, QUOTE_1, 0), line(0, QUOTE_2, 1), line(2, QUOTE_3, 1)]);
  assert.deepEqual(at(out, NOW), [
    [0, 2, QUOTE_1, 0],
    [0, 3, QUOTE_2, 1],
    [1, 2, '“The first flight is over,”', 1],
  ]);
  // Gender, speaker and thought are kept as they were.
  assert.deepEqual(out[0].slice(4), ['F', 0, 0]);
});

test('quote marks outside a line stay outside it', () => {
  const inside = 'Who goes there at this hour of the night?';
  assert.deepEqual(at(spoken([line(0, inside, 0)]), NOW), [[0, 2, inside, 0]]);
});

test('a line is its own words, not a letter more or less', () => {
  // Ending inside a word, with no space to stop it.
  assert.deepEqual(at(spoken([line(0, 'past the chand', 0)]), NOW), [[0, 3, 'past the chand', 0]]);
  // Starting and ending on letters drawn joined.
  const joined = spoken([line(2, 'ﬁrst ﬂ', 0)]);
  assert.deepEqual(at(joined, NOW), [[1, 2, 'first fl', 0]]);
});

test('a line split over two pages is one again', () => {
  const words = 'and I will not stop for anyone,” she told herself,';
  // The page's end takes the head of the next one with it, and the next page its end.
  const [first, second] = [line(0, `“${words}`, 0), line(1, 'not while the tide was still turning', 0)];
  assert.deepEqual(at(spoken([first, second]), NOW), [[0, 3, P3.slice(P3.indexOf('“and'), P3.indexOf(' under the bridge')), 0]]);
  // Another voice for the second half: two lines still.
  const other = spoken([first, line(1, 'not while the tide was still turning', 1)]);
  assert.deepEqual(at(other, NOW), [
    [0, 3, `“${words}`, 0],
    [0, 3, 'not while the tide was still turning', 1],
  ]);
});

test('two lines of one voice with words between them stay two', () => {
  const out = spoken([line(0, 'She walked on', 0), line(0, 'past the chandlery', 0), line(0, 'told herself', 0)]);
  assert.deepEqual(at(out, NOW), [[0, 3, 'She walked on past the chandlery', 0], [0, 3, 'told herself', 0]]);
});

test('lines of two voices that now cover the same words give one', () => {
  const out = spoken([line(0, QUOTE_1, 0), line(0, 'there at this hour', 1)]);
  assert.deepEqual(at(out, NOW), [[0, 2, QUOTE_1, 0]]);
});

test('a paragraph that is two now gives a line in each', () => {
  const words = 'The first part of what he said was long enough to matter. The second part was just as long as the first one.';
  const [one, two] = ['The first part of what he said was long enough to matter.', 'The second part was just as long as the first one.'];
  const was: Text = [[`“${words}”`]];
  const now: Text = [[`“${one}`, `${two}”`]];
  const span: Span = [0, 0, 0, words.length + 2, 'M', 0, 1];
  const out = reread(file({ voices: { ...file().voices, spans: [span] } }), was, now, PDF).voices.spans;
  assert.deepEqual(out, [
    [0, 0, 0, now[0][0].length, 'M', 0, 1],
    [0, 1, 0, now[0][1].length, 'M', 0, 1],
  ]);
});

test('a line in a paragraph that is not there, or whose words are gone, is left out', () => {
  assert.deepEqual(spoken([[7, 0, 0, 5, 'F', 0, 0], [0, 4, 0, 5, 'F', 0, 0]]), []);
  // The running head is not in the new text.
  assert.deepEqual(spoken([line(0, HEAD, 0)]), []);
});

test('a line stops at its old paragraph’s end', () => {
  const [s, b, start, , ...rest] = line(0, 'She walked on past the chandlery', 0);
  const out = spoken([[s, b, start, 100_000, ...rest]]);
  assert.deepEqual(at(out, NOW), [[0, 3, P3.slice(0, BREAK).trim(), 0]]);
});

test('notes are pinned at the paragraph their page starts, or the next one, never earlier', () => {
  const out = moved({
    revisit: {
      people: [
        {
          id: 'porter',
          names: [[0, 0, 'the porter'], [2, 0, 'Old Bram']],
          about: [[1, 0, 'Knows the ferry.']],
          events: [[0, 0, 'Calls out.'], [1, 0, 'Hears the news.']],
          merge: [1, 0, 'keeper'],
        },
      ],
      places: [{ id: 'harbour', names: [[0, 0, 'the harbour']], about: [[0, 0, 'Where boats come home.']], events: [] }],
      terms: [{ id: 'flight', names: [[2, 0, 'first flight']], about: [[2, 0, 'The keeper’s word.']], events: [] }],
    },
  });
  const [porter] = out.revisit.people;
  // Page 1 starts with its head, then P1. Page 2 starts in the middle of P3, so it is P4.
  assert.deepEqual(porter.names, [[0, 1, 'the porter'], [1, 1, 'Old Bram']]);
  assert.deepEqual(porter.about, [[0, 4, 'Knows the ferry.']]);
  assert.deepEqual(porter.events, [[0, 1, 'Calls out.'], [0, 4, 'Hears the news.']]);
  assert.deepEqual(porter.merge, [0, 4, 'keeper']);
  assert.deepEqual(out.revisit.places[0].names, [[0, 1, 'the harbour']]);
  assert.deepEqual(out.revisit.terms[0].about, [[1, 1, 'The keeper’s word.']]);
});

test('a paragraph begun only a few letters before the page is the page’s own', () => {
  const first = 'Then she said, “yes” and went down the long wet stair to the water below the quay wall.';
  const was: Text = [['Something of an earlier page, long enough to be a paragraph of its own here.'], [first.slice(first.indexOf('“yes'))]];
  const now: Text = [[was[0][0], first, 'And a paragraph after it, long enough to be found by its own letters here.']];
  const pinned = (names: Array<[number, number, string]>) =>
    reread(file({ revisit: { people: [{ id: 'she', names, about: names, events: [] }], places: [], terms: [] } }), was, now, PDF).revisit.people[0].names;
  assert.deepEqual(pinned([[1, 0, 'she']]), [[0, 1, 'she']]);
});

test('a page with nothing to find on it is pinned at the next words, or the end', () => {
  const was: Text = [[P1], [''], [P4], ['']];
  const now: Text = [[P1, P4, P5]];
  const out = reread(file({ voices: { ...file().voices, narration: [[1, 0, 0, 0], [3, 0, 1, 1]] } }), was, now, PDF);
  assert.deepEqual(out.voices.narration, [[0, 1, 0, 0], [0, 2, 1, 1]]);
});

test('narration and music keep the latest at each paragraph', () => {
  const tracks = [{ id: 'abcdefghijk', title: 'Rain', source: 'X', seconds: 60, role: 'theme' }];
  const out = moved({
    voices: { ...file().voices, narration: [[0, 0, -1, 0], [0, 0, -1, 1], [1, 0, 0, 0], [2, 0, -1, -1]] },
    music: { tracks, cues: [[0, 0, -1], [0, 0, 0], [1, 0, -1], [2, 0, 0]] },
  });
  assert.deepEqual(out.voices.narration, [[0, 1, -1, 1], [0, 4, 0, 0], [1, 1, -1, -1]]);
  assert.deepEqual(out.music, { tracks, cues: [[0, 1, 0], [0, 4, -1], [1, 1, 0]] });
});

test('two pins that now share a paragraph keep the later one', () => {
  // Both old paragraphs are one now.
  const was: Text = [[P1, P2]];
  const now: Text = [['Chapter One', `${P1} ${P2}`, P4]];
  const narration: AiFile['voices']['narration'] = [[0, 0, 0, 0], [0, 1, 1, 1]];
  const out = reread(file({ voices: { ...file().voices, narration } }), was, now, PDF);
  // The second began far into it, so it is the paragraph after.
  assert.deepEqual(out.voices.narration, [[0, 1, 0, 0], [0, 2, 1, 1]]);
  const short = reread(file({ voices: { ...file().voices, narration } }), [['“Go.”', P2]], [[`“Go.” ${P2}`]], PDF);
  assert.deepEqual(short.voices.narration, [[0, 0, 1, 1]]);
});

test('the cast keeps who it had, its names and changes moved with the text', () => {
  const cast: AiFile['voices']['cast'] = [
    { id: 'porter', name: 'The porter', g: 'M', names: [[0, 0, 'the porter'], [1, 0, 'Bram']], changes: [[2, 0, 'F']] },
    { id: 'keeper', name: 'The keeper', g: 'F', voice: { phonon: 'everly' } },
  ];
  const out = moved({ voices: { cast, narration: [], spans: [] } });
  assert.deepEqual(out.voices.cast, [
    { id: 'porter', name: 'The porter', g: 'M', names: [[0, 1, 'the porter'], [0, 4, 'Bram']], changes: [[1, 1, 'F']] },
    { id: 'keeper', name: 'The keeper', g: 'F', voice: { phonon: 'everly' } },
  ]);
});

test('the moved file says its new text and pages, and is sound', () => {
  const made = file({
    by: 'kimi-k3',
    revisit: { people: [{ id: 'porter', names: [[0, 0, 'the porter']], about: [[0, 0, 'At his door.']], events: [] }], places: [], terms: [] },
    voices: { cast: file().voices.cast, narration: [[0, 0, -1, -1]], spans: [line(0, QUOTE_1, 0), line(2, QUOTE_3, 1, 'M')] },
  });
  const out = reread(made, WAS, NOW, PDF);
  assert.deepEqual(out.sections, NOW.map(fingerprint));
  assert.deepEqual(out.pdf, PDF);
  assert.equal(out.sha256, made.sha256);
  assert.equal(out.by, 'kimi-k3');
  assert.notEqual(out.made, made.made);
  assert.equal(out.music, undefined);
  assert.deepEqual(checkFile(`${out.sha256}.json`, out).problems, []);
  // The one it was made from is left as it was.
  assert.deepEqual(made.voices.narration, [[0, 0, -1, -1]]);
  assert.deepEqual(made.revisit.people[0].names, [[0, 0, 'the porter']]);
});

/* The server */

/** A queued book. */
function queued(over: Partial<QueueBook>): QueueBook {
  return {
    rank: 1, key: 'book', sha256: 'a'.repeat(64), title: 'A Book', author: '', format: 'PDF', size: 1, r2Key: 'x',
    started: false, progress: 0, lastRead: '2026-01-01T00:00:00.000Z', added: '2026-01-01T00:00:00.000Z', readers: 1, ...over,
  };
}

/** ai_notes as rereading needs it: which files were read an older way, each file, and putting one back. */
function fakeServer(files: Map<string, AiFile>): pg.Client {
  const query = async (sql: string, args: unknown[]) => {
    if (sql.startsWith('SELECT sha256 FROM ai_notes')) {
      assert.match(sql, /coalesce\(\(data->'pdf'->>'reading'\)::int, 0\) < \$2/);
      const [shas, reading] = args as [string[], number];
      const old = shas.filter((sha) => files.has(sha) && (files.get(sha)!.pdf?.reading ?? 0) < reading);
      return { rows: old.map((sha256) => ({ sha256 })) };
    }
    if (sql.startsWith('SELECT data FROM ai_notes')) {
      const f = files.get(args[0] as string);
      return { rows: f ? [{ data: f }] : [] };
    }
    if (sql.startsWith('UPDATE ai_notes')) {
      const [sha, data, , , was] = args as [string, string, string, string, string];
      if (files.get(sha)?.made !== was) return { rowCount: 0 };
      files.set(sha, JSON.parse(data) as AiFile);
      return { rowCount: 1 };
    }
    throw new Error(`Not a query rereading makes: ${sql}`);
  };
  return { query } as unknown as pg.Client;
}

test('only PDFs whose marks were made on text read an older way are read before', async () => {
  const sha = (letter: string) => letter.repeat(64);
  const files = new Map([
    [sha('1'), file()],
    [sha('2'), file({ pdf: { reading: READING - 1, pages: [] } })],
    [sha('3'), file({ pdf: { reading: READING, pages: [] } })],
    [sha('4'), file({ pdf: { reading: READING + 1, pages: [] } })],
    [sha('5'), file()],
  ]);
  const books = ['1', '2', '3', '4', '6'].map((n) => queued({ sha256: sha(n), key: n }));
  books.push(queued({ sha256: sha('5'), key: '5', format: 'EPUB' }));
  assert.deepEqual((await readBefore(fakeServer(files), books)).map((b) => b.key), ['1', '2']);

  const none = { query: () => assert.fail('asked with no PDF to ask about') } as unknown as pg.Client;
  assert.deepEqual(await readBefore(none, [queued({ format: 'EPUB' })]), []);
});

const PDFS = new URL('../../../evals/pdf/files/', import.meta.url);

/** A real PDF, and its file as the marker made it when each page was one paragraph: a line on page 1. */
async function markedByPages(name: string) {
  const bytes = new Uint8Array(readFileSync(new URL(name, PDFS)));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const b = queued({ sha256, key: `pdf-${sha256.slice(0, 8)}`, title: name, size: bytes.length });
  const doc = await openPdf(bytes);
  const pages = (await pageTexts(doc)).map((page) => [page]);
  await doc.destroy();
  // Words from the middle of the first page.
  const from = pages[0][0].indexOf(' ', Math.floor(pages[0][0].length / 3)) + 1;
  const to = pages[0][0].indexOf(' ', from + 40);
  const old = file({
    sha256,
    sections: pages.map(fingerprint),
    voices: { cast: file().voices.cast, narration: [[0, 0, -1, -1]], spans: [[0, 0, from, to, 'F', 1, 0]] },
  });
  return { b, bytes, old, pages, words: pages[0][0].slice(from, to) };
}

const letterOnly = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

test('a PDF’s file on the server is moved onto its paragraphs, and its folder starts again', async () => {
  const { b, bytes, old, words } = await markedByPages('indents.pdf');
  const files = new Map([[b.sha256, old]]);
  // Its folder as it was: what was found on the web stays, what was marked goes.
  writeText(join(bookDir(b.key), 'research.md'), 'Found on the web.');
  writeText(join(bookDir(b.key), 'research-by.json'), '{}');
  writeText(join(bookDir(b.key), 'web.md'), 'Pages read.');
  writeText(join(bookDir(b.key), 'notes.json'), '{"old":true}');
  writeText(join(bookDir(b.key), 'marks', '0001.txt'), 'narrator third\n');

  assert.equal(await rereadBook(fakeServer(files), b, bytes), true);

  const parsed = await parse(bytes, 'PDF', b.title);
  const now = parsed.sections.map((s) => s.blocks.map((block) => block.text));
  const after = files.get(b.sha256)!;
  assert.deepEqual(after.sections, now.map(fingerprint));
  assert.deepEqual(after.pdf, parsed.pdf);
  assert.notEqual(after.made, old.made);
  assert.equal(letterOnly(after.voices.spans.map((sp) => said(now, sp)).join('')), letterOnly(words));
  assert.deepEqual(readJson<AiFile>(join(OUT, `${b.sha256}.json`)), after);

  const dir = bookDir(b.key);
  assert.equal(readFileSync(join(dir, 'research.md'), 'utf8'), 'Found on the web.');
  assert.equal(readFileSync(join(dir, 'web.md'), 'utf8'), 'Pages read.');
  assert.ok(existsSync(join(dir, 'research-by.json')));
  assert.equal(existsSync(join(dir, 'marks', '0001.txt')), false);
  assert.doesNotMatch(readFileSync(join(dir, 'notes.json'), 'utf8'), /old/);
  assert.equal(existsSync(join(dir, 'opening.json')), false);
  assert.deepEqual(loadBook(b.key).sections.map((s) => s.print), after.sections);
  assert.deepEqual(await readBefore(fakeServer(files), [b]), []);
});

test('a file made on the folder’s own text is moved from that', async () => {
  const { b, bytes } = await markedByPages('over-page.pdf');
  await startBook(b, bytes);
  const book = loadBook(b.key);
  // As if an older way of reading had made it: the text now, one paragraph to each chapter.
  const joined = { ...book, sections: book.sections.map((s) => ({ ...s, blocks: [{ tag: 'p', text: s.blocks.map((x) => x.text).join(' '), words: s.words }] })) };
  writeText(join(bookDir(b.key), 'book.json'), JSON.stringify(joined));
  const sections = joined.sections.map((s) => fingerprint(s.blocks.map((x) => x.text)));
  const files = new Map([[b.sha256, file({ sha256: b.sha256, sections, pdf: { reading: READING - 1, pages: [] } })]]);
  assert.equal(await rereadBook(fakeServer(files), b, bytes), true);
  assert.deepEqual(files.get(b.sha256)!.sections, book.sections.map((s) => s.print));
});

test('nothing is touched when there is nothing to move, or it can’t be moved', async () => {
  const { b, bytes, old } = await markedByPages('indents.pdf');
  const mine = join(bookDir(b.key), 'mine.txt');
  writeText(mine, 'here');
  const untouched = (files: Map<string, AiFile>, was: AiFile | undefined) => {
    assert.equal(files.get(b.sha256), was);
    assert.ok(existsSync(mine));
  };

  const none = new Map<string, AiFile>();
  assert.equal(await rereadBook(fakeServer(none), b, bytes), false);
  untouched(none, undefined);

  // Marked on a text there is no more.
  const strange = { ...old, sections: ['1:00000000'] };
  const lost = new Map([[b.sha256, strange]]);
  await assert.rejects(rereadBook(fakeServer(lost), b, bytes), /text that can’t be read again/);
  untouched(lost, strange);

  // A file that was never sound stays as it is.
  const twice = { id: 'porter', names: [[0, 0, 'p']], about: [[0, 0, 'x']], events: [] } as AiFile['revisit']['people'][number];
  const bad = { ...old, revisit: { people: [twice, twice], places: [], terms: [] } };
  const unsound = new Map([[b.sha256, bad]]);
  await assert.rejects(rereadBook(fakeServer(unsound), b, bytes), /listed twice/);
  untouched(unsound, bad);
});

test('a PDF that reads only as its pages keeps its marks as they are', async () => {
  const bytes = new Uint8Array(readFileSync(new URL('no-words.pdf', PDFS)));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const b = queued({ sha256, key: 'no-words' });
  const files = new Map([[sha256, file({ sha256 })]]);
  assert.equal(await rereadBook(fakeServer(files), b, bytes), false);
  assert.equal(files.get(sha256)!.made, '2026-01-01T00:00:00.000Z');
  assert.equal(existsSync(join(bookDir(b.key), 'book.json')), false);
});

test('a PDF that ended the marker twice while it was read is not read again', async () => {
  const { b, bytes, old } = await markedByPages('indents.pdf');
  // The note left on disk by a marker that ended with it open, as fetch.ts writes it.
  writeText(join(bookDir(b.key), 'opening.json'), '{"times":2}');
  const files = new Map([[b.sha256, old]]);
  await assert.rejects(rereadBook(fakeServer(files), b, bytes), /set aside/);
  assert.equal(files.get(b.sha256), old);
  rmSync(join(bookDir(b.key), 'opening.json'));
});

test('a file changed on the server meanwhile is left as it is there', async () => {
  const { b, bytes, old } = await markedByPages('indents.pdf');
  const files = new Map([[b.sha256, old]]);
  const db = fakeServer(files);
  const query = db.query.bind(db) as (sql: string, args: unknown[]) => Promise<unknown>;
  const newer = { ...old, made: '2026-02-02T00:00:00.000Z' };
  db.query = (async (sql: string, args: unknown[]) => {
    const answer = await query(sql, args);
    if (sql.startsWith('SELECT data')) files.set(b.sha256, newer);
    return answer;
  }) as unknown as pg.Client['query'];
  const out = join(OUT, `${b.sha256}.json`);
  const kept = readFileSync(out, 'utf8');
  await assert.rejects(rereadBook(db, b, bytes), /changed meanwhile/);
  assert.equal(files.get(b.sha256), newer);
  // Nor is this machine's copy written over.
  assert.equal(readFileSync(out, 'utf8'), kept);
});
