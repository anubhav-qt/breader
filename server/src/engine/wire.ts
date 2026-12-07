/*
 * How the API and an engine (serve.ts) talk, over HTTP: each request and answer is one body, a
 * header as JSON and then the bytes it carries (a page's picture, a sentence's MP3):
 * [JSON length, 4 bytes][JSON][bytes].
 */

import type { VoiceFiles } from '../speech/files.ts';

/** A job, as the API asks it of an engine. */
export type Ask =
  | { type: 'load'; voice: string }
  | { type: 'say'; voice: string; text: string }
  /** A page's panels, from its picture (the bytes). */
  | { type: 'panels' };

export interface Run {
  slot: number;
  /** Models the worker lets go of first. */
  drop: string[];
  ask: Ask;
}

/** A job submitted to the engine's own Scheduler (ADR 0008): the engine picks the worker slot. */
export interface Submit {
  kind: 'live' | 'panel';
  who: string;
  model: { key: string; mb: number } | null;
  ask: Ask;
}

/** Live snapshot of the engine's own Scheduler. */
export interface SchedulerInfo {
  started: number;
  busy: number;
  heldMb: number;
  low: boolean;
  models: string[][];
  waiting: { live: number; panel: number };
  done: { live: number; panel: number };
}

/** What comes back, besides its bytes: MP3 for say. */
export interface Done {
  ok: true;
  samples?: number;
  rate?: number;
  panels?: Array<Array<[number, number]>>;
  sure?: number[];
  w?: number;
  h?: number;
}

export type Answered = Done | { ok: false; error: string; stopped?: boolean; busy?: boolean; off?: boolean };

/** An engine, as it tells the API about itself. */
export interface Info {
  /** Changes each time it starts, so the API knows its workers held nothing. */
  boot: string;
  cores: number;
  workers: number;
  /** How many workers may find panels at once; left out by an engine from before, which meant all but one. */
  panelWorkers?: number;
  threads: number;
  budgetMb: number;
  lowMb: number;
  freeMb: number;
  /** The panel model's round, or null without one. */
  panels: number | null;
  /** Seconds of speech Phonon makes a second, over the latest sentences; null before any, left out by an engine from before. */
  speed?: number | null;
  /** Live worker and queue state from the engine's own Scheduler. */
  scheduler?: SchedulerInfo;
}

export type { VoiceFiles };

export function frame(head: unknown, bytes: Uint8Array = new Uint8Array(0)): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(4 + json.length + bytes.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(bytes, 4 + json.length);
  return out;
}

export function unframe<T>(buf: Uint8Array): { head: T; bytes: Uint8Array } {
  if (buf.length < 4) throw new Error('That isn’t an engine message.');
  const n = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0);
  if (4 + n > buf.length) throw new Error('That isn’t an engine message.');
  return { head: JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n))) as T, bytes: buf.subarray(4 + n) };
}
