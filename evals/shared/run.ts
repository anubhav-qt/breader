import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeMeter } from './meter.ts';
import { readOptions, type Options } from './options.ts';
import { pretendFetch } from './pretend.ts';
import { caseLine, gone, passRateOf, regressions, resultsOf, summary, type CaseResult, type Graded, type Results, type Run } from './report.ts';

/*
 * The golden sets' one runner (docs/evals.md): asks every case RUNS times through the app's own
 * code, grades each answer, and says the pass rate, the cost and the time it took.
 */

export interface Case {
  id: string;
  /** What it tests, in a few words. */
  tests: string;
}

export interface Answer<A> {
  answer: A;
  model: string;
}

/** Asks one case. It throws when no model answered. */
export type Ask<C, A> = (c: C) => Promise<Answer<A>>;

export interface EvalSet<C extends Case, A> {
  name: string;
  /** Its folder: results are kept in results/ there. */
  folder: string;
  cases: C[];
  /** The most calls a whole run may make, fixes and second tries too, unless --max-calls says. */
  maxCalls: number;
  /** Gets the model ready to ask, through this fetch. Throws, saying which setting is missing, when it can't be. */
  open(fetcher: typeof fetch, pretending: boolean): Ask<C, A> | Promise<Ask<C, A>>;
  grade(c: C, answer: A): Graded;
  /** What a pretend model says to a prompt of this case's, right or wrong on purpose. */
  pretend(c: C, right: boolean, prompt: string): string;
}

/** Runs in a row with no answer before a run gives up: the key is wrong, or every model is down. */
const MOST_SILENT = 5;

function commitNow(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

const saidBy = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Every case run and graded. Throws when the calls run out or no model answers. */
async function runAll<C extends Case, A>(set: EvalSet<C, A>, cases: C[], o: Options, say: (line: string) => void): Promise<CaseResult[]> {
  // The case being asked, for the pretend model: one is asked at a time.
  let asking = cases[0];
  let inner: typeof fetch = globalThis.fetch;
  if (o.pretend) inner = pretendFetch((prompt) => set.pretend(asking, o.pretend === 'right', prompt));
  const meter = makeMeter(o.maxCalls ?? set.maxCalls, inner);
  const ask = await set.open(meter.fetch, o.pretend !== undefined);

  const results: CaseResult[] = [];
  let silent = 0;
  for (const c of cases) {
    asking = c;
    const runs: Run[] = [];
    for (let i = 0; i < o.runs; i++) {
      const started = performance.now();
      let model: string | null = null;
      let graded: Graded;
      try {
        const told = await ask(c);
        model = told.model;
        graded = set.grade(c, told.answer);
        silent = 0;
      } catch (err) {
        graded = { pass: false, fails: [`no answer: ${saidBy(err)}`], mistake: 'no answer' };
        silent += 1;
      }
      const ms = Math.round(performance.now() - started);
      const used = await meter.take();
      if (meter.spent()) throw new Error(`Stopped at ${c.id}: the run has made all the calls it may. --max-calls lets it make more.`);
      if (silent === MOST_SILENT) throw new Error(`Stopped at ${c.id}: ${MOST_SILENT} runs in a row had no answer. The last: ${graded.fails[0]}`);
      runs.push({ ...graded, model, ms, ...used });
    }
    const result = { id: c.id, passRate: passRateOf(runs), runs };
    results.push(result);
    say(caseLine(result));
  }
  return results;
}

async function run<C extends Case, A>(set: EvalSet<C, A>, argv: string[], say: (line: string) => void): Promise<number> {
  const o = readOptions(argv);
  let cases = set.cases;
  if (o.only) cases = cases.filter((c) => c.id === o.only);
  if (cases.length === 0) throw new Error(`No case ${o.only} in ${set.name}`);
  const least = cases.length * o.runs;
  const most = o.maxCalls ?? set.maxCalls;
  if (least > most) throw new Error(`${cases.length} cases ${o.runs} times is at least ${least} calls, over the ${most} it may make`);
  // Read first: a name spelt wrong costs nothing then.
  let before: Results | null = null;
  if (o.against) before = JSON.parse(await readFile(o.against, 'utf8')) as Results;

  const done = await runAll(set, cases, o, say);
  const about = { set: set.name, when: new Date().toISOString(), commit: commitNow(), pretend: o.pretend !== undefined };
  const results = resultsOf(about, done);
  for (const line of summary(results)) say(line);
  if (o.save) {
    const dir = join(set.folder, 'results');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${o.save}.json`), `${JSON.stringify(results, null, 2)}\n`);
  }

  if (!before) return 0;
  if (!o.only) {
    for (const id of gone(before, results)) say(`not in this run: ${id}`);
  }
  const worse = regressions(before, results);
  for (const line of worse) say(`REGRESSION ${line}`);
  if (worse.length > 0) return 1;
  say(`nothing got worse than in ${o.against}`);
  return 0;
}

/** Runs a set as the command line asks. The exit code: 1 when something got worse, or it couldn't run. */
export async function runEval<C extends Case, A>(set: EvalSet<C, A>, argv: string[], say: (line: string) => void = console.log): Promise<number> {
  try {
    return await run(set, argv, say);
  } catch (err) {
    say(saidBy(err));
    return 1;
  }
}
