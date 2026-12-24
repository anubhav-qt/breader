import { z } from 'zod';
import type { MarkerTask } from './admin.ts';
import { TRACK_ID } from './music.ts';
import { builtInVoice } from './voices.ts';

/*
 * What an AI made from one book file, read through once offline (ai/procedure.md): Revisit notes
 * and voice marks, as ai/tools/pack.ts writes ai/out/<sha256>.json. `npm --prefix ai run import`
 * checks each file against this and loads it whole into ai_notes. The server then gives each
 * reader only what's safe for them: the notes up to their mark, and voice marks with no names.
 *
 * A position is [section, block], the numbers the reader gives a chapter and its paragraphs
 * (reader/dom.ts collectBlocks). A span counts characters [start, end) of that block's text.
 */

const N = z.number().int().nonnegative();
export const AiGender = z.enum(['M', 'F', 'N']);
export type AiGender = z.infer<typeof AiGender>;
const Text = z.string().min(1).max(2000);

/** [section, block, what]: from that paragraph on. */
const Pinned = z.tuple([N, N, Text]);

export const AiEntry = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  /** The name the book uses from each point on; the first is where the entry appears. */
  names: z.array(Pinned).min(1),
  /** What's known from each point on; the latest at or before the reader wins. */
  about: z.array(Pinned).min(1),
  /** What happens there (people, mostly). */
  events: z.array(Pinned),
  /** From there on this entry is another one: [section, block, that entry's id]. */
  merge: z.tuple([N, N, z.string().min(1)]).optional(),
});
export type AiEntry = z.infer<typeof AiEntry>;

export const AI_KINDS = ['people', 'places', 'terms'] as const;
export type AiKind = (typeof AI_KINDS)[number];

/** A book's soundtrack (shared/src/music.ts), as its file has it. */
const AiMusic = z.strictObject({
  /** The tracks the book plays, by their YouTube id, and what each is for in the series: a theme, a mood. */
  tracks: z.array(z.strictObject({
    id: z.string().regex(TRACK_ID),
    title: z.string().max(300),
    /** The YouTube channel it came from, for credit. */
    source: z.string().max(200),
    seconds: N,
    role: z.string().max(200),
  })),
  /** From each paragraph on: [section, block, track (an index) or -1 for silence]. A track plays once, and silence follows it until the next cue. */
  cues: z.array(z.tuple([N, N, z.number().int().min(-1)])),
});

/** Each chapter's block count and text hash ("count:fnv1a"), to tell the app parsed the same text. */
const Sections = z.array(z.string().regex(/^\d+:[0-9a-f]{8}$/));

/**
 * A PDF's chapters are read off its pages, and readers' places in one are kept by page: which way of
 * reading it these are from (READING, frontend/src/books/pdf/book.ts), and each page's first paragraph.
 */
const AiPdf = z.strictObject({ reading: N, pages: z.array(z.tuple([N, N])) });
export type AiPdf = z.infer<typeof AiPdf>;

