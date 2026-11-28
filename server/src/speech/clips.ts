import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Phonon, PHONON_RATE } from '@breader/shared/speech';
import { isLang, LANGS, SAMPLE_PARTS, SAMPLES, VOICES as BUILT_IN, type Lang, type SamplePart } from '@breader/shared/voices';
import { makeFiles } from './files.ts';

/*
 * The clips a reader hears a voice by before picking it (frontend voice/catalog.ts): the three
 * parts of its language's sample (SAMPLES, shared/src/voices.ts), in that voice, as AAC at 48 kb/s
 * in frontend/public/voices. Made on the same Phonon the engine reads with, its files fetched as the
 * server fetches them (files.ts), and only the clips missing. ffmpeg does the AAC.
 *
 *   npx tsx src/speech/clips.ts <cache dir> [fr de es pt]
 */

/** Where the app looks for the clips. */
export const CLIPS_DIR = fileURLToPath(new URL('../../../frontend/public/voices', import.meta.url));

/** A clip's file name: phonon-noemie-greeting.m4a for phonon:noemie's greeting. */
export const clipName = (key: string, part: SamplePart) => `${key.replace(':', '-')}-${part}.m4a`;

export interface Clip {
  key: string;
  lang: Lang;
  part: SamplePart;
}

/** The clips of these languages' voices not in `dir` yet. */
export function missingClips(dir: string, langs: Lang[]): Clip[] {
  const out: Clip[] = [];
  for (const v of BUILT_IN) {
    if (!langs.includes(v.lang)) continue;
    for (const part of SAMPLE_PARTS) {
      if (existsSync(join(dir, clipName(v.key, part)))) continue;
      out.push({ key: v.key, lang: v.lang, part });
    }
  }
  return out;
}

/** The languages asked for, or every one; a code that isn't one throws. */
export function langsFrom(args: string[]): Lang[] {
  if (!args.length) return LANGS;
  for (const a of args) {
    if (!isLang(a)) throw new Error(`Not a language read aloud: ${a}`);
  }
  return args as Lang[];
}

/** Mono samples at PHONON_RATE into an AAC file, through ffmpeg. */
export function encode(samples: Float32Array, to: string): Promise<void> {
  const args = ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(PHONON_RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'aac', '-b:a', '48k', to];
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    ff.stderr.on('data', (d) => { errors += String(d); });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed for ${to}: ${errors.trim()}`));
    });
    ff.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  });
}

/** Makes every clip missing in `dir` for these languages, a language's model loaded once. */
export async function makeClips(cache: string, dir: string, langs: Lang[]) {
  await mkdir(cache, { recursive: true });
  await mkdir(dir, { recursive: true });
  const files = makeFiles(cache);
  const todo = missingClips(dir, langs);
  console.log(`clips: ${todo.length} to make`);
  for (const lang of langs) {
    const mine = todo.filter((c) => c.lang === lang);
    if (!mine.length) continue;
    let phonon: Phonon | null = null;
    for (const clip of mine) {
      const f = await files.ensure(clip.key);
      if (!phonon) {
        const [wasm, model, tokenizer, config] = await Promise.all([f.wasm, f.model, f.tokenizer, f.config].map((p) => readFile(p)));
        phonon = await Phonon.load({ wasm, model, tokenizer, config }, lang);
      }
      if (!phonon.hasVoice(clip.key)) phonon.addVoice(clip.key, await readFile(f.voice));
      const samples = await phonon.say(clip.key, SAMPLES[lang][clip.part]);
      const to = join(dir, clipName(clip.key, clip.part));
      await encode(samples, to);
      console.log(`clips: ${clipName(clip.key, clip.part)}, ${(samples.length / PHONON_RATE).toFixed(1)} s`);
    }
  }
}

const run = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (run) {
  const [cache, ...rest] = process.argv.slice(2);
  if (!cache) {
    console.error('Usage: npx tsx src/speech/clips.ts <cache dir> [fr de es pt]');
    process.exit(2);
  }
  await makeClips(cache, CLIPS_DIR, langsFrom(rest));
}
