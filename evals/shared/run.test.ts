import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeMeter, tokensOf } from './meter.ts';
import { readOptions } from './options.ts';
import type { Results } from './report.ts';
import { runEval, type Case, type EvalSet } from './run.ts';
import { openTidier } from './tidier.ts';

/*
 * The runner from end to end on a set made up here, whose model is asked over fetch as the real
 * ones are: what it counts, when it stops, and what it exits with.
 */

interface Sum extends Case {
  ask: string;
  right: string;
}

const CASES: Sum[] = [
  { id: 'one', tests: 'a sum', ask: '1+1', right: '2' },
  { id: 'two', tests: 'a bigger sum', ask: '2+2', right: '4' },
];

function sums(over: Partial<EvalSet<Sum, string>> = {}): EvalSet<Sum, string> {
  return {
    name: 'sums',
    folder: mkdtempSync(join(tmpdir(), 'breader-evals-')),
    cases: CASES,
    maxCalls: 100,
    open: (fetcher) => async (c) => {
      const body = JSON.stringify({ messages: [{ role: 'user', content: c.ask }] });
      const res = await fetcher('https://model.test', { method: 'POST', body });
      if (!res.ok) throw new Error(`the model answered ${res.status}`);
      const said = (await res.json()) as { choices: Array<{ message: { content: string } }> };
      return { answer: said.choices[0].message.content, model: 'adder' };
    },
    grade(c, answer) {
      if (answer === c.right) return { pass: true, fails: [] };
      return { pass: false, fails: [`said ${answer}`], mistake: 'wrong sum' };
    },
    pretend(c, right) {
      if (right) return c.right;
      return '5';
    },
    ...over,
  };
}

/** Runs a set and gives its exit code and what it said. */
async function ran(set: EvalSet<Sum, string>, ...argv: string[]) {
  const lines: string[] = [];
  const code = await runEval(set, argv, (line) => lines.push(line));
  return { code, said: lines.join('\n') };
}

const kept = (set: EvalSet<Sum, string>, name: string) => join(set.folder, 'results', `${name}.json`);
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Results;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a run', () => {
  it('asks every case 3 times, and keeps the pass rate, cost and time of each', async () => {
    const set = sums();
    expect((await ran(set, '--pretend', 'right', '--save', 'now')).code).toBe(0);
    const r = read(kept(set, 'now'));
    expect(r).toMatchObject({ set: 'sums', score: 100, calls: 6, tokensIn: 600, tokensOut: 60, pretend: true, models: { adder: 6 } });
    expect(r.cases.map((c) => [c.id, c.passRate, c.runs.length])).toEqual([['one', 1, 3], ['two', 1, 3]]);
    expect(r.cases[0].runs[0]).toMatchObject({ model: 'adder', calls: 1, tokensIn: 100 });
    expect(r.cases[0].runs[0].ms).toBeGreaterThanOrEqual(0);
  });

  it('fails every case of a model that’s wrong on purpose', async () => {
    const { said } = await ran(sums(), '--pretend', 'wrong');
    expect(said).toMatch(/FAIL one .*0% .*said 5/);
    expect(said).toContain('score 0 ');
    expect(said).toContain('wrong sum: 6');
  });

  it('exits 1 naming the case that passed in the results it’s compared with', async () => {
    const set = sums();
    await ran(set, '--pretend', 'right', '--save', 'before');
    expect((await ran(set, '--pretend', 'right', '--against', kept(set, 'before'))).code).toBe(0);
    set.pretend = (c) => (c.id === 'two' ? '5' : c.right);
    const { code, said } = await ran(set, '--pretend', 'right', '--against', kept(set, 'before'));
    expect(code).toBe(1);
    expect(said).toContain('REGRESSION two passed there and fails now');
    expect(said).not.toContain('REGRESSION one');
    expect(said).toContain('REGRESSION score 50 is below 100');
  });

  it('runs one case, compared with that case alone', async () => {
    const set = sums();
    await ran(set, '--pretend', 'right', '--save', 'before');
    const { code, said } = await ran(set, '--pretend', 'right', '--only', 'one', '--against', kept(set, 'before'));
    expect(code).toBe(0);
    expect(said).not.toContain('two');
    expect((await ran(set, '--pretend', 'right', '--only', 'three')).code).toBe(1);
  });

  it('counts an answer the model never gave as a failure of its own', async () => {
    let asked = 0;
    vi.stubGlobal('fetch', async () => {
      asked += 1;
      if (asked === 2) return new Response('busy', { status: 500 });
      return Response.json({ choices: [{ message: { content: '2' } }] });
    });
    const { said } = await ran(sums(), '--only', 'one');
    expect(said).toMatch(/FAIL one .*67% .*no answer: the model answered 500/);
    expect(said).toContain('no answer: 1');
  });
});

