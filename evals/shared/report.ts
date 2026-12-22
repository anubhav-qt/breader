import type { Used } from './meter.ts';

/*
 * What a run found: each case's pass rate, the score, the mistakes by kind, and what got worse
 * since another run.
 */

export interface Graded {
  pass: boolean;
  /** Why it failed, one line each. */
  fails: string[];
  /** The kind of mistake it was, counted apart: a wrong "no" isn't a wrong "yes". */
  mistake?: string;
  /** How much of it was right, 0 to 1, where a case has several parts. */
  share?: number;
}

export interface Run extends Graded, Used {
  /** The model that answered, or null when none did. */
  model: string | null;
  ms: number;
}

export interface CaseResult {
  id: string;
  passRate: number;
  runs: Run[];
}

export interface Results extends Used {
  set: string;
  when: string;
  commit: string;
  /** Made with a pretend model: never a baseline for a real one. */
  pretend: boolean;
  /** 0 to 100: the cases' pass rates, averaged. */
  score: number;
  /** How much of each run was right, averaged, where the cases have parts. */
  share?: number;
  /** Runs that went wrong, by the kind of mistake. */
  mistakes: Record<string, number>;
  /** Runs each model answered. */
  models: Record<string, number>;
  cases: CaseResult[];
}

export function passRateOf(runs: Run[]): number {
  if (runs.length === 0) return 0;
  return runs.filter((r) => r.pass).length / runs.length;
}

export function scoreOf(cases: CaseResult[]): number {
  if (cases.length === 0) return 0;
  const sum = cases.reduce((n, c) => n + c.passRate, 0);
  return Math.round((1000 * sum) / cases.length) / 10;
}

function tally(names: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of names) out[name] = (out[name] ?? 0) + 1;
  return out;
}

export function resultsOf(about: { set: string; when: string; commit: string; pretend: boolean }, cases: CaseResult[]): Results {
  const runs = cases.flatMap((c) => c.runs);
  const sum = (of: (r: Run) => number) => runs.reduce((n, r) => n + of(r), 0);
  const shares = runs.flatMap((r) => r.share ?? []);
  let share: number | undefined;
  if (shares.length > 0) share = shares.reduce((n, x) => n + x, 0) / shares.length;
  return {
    ...about,
    score: scoreOf(cases),
    share,
    mistakes: tally(runs.flatMap((r) => r.mistake ?? [])),
    models: tally(runs.flatMap((r) => r.model ?? [])),
    calls: sum((r) => r.calls),
    tokensIn: sum((r) => r.tokensIn),
    tokensOut: sum((r) => r.tokensOut),
    cases,
  };
}

/**
 * What got worse since `before`, one line each: a case that passed every run there and doesn't
 * now, and a lower score over the cases both have. Two runs that can't be compared are worse too,
 * so a gate never passes for want of anything to look at.
 */
export function regressions(before: Results, now: Results): string[] {
  if (before.set !== now.set) return [`those results are of ${before.set}, not ${now.set}`];
  if (before.pretend !== now.pretend) return ['a pretend model’s results can’t be compared with a real one’s'];
  const old = new Map(before.cases.map((c) => [c.id, c]));
  const both = now.cases.filter((c) => old.has(c.id));
  if (both.length === 0) return ['no case is in both'];
  const worse: string[] = [];
  for (const c of both) {
    if (old.get(c.id)!.passRate === 1 && c.passRate < 1) worse.push(`${c.id} passed there and fails now`);
  }
  const was = scoreOf(both.map((c) => old.get(c.id)!));
  const is = scoreOf(both);
  if (is < was) worse.push(`score ${is} is below ${was}, over the ${both.length} cases both have`);
  return worse;
}

/** Cases of `before` this run doesn't have: said, as one taken out may be one that failed. */
export function gone(before: Results, now: Results): string[] {
  const ids = new Set(now.cases.map((c) => c.id));
  return before.cases.map((c) => c.id).filter((id) => !ids.has(id));
}

function average(ns: number[]): number {
  if (ns.length === 0) return 0;
  return Math.round(ns.reduce((n, x) => n + x, 0) / ns.length);
}

function counted(counts: Record<string, number>): string {
  const all = Object.entries(counts).map(([name, n]) => `${name}: ${n}`);
  if (all.length === 0) return 'none';
  return all.join(', ');
}

/** A case's line: its pass rate, how long an answer took, its tokens, and why it failed. */
export function caseLine(c: CaseResult): string {
  let mark = 'FAIL';
  if (c.passRate === 1) mark = 'pass';
  const share = `${Math.round(c.passRate * 100)}%`.padStart(4);
  const ms = average(c.runs.map((r) => r.ms));
  const tokens = c.runs.reduce((n, r) => n + r.tokensIn + r.tokensOut, 0);
  const why = c.runs.find((r) => !r.pass)?.fails.join('; ') ?? '';
  return `${mark} ${c.id.padEnd(28)} ${share}  ${ms} ms  ${tokens} tokens  ${why}`.trimEnd();
}

export function summary(r: Results): string[] {
  let who = 'answered by';
  if (r.pretend) who = 'a pretend model, asked as';
  let parts = '';
  if (r.share !== undefined) parts = `  parts right ${(100 * r.share).toFixed(1)}%`;
  return [
    `score ${r.score}${parts}  cost ${r.calls} calls, ${r.tokensIn} tokens in, ${r.tokensOut} out (no price is given)`,
    `mistakes  ${counted(r.mistakes)}`,
    `${who}  ${counted(r.models)}`,
  ];
}
