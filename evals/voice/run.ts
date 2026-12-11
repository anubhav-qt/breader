import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wav } from '../../frontend/src/features/reader/voice/frame.ts';
import { PHONON_RATE } from '../../shared/src/speech.ts';
import { grade, wordFails, type Graded, type Targets } from './grade.ts';
import { DEFAULT_VOICE, loadVoices, piecesOf, speak, turnsOf, type Case } from './speak.ts';

/*
 * The voice eval's one runner (docs/voice-eval.md). Says every case RUNS times as the reader would,
 * hears it with Whisper, grades it, and writes what it found. Each case's `wrong` text is said too:
 * the word checks must fail it, or they can't be trusted.
 *
 *   npx tsx evals/voice/run.ts                      every case, 3 runs
 *   npx tsx evals/voice/run.ts --only w-titles      one case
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

/** What Whisper heard in each file. */
function transcribe(paths: string[]): Record<string, string> {
  const script = join(HERE, 'transcribe.py');
  const out = execFileSync('uv', ['run', '--quiet', '--with', 'mlx-whisper==0.4.3', 'python', '-I', script, ...paths], {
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
    keys.add(c.voice ?? DEFAULT_VOICE);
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

async function main() {
  const runs = Number(option('runs') ?? 3);
  const only = option('only');
  const all = (await readJson<{ cases: Case[] }>(join(HERE, 'cases.json'))).cases;
  const targets = await readJson<Targets>(join(HERE, 'targets.json'));
  const cases = only ? all.filter((c) => c.id === only) : all;
  if (cases.length === 0) throw new Error(`No case ${only}`);

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const phonon = await loadVoices(voicesOf(cases), FILES);

  // Say everything first, then hear it all in one go: Whisper loads once.
  const said: Array<{ c: Case; paths: string[]; spoken: Awaited<ReturnType<typeof speak>> }> = [];
  for (const c of cases) {
    const pieces = piecesOf(c);
    for (let run = 1; run <= runs; run++) {
      const spoken = await speak(phonon, pieces);
      const paths: string[] = [];
      for (const [turn, audio] of turnsOf(spoken).entries()) {
        const path = join(OUT, `${c.id}.${run}.${turn}.wav`);
        await save(path, audio);
        paths.push(path);
      }
      said.push({ c, paths, spoken });
    }
  }
  const wrongs: Array<{ c: Case; path: string }> = [];
  for (const c of cases) {
    if (!c.wrong) continue;
    const spoken = await speak(phonon, [{ text: c.wrong, voice: c.voice ?? DEFAULT_VOICE, block: 0, turn: 0 }]);
    const path = join(OUT, `${c.id}.wrong.wav`);
    await save(path, spoken.audio);
    wrongs.push({ c, path });
  }
  const heard = transcribe([...said.flatMap((s) => s.paths), ...wrongs.map((w) => w.path)]);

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
  const score = (100 * results.reduce((n, r) => n + r.passRate, 0)) / results.length;
  const out: Results = {
    when: new Date().toISOString(),
    commit: commitNow(),
    score: Math.round(score * 10) / 10,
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
    if (out.score < before.score) console.log(`REGRESSION score ${out.score} below ${before.score}`);
    if (lost.length > 0 || out.score < before.score) failed = true;
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
}