describe('a run stops', () => {
  it('before it asks anything, when its cases need more calls than it may make', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    expect((await ran(sums(), '--max-calls', '5')).code).toBe(1);
    expect(asked).not.toHaveBeenCalled();
  });

  it('when its calls run out partway, and keeps nothing', async () => {
    const asked = vi.fn(async () => Response.json({ choices: [{ message: { content: '2' } }] }));
    vi.stubGlobal('fetch', asked);
    // Asks twice for each answer, so the calls run out before the cases do.
    const once = sums();
    const twice = sums({
      open: async (fetcher, pretending) => {
        const ask = await once.open(fetcher, pretending);
        return async (c) => {
          await ask(c);
          return ask(c);
        };
      },
    });
    const { code, said } = await ran(twice, '--max-calls', '7', '--save', 'half');
    expect(code).toBe(1);
    expect(said).toContain('made all the calls it may');
    expect(asked).toHaveBeenCalledTimes(7);
    expect(() => read(kept(twice, 'half'))).toThrow();
  });

  it('after 5 runs in a row with no answer', async () => {
    const asked = vi.fn(async () => new Response('who are you', { status: 401 }));
    vi.stubGlobal('fetch', asked);
    const { code, said } = await ran(sums());
    expect(code).toBe(1);
    expect(said).toContain('5 runs in a row had no answer');
    expect(asked).toHaveBeenCalledTimes(5);
  });

  it('before it asks anything, when the results to compare with aren’t there', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    expect((await ran(sums(), '--against', 'nowhere.json')).code).toBe(1);
    expect(asked).not.toHaveBeenCalled();
  });

  it('when the results to compare with aren’t JSON', async () => {
    const set = sums();
    const file = join(set.folder, 'broken.json');
    writeFileSync(file, '{"set":');
    expect((await ran(set, '--pretend', 'right', '--against', file)).code).toBe(1);
  });
});

describe('the options', () => {
  it('are 3 runs of everything when none is given', () => {
    expect(readOptions([])).toEqual({ runs: 3 });
  });

  it('are refused when misspelt, without a value, or no number', () => {
    expect(() => readOptions(['--agianst', 'x.json'])).toThrow('No option --agianst');
    expect(() => readOptions(['--save'])).toThrow('--save needs a value');
    expect(() => readOptions(['--only', '--runs'])).toThrow('--only needs a value');
    for (const n of ['0', '-1', '1.5', 'three']) expect(() => readOptions(['--runs', n])).toThrow();
    expect(() => readOptions(['--pretend', 'maybe'])).toThrow();
    expect(() => readOptions(['--save', '../out'])).toThrow();
  });

  it('never keep one case in place of a whole run', () => {
    expect(() => readOptions(['--only', 'one', '--save', 'dev'])).toThrow('leave out --only');
  });
});

describe('the meter', () => {
  it('reads the tokens of a whole answer, and the last count of a streamed one', () => {
    expect(tokensOf('{"usage":{"prompt_tokens":12,"completion_tokens":3}}')).toEqual({ tokensIn: 12, tokensOut: 3 });
    expect(tokensOf('data: {"usage":{"prompt_tokens":12,"completion_tokens":1}}\n\ndata: {"usage":{"prompt_tokens": 12, "completion_tokens": 9}}')).toEqual({ tokensIn: 12, tokensOut: 9 });
    expect(tokensOf('no usage')).toEqual({ tokensIn: 0, tokensOut: 0 });
  });

  it('gives each run only what it used', async () => {
    const meter = makeMeter(5, (async () => new Response('{"prompt_tokens":4}')) as typeof fetch);
    await meter.fetch('https://model.test');
    await meter.fetch('https://model.test');
    expect(await meter.take()).toEqual({ calls: 2, tokensIn: 8, tokensOut: 0 });
    expect(await meter.take()).toEqual({ calls: 0, tokensIn: 0, tokensOut: 0 });
  });
});

describe('the tidier', () => {
  it('says which setting is missing, and is never asked without it', () => {
    vi.stubEnv('NVIDIA_NIM_API_KEY', '');
    expect(() => openTidier('books', fetch, false)).toThrow('NVIDIA_NIM_API_KEY isn\'t set');
    // A bad paste: said without the key itself.
    vi.stubEnv('NVIDIA_NIM_API_KEY', 'pretend\nkey');
    expect(() => openTidier('books', fetch, false)).toThrow(/^NVIDIA_NIM_API_KEY has a space or a line break in it\.$/);
    expect(openTidier('books', fetch, true)).toBeTruthy();
  });
});
