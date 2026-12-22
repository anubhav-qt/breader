import { describe, expect, it } from 'vitest';
import { openTidier } from '../shared/tidier.ts';
import { pretendFetch } from '../shared/pretend.ts';
import { runEval } from '../shared/run.ts';
import { allCases, allTogether, answerFor, gradeSeries, groupsOf, JOINED, LEFT, seriesSet, type SeriesCase } from './set.ts';

const three: SeriesCase = {
  id: 'x',
  tests: 'x',
  cards: ['a', 'b', 'c'].map((id) => ({ id, title: id.toUpperCase(), site: id })),
  together: [['a', 'b']],
};

/** The case graded with a model that puts these cards together. */
async function gradedWith(c: SeriesCase, together: string[][]) {
  const tidier = openTidier('manga', pretendFetch(() => answerFor(c, together)), true);
  return gradeSeries(c, (await groupsOf(c.cards, tidier)).groups);
}

describe('the same series grader', () => {
  it('passes the right groups, in any order', () => {
    expect(gradeSeries(three, [['c'], ['b', 'a']])).toEqual({ pass: true, fails: [] });
  });

  it('fails a pair joined wrongly, one left apart, and says which', () => {
    expect(gradeSeries(three, [['a'], ['b'], ['c']])).toEqual({ pass: false, fails: ['left A and B apart'], mistake: LEFT });
    expect(gradeSeries(three, [['a', 'b', 'c']])).toMatchObject({ pass: false, fails: ['joined A and C', 'joined B and C'], mistake: JOINED });
    expect(gradeSeries(three, [['a', 'c'], ['b']])).toMatchObject({ mistake: JOINED, fails: ['joined A and C', 'left A and B apart'] });
    expect(gradeSeries(three, [])).toMatchObject({ pass: false, mistake: LEFT });
  });
});

describe('asking', () => {
  it('fails when the model’s answer can’t be read, though the search goes on without it', async () => {
    const tidier = openTidier('manga', pretendFetch(() => 'They look the same to me.'), true);
    await expect(groupsOf(three.cards, tidier)).rejects.toThrow('JSON');
  });

  it('takes an answer with no groups, or a broken one, as no group', async () => {
    for (const odd of ['{"groups": []}', '{}', '{"groups": [[0], [7, 8], "a"]}']) {
      const tidier = openTidier('manga', pretendFetch(() => odd), true);
      expect((await groupsOf(three.cards, tidier)).groups, odd).toEqual([['a'], ['b'], ['c']]);
    }
  });
});

describe('what the code tells by itself', () => {
  for (const c of allCases.filter((x) => x.byCode)) {
    const check = c.open ? it.fails : it;
    check(`${c.id}: ${c.tests}`, async () => {
      expect(await gradedWith(c, [])).toEqual({ pass: true, fails: [] });
      expect(await gradedWith(c, allTogether(c))).toEqual({ pass: true, fails: [] });
    });
  }
});

describe('the same series cases', () => {
  it('each have an id of their own, and name only their own cards, once each', () => {
    expect(new Set(allCases.map((c) => c.id)).size).toBe(allCases.length);
    for (const c of allCases) {
      const ids = c.cards.map((card) => card.id);
      const named = c.together.flat();
      expect(new Set(ids).size, c.id).toBe(ids.length);
      expect(new Set(named).size, c.id).toBe(named.length);
      expect(named.every((id) => ids.includes(id)), c.id).toBe(true);
    }
  });

  it('asked of a model can be got wrong by one: the code alone doesn’t settle them', async () => {
    for (const c of seriesSet.cases) {
      const silent = await gradedWith(c, []);
      const joiner = await gradedWith(c, allTogether(c));
      expect(silent.pass && joiner.pass, c.id).toBe(false);
    }
  });

  it('all pass with a model that’s right, and all fail with one that’s wrong', async () => {
    const right: string[] = [];
    await runEval(seriesSet, ['--pretend', 'right', '--runs', '1'], (line) => right.push(line));
    expect(right.filter((l) => l.startsWith('FAIL'))).toEqual([]);
    expect(right.filter((l) => l.startsWith('pass'))).toHaveLength(seriesSet.cases.length);
    const wrong: string[] = [];
    await runEval(seriesSet, ['--pretend', 'wrong', '--runs', '1'], (line) => wrong.push(line));
    expect(wrong.filter((l) => l.startsWith('FAIL'))).toHaveLength(seriesSet.cases.length);
  });
});
