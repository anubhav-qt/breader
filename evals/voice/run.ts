import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wav } from '../../frontend/src/features/reader/voice/frame.ts';
import { PHONON_RATE } from '../../shared/src/speech.ts';
import { isLang, LANGS, type Lang } from '../../shared/src/voices.ts';
import { grade, wordFails, type Graded, type Targets } from './grade.ts';
import { langOfCase, loadVoices, piecesOf, speak, turnsOf, voiceOf, type Case } from './speak.ts';

/*
 * The voice eval's one runner (docs/voice-eval.md). Says every case RUNS times as the reader would,
 * hears it with Whisper, grades it, and writes what it found. Each case's `wrong` text is said too:
 * the word checks must fail it, or they can't be trusted.
 *
 *   npx tsx evals/voice/run.ts                      every case, 3 runs
 *   npx tsx evals/voice/run.ts --only w-titles      one case
 *   npx tsx evals/voice/run.ts --lang ja            one language's cases
 *   npx tsx evals/voice/run.ts --save dev           keeps the results as results/dev.json
 *   npx tsx evals/voice/run.ts --against results/dev.json
 *                                                   lists cases that passed there and fail now;
 *                                                   exits 1 on any, or on a lower score
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const FILES = join(HERE, '.files');

interface Run extends Graded {
  transcript: string;
  synthMs: number;
  audioS: number;
}

interface CaseResult {
  id: string;
  passRate: number;
  runs: Run[];
}

interface Results {
  when: string;
  commit: string;
  score: number;
  /** Cases whose `wrong` text the word checks failed, as they must, out of those with one. */
  graderCaught: string;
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

/** What a case's sound is heard as: its language, or names (transcribe.py). */
const heardAs = (c: Case) => (c.names ? 'names' : langOfCase(c));

/** What Whisper heard in each file, each given as what it's heard as and its path (ja:/…/a.wav). */
function transcribe(files: string[]): Record<string, string> {
  const script = join(HERE, 'transcribe.py');
  const out = execFileSync('uv', ['run', '--quiet', '--with', 'mlx-whisper==0.4.3', '--with', 'pykakasi==2.3.0', 'python', '-I', script, ...files], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const lines = out.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]) as Record<string, string>;
}

async function save(path: string, audio: Float32Array) {
  const blob = wav(audio, PHONON_RATE);
  await writeFile(path, Buffer.from(await blob.arrayBuffer()));
}

function voicesOf(cases: Case[]): string[] {
  const keys = new Set<string>();
  for (const c of cases) {
    keys.add(voiceOf(c));
    for (const l of c.lines ?? []) keys.add(l.voice);
    for (const v of c.voices ?? []) keys.add(v);
  }
  return [...keys];
}

