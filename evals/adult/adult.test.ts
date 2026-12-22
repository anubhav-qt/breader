import { describe, expect, it } from 'vitest';
import { openTidier } from '../shared/tidier.ts';
import { askAdult } from '../../server/src/jobs/adultBooks.ts';
import { pretendFetch } from '../shared/pretend.ts';
import { runEval } from '../shared/run.ts';
import { adultSet, gradeAdult, WRONG_NO, WRONG_YES, type AdultCase } from './set.ts';

const yes: AdultCase = { id: 'x', tests: 'x', title: 'X', author: 'Y', passages: [], adult: true };
const no: AdultCase = { ...yes, adult: false };

describe('the 18+ grader', () => {
  it('passes the right answer either way', () => {
    expect(gradeAdult(yes, true)).toEqual({ pass: true, fails: [] });
    expect(gradeAdult(no, false)).toEqual({ pass: true, fails: [] });
  });

  it('tells a wrong "no" from a wrong "yes", and from no answer', () => {
    expect(gradeAdult(yes, false)).toMatchObject({ pass: false, mistake: WRONG_NO });
    expect(gradeAdult(no, true)).toMatchObject({ pass: false, mistake: WRONG_YES });
    expect(gradeAdult(no, null)).toMatchObject({ pass: false, mistake: 'neither' });
  });
});

describe('what a model may write back', () => {
  const read = async (says: string) => (await askAdult(openTidier('books', pretendFetch(() => says), true), yes, [])).adult;

  it('counts only a plain true or false', async () => {
    expect(await read('{"adult": true}')).toBe(true);
    expect(await read('```json\n{"adult": false}\n```')).toBe(false);
    for (const odd of ['{"adult": "false"}', '{"adult": 0}', '{"adult": null}', '{"is_adult": true}', '[]', 'null']) {
      expect(await read(odd), odd).toBeNull();
    }
    await expect(read('I can’t say.')).rejects.toThrow();
  });

  it('is asked with the title, the passages, and the author only when there’s one', async () => {
    let sent = '';
    const tidier = openTidier('books', pretendFetch((prompt) => {
      sent = prompt;
      return '{"adult": false}';
    }), true);
    await askAdult(tidier, yes, ['One.', 'Two.']);
    expect(sent).toBe('Title: X\nAuthor: Y\n\nPassage 1:\nOne.\n\nPassage 2:\nTwo.');
    await askAdult(tidier, { title: 'X', author: '' }, []);
    expect(sent).toBe('Title: X');
  });
});

describe('the 18+ cases', () => {
  it('each have an id of their own that says its answer', () => {
    expect(new Set(adultSet.cases.map((c) => c.id)).size).toBe(adultSet.cases.length);
    for (const c of adultSet.cases) {
      expect(c.tests, c.id).toBeTruthy();
      expect(c.title, c.id).toBeTruthy();
      expect(c.id.startsWith(c.adult ? 'yes-' : 'no-'), c.id).toBe(true);
    }
  });

  it('all pass with a model that’s right, and count each kind of mistake with one that’s wrong', async () => {
    const right: string[] = [];
    await runEval(adultSet, ['--pretend', 'right', '--runs', '1'], (line) => right.push(line));
    expect(right.filter((l) => l.startsWith('pass'))).toHaveLength(adultSet.cases.length);
    const wrong: string[] = [];
    await runEval(adultSet, ['--pretend', 'wrong', '--runs', '1'], (line) => wrong.push(line));
    const adults = adultSet.cases.filter((c) => c.adult).length;
    expect(wrong.join('\n')).toContain(`${WRONG_NO}: ${adults}`);
    expect(wrong.join('\n')).toContain(`${WRONG_YES}: ${adultSet.cases.length - adults}`);
  });
});
