import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AiFile } from '../../../shared/src/ai.ts';
import type { Book, QueueBook } from '../lib.ts';
import { answerWith, calls } from './nvidia.ts';
import { CAST, CHAPTERS, epub, MARKS, NOTES, type Chapter } from './lantern.ts';

/*
 * The same book uploaded again as another file is marked once (twins.ts): The Test Lantern marked,
 * then a copy of it with a title page of its own and a new chapter at the end. Only the new chapter
 * is marked; the rest, its cast, voices and Revisit notes come from the first. NVIDIA played by the test.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
process.env.AI_WORK = join(work, 'work');
process.env.AI_OUT = join(work, 'out');
// No production settings: a test that reached for the database fails at once.
process.env.AI_ENV_FILE = join(work, 'none.env');
process.env.CLIPROXY_URL = 'http://proxy.test';
process.env.CLIPROXY_API_KEY = 'proxy-key';
const { Balancer } = await import('../balancer.ts');
const { checkFile } = await import('../import.ts');
const { castByFile, LADDER, marksLedger, PRIMARY } = await import('../kimi.ts');
const { bookDir, OUT, QUEUE, readJson, writeJson, writeText } = await import('../lib.ts');
const { forModel, readMarks } = await import('../marks.ts');
const { markBook } = await import('../mark.ts');
const { needs, undoStep } = await import('../marker.ts');
const { startBook } = await import('../fetch.ts');
const { packBook } = await import('../pack.ts');
const { CODEX_FIRST } = await import('../proxy.ts');
const twins = await import('../twins.ts');

/** About 5,100 words with no quotes: a part of its own. */
const LONG: Chapter = {
  title: 'Chapter Three',
  body: `<h1>Chapter Three</h1>${Array.from({ length: 10 }, () => `<p>${'The rain fell on the river and on the town. '.repeat(57)}</p>`).join('')}`,
};
const FRONT: Chapter = { title: 'Another Shop', body: '<h1>Another Shop</h1><p>Published by another shop.</p>' };
const NEW: Chapter = { title: 'Chapter Four', body: '<h1>Chapter Four</h1><p>“We should go,” said Marlo.</p><p>“Not yet,” Elena said.</p>' };
/** The answer for the new chapter, its section 4 in the copy. */
const NEW_MARKS = 'narrator third pov elena\n4:1.1 marlo\n4:2.1 elena';

const VOICED = { people: CAST.people.map((p) => (p.generic ? p : { ...p, voice: { phonon: p.gender === 'F' ? 'everly' : 'miles' } })) };

answerWith((model, user) => {
  if (user.includes('# Mark part 3')) return NEW_MARKS;
  // The titles: Codex is down, so NVIDIA answers.
  if (user.startsWith('# The new book')) return model === CODEX_FIRST ? 503 : '1';
  return 400;
});
const lb = new Balancer(LADDER, { waitForTopS: 300, strikesToFall: 3, maxTries: Infinity, patient: true });
const top = new Balancer(PRIMARY, { waitForTopS: Infinity, strikesToFall: Infinity, maxTries: 6, patient: true });

async function queued(chapters: Chapter[], title = 'The Test Lantern') {
  const bytes = await epub(chapters, title);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const b: QueueBook = {
    rank: 1, key: `lantern-${sha256.slice(0, 8)}`, sha256, title, author: 'A. Tester', format: 'EPUB', size: bytes.length,
    r2Key: 'x', started: false, progress: 0, lastRead: '2026-01-01T00:00:00.000Z', added: '2026-01-01T00:00:00.000Z', readers: 1,
  };
  const { book } = await startBook(b, bytes);
  return { b, book };
}

// The first copy, marked as the marker would: its cast, marks and notes, packed.
const first = await queued([...CHAPTERS, LONG]);
writeJson(join(bookDir(first.b.key), 'cast.json'), VOICED);
writeJson(join(bookDir(first.b.key), 'notes.json'), NOTES);
writeText(join(bookDir(first.b.key), 'marks', '0001.txt'), MARKS);
writeText(join(bookDir(first.b.key), 'marks', '0002.txt'), 'narrator third pov elena\n');
packBook(first.book, 'kimi-k3 parts 1-2; notes by kimi-k3');
const firstFile = readJson<AiFile>(join(OUT, `${first.b.sha256}.json`));
const marked = (f: AiFile, b: QueueBook): import('../twins.ts').Marked => ({ sha256: b.sha256, title: f.title, author: f.author, sections: f.sections });