function commitNow(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** Cases that passed every run before and don't now. */
export function flipped(before: Results, now: Results): string[] {
  const out: string[] = [];
  for (const c of now.cases) {
    const old = before.cases.find((b) => b.id === c.id);
    if (old && old.passRate === 1 && c.passRate < 1) out.push(c.id);
  }
  return out;
}

/** The score, out of 100, over the cases both runs have: a new case is no better or worse than before. */
export function scoreOver(results: CaseResult[], both: CaseResult[]): number {
  const shared = results.filter((r) => both.some((b) => b.id === r.id));
  if (shared.length === 0) return 0;
  const score = (100 * shared.reduce((n, r) => n + r.passRate, 0)) / shared.length;
  return Math.round(score * 10) / 10;
}

/** The language a result's case is in. */
const langIn = (cases: Case[], r: CaseResult): Lang => langOfCase(cases.find((c) => c.id === r.id)!);

/** The cases asked for: all, one (`--only`), or a language's (`--lang`). */
async function casesAsked(): Promise<Case[]> {
  const english = (await readJson<{ cases: Case[] }>(join(HERE, 'cases.json'))).cases;
  const others = (await readJson<{ cases: Case[] }>(join(HERE, 'cases-langs.json'))).cases;
  const only = option('only');
  const lang = option('lang');
  if (lang && !isLang(lang)) throw new Error(`Not a language read aloud: ${lang}`);
  let cases = [...english, ...others];
  if (only) cases = cases.filter((c) => c.id === only);
  if (lang) cases = cases.filter((c) => langOfCase(c) === lang);
  if (cases.length === 0) throw new Error(`No case ${only ?? lang}`);
  return cases;
}

interface Said { c: Case; paths: string[]; spoken: Awaited<ReturnType<typeof speak>> }
interface Wrong { c: Case; path: string }

/** The most seconds heard at once: English is heard whole, as its baseline was, but for names, each alone. */
function heardAtOnce(c: Case): number {
  if (c.names) return 0;
  if (langOfCase(c) === 'en') return Infinity;
  return 15;
}

/** Says a language's cases, each `runs` times, and their wrong texts, into files. */
async function sayAll(cases: Case[], runs: number): Promise<{ said: Said[]; wrongs: Wrong[] }> {
  const phonon = await loadVoices(voicesOf(cases), FILES);
  const said: Said[] = [];
  for (const c of cases) {
    const pieces = piecesOf(c);
    for (let run = 1; run <= runs; run++) {
      const spoken = await speak(phonon, pieces);
      const paths: string[] = [];
      for (const [turn, audio] of turnsOf(spoken, heardAtOnce(c)).entries()) {
        const path = join(OUT, `${c.id}.${run}.${turn}.wav`);
        await save(path, audio);
        paths.push(path);
      }
      said.push({ c, paths, spoken });
    }
  }
  const wrongs: Wrong[] = [];
  for (const c of cases) {
    if (!c.wrong) continue;
    const spoken = await speak(phonon, [{ text: c.wrong, said: c.wrong, voice: voiceOf(c), block: 0, turn: 0 }]);
    const path = join(OUT, `${c.id}.wrong.wav`);
    await save(path, spoken.audio);
    wrongs.push({ c, path });
  }
  return { said, wrongs };
}

async function main() {
  const runs = Number(option('runs') ?? 3);
  const targets = await readJson<Targets>(join(HERE, 'targets.json'));
  const cases = await casesAsked();

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  // Say everything first, a language at a time, then hear it all in one go: Whisper loads once.
  const said: Said[] = [];
  const wrongs: Wrong[] = [];
  for (const lang of LANGS) {
    const its = cases.filter((c) => langOfCase(c) === lang);
    if (its.length === 0) continue;
    const made = await sayAll(its, runs);
    said.push(...made.said);
    wrongs.push(...made.wrongs);
  }
  const heard = transcribe([
    ...said.flatMap((s) => s.paths.map((path) => `${heardAs(s.c)}:${path}`)),
    ...wrongs.map((w) => `${heardAs(w.c)}:${w.path}`),
  ]);

  const results: CaseResult[] = [];
  for (const c of cases) {
    const mine = said.filter((s) => s.c === c);
    const graded: Run[] = mine.map((s) => {
      const transcript = s.paths.map((p) => heard[p]).join(' ');
      const g = grade(c, s.spoken, transcript, targets);
      return { ...g, transcript, synthMs: Math.round(s.spoken.synthMs), audioS: s.spoken.audio.length / s.spoken.rate };
    });
    const passes = graded.filter((g) => g.pass).length;
    results.push({ id: c.id, passRate: passes / graded.length, runs: graded });
  }

  const missed = wrongs.filter((w) => wordFails(w.c, heard[w.path]).fails.length === 0);
  const out: Results = {
    when: new Date().toISOString(),
    commit: commitNow(),
    score: scoreOver(results, results),
    graderCaught: `${wrongs.length - missed.length}/${wrongs.length}`,
    cases: results,
  };

  for (const r of results) {
    const first = r.runs[0];
    const why = r.runs.find((g) => !g.pass)?.fails.join('; ') ?? '';
    const speed = first.audioS / (first.synthMs / 1000);
    console.log(`${r.passRate === 1 ? 'pass' : 'FAIL'} ${r.id.padEnd(22)} ${(r.passRate * 100).toFixed(0).padStart(3)}%  ${first.synthMs} ms  ${speed.toFixed(1)}x  ${why}`);
  }
  console.log(`score ${out.score}  grader caught ${out.graderCaught} wrong readings  (cost $0)`);
  for (const lang of LANGS) {
    const its = results.filter((r) => langIn(cases, r) === lang);
    if (its.length > 0) console.log(`  ${lang}: ${its.filter((r) => r.passRate === 1).length} of ${its.length} pass every run`);
  }
  for (const m of missed) console.log(`GRADER MISSED ${m.c.id}: heard "${heard[m.path]}"`);

  const name = option('save');
  if (name) {
    await mkdir(join(HERE, 'results'), { recursive: true });
    await writeFile(join(HERE, 'results', `${name}.json`), `${JSON.stringify(out, null, 2)}\n`);
  }

  let failed = missed.length > 0;
  const against = option('against');
  if (against) {
    const before = await readJson<Results>(against);
    const lost = flipped(before, out);
    for (const id of lost) console.log(`REGRESSION ${id}: passed in ${against}, fails now`);
    const now = scoreOver(out.cases, before.cases);
    const then = scoreOver(before.cases, out.cases);
    if (now < then) console.log(`REGRESSION score ${now} below ${then} on the same cases`);
    if (lost.length > 0 || now < then) failed = true;
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
}
