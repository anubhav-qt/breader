import { describe, expect, it } from 'vitest';
import { caseLine, gone, regressions, resultsOf, scoreOf, summary, type CaseResult, type Run } from './report.ts';

const about = { set: 'made-up', when: '2026-01-01T00:00:00.000Z', commit: 'abc', pretend: false };

function ran(pass: boolean, mistake = 'wrong'): Run {
  const run: Run = { pass, fails: [], model: 'm', ms: 10, calls: 1, tokensIn: 5, tokensOut: 2 };
  if (!pass) {
    run.fails = ['said no'];
    run.mistake = mistake;
  }
  return run;
}

/** A case run three times, `passes` of them right. */
function result(id: string, passes: number): CaseResult {
  return { id, passRate: passes / 3, runs: [0, 1, 2].map((i) => ran(i < passes)) };
}

const results = (...cases: CaseResult[]) => resultsOf(about, cases);

describe('the results', () => {
  it('score the cases’ pass rates, averaged', () => {
    expect(scoreOf([result('a', 3), result('b', 0)])).toBe(50);
    expect(scoreOf([result('a', 3), result('b', 2)])).toBe(83.3);
    expect(scoreOf([])).toBe(0);
  });

  it('add up calls and tokens, and count mistakes and models by name', () => {
    const r = resultsOf(about, [{ id: 'a', passRate: 0, runs: [ran(false, 'wrong no'), ran(false, 'wrong yes'), ran(false, 'wrong no')] }]);
    expect(r).toMatchObject({ calls: 3, tokensIn: 15, tokensOut: 6, models: { m: 3 }, mistakes: { 'wrong no': 2, 'wrong yes': 1 } });
  });

  it('say how much was right where cases have parts, a run with no answer left out', () => {
    const r = resultsOf(about, [{ id: 'a', passRate: 0.5, runs: [{ ...ran(true), share: 1 }, { ...ran(false), share: 0.5 }, ran(false)] }]);
    expect(r.share).toBe(0.75);
    expect(summary(r)[0]).toContain('parts right 75.0%');
    expect(results(result('a', 3)).share).toBeUndefined();
  });

  it('say a case passed only when every run did, and why it failed', () => {
    expect(caseLine(result('a', 3))).toMatch(/^pass a .*100%/);
    expect(caseLine(result('a', 2))).toMatch(/^FAIL a .* 67% .*said no$/);
  });
});

describe('what got worse', () => {
  it('is nothing when each case does as well', () => {
    expect(regressions(results(result('a', 3), result('b', 1)), results(result('a', 3), result('b', 1)))).toEqual([]);
  });

  it('is a case that passed there and fails now, even with a better score', () => {
    const worse = regressions(results(result('a', 3), result('b', 0), result('c', 0)), results(result('a', 2), result('b', 3), result('c', 3)));
    expect(worse).toEqual(['a passed there and fails now']);
  });

  it('is a lower score, even when no case that passed fails', () => {
    expect(regressions(results(result('a', 2)), results(result('a', 1)))).toEqual(['score 33.3 is below 66.7, over the 1 cases both have']);
  });

  it('counts only the cases both have: a new one that fails isn’t worse', () => {
    expect(regressions(results(result('a', 3)), results(result('a', 3), result('new', 0)))).toEqual([]);
  });

  it('is anything that can’t be compared', () => {
    const mine = results(result('a', 3));
    expect(regressions(results(result('b', 3)), mine)).toEqual(['no case is in both']);
    expect(regressions({ ...mine, set: 'other' }, mine)).toHaveLength(1);
    expect(regressions({ ...mine, pretend: true }, mine)).toHaveLength(1);
  });

  it('names the cases taken out since', () => {
    expect(gone(results(result('a', 3), result('b', 0)), results(result('a', 3)))).toEqual(['b']);
  });
});
