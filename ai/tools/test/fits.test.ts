import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerWith } from './nvidia.ts';

/*
 * How much of a book fits a model outlives the process: kept on disk as a model says a call is too
 * long, and read back at the next start. A file that can't be read starts every book whole.
 */

const work = mkdtempSync(join(tmpdir(), 'breader-fits-'));
process.env.AI_WORK = work;
const file = join(work, 'fits.json');
writeFileSync(file, JSON.stringify({ 'test/known Old Book': 0.25 }));
const { fitFor, keepFit, readFits } = await import('../fits.ts');
const { Balancer } = await import('../balancer.ts');

const patient = { waitForTopS: 300, strikesToFall: 3, maxTries: 5 };
const rung = (name: string) => ({ model: `test/${name}`, name, maxTokens: 100, maxInFlight: 2, primary: true });

test('a restart starts a book at the size that fit', async () => {
  const asked: number[] = [];
  answerWith((_model, user) => user);
  const sized = (keep: number) => {
    asked.push(keep);
    return [{ role: 'user' as const, content: `size ${keep}` }];
  };
  await new Balancer([rung('known')], patient).chat(sized, { book: 'Old Book' });
  await new Balancer([rung('known')], patient).chat(sized, { book: 'Another Book' });
  await new Balancer([rung('other')], patient).chat(sized, { book: 'Old Book' });
  assert.deepEqual(asked, [0.25, 1, 1]);
});

test('a size a model says fits is kept on disk as it’s said', async () => {
  answerWith((_model, user) => {
    if (user === 'size 1') return { refuse: "This model's maximum context length is 1000 tokens. However, your messages resulted in 2000 tokens." };
    return user;
  });
  const sized = (keep: number) => [{ role: 'user' as const, content: `size ${keep}` }];
  await new Balancer([rung('learns')], patient).chat(sized, { book: 'New Book' });
  assert.equal(fitFor('test/learns', 'New Book'), 0.425);
  const onDisk = readFits(file);
  assert.equal(onDisk.get('test/learns New Book'), 0.425);
  assert.equal(onDisk.get('test/known Old Book'), 0.25, 'the others are still there');
});

test('a file that’s broken, or isn’t shares, reads as what’s good in it', () => {
  const bad = join(work, 'bad.json');
  for (const text of ['', '{"cut off', 'null', '[0.5]', '"0.5"', '7']) {
    writeFileSync(bad, text);
    assert.equal(readFits(bad).size, 0, `from ${JSON.stringify(text)}`);
  }
  writeFileSync(bad, '{"a b": 0.5, "c d": "0.5", "e f": 0, "g h": -1, "i j": 1.5, "k l": null, "m n": 1}');
  assert.deepEqual([...readFits(bad)], [['a b', 0.5], ['m n', 1]]);
  assert.equal(readFits(join(work, 'none.json')).size, 0);
});

test('a disk that won’t take it doesn’t stop the call', () => {
  rmSync(work, { recursive: true, force: true });
  // A file where the folder should be: every write fails.
  writeFileSync(work, 'not a folder');
  keepFit('test/full', 'Book', 0.3);
  assert.equal(fitFor('test/full', 'Book'), 0.3);
  assert.equal(readFileSync(work, 'utf8'), 'not a folder');
  rmSync(work);
});