export const AiFile = z.strictObject({
  v: z.literal(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  title: z.string(),
  author: z.string(),
  format: z.string(),
  words: N,
  /** When it was packed, and by which model. */
  made: z.iso.datetime(),
  by: z.string().min(1).max(200),
  /** Each chapter's block count and text hash ("count:fnv1a"), to tell the app parsed the same text. */
  sections: Sections,
  /** Only a PDF's, and none for one marked when each page was a single paragraph. */
  pdf: AiPdf.optional(),
  revisit: z.strictObject({ people: z.array(AiEntry), places: z.array(AiEntry), terms: z.array(AiEntry) }),
  voices: z.strictObject({
    cast: z.array(z.strictObject({
      id: z.string().min(1),
      name: z.string(),
      /**
       * The name the book uses for them from each point on, as the marker pinned them: the first
       * where they first appear, then each one the book reveals. Books marked before have none.
       */
      names: z.array(z.tuple([N, N, z.string().min(1)])).optional(),
      g: AiGender,
      /** How they sound from a reveal on. */
      changes: z.array(z.tuple([N, N, AiGender])).optional(),
      /**
       * Their own voice, by its id in Phonon (shared/src/voices.ts): picked by the marker for the
       * book, or at random for a book it marked before it picked them. Books cast before ADR 0005
       * have Piper's and Kokoro's instead, unused, until the marker casts them again.
       */
      voice: z.union([
        z.strictObject({ phonon: z.string() }),
        z.strictObject({ piper: z.string(), kokoro: z.string() }),
      ]).optional(),
    })),
    /** From each paragraph on: the narrator (a cast index, or -1 for third person) and whose eyes (-1 for nobody's). */
    narration: z.array(z.tuple([N, N, z.number().int().min(-1), z.number().int().min(-1)])),
    /** Every spoken line: [section, block, start, end, voice, speaker (cast index), a thought 1 or 0]. */
    spans: z.array(z.tuple([N, N, N, N, AiGender, N, z.union([z.literal(0), z.literal(1)])])),
  }),
  /** The book's soundtrack (shared/src/music.ts), once the marker has scored it. */
  music: AiMusic.optional(),
});
export type AiFile = z.infer<typeof AiFile>;

/** The cast entries every book starts with for lines by nobody in particular (ai/tools/fetch.ts GENERIC): they never get a voice of their own. */
export const GENERIC_SPEAKERS = ['unknown', 'unknown-man', 'unknown-woman', 'crowd', 'author'];

/** Dashes that don't belong in Revisit notes: em, en, and a hyphen standing in for one. */
const DASHES = /[\u2014\u2013]| - /;

/**
 * What the schema can't say: every position is a real paragraph, every index points at someone,
 * spans sit inside their paragraph in order, merges land on an entry, and notes have no dashes.
 * Returns the problems found, none when it's sound.
 */
export function aiProblems(f: AiFile): string[] {
  const out: string[] = [];
  const blocks = f.sections.map((s) => Number(s.split(':')[0]));
  const real = (s: number, b: number) => s < blocks.length && b < blocks[s];
  const where = (s: number, b: number) => `${s}:${b}`;

  for (const kind of AI_KINDS) {
    const ids = new Set<string>();
    for (const e of f.revisit[kind]) {
      if (ids.has(e.id)) out.push(`${kind} ${e.id}: listed twice`);
      ids.add(e.id);
      for (const [label, list] of [['names', e.names], ['about', e.about], ['events', e.events]] as const) {
        for (const [s, b, text] of list) {
          if (!real(s, b)) out.push(`${kind} ${e.id}: ${label} at ${where(s, b)}, which isn’t a paragraph`);
          if (DASHES.test(text)) out.push(`${kind} ${e.id}: ${label} at ${where(s, b)} has a dash`);
        }
      }
      if (e.merge && !real(e.merge[0], e.merge[1])) out.push(`${kind} ${e.id}: merges at ${where(e.merge[0], e.merge[1])}, which isn’t a paragraph`);
    }
    for (const e of f.revisit[kind]) {
      if (e.merge && (!ids.has(e.merge[2]) || e.merge[2] === e.id)) out.push(`${kind} ${e.id}: merges into ${e.merge[2]}, which isn’t another ${kind} entry`);
    }
  }

  const cast = f.voices.cast.length;
  for (const [i, c] of f.voices.cast.entries()) {
    for (const [s, b] of c.changes ?? []) if (!real(s, b)) out.push(`cast ${i}: changes at ${where(s, b)}, which isn’t a paragraph`);
    if (!c.voice || !('phonon' in c.voice)) continue;
    const v = builtInVoice('phonon', c.voice.phonon);
    if (!v) out.push(`cast ${i}: ${c.voice.phonon} isn’t one of Phonon’s voices`);
    else if (c.g !== 'N' && v.gender !== c.g) out.push(`cast ${i}: ${c.voice.phonon} isn’t a ${c.g === 'F' ? 'woman' : 'man'}’s voice`);
  }
  for (const [s, b, who, pov] of f.voices.narration) {
    if (!real(s, b)) out.push(`narration at ${where(s, b)}, which isn’t a paragraph`);
    if (who >= cast || pov >= cast) out.push(`narration at ${where(s, b)}: no one in the cast by that number`);
  }
  let last: [number, number, number] = [-1, -1, -1];
  for (const [s, b, start, end, , who] of f.voices.spans) {
    if (!real(s, b)) out.push(`a line at ${where(s, b)}, which isn’t a paragraph`);
    if (end <= start) out.push(`a line at ${where(s, b)} ends before it starts`);
    if (who >= cast) out.push(`a line at ${where(s, b)}: no one in the cast by that number`);
    if (s < last[0] || (s === last[0] && (b < last[1] || (b === last[1] && start < last[2])))) out.push(`a line at ${where(s, b)} is out of order`);
    last = [s, b, end];
  }
  for (const [s, b] of f.pdf?.pages ?? []) if (!real(s, b)) out.push(`a page starts at ${where(s, b)}, which isn’t a paragraph`);
  if (f.music) out.push(...musicProblems(f.music, real));
  return out;
}

/** The soundtrack's own checks: each track once, and cues on real paragraphs, in order, playing tracks it has. */
function musicProblems(music: NonNullable<AiFile['music']>, real: (s: number, b: number) => boolean): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const t of music.tracks) {
    if (ids.has(t.id)) out.push(`music: track ${t.id} is listed twice`);
    ids.add(t.id);
  }
  let last: [number, number] = [-1, -1];
  for (const [s, b, track] of music.cues) {
    const where = `${s}:${b}`;
    if (!real(s, b)) out.push(`music: a cue at ${where}, which isn’t a paragraph`);
    if (track >= music.tracks.length) out.push(`music: the cue at ${where} plays a track it doesn’t have`);
    if (s < last[0] || (s === last[0] && b <= last[1])) out.push(`music: the cue at ${where} is out of order`);
    last = [s, b];
  }
  return out;
}

