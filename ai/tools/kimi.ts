import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MARKER_DEFAULTS } from '../../shared/src/admin.ts';
import { builtInVoice } from '../../shared/src/voices.ts';
import type { Rung } from './balancer.ts';
import { blockAt, bookDir, cmp, parsePos, partName, posText, readJson, writeJson, type Book, type Gender } from './lib.ts';
import type { Cast } from './validate.ts';

/*
 * What mark and notes share: the models, the book as every call reads it, the cast lines a model
 * answers with, and the pack's "by" (who marked which parts, and who wrote the notes).
 */

// A book's parts all go at once, but NVIDIA takes 12 calls at once, both models together
// (places.ts): each model may take all 12. The first model takes the calls; the second steps in
// while it's down, or at once when it says too many requests. Which two is the admin
// page's to say (shared/src/admin.ts, first and second), from every model NVIDIA lists (models.ts).
// maxTokens: every model answers with at most 130,000 tokens. NVIDIA caps Kimi at 131,072 since
// 2026-10-11, and Kimi counts the prompt in a limit of its own. A call turned down for asking too
// much is asked again for what the refusal allows (nim.ts), so a cap NVIDIA moves again, or a
// model with a smaller one, costs one refused call, not the call.
const MAX_TOKENS = 130_000;
const IN_FLIGHT = 12;

/** What some models are asked with besides the prompt, by NVIDIA id. */
const EXTRA: Record<string, Record<string, unknown>> = {
  'moonshotai/kimi-k3': { reasoning_effort: 'high' },
  'moonshotai/kimi-k2.6': { reasoning_effort: 'high' },
};

/** Short names, for logs and the ledgers, of models whose ids say less. */
const SHORT: Record<string, string> = {
  'moonshotai/kimi-k3': 'kimi-k3',
  'nvidia/nemotron-3-ultra-550b-a55b': 'nemotron-3-ultra',
};

/** A model's short name: "kimi-k2.6" for "moonshotai/kimi-k2.6". */
export const shortName = (model: string) => SHORT[model] ?? model.split('/').pop()!;

/** The rung for an NVIDIA model, by its id there. */
export function nimRung(model: string): Rung {
  const r: Rung = { model, name: shortName(model), maxTokens: MAX_TOKENS, maxInFlight: IN_FLIGHT };
  if (EXTRA[model]) r.extra = EXTRA[model];
  return r;
}

export const LADDER: Rung[] = [
  { ...nimRung(MARKER_DEFAULTS.first), primary: true },
  nimRung(MARKER_DEFAULTS.second),
];
export const PRIMARY = LADDER.filter((r) => r.primary);

/**
 * The first and second models, as the admin page asks. LADDER and PRIMARY change in place, so
 * every balancer already made follows them from its next call.
 */
export function setModels(first: string, second: string) {
  if (LADDER[0].model === first && LADDER[1]?.model === second) return;
  const rungs: Rung[] = [{ ...nimRung(first), primary: true }];
  if (second !== first) rungs.push(nimRung(second));
  LADDER.splice(0, LADDER.length, ...rungs);
  PRIMARY.splice(0, PRIMARY.length, LADDER[0]);
}
const LONG: Record<string, string> = { 'kimi-k3': 'Kimi K3 (reasoning high, NVIDIA)', 'kimi-k2.6': 'Kimi K2.6 (reasoning high, NVIDIA)', 'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash (thinking, NVIDIA)' };
/** A model's long name for the pack's "by". */
export const longName = (model: string) => LONG[model] ?? model;

export interface Done {
  model: string;
  rounds: number;
  secs: number;
  at: string;
}
export type Ledger = Record<string, Done>;

export const mins = (s: number) => `${(s / 60).toFixed(1)} min`;
export const text = (book: Book, n: number) => readFileSync(join(bookDir(book.key), 'text', `${partName(n)}.md`), 'utf8').trim();
export const castOf = (book: Book): Cast => readJson<Cast>(join(bookDir(book.key), 'cast.json'));

/** Every part's text, in order. */
export const wholeBook = (book: Book) => book.parts.filter((p) => p.words > 0).map((p) => text(book, p.n)).join('\n\n');

/**
 * The share of the book a call keeps at each level: all of it, then a fifth less each time. A
 * model that keeps refusing a call, or answering it empty, is asked again a level smaller
 * (balancer.ts), which is often enough for it to answer.
 */
const KEEP = [1, 0.8, 0.6, 0.4];
export const SHRINKS = KEEP.length - 1;

