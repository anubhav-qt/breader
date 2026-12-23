import { initSync, Model } from 'phonon-tts/raw';
import { spokenIn } from './spoken-newer.ts';
import type { Lang } from './voices.ts';

/*
 * Phonon, the one voice model (ADR 0005): phonon-tts's WebAssembly build, on the CPU, one thread.
 * The same code reads in the reader's worker (frontend voice/tts.worker.ts) and in the ThinkPad's
 * engine (server engine/worker.ts), so both say a sentence alike. Each language has its own model
 * (ADR 0006), loaded with that language, so Phonon cleans up the text (numbers, dates, money,
 * titles) the way that language says them.
 */

/** Phonon's sound comes at this many samples a second. */
export const PHONON_RATE = 24_000;

/**
 * Every clip Phonon makes starts with a small click, in every voice: about 12 ms, then its own
 * quiet. Faded in over this long, what's left of it is quieter than that quiet. In the first five
 * languages a voice hardly ever speaks sooner, so the words are untouched.
 */
export const SOFT_START_S = 0.03;

/**
 * The fade for a voice that's already speaking by then, as those of the ten newer languages often
 * are, their click 3 ms in: any longer and it would soften the first letter.
 */
export const QUICK_START_S = 0.01;

/** A clip's first sound is the first sample this loud. */
const SOUND = 0.01;

/** Fades the start of a clip in, from nothing, slowly at first, so the click goes and the words stay. */
export function softStart(samples: Float32Array) {
  const start = samples.subarray(0, Math.round(SOFT_START_S * PHONON_RATE));
  let n = start.length;
  if (start.some((x) => Math.abs(x) >= SOUND)) {
    n = Math.min(n, Math.round(QUICK_START_S * PHONON_RATE));
  }
  for (let i = 0; i < n; i++) {
    samples[i] *= (i / n) ** 2;
  }
}

/** How freely it reads, and its seed: the same as Phonon's own packages, so a line always sounds the same. */
const TEMPERATURE = 0.3;
const SEED = 4242424242424242n;

/** What Phonon needs to start: the runtime, the model, and the model's tokenizer and settings. */
export interface PhononFiles {
  wasm: Uint8Array;
  model: Uint8Array;
  tokenizer: Uint8Array;
  config: Uint8Array;
}

export class Phonon {
  /** Each voice loaded, by its key, as the model numbers it. */
  private voices = new Map<string, number>();
  private model: Model;
  private lang: Lang;

  private constructor(model: Model, lang: Lang) {
    this.model = model;
    this.lang = lang;
  }

  /** Starts the runtime (once in this worker) and loads a language's model, reading text as that language. */
  static async load(files: PhononFiles, lang: Lang): Promise<Phonon> {
    initSync({ module: files.wasm });
    const model = await Model.load(files.model, files.tokenizer, files.config, 'q8', lang, 'default', null, 'cpu');
    return new Phonon(model, lang);
  }

  hasVoice(key: string): boolean {
    return this.voices.has(key);
  }

  /** Loads a voice from its file (a .safetensors of the voice catalogue). */
  addVoice(key: string, file: Uint8Array) {
    if (this.voices.has(key)) return;
    this.voices.set(key, this.model.add_voice(file));
  }

  /** `text` in the voice `key`, as mono samples at PHONON_RATE. */
  async say(key: string, text: string): Promise<Float32Array> {
    const voice = this.voices.get(key);
    if (voice === undefined) throw new Error('That voice isn’t loaded.');
    this.model.start_generation(voice, spokenIn(this.lang, text), TEMPERATURE, SEED);
    const frames: Float32Array[] = [];
    let length = 0;
    try {
      while (this.model.next_chunk() !== undefined) {
        for (;;) {
          const frame = (await this.model.generation_step()) as Float32Array | undefined;
          if (frame === undefined) break;
          frames.push(frame);
          length += frame.length;
        }
      }
    } finally {
      this.stop();
    }
    const out = new Float32Array(length);
    let at = 0;
    for (const f of frames) {
      out.set(f, at);
      at += f.length;
    }
    softStart(out);
    return out;
  }

  /** Ends a sentence, done or failed, so the next one starts clean (as phonon-tts's own worker does). */
  private stop() {
    try {
      this.model.stop_generation();
    } catch {
      // After a WebAssembly trap every call on the model throws; the first error is the one to keep.
    }
  }
}
