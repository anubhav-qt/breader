import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import manifest from '@breader/shared/voice-files.json';
import { modelFiles, VOICES as BUILT_IN, voiceFile, type Lang } from '@breader/shared/voices';

/*
 * The voices the server reads with, and their files on the laptop's disk: the app's own, Phonon's
 * (ADR 0005), a model for each language (ADR 0006) with a small file for each voice. Fetched from
 * where the app gets them (shared voice-files.json: Breader's R2, the runtime from its CDN) the first
 * time each is wanted, checked against its SHA-256, and kept. A file is only ever written under its
 * final name once it has checked out, so one that is there is whole.
 */

type Entry = { from?: string; url?: string; path?: string; size: number; sha256: string };
const files = manifest.files as Record<string, Entry>;

/** The voices, by their key in the app's catalog: phonon:everly… Every language's readers, and the characters. */
export const VOICES = BUILT_IN.map((v) => v.key);

/** A voice's files on disk: the runtime, its language's model, tokenizer and settings, and the voice's own; and that language. */
export type VoiceFiles = { wasm: string; model: string; tokenizer: string; config: string; voice: string; lang: Lang };

/** The engine's name for a language's model (engine/models.ts): English's as before there were others. */
export function speechModel(lang: Lang) {
  if (lang === 'en') return 'phonon';
  return `phonon-${lang}`;
}

/** Whether an engine model is one of the voices': Phonon in some language. */
export const isSpeechModel = (key: string) => key === 'phonon' || key.startsWith('phonon-');

/** A voice's entries in voice-files.json: the runtime, its language's model, then its own. */
const parts = (key: string) => {
  const v = BUILT_IN.find((x) => x.key === key)!;
  const m = modelFiles(v.lang);
  return [files['phonon-wasm'], files[m.model], files[m.tokenizer], files[m.config], files[voiceFile(v)]];
};

/** A download that brings nothing for this long is dropped and tried again, so a stuck one never hangs. */
export const STALL_MS = 30_000;

/**
 * Fetches `url` into the file `to`, checking it against `sha256`; `onBytes` hears each piece as it
 * arrives. It gives up when nothing arrives for `stallMs`, waiting for the answer or mid-file.
 */
export async function download(url: string, to: string, sha256: string, onBytes: (n: number) => void, stallMs = STALL_MS) {
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const waitAgain = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), stallMs);
  };
  waitAgain();
  try {
    const res = await fetch(url, { redirect: 'follow', signal: stop.signal });
    if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`);
    const hash = createHash('sha256');
    const count = new Transform({
      transform(chunk: Buffer, _, done) {
        hash.update(chunk);
        onBytes(chunk.length);
        waitAgain();
        done(null, chunk);
      },
    });
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
    await pipeline(body, count, createWriteStream(to), { signal: stop.signal });
    const got = hash.digest('hex');
    if (got !== sha256) throw new Error(`checksum ${got} is not ${sha256}`);
  } catch (e) {
    if (stop.signal.aborted) throw new Error(`nothing arrived for ${stallMs / 1000} s`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function makeFiles(dir: string, stallMs = STALL_MS) {
  /** Bytes arrived so far, by file. */
  const arrived = new Map<string, number>();
  const fetching = new Map<string, Promise<string>>();

  /** Its name here: its own, or for one from a CDN, the start of its hash and the CDN's name. */
  const where = (f: Entry) => {
    if (f.path) return join(dir, basename(f.path));
    return join(dir, `${f.sha256.slice(0, 8)}.${basename(new URL(f.url!).pathname)}`);
  };

  async function has(f: Entry) {
    try {
      return (await stat(where(f))).size === f.size;
    } catch {
      return false;
    }
  }

  async function fetchOne(f: Entry): Promise<string> {
    const to = where(f);
    if (await has(f)) return to;
    await mkdir(dir, { recursive: true });
    // Its own name: engines sharing the folder may fetch the same file at once, and the rename keeps either.
    const tmp = join(dir, `.${basename(to)}.${Math.random().toString(36).slice(2, 10)}.download`);
    for (let attempt = 1; ; attempt++) {
      arrived.set(to, 0);
      const onBytes = (n: number) => arrived.set(to, (arrived.get(to) ?? 0) + n);
      try {
        await download((f.from ?? f.url)!, tmp, f.sha256, onBytes, stallMs);
        await rename(tmp, to);
        return to;
      } catch (e) {
        await rm(tmp, { force: true });
        if (attempt >= 3) throw new Error(`Couldn’t fetch ${basename(to)}: ${(e as Error).message}`);
      } finally {
        arrived.delete(to);
      }
    }
  }

  const one = (f: Entry) => {
    const to = where(f);
    let p = fetching.get(to);
    if (!p) {
      p = fetchOne(f).finally(() => fetching.delete(to));
      fetching.set(to, p);
    }
    return p;
  };

  return {
    /** A voice's files, fetched first if they aren't here. */
    async ensure(key: string): Promise<VoiceFiles> {
      if (!VOICES.includes(key)) throw new Error(`No such voice: ${key}`);
      const [wasm, model, tokenizer, config, voice] = await Promise.all(parts(key).map(one));
      const lang = BUILT_IN.find((x) => x.key === key)!.lang;
      return { wasm, model, tokenizer, config, voice, lang };
    },
    /** How much of a voice's files is here, in bytes. */
    async progress(key: string) {
      let loaded = 0;
      let total = 0;
      for (const f of parts(key)) {
        total += f.size;
        loaded += (await has(f)) ? f.size : arrived.get(where(f)) ?? 0;
      }
      return { loaded, total };
    },
  };
}
