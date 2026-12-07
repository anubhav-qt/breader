import { join } from 'node:path';
import type { Engine } from '../engine/index.ts';
import { voiceModel } from '../engine/models.ts';
import type { Env } from '../env.ts';
import { Disk, type DiskOptions } from '../manga/disk.ts';
import { VOICES } from './files.ts';

/*
 * The server voice: the laptop reads aloud for a phone that can't run a voice itself, a sentence
 * at a time, as the app asks (routes/speech.ts). The voices' files download the first time each is
 * wanted (files.ts), and the laptop's one engine runs them (engine/, ADR 0002), a sentence read
 * live before any other work. Audiobooks are made on readers' own devices, never here.
 *
 * What it says is kept on the laptop's disk, up to SPEECH_CACHE_MB, the sentences heard longest ago
 * going first, so a sentence heard again (a page read twice, a rewind, a second reader of the same
 * book) is read from disk instead of spoken again, and asked once however many want it at once.
 * A sentence is kept by a hash of its voice and text, so the files say nothing of what's in them by
 * name. It's read at its voice's own pace: the app sets the speed as it plays (ADR 0005).
 */

export interface Said {
  mp3: Uint8Array;
  /** The sound's length before it was made MP3, which pads it. */
  samples: number;
  rate: number;
}

export interface Speech {
  voices: string[];
  /**
   * Makes a voice ready, its files here and loaded, waiting up to `wait` ms. Not ready by then, it
   * carries on, and the app asks again, showing how much of its files has arrived.
   */
  ready(voice: string, wait: number, who?: string): Promise<{ ready: boolean; loaded: number; total: number }>;
  /** A sentence read live, in `who`'s turn. */
  say(voice: string, text: string, who?: string): Promise<Said>;
  close(): Promise<void>;
}

/** A kept sentence: its samples and rate, then its MP3. */
const HEAD = 8;

/** A kept sentence's bytes, while they still start with an MP3 frame. */
const saidType = (b: Uint8Array) => (b.length > HEAD + 1 && b[HEAD] === 0xff && (b[HEAD + 1] & 0xe0) === 0xe0 ? 'audio/mpeg' : null);

function pack(s: Said): Uint8Array {
  const out = new Uint8Array(HEAD + s.mp3.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, s.samples);
  view.setUint32(4, s.rate);
  out.set(s.mp3, HEAD);
  return out;
}

function unpack(b: Uint8Array): Said {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { samples: view.getUint32(0), rate: view.getUint32(4), mp3: b.subarray(HEAD) };
}
export function makeSpeech(env: Env, engine: Engine, diskOpts?: DiskOptions): Speech {
  const said = new Disk(join(env.SPEECH_DIR, 'said'), env.SPEECH_CACHE_MB * 1024 * 1024, saidType, null, diskOpts);

  /** Voices being made ready, so asking again waits on the same work. */
  const readying = new Map<string, Promise<void>>();

  return {
    voices: VOICES,
    async ready(voice, wait, who = '') {
      let p = readying.get(voice);
      if (!p) {
        p = engine.run({ kind: 'live', who, model: voiceModel(voice), body: () => ({ ask: { type: 'load', voice } }) }).then(() => undefined);
        readying.set(voice, p);
        // Done or failed, the next ask starts afresh: a let-go worker loads it again.
        p.then(() => readying.delete(voice), () => readying.delete(voice));
      }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), wait); });
      try {
        const ready = await Promise.race([p.then(() => true as const), late]);
        return { ready, ...(await engine.progress(voice)) };
      } finally {
        clearTimeout(timer);
      }
    },
    async say(voice, text, who = '') {
      const kept = await said.keep(`${voice}
${text}`, async () => {
        const r = await engine.run({ kind: 'live', who, model: voiceModel(voice), body: () => ({ ask: { type: 'say', voice, text } }) });
        return { data: pack({ mp3: r.bytes, samples: r.head.samples!, rate: r.head.rate! }), type: 'audio/mpeg' };
      });
      return unpack(kept.data);
    },
    // The engines are the API's to let go of (api.ts).
    async close() {},
  };
}
