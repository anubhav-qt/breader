import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Book } from '../lib.ts';

/*
 * Slips in Revisit notes (notes.ts, notesMend.ts): what code puts right, and answers that can't
 * cost a book its notes. A made-up book of one chapter, no network.
 */

process.env.AI_WORK = mkdtempSync(join(tmpdir(), 'breader-ai-test-'));
const { garbledLines } = await import('../garbled.ts');
const { apply, batches, closeEntry, parse, undo } = await import('../notes.ts');
const { closeFacts, lost, mendLine, mendText, shorten } = await import('../notesMend.ts');
const { styleOf } = await import('../validate.ts');
type Draft = Parameters<typeof apply>[0];
type Item = Parameters<typeof batches>[0][number];

const p = (text: string) => ({ tag: 'p', text, words: 2 });
const BOOK = { sections: [{ title: 'One', blocks: [p('Chapter one'), p('Elena came.'), p(''), p('A fight.'), p('It ends.')] }] } as unknown as Book;

const fact = (at: string, text: string) => ({ at, text });
function item(id: string, more: Partial<Item> = {}): Item {
  return { kind: 'person', id, names: [fact('0:1', 'Elena')], about: [fact('0:1', 'A traveller.')], events: [], ...more };
}
const draft = (...items: Item[]): Draft => new Map(items.map((e) => [e.id, e]));

test('a line close to its shape is read, and one that isn’t is left alone', () => {
  assert.equal(mendLine('- **about elena [0:1]: A traveller.**'), 'about elena 0:1 | A traveller.');
  assert.equal(mendLine('events Elena 0:3 Elena fights.'), 'event elena 0:3 | Elena fights.');
  assert.equal(mendLine('entry: People elena'), 'entry: People elena');
  assert.equal(mendLine('Entry person elena (the hero)'), 'entry person elena');
  assert.equal(mendLine('merge knight [0:3] into elena'), 'merge knight 0:3 elena');
  assert.equal(mendLine('about elena 0:1 | Fine | as it is.'), 'about elena 0:1 | Fine | as it is.');
  assert.equal(mendLine('keep W1 | an ordinary word'), 'keep W1 | an ordinary word');
  assert.equal(parse('Here are the notes').odd, 1);
  assert.equal(parse('about elena 0:1 A traveller.').odd, 0);
});

test('style slips are put right, and what the text says stays', () => {
  const pairs = [
    ['a king—tall and old—rules', 'A king, tall and old, rules.'],
    ['Elena (the traveller) left…', 'Elena, the traveller, left.'],
    ['Elena left (at dawn).', 'Elena left, at dawn.'],
    ['He waited... then ran.', 'He waited, then ran.'],
    ['*Elena* and/or Marlo - friends', 'Elena or Marlo, friends.'],
    ['A cat/dog  thing ✨', 'A cat or dog thing.'],
    ['Pages 3–5 are lost.', 'Pages 3 to 5 are lost.'],
    ['“Run!”', '“Run!”'],
    ['***', ''],
  ];
  for (const [from, to] of pairs) {
    assert.equal(mendText(from), to);
    if (to) assert.deepEqual(styleOf(to, 'text', 320), []);
  }
});

test('a text too long keeps its whole sentences that fit', () => {
  assert.equal(shorten('One. Two. Three.', 10), 'One. Two.');
  assert.equal(shorten('One.', 4), 'One.');
  assert.equal(shorten('Nothing ends here at all', 10), null);
});

test('closing drops the bad lines alone, and moves early ones on, never back', () => {
  const closed = closeFacts(BOOK, {
    names: [fact('0:0', 'Elena'), fact('9:9', 'Nowhere')],
    about: [fact('0:1', 'A traveller.'), fact('0:2', 'In an empty paragraph.'), fact('0:3', 'a small letter')],
    events: [fact('0:0', 'Elena came.'), fact('0:4', 'Elena won.')],
  });
  assert.deepEqual(closed, {
    names: [fact('0:1', 'Elena')],
    about: [fact('0:1', 'A traveller.')],
    events: [fact('0:1', 'Elena came.'), fact('0:4', 'Elena won.')],
  });
  const early = closeFacts(BOOK, { names: [fact('0:3', 'Elena')], about: [fact('0:1', 'A traveller.')], events: [] });
  assert.deepEqual(early?.about, [fact('0:3', 'A traveller.')]);
  assert.equal(closeFacts(BOOK, { names: [], about: [fact('0:1', 'A traveller.')], events: [] }), null);
  assert.equal(closeFacts(BOOK, { names: [fact('0:1', 'Elena')], about: [], events: [] }), null);
});

test('closing an entry lets go of a merge that points nowhere, or at another kind', () => {
  const merge = { at: '0:3', into: 'marlo' };
  const d = draft(item('elena', { merge }), item('marlo'));
  assert.ok(closeEntry(BOOK, d, 'elena'));
  assert.deepEqual(d.get('elena')?.merge, merge);
  d.set('marlo', item('marlo', { kind: 'place' }));
  closeEntry(BOOK, d, 'elena');
  assert.equal(d.get('elena')?.merge, undefined);
});

test('an entry sent back short patches the one it had, and loses nothing', () => {
  const about = [0, 1, 3, 4].map((b) => fact(`0:${b}`, `Fact ${b}.`));
  const d = draft(item('elena', { about }));
  apply(d, parse('entry person elena\nabout elena 0:3 | A new fact.'));
  assert.deepEqual(d.get('elena')?.about.map((a) => a.text), ['Fact 0.', 'Fact 1.', 'A new fact.', 'Fact 4.']);
  apply(d, parse('entry person elena\nname elena 0:1 | Elena\nabout elena 0:1 | One.\nabout elena 0:3 | Two.'));
  assert.deepEqual(d.get('elena')?.about.map((a) => a.text), ['One.', 'Two.']);
  assert.ok(lost({ names: [], about, events: [] }, { names: [], about: about.slice(0, 1), events: [] }));
});

test('entries go a few at a call, by how many and how long', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map((id) => item(id));
  assert.deepEqual(batches(items, 2, 10_000).map((b) => b.length), [2, 2, 1]);
  assert.deepEqual(batches(items, 99, 1).map((b) => b.length), [1, 1, 1, 1, 1]);
  assert.deepEqual(batches([], 2, 10_000), []);
});

test('an entry a fix left worse goes back; one it left no worse stays', () => {
  const before = draft(item('elena'), item('marlo'));
  const d = draft(item('elena', { about: [] }), item('marlo', { about: [fact('0:4', 'New.')] }));
  undo(d, before, new Map([['marlo', ['x']]]), new Map([['elena', ['no about']], ['marlo', ['x']]]));
  assert.equal(d.get('elena')?.about.length, 1);
  assert.equal(d.get('marlo')?.about[0].text, 'New.');
});

test('an answer mostly of lines that fit no shape is garbled; a short one isn’t', () => {
  const judge = garbledLines('notes', (line) => line.startsWith('about'));
  const bad = Array.from({ length: 10 }, () => 'qq').join('\n');
  assert.match(judge(bad, true) ?? '', /garbled answer: 0 of its 10/);
  assert.equal(judge(bad, false), null);
  assert.ok(judge('qq'.repeat(40).concat('\n').repeat(40), false));
  assert.equal(judge('none', true), null);
  assert.equal(judge(`${'about elena\n'.repeat(10)}qq`, true), null);
});