/** The share of the book a call keeps at a level, past the smallest as at the smallest. */
export const keepAt = (level: number) => KEEP[Math.min(level, SHRINKS)];

/** What a call is about: a part, several parts, or the whole book (null). */
export type Focus = number | number[] | null;

/** How far part n is from the nearest part in focus. */
function distance(n: number, focus: number | number[]): number {
  if (typeof focus === 'number') return Math.abs(n - focus);
  let nearest = Infinity;
  for (const f of focus) nearest = Math.min(nearest, Math.abs(n - f));
  return nearest;
}

/**
 * The parts a call keeps of the book: every one at a share of 1 or more; under that, the ones
 * nearest part `focus` (or from the start, with no focus) up to that share of the book's words.
 * Part `focus` (or the first) always stays, however small the share. With several parts in focus,
 * those go first, in the book's order, then the parts nearest any of them.
 */
export function keptParts(book: Book, focus: Focus, keep: number): number[] {
  const parts = book.parts.filter((p) => p.words > 0);
  if (keep >= 1) return parts.map((p) => p.n);
  let words = 0;
  for (const p of parts) words += p.words;
  const budget = words * keep;
  const nearest = [...parts];
  if (focus !== null) nearest.sort((a, b) => distance(a.n, focus) - distance(b.n, focus));
  const kept = new Set<number>();
  let used = 0;
  for (const p of nearest) {
    if (kept.size && used + p.words > budget) break;
    kept.add(p.n);
    used += p.words;
  }
  return parts.filter((p) => kept.has(p.n)).map((p) => p.n);
}

/** The book's text, with only the parts in `kept`, and a line where others are left out. */
export function bookText(book: Book, kept: number[]): string {
  const out: string[] = [];
  let gap: number[] = [];
  const sayGap = () => {
    if (!gap.length) return;
    let which = `Part ${gap[0]} is`;
    if (gap.length > 1) which = `Parts ${gap[0]} to ${gap[gap.length - 1]} are`;
    out.push(`(${which} left out here, to keep this call smaller.)`);
    gap = [];
  };
  for (const p of book.parts) {
    if (p.words <= 0) continue;
    if (kept.includes(p.n)) {
      sayGap();
      out.push(text(book, p.n));
    } else {
      gap.push(p.n);
    }
  }
  sayGap();
  return out.join('\n\n');
}

/** A book's research from the web (research.ts), or null when it has none. */
export const webFile = (book: { key: string }) => join(bookDir(book.key), 'web.md');

/** A book's digest: notes on it, for steps about the whole book once it's too long for a model (digest.ts). */
export const digestFile = (book: { key: string }) => join(bookDir(book.key), 'digest.json');

/** A piece of a book's digest: notes on parts `from` to `to`, by model `by`. */
export interface DigestPiece {
  from: number;
  to: number;
  notes: string;
  by: string;
}

/** The pieces of a book's digest made so far, in the book's order. */
export function digestPieces(book: Book): DigestPiece[] {
  if (!existsSync(digestFile(book))) return [];
  return readJson<DigestPiece[]>(digestFile(book));
}

/** A book's digest as one text, or null until it covers the whole book. */
export function digestText(book: Book): string | null {
  const pieces = digestPieces(book);
  const last = book.parts.filter((p) => p.words > 0).at(-1);
  if (!pieces.length || !last || pieces[pieces.length - 1].to < last.n) return null;
  return pieces.map((p) => `## Parts ${p.from} to ${p.to}\n\n${p.notes}`).join('\n\n');
}

/**
 * The book as a call reads it. Under a share of 1 it's cut down to the parts nearest `focus`
 * (keptParts). A call about the whole book (no focus) that the book doesn't fit reads its digest
 * instead, which digest.ts makes before it.
 */
export function bookSection(book: Book, focus: Focus, keep: number, fits: boolean): string {
  if (focus === null && !fits) {
    const digest = digestText(book);
    if (digest === null) throw new Error(`${book.title} is too long for the model, and its digest isn’t made yet.`);
    return `# The book, in notes: it's too long to send whole\n\n${digest}`;
  }
  let heading = '# The whole book';
  if (keep < 1) heading = '# The book, cut down for this call';
  return `${heading}\n\n${bookText(book, keptParts(book, focus, keep))}`;
}

/**
 * The book and its research notes: the start of every call (bookSection). The research is always
 * whole.
 */