/* ---- Music scored somewhere else, uploaded from the admin page ---- */

/** A track in a series' soundtrack, as the marker keeps it (ai/tools/music.ts). */
const SoundtrackTrack = z.strictObject({
  id: z.string().regex(TRACK_ID),
  title: z.string().max(300),
  source: z.string().max(200),
  seconds: N,
  album: z.string().max(200),
  /** Its feel, and the scenes it fits. */
  use: z.string().max(200),
  /** From the series' own music, not an alternate. */
  official: z.boolean(),
  /** How it sounds, measured. */
  sound: z.string().max(4000),
});

/**
 * A book's music, scored somewhere else (a trial on a Mac), uploaded from the admin page and put
 * into its file by the AI marker (ai/tools/marker.ts): the score, who made it, and the series'
 * whole soundtrack, so the marker never has to gather it again. No book text: only the sections'
 * prints, which have to match the file the server has.
 */
export const MusicImport = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sections: Sections,
  /** Who scored it, for the file's "by". */
  by: z.string().min(1).max(200),
  score: AiMusic,
  soundtrack: z.strictObject({
    name: z.string().min(1).max(300),
    made: z.iso.datetime(),
    summary: z.string().max(1000),
    tracks: z.array(SoundtrackTrack).min(1),
  }),
});
export type MusicImport = z.infer<typeof MusicImport>;

/**
 * What the schema can't say about an upload: its cues sit on real paragraphs, in order, and play
 * tracks it has, and every track it plays is in its soundtrack. None when it's sound.
 */
export function musicImportProblems(m: MusicImport): string[] {
  const blocks = m.sections.map((s) => Number(s.split(':')[0]));
  const real = (s: number, b: number) => s < blocks.length && b < blocks[s];
  const out = musicProblems(m.score, real);
  const inSoundtrack = new Set(m.soundtrack.tracks.map((t) => t.id));
  for (const t of m.score.tracks) {
    if (!inSoundtrack.has(t.id)) out.push(`music: track ${t.id} isn’t in the soundtrack`);
  }
  return out;
}

/** Whether a file's notes were written, by its credits (`by`): they may have come out empty, for a book with no one to note. */
export function notesWritten(by: string): boolean {
  return /\bnotes (and research )?by\b/.test(by);
}

/* ---- What the server hands a reader (server/src/routes/ai.ts) ---- */

/** [section, block]: a paragraph. */
export type AiAt = [number, number];

/** Whether a book has anything from the AI for this reader: its switch is on and the AI has read its file. */
export interface AiStatus {
  /** When the notes were made, or null when there are none. */
  made: string | null;
  revisit: boolean;
  voices: boolean;
  /** Background music (shared/src/music.ts). */
  music: boolean;
  /** The tasks done with, though one may have made nothing: no one speaks in some books. Left out: none, or an older server's answer. */
  done?: MarkerTask[];
  /** What the marker is doing to it this minute, for how far it's got (steps.ts). None: it waits its turn. Older servers don't say. */
  now?: AiWork[];
}

