import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPdf } from '../../ai/tools/openPdf.ts';
import { readPdf } from '../../frontend/src/books/pdf/book.ts';
import { grade, type Case } from './grade.ts';

/*
 * The PDF golden set's one runner. Reads every case's PDF as the app does (readPdf) and grades it.
 * It's all plain code and comes out the same each time, so each case runs once.
 *
 *   npm run eval:pdf                        every case
 *   npm run eval:pdf -- --only poem         one case
 *   npm run eval:pdf -- --save dev          keeps the results as results/dev.json
 *   npm run eval:pdf -- --against evals/pdf/results/dev.json
 *                                           lists cases that passed there and fail now; exits 1
 *                                           on any, or on a lower score
 */

const HERE = dirname(fileURLToPath(import.meta.url));

export interface CaseResult {
  id: string;
  pass: boolean;
  /** Why it failed, one line each. */
  fails: string[];
  ms: number;
}

export interface Results {
  when: string;
  commit: string;
  score: number;
  cases: CaseResult[];
}

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  return process.argv[at + 1];
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

/** A case's PDF, opened as the marker does and read as the app does, by its own title if it has one. */
async function failsOf(c: Case): Promise<string[]> {
  const data = new Uint8Array(await readFile(join(HERE, c.file)));
  const doc = await openPdf(data);
  try {
    const meta = await doc.getMetadata();
    const info = meta.info as { Title?: string };
    const title = info.Title?.trim() || c.id;
    return grade(c.expect, await readPdf(doc, title));
  } finally {
    await doc.destroy();
  }
}

async function runCase(c: Case): Promise<CaseResult> {
  const from = performance.now();
  let fails: string[];
  try {
    fails = await failsOf(c);
  } catch (e) {
    fails = [`couldn't be read: ${e instanceof Error ? e.message : String(e)}`];
  }
  return { id: c.id, pass: fails.length === 0, fails, ms: Math.round(performance.now() - from) };
}

function commitNow(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** Cases that passed before and don't now. */
export function flipped(before: Results, now: Results): string[] {
  const out: string[] = [];
  for (const c of now.cases) {
    const old = before.cases.find((b) => b.id === c.id);
    if (old?.pass && !c.pass) out.push(c.id);
  }
  return out;
}

async function main() {
  const only = option('only');
  const all = (await readJson<{ cases: Case[] }>(join(HERE, 'cases.json'))).cases;
  const cases = only ? all.filter((c) => c.id === only) : all;
  if (cases.length === 0) throw new Error(`No case ${only}`);

  const results: CaseResult[] = [];
  for (const c of cases) {
    const result = await runCase(c);
    results.push(result);
    console.log(`${result.pass ? 'pass' : 'FAIL'} ${result.id.padEnd(22)} ${result.ms} ms`);
    for (const fail of result.fails) console.log(`     ${result.id}: ${fail}`);
  }

  const passes = results.filter((r) => r.pass).length;
  const score = Math.round((1000 * passes) / results.length) / 10;
  console.log(`${passes}/${results.length} pass, score ${score}  (cost $0)`);
  const out: Results = { when: new Date().toISOString(), commit: commitNow(), score, cases: results };

  const name = option('save');
  if (name) {
    await mkdir(join(HERE, 'results'), { recursive: true });
    await writeFile(join(HERE, 'results', `${name}.json`), `${JSON.stringify(out, null, 2)}\n`);
  }

  const against = option('against');
  if (!against) return;
  const before = await readJson<Results>(against);
  const lost = flipped(before, out);
  for (const id of lost) console.log(`REGRESSION ${id}: passed in ${against}, fails now`);
  // One case alone has no score to hold against the whole set's.
  const lower = !only && out.score < before.score;
  if (lower) console.log(`REGRESSION score ${out.score} below ${before.score}`);
  if (lost.length > 0 || lower) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
}