export function context(book: Book, focus: Focus = null, keep = 1, fits = true): string {
  const dir = bookDir(book.key);
  const research = existsSync(join(dir, 'research.md')) ? readFileSync(join(dir, 'research.md'), 'utf8').trim() : '(none)';
  const out = [bookSection(book, focus, keep, fits), `# Research notes\n\n${research}`];
  if (existsSync(webFile(book))) out.push(`# Research from the web\n\n${readFileSync(webFile(book), 'utf8').trim()}`);
  return out.join('\n\n');
}

export function castText(book: Book): string {
  return castOf(book).people.map((p) => {
    const changes = p.changes?.length ? ` (${p.changes.map((c) => `${c.gender} from ${c.at}`).join(', ')})` : '';
    return `${p.id} | ${p.gender}${changes} | ${p.name}${p.role ? ` | ${p.role}` : ''}`;
  }).join('\n');
}

const ID = '[a-z0-9]+(?:-[a-z0-9]+)*';
const CAST = new RegExp(`^cast\\s+(${ID})\\s+([MFN])(\\s+minor)?\\s*(?:\\|(.*))?$`);
const CHANGE = new RegExp(`^change\\s+(${ID})\\s+(\\d+:\\d+)\\s+([MFN])\\s*(?:\\|(.*))?$`);
const NAME = new RegExp(`^name\\s+(${ID})\\s+(\\d+:\\d+)\\s*\\|\\s*(.+)$`);
export const isCastLine = (t: string) => /^(cast|change|name)\s/.test(t);

/** A name as two cast lines are compared: no accents, case or punctuation, the words in any order. */
const sameName = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

export interface Merged {
  added: number;
  notes: string[];
  /** New ids for someone already in the cast under the same name, and the id they keep. */
  same: Map<string, string>;
}

/** Whether someone's voice is one of Phonon's that sounds like this gender. */
function soundsLike(voice: Cast['people'][number]['voice'], gender: 'F' | 'M'): boolean {
  if (!voice || !('phonon' in voice)) return false;
  const v = builtInVoice('phonon', voice.phonon);
  return v?.gender === gender;
}

/**
 * A model's cast, change and name lines, into cast.json. Parts marked at once each meet a new
 * person on their own, so one can come back under several ids (Devils had Marya Timofeyevna under
 * four): a new id with the same name and voice as someone in the cast is that person. Returns what
 * it did, for the log, and those ids, for the marks that use them (renameIds).
 */
export function mergeCast(book: Book, lines: string[], by: string): Merged {
  const file = join(bookDir(book.key), 'cast.json');
  const cast = castOf(book);
  const byId = new Map(cast.people.map((p) => [p.id, p]));
  const notes: string[] = [];
  const same = new Map<string, string>();
  const idOf = (id: string) => same.get(id) ?? id;
  let added = 0;
  for (const line of lines) {
    let m = line.match(CAST);
    if (m) {
      const [name, role, evidence] = (m[4] ?? '').split('|').map((s) => s.trim());
      const gender = m[2] as Gender;
      const had = byId.get(m[1]);
      const twin = had || !name ? undefined : cast.people.find((p) => !p.generic && p.gender === gender && sameName(p.name) === sameName(name));
      if (twin) {
        same.set(m[1], twin.id);
        notes.push(`${m[1]} is ${twin.id}`);
      } else if (!had) {
        const p = { id: m[1], name: name || m[1], gender, ...(role ? { role } : {}), evidence: evidence || `${by}, no paragraph given`, ...(m[3] ? { minor: true } : {}) };
        cast.people.push(p);
        byId.set(p.id, p);
        added++;
      } else if (had.gender === 'N' && !had.generic && gender !== 'N') {
        notes.push(`${had.id} N -> ${gender}`);
        had.gender = gender;
        if (evidence) had.evidence = evidence;
        // Voices an earlier volume picked while they were neither may not fit now: they're picked again.
        if (had.voice && !soundsLike(had.voice, gender)) delete had.voice;
      } else if (had.gender !== gender) {
        notes.push(`${had.id} kept ${had.gender} (the model said ${gender})`);
      }
    } else if ((m = line.match(CHANGE))) {
      const p = byId.get(idOf(m[1]));
      const at = parsePos(m[2])!;
      const hasText = !!blockAt(book, at)?.text.trim();
      if (!p || !hasText || p.changes?.some((c) => c.at === m![2])) continue;
      p.changes = [...(p.changes ?? []), { at: m[2], gender: m[3] as Gender, why: m[4]?.trim() || `A reveal, by ${by}.` }].sort((a, b) => cmp(parsePos(a.at)!, parsePos(b.at)!));
      notes.push(`${p.id} changes to ${m[3]} at ${posText(at)}`);
    } else if ((m = line.match(NAME))) {
      // The name the book uses from there on, so the app never shows one it hasn't told yet.
      const p = byId.get(idOf(m[1]));
      const name = m[3].trim();
      if (!p || p.generic || p.names?.some((n) => n.at === m![2] || n.name === name)) continue;
      p.names = [...(p.names ?? []), { at: m[2], name }].sort((a, b) => cmp(parsePos(a.at)!, parsePos(b.at)!));
    }
  }
  if (lines.length) writeJson(file, cast);
  return { added, notes, same };
}