/** One task the marker is doing to a book, without anything of the book's own. */
export interface AiWork {
  task: MarkerTask;
  /** The step it's on, and those it doesn't take, by their keys in STEPS (steps.ts). */
  step: string;
  skipped: string[];
  /** Its parts done, of all, on a step done part by part; else 0 of 0. */
  parts: number;
  of: number;
}

/**
 * The book a library wants the AI to do before its others, by its id, or none (GET and POST
 * /v1/ai/first). A library's first book, or its only one still waiting, goes ahead of every
 * library's other books.
 */
export const AiFirst = z.object({ bookId: z.string().min(1).max(200).nullable() });
export type AiFirst = z.infer<typeof AiFirst>;

/** A person, place or word, as far as the reader has read and no further. */
export interface RevisitEntry {
  /** Tells entries apart; says nothing about them. */
  key: number;
  /** What the book calls them by now, and what it called them before. */
  name: string;
  also: string[];
  about: string;
  /** What's happened, in order: [section, block, what]. */
  events: Array<[number, number, string]>;
  /** Where they came in, and where they were last seen. */
  first: AiAt;
  last: AiAt;
  /** Every section they're in. */
  seen: number[];
}

export interface RevisitResponse {
  made: string;
  /** The paragraph the notes go up to, or null when the reader has read the book through. */
  upTo: AiAt | null;
  people: RevisitEntry[];
  places: RevisitEntry[];
  terms: RevisitEntry[];
}

/** Who reads what in 2 voices. No names: nobody sees these, they only pick a voice. */
export interface AiVoicesResponse {
  made: string;
  /** Each section's "blocks:hash", so the app can tell it parsed the same text the AI read. */
  sections: string[];
  /** From each paragraph on, whose voice the narration is in: her, his, or null for the reader's pick. */
  narration: Array<[number, number, 'F' | 'M' | null]>;
  /** Every line spoken by a woman or a man: [section, block, start, end, 'F' | 'M']. */
  spans: Array<[number, number, number, number, 'F' | 'M']>;
  /*
   * For character voices, keys and never names (AiCastResponse names the ones the reader has met).
   * Missing from marks fetched before there were character voices.
   */
  /** Who says each line in `spans`, by the same index: their key, or -1 for someone generic. */
  who?: number[];
  /** From each paragraph on, who tells the story in the first person: their key, or -1 for nobody. */
  tellers?: Array<[number, number, number]>;
  /** The voices the AI picked: [key, Phonon's voice id]. */
  picks?: Array<[number, string]>;
  /** Everyone's id across the series (AiCastMember.id): [key, id]. */
  ids?: Array<[number, string]>;
}

/** Someone in a book with a voice of their own, as far as the reader has read. */
export interface AiCastMember {
  /** Tells them apart; says nothing about them. */
  key: number;
  /** The same for them in every book of a series, so a voice picked in one reads them in the others; says nothing about them either. */
  id: string;
  /** What the book calls them by now. */
  name: string;
  /** How they sound by now: a woman, a man, or neither. */
  g: AiGender;
  /** How many lines they've said by now. */
  lines: number;
  /**
   * Their voice in each model, by its id there (shared/src/voices.ts), picked by the AI, or null
   * in a book marked before it picked Phonon's voices, until the marker gives them some.
   */
  voice: { phonon: string } | null;
}

/** Who reads whom: everyone the reader has heard from by their mark, the most to say first. */
export interface AiCastResponse {
  made: string;
  /** The paragraph it goes up to, or null when the reader has read the book through. */
  upTo: AiAt | null;
  people: AiCastMember[];
}

/**
 * A section's fingerprint, "blocks:hash": how many paragraphs it has, and FNV-1a over UTF-16 of
 * their text. The same as ai/tools/lib.ts `fingerprint`, so the app can tell a chapter it parsed
 * is the very text the AI read (AiFile.sections).
 */
export function printOf(texts: string[]): string {
  const text = texts.join('\u0001');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${texts.length}:${(h >>> 0).toString(16).padStart(8, '0')}`;
}
