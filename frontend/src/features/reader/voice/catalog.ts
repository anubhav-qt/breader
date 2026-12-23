import manifest from '@breader/shared/voice-files.json';
import { LANGS, modelFiles, SAMPLE_PARTS, VOICES, voiceFile, type BuiltInVoice, type Lang, type SamplePart } from '@breader/shared/voices';
import { hosted, type HostedName, type Want } from './store';

export type { SamplePart } from '@breader/shared/voices';

/*
 * The voices that read aloud: Phonon's (ADR 0005, ADR 0006), one model for each of the 15
 * languages (shared LANGS), each voice a small file of its own that speaks one of them.
 * A book reads in its own language's voices. The voice list shows that language's readers; English's
 * 12 character voices (a wizard, an ogre, a snow queen…) are for the cast alone, where the AI marker
 * gives them to people they suit.
 */

/** How the page reads: plainly, or dimmed with the words lighting up (Immersive). The same voices either way. */
export type Mode = 'normal' | 'immersive';

/** The one voice model. Kept on cast picks and audiobooks, so a second model can join later. */
export type Engine = 'phonon';
export const ENGINE: Engine = 'phonon';

export interface VoiceInfo {
  /** phonon:everly */
  key: string;
  engine: Engine;
  name: string;
  /** The language it speaks. */
  lang: Lang;
  /** The country it sounds of (US, MX, BR, JP); a character voice and an Arabic one may have none. */
  accent?: string;
  /** Short lines in this voice, a bundled clip of each part of the sample. */
  sample: { parts: Record<SamplePart, string> };
  /** A woman's voice or a man's, for 2 voices. */
  gender: 'F' | 'M';
  /** A character voice: in the cast, not in the voice list. */
  character?: true;
}

function clip(key: string) {
  const name = key.replace(':', '-');
  const parts = {} as Record<SamplePart, string>;
  for (const p of SAMPLE_PARTS) parts[p] = `/voices/${name}-${p}.m4a`;
  return { parts };
}

function builtIn(v: BuiltInVoice): VoiceInfo {
  const info: VoiceInfo = { key: v.key, engine: ENGINE, name: v.name, lang: v.lang, gender: v.gender, sample: clip(v.key) };
  if (v.accent) info.accent = v.accent;
  if (v.character) info.character = true;
  return info;
}

/** Every voice, in the order shared/src/voices.ts has them: English's readers, its characters, then each other language's. */
export const BUILT_IN: VoiceInfo[] = VOICES.map(builtIn);

/** The voices readers pick from, in a language. */
export const readerVoices = (lang: Lang): VoiceInfo[] => BUILT_IN.filter((v) => v.lang === lang && !v.character);

/** A language's voices for the cast: its readers, and in English its 12 character voices too. */
export const castVoicesIn = (lang: Lang): VoiceInfo[] => BUILT_IN.filter((v) => v.lang === lang);

/** Each language's first voice, and its first woman's and man's for 2 voices: the first of each in the list. */
function firsts(lang: Lang) {
  const readers = readerVoices(lang);
  const F = readers.find((v) => v.gender === 'F')!;
  const M = readers.find((v) => v.gender === 'M')!;
  return { voice: F.key, pair: { F: F.key, M: M.key } };
}
export const DEFAULTS = Object.fromEntries(LANGS.map((l) => [l, firsts(l)])) as Record<Lang, { voice: string; pair: { F: string; M: string } }>;

/** A voice by its key, if it's still there. */
export const voiceByKey = (key: string) => BUILT_IN.find((v) => v.key === key);

/** A voice's own file. */
export function voiceWant(v: VoiceInfo): Want {
  const built = VOICES.find((x) => x.key === v.key)!;
  return hosted(voiceFile(built) as HostedName);
}

/** Phonon's runtime: a small file, and the only one a new version of it changes. */
export const RUNTIME: HostedName = 'phonon-wasm';

/**
 * The engine's own files: its runtime, and a language's model with its tokenizer and settings. The
 * runtime is phonon-tts's plain build: its Relaxed SIMD one was slower on an M-series Mac (5.7 times
 * faster than speech against 8.5, 2026-11-28), and Safari can't run it.
 */
export function engineFiles(lang: Lang) {
  const m = modelFiles(lang);
  return { wasm: hosted(RUNTIME), model: hosted(m.model as HostedName), tokenizer: hosted(m.tokenizer as HostedName), config: hosted(m.config as HostedName) };
}

type Files = typeof manifest.files;
/** Bytes a download of these files weighs over the network. */
export function weight(wants: Want[]) {
  const files = manifest.files as Files;
  let n = 0;
  for (const w of wants) {
    const f = files[w.name as keyof Files] as { transfer?: number } | undefined;
    n += f?.transfer ?? w.size;
  }
  return n;
}