const copy = await queued([FRONT, ...CHAPTERS, LONG, NEW], 'Test Lantern, The (Another Shop)');
writeJson(QUEUE, { made: copy.b.added, books: [first.b, copy.b], skipped: [] });

test('chapters are matched in order, past ones only one side has', () => {
  assert.deepEqual([...twins.sectionMap(['f', 'a', 'b', 'c', 'n'], ['a', 'x', 'b', 'c'])], [[1, 0], [2, 2], [3, 3]]);
  assert.deepEqual([...twins.sectionMap([], ['a'])], []);
  assert.deepEqual([...twins.sectionMap(['a', 'a'], ['a'])], [[0, 0]]);
});

test('the copy reads as the first for most of its words, and a translation never does', () => {
  const twin = twins.pickTwin(copy.book, [marked(firstFile, first.b)]);
  assert.ok(twin);
  assert.equal(twin.sha256, first.b.sha256);
  assert.deepEqual([...twin.map], [[1, 0], [2, 1], [3, 2]]);
  assert.ok(twin.share >= twins.SAME_SHARE && twin.share < 1, `share ${twin.share}`);

  const translated = firstFile.sections.map((p) => `${p.split(':')[0]}:00000000`);
  assert.equal(twins.pickTwin(copy.book, [{ ...marked(firstFile, first.b), sections: translated }]), null);
  assert.equal(twins.pickTwin(copy.book, [{ ...marked(firstFile, first.b), sha256: copy.b.sha256 }]), null, 'never its own twin');
  assert.equal(twins.pickTwin(copy.book, []), null);
});

test('titles are asked of Codex first, in any language, and only the numbers it names count', async () => {
  const asked: Array<{ label: Record<string, unknown>; prompt: string }> = [];
  const fake = {
    async chat(request: Array<{ content: string }>, label: Record<string, unknown>) {
      asked.push({ label, prompt: request[1].content });
      return { reply: { text: '- 2\n9\n2\nnone of the rest', secs: 1 }, rung: { name: 'codex' } };
    },
  } as unknown as InstanceType<typeof Balancer>;
  const books = [
    { sha256: 'a'.repeat(64), title: 'Some Other Book', author: 'X', sections: [] },
    { sha256: 'b'.repeat(64), title: '無職転生 1', author: '理不尽な孫の手', sections: [] },
    { sha256: 'c'.repeat(64), title: '無職転生 1', author: '理不尽な孫の手', sections: [] },
    { sha256: copy.b.sha256, title: 'Itself', author: '', sections: [] },
  ];
  const named = await twins.sameTitled(copy.book, books, fake);
  assert.deepEqual(named.map((m) => m.sha256[0]), ['b', 'c'], 'one title, both its files');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].label.lead, 'codex');
  assert.match(asked[0].prompt, /^# The new book\n\nTest Lantern, The \(Another Shop\) \| A\. Tester/);
  assert.match(asked[0].prompt, /\n1 \| Some Other Book \| X\n2 \| 無職転生 1 \| 理不尽な孫の手\n\n/);
  assert.doesNotMatch(asked[0].prompt, /Itself/);

  assert.deepEqual(twins.numbersIn('none', 3), []);
  assert.deepEqual(twins.numbersIn('3\n1\n0\n4\n#2', 3), [1, 2, 3]);
  asked.length = 0;
  assert.deepEqual(await twins.sameTitled(copy.book, [books[3]], fake), [], 'nothing else marked: no call');
  assert.equal(asked.length, 0);
});

test('with Codex down, NVIDIA\'s models answer the titles', { timeout: 60_000 }, async () => {
  calls.length = 0;
  const quick = new Balancer(LADDER, { waitForTopS: 300, strikesToFall: 1, maxTries: Infinity, patient: true });
  const named = await twins.sameTitled(copy.book, [marked(firstFile, first.b)], quick);
  assert.deepEqual(named.map((m) => m.sha256), [first.b.sha256]);
  assert.equal(calls[0].model, CODEX_FIRST, 'Codex asked first');
  assert.notEqual(calls.at(-1)!.model, CODEX_FIRST, 'NVIDIA answered');
});