const ID_AT_END = new RegExp(`(^|\\s)(${ID})(?=\\s|\\?|$)`, 'g');

/** A marks file's text with the ids mergeCast found to be someone else's swapped for theirs. Words in quotes are left alone. */
export function renameIds(marks: string, same: Map<string, string>): string {
  if (!same.size) return marks;
  return marks.split('\n').map((line) => {
    const quoted = line.lastIndexOf('"');
    const head = quoted >= 0 ? line.slice(0, quoted + 1) : '';
    const tail = quoted >= 0 ? line.slice(quoted + 1) : line;
    return head + tail.replace(ID_AT_END, (all, space: string, id: string) => {
      const to = same.get(id);
      if (!to) return all;
      return space + to;
    });
  }).join('\n');
}

/** Who read the cast from the book, when no one researched it by hand (cast.ts). */
export const castByFile = (book: { key: string }) => join(bookDir(book.key), 'cast-by.json');

/** Who marked each part (marked-by.json), and who wrote the notes (notes-by.json). */
export const marksLedgerFile = (book: Book) => join(bookDir(book.key), 'marked-by.json');
export const marksLedger = (book: Book): Ledger => (existsSync(marksLedgerFile(book)) ? readJson<Ledger>(marksLedgerFile(book)) : {});

export interface NotesLedger {
  roster?: Done;
  parts: Ledger;
  fixed?: Done;
  reviewed?: Done;
  /** Warnings the model left in the notes, each with why. */
  kept?: Array<{ warning: string; why: string }>;
}
export const notesLedgerFile = (book: { key: string }) => join(bookDir(book.key), 'notes-by.json');
export const notesLedger = (book: { key: string }): NotesLedger => (existsSync(notesLedgerFile(book)) ? readJson<NotesLedger>(notesLedgerFile(book)) : { parts: {} });
/** The notes are whole: written, checked and read through by notes. */
export const notesDone = (book: { key: string }) => !!notesLedger(book).reviewed;

const ranges = (ns: number[]) => ns.reduce<string[]>((out, n, i) => {
  if (i && ns[i - 1] === n - 1) out[out.length - 1] = `${out[out.length - 1].split('-')[0]}-${n}`;
  else out.push(String(n));
  return out;
}, []).join(', ');

/** Who wrote the notes, by their long names: "Kimi K3 (reasoning high, NVIDIA)". */
export function notesBy(book: { key: string }): string {
  const n = notesLedger(book);
  const models = [n.roster, ...Object.values(n.parts), n.fixed, n.reviewed].filter((d): d is Done => !!d).map((d) => d.model);
  return [...new Set(models)].map((m) => LONG[m] ?? m).join(' and ');
}

/** Who did the research: Antigravity by hand, or a model reading the book (cast-by.json), with research from the web when there's some (research.ts, web.md says by whom). */
function researchBy(book: Book): string {
  if (!existsSync(castByFile(book))) return 'research by Antigravity';
  const model = readJson<Done>(castByFile(book)).model;
  const cast = `cast by ${LONG[model] ?? model}`;
  if (existsSync(webFile(book))) return `${cast} with web research`;
  return cast;
}

/** The pack's "by": who marked which parts, then who wrote the notes, when notes did. */
export function packBy(book: Book): string {
  const l = marksLedger(book);
  const groups = new Map<string, number[]>();
  for (const p of book.parts.filter((x) => x.words > 0)) {
    const who = l[p.n]?.model ?? 'Antigravity';
    groups.set(who, [...(groups.get(who) ?? []), p.n]);
  }
  const parts = [...groups].map(([who, ns]) => `${LONG[who] ?? who} parts ${ranges(ns)}`);
  if (notesLedger(book).reviewed) parts.push(`notes by ${notesBy(book)}`);
  parts.push(researchBy(book));
  return fitBy(parts);
}

/** The parts of a "by" joined, within the 200 characters the server takes: the last one goes first. */
export function fitBy(parts: string[]): string {
  let by = parts.join('; ');
  if (by.length > 200) by = parts.slice(0, -1).join('; ');
  return by.slice(0, 200);
}