test('the same English title over a translation is marked anew', async () => {
  const spanish: Chapter[] = [
    { title: 'Capítulo uno', body: '<h1>Capítulo uno</h1><p>Elena llegó a Ferrow bajo la lluvia.</p><p>“Llegas tarde”, dijo Marlo. “El ferry se fue.”</p><p>Nunca debí volver, pensó Elena.</p>' },
    { title: 'Capítulo dos', body: '<h1>Capítulo dos</h1><p>El caballero enmascarado llegó al amanecer.</p><p>“Apártate”, dijo el caballero.</p>' },
    { title: 'Capítulo tres', body: `<h1>Capítulo tres</h1>${'<p>La lluvia caía sobre el río y sobre el pueblo.</p>'.repeat(40)}` },
  ];
  const translated = await queued(spanish, 'The Test Lantern');
  assert.equal(twins.pickTwin(translated.book, [marked(firstFile, first.b)]), null);
});

let carry: import('../twins.ts').Carry;

test('the twin\'s file moves onto the copy\'s chapters', () => {
  const twin = twins.pickTwin(copy.book, [marked(firstFile, first.b)])!;
  const withMusic: AiFile = {
    ...firstFile,
    music: { tracks: [{ id: 'abcdefghijk', title: 'Rain', source: 'X', seconds: 60, role: 'theme' }], cues: [[0, 1, 0], [2, 1, -1]] },
  };
  const f = twins.moved(withMusic, copy.book, twin.map);
  assert.deepEqual(checkFile(`${copy.b.sha256}.json`, f).problems, []);
  assert.equal(f.sha256, copy.b.sha256);
  assert.deepEqual(f.sections, copy.book.sections.map((s) => s.print));
  const shifted = firstFile.voices.spans.map(([s, ...rest]) => [s + 1, ...rest]);
  assert.deepEqual(f.voices.spans, shifted);
  assert.deepEqual(f.music?.cues, [[1, 1, 0], [3, 1, -1]]);
  assert.deepEqual(f.revisit.people.find((e) => e.id === 'masked-knight')?.merge, [2, 3, 'ines']);
  assert.deepEqual(f.voices.cast.find((p) => p.id === 'masked-knight')?.changes, [[2, 3, 'F']]);
  // Each shared chapter starts with whoever narrated there.
  assert.deepEqual(f.voices.narration.map((n) => n.join(' ')), ['1 0 -1 1', '2 3 -1 -1', '3 0 -1 1']);

  // A chapter the copy lacks takes what's pinned there with it, and a merge into an entry left out.
  const lacks = twins.moved(firstFile, copy.book, new Map([[1, 0]]));
  assert.deepEqual(checkFile(`${copy.b.sha256}.json`, lacks).problems, []);
  assert.equal(lacks.revisit.people.find((e) => e.id === 'masked-knight'), undefined);
  assert.equal(lacks.voices.spans.every((sp) => sp[0] === 1), true);

  carry = { from: first.b.sha256, title: firstFile.title, share: twin.share, parts: twins.carriedParts(copy.book, twin.map), file: f };
});

test('every part but the new chapter carries over, the title page too', () => {
  assert.deepEqual(copy.book.parts.map((p) => p.n), [1, 2, 3]);
  assert.deepEqual(carry.parts, [1, 2]);
  // A new page with quotes in it is marked again.
  const quoted = structuredClone(copy.book) as Book;
  quoted.segs.push({ s: 0, b: 1, n: 1, start: 0, end: 5 });
  assert.deepEqual(twins.carriedParts(quoted, new Map([[1, 0], [2, 1], [3, 2]])), [2]);
});

test('its carried marks read back as the twin\'s lines, exactly', () => {
  // Marks a model made before it was stopped halfway give way to the twin's.
  writeText(join(bookDir(copy.b.key), 'marks', '0003.txt'), 'narrator third\n');
  writeText(join(bookDir(copy.b.key), 'failed', '0002.txt'), 'x');
  twins.seed(copy.book, carry);
  assert.equal(existsSync(join(bookDir(copy.b.key), 'marks', '0003.txt')), false);
  assert.equal(existsSync(join(bookDir(copy.b.key), 'failed')), false);
  assert.ok(existsSync(castByFile(copy.book)));
  assert.deepEqual(Object.values(marksLedger(copy.book)).map((d) => d.model), ['carried', 'carried']);
  const m = readMarks(copy.book, [1, 2]);
  assert.deepEqual(m.errors, []);
  const ids = carry.file.voices.cast.map((p) => p.id);
  const got = m.spans.map((sp) => [sp.s, sp.b, sp.start, sp.end, ids.indexOf(sp.who), sp.think ? 1 : 0]);
  assert.deepEqual(got, carry.file.voices.spans.map((sp) => [sp[0], sp[1], sp[2], sp[3], sp[5], sp[6]]));
  const file = readFileSync(join(bookDir(copy.b.key), 'marks', '0001.txt'), 'utf8');
  assert.match(file, /^1:7\[0-29\] elena think$/m, 'words the tool didn\'t number, by their characters');
  assert.match(forModel(copy.book, file), /^1:7 "I should never have come back" elena think$/m, 'and by their words for a model');
});

test('then only the new part is marked, and the file has the twin\'s notes and credit', async () => {
  calls.length = 0;
  await markBook(copy.b.key, lb, top, {});
  const f = twins.finishCarry(copy.book, carry);
  assert.deepEqual(checkFile(`${copy.b.sha256}.json`, f).problems, []);
  assert.deepEqual(calls.map((c) => c.user.match(/# Mark part \d+/)?.[0]), ['# Mark part 3']);
  assert.match(calls[0].user, /# Marks of part 2 \(done already\)\n\n# carried from the same book marked before\nnarrator third pov elena/);
  assert.equal(f.by, 'kimi-k3 parts 1-2; notes by kimi-k3; parts 3 marked anew');
  assert.deepEqual(f.revisit, carry.file.revisit);
  assert.deepEqual(f.voices.spans.filter((sp) => sp[0] < 4), carry.file.voices.spans);
  assert.deepEqual(f.voices.spans.filter((sp) => sp[0] === 4).map((sp) => `${sp[1]} ${f.voices.cast[sp[5]].id}`), ['1 marlo', '2 elena']);
  const voiced = f.voices.cast.filter((p) => p.voice).map((p) => p.id);
  assert.deepEqual(voiced, ['elena', 'marlo', 'masked-knight', 'ines']);
  const notes = f.revisit.people.length + f.revisit.places.length + f.revisit.terms.length;
  assert.equal(needs(copy.b, new Map([[copy.b.sha256, { made: f.made, by: f.by, notes }]])), null, 'no notes job after it');
});

test('Redo from the admin page marks a carried book anew, and asks no title again', async () => {
  const b = { ...copy.b, key: 'lantern-redo' };
  const book = { ...copy.book, key: b.key };
  twins.seed(book, carry);
  undoStep(b, 'marks', 'mark');
  assert.equal(existsSync(twins.carriedFile(book)), false);
  assert.equal(existsSync(join(bookDir(b.key), 'marks')), false);
  assert.equal(readJson<{ redo: boolean }>(twins.noTwinFile(book)).redo, true);
  calls.length = 0;
  assert.equal(await twins.carryFromTwin(book, lb), null);
  assert.equal(calls.length, 0, 'no model, no database');
});

test('a copy with nothing new is marked by no model at all', async () => {
  const same = await queued([FRONT, ...CHAPTERS, LONG], 'The Test Lantern');
  const twin = twins.pickTwin(same.book, [marked(firstFile, first.b)])!;
  const c = { from: first.b.sha256, title: firstFile.title, share: twin.share, parts: twins.carriedParts(same.book, twin.map), file: twins.moved(firstFile, same.book, twin.map) };
  twins.seed(same.book, c);
  calls.length = 0;
  await markBook(same.b.key, lb, top, {});
  const f = twins.finishCarry(same.book, c);
  assert.equal(calls.length, 0);
  assert.equal(f.by, firstFile.by);
  assert.deepEqual(checkFile(`${same.b.sha256}.json`, f).problems, []);
  assert.deepEqual(f.voices.spans, c.file.voices.spans);
});
