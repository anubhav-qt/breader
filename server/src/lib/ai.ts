import { createHash } from 'node:crypto';
import { AI_KINDS, GENERIC_SPEAKERS, type AiAt, type AiCastMember, type AiCastResponse, type AiEntry, type AiFile, type AiGender, type AiMusicResponse, type AiVoicesResponse, type RevisitEntry, type RevisitResponse } from '@breader/shared';

/*
 * The spoiler line. An AI read the whole book (shared/src/ai.ts); a reader has read up to their
 * mark. These cut the notes there, so nothing past it ever leaves the server: who's come in by
 * then, what the book calls them by then, what's known and what's happened by then, and who's
 * spoken by then. Pure, so the tests can check every edge without a database.
 */

/** Paragraph a is at or before paragraph b. */
const le = (a: readonly [number, number, ...unknown[]], b: AiAt) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);
const before = (a: readonly [number, number, ...unknown[]], b: readonly [number, number, ...unknown[]]) => a[0] - b[0] || a[1] - b[1];
const at = (p: readonly [number, number, ...unknown[]]): AiAt => [p[0], p[1]];

/**
 * Where the notes stop for a reader with this mark: the paragraph they've read to, or null (all
 * of it) once they've read the book through. No mark yet means nothing's been read.
 */
export function cutAt(mark: { pos?: { section: number; block: number }; progress?: number; n?: number } | null | undefined, paged?: Paged | null): AiAt | null {
  if (!mark?.pos) return [0, 0];
  if ((mark.n ?? 0) >= 1 || (mark.progress ?? 0) >= 1) return null;
  if (paged?.pages) return onPage(paged, mark.pos);
  return [mark.pos.section, mark.pos.block];
}

/** A PDF's pages, by their first paragraphs, and its chapters' prints, which say how many paragraphs each has. */
export interface Paged {
  pages: NonNullable<AiFile['pdf']>['pages'] | null;
  sections: string[];
}

/**
 * The paragraph a PDF's mark is at: it's kept as a page and which of the paragraphs on it
 * (frontend/src/books/pdf/places.ts). Never one past the page, so nothing further on is let out.
 */
function onPage({ pages, sections }: Paged, pos: { section: number; block: number }): AiAt {
  const counts = sections.map((print) => Number(print.split(':')[0]));
  const end: AiAt = [counts.length - 1, Math.max(0, counts[counts.length - 1] - 1)];
  const first = pages![pos.section] ?? end;
  const next = pages![pos.section + 1] ?? end;
  let [section, block] = first;
  block += pos.block;
  while (section < counts.length - 1 && block >= counts[section]) {
    block -= counts[section];
    section++;
  }
  if (le([section, block], next)) return [section, block];
  return next;
}

type Pinned = [number, number, string];

/**
 * Someone's id in every book of a series. The marker keeps their cast id from one volume to the
 * next, but that can be the name the book reveals later, so the app gets a hash of it instead.
 */
export function seriesId(castId: string) {
  return createHash('sha256').update(castId).digest('base64url').slice(0, 12);
}

function upTo<T extends readonly [number, number, ...unknown[]]>(list: T[], p: AiAt | null): T[] {
  return (p ? list.filter((x) => le(x, p)) : list.slice()).sort(before);
}

const latest = <T extends readonly [number, number, ...unknown[]]>(list: T[], p: AiAt | null): T | undefined => upTo(list, p).at(-1);

/** One kind of notes (people, places or words), cut at p, with the ones revealed to be someone else folded into them. */
function cutKind(list: AiEntry[], p: AiAt | null): RevisitEntry[] {
  const index = new Map(list.map((e, i) => [e.id, i]));
  const shown = (e: AiEntry) => upTo(e.names, p).length > 0;

  // Whose entry each shown one is by p: its own, or the one it turned out to be.
  const home = (i: number): number => {
    const seen = new Set<number>();
    let cur = i;
    for (;;) {
      seen.add(cur);
      const m = list[cur].merge;
      if (!m || (p && !le(m, p))) return cur;
      const next = index.get(m[2]);
      if (next === undefined || seen.has(next) || !shown(list[next])) return cur;
      cur = next;
    }
  };

  const groups = new Map<number, AiEntry[]>();
  for (const [i, e] of list.entries()) {
    if (!shown(e)) continue;
    const h = home(i);
    groups.set(h, [...(groups.get(h) ?? []), e]);
  }

  const out: RevisitEntry[] = [];
  for (const [h, members] of groups) {
    const own = list[h];
    const names = members.flatMap((e) => upTo(e.names, p)).sort(before);
    const name = latest(own.names, p)![2];
    const also = [...new Set(names.map((n) => n[2]))].filter((n) => n !== name);
    const about = latest(own.about, p) ?? latest(members.flatMap((e) => e.about), p);
    const events = members.flatMap((e) => upTo(e.events, p)).sort(before);
    const points: Pinned[] = [...names, ...(about ? [about] : []), ...events].sort(before);
    out.push({
      key: h,
      name,
      also,
      about: about?.[2] ?? '',
      events: events.map(([s, b, t]) => [s, b, t]),
      first: at(points[0]),
      last: at(points.at(-1)!),
      seen: [...new Set(points.map((x) => x[0]))].sort((a, b) => a - b),
    });
  }
  return out.sort((a, b) => before(a.first, b.first) || a.key - b.key);
}

/** The Revisit notes a reader at p may see: nobody they haven't met, nothing they haven't read. */
export function revisitFor(f: Pick<AiFile, 'made' | 'revisit'>, p: AiAt | null): RevisitResponse {
  const cut = Object.fromEntries(AI_KINDS.map((k) => [k, cutKind(f.revisit[k], p)])) as Record<(typeof AI_KINDS)[number], RevisitEntry[]>;
  return { made: f.made, upTo: p, ...cut };
}

type Voices = AiFile['voices'];

/** Someone's Phonon voice, or null for none or one from before ADR 0005. */
function phononOf(voice: Voices['cast'][number]['voice']): { phonon: string } | null {
  if (!voice || !('phonon' in voice)) return null;
  return { phonon: voice.phonon };
}

/** How someone in the cast sounds at a paragraph, going by the reveals before it. */
function soundAt(c: Voices['cast'][number], p: AiAt): AiGender {
  let g = c.g;
  for (const ch of (c.changes ?? []).slice().sort(before)) if (le(ch, p)) g = ch[2];
  return g;
}

/** A book's soundtrack as a reader gets it: each track by its number, without what it's for. */
export function musicFor(f: { made: string; sections: string[]; music: NonNullable<AiFile['music']> }): AiMusicResponse {
  const tracks = f.music.tracks.map((t, n) => ({ n, title: t.title, source: t.source, seconds: t.seconds }));
  return { made: f.made, sections: f.sections, tracks, cues: f.music.cues };
}

/**
 * The voice marks with nothing to tell: per paragraph, whose voice the narration takes (the
 * narrator's own in the first person, whose eyes we're behind in the third, null where it's
 * nobody's or nobody's a woman or a man), and the lines a woman or a man speaks. For character
 * voices, who says each line and who tells the story, by key, and the voices picked for them.
 * Names and lines by neither stay here; those are read as narration.
 */
export function voicesFor(f: Pick<AiFile, 'made' | 'sections' | 'voices'>): AiVoicesResponse {
  const v = f.voices;
  const narr = v.narration.slice().sort(before);
  const points = [...narr.map(at), ...v.cast.flatMap((c) => (c.changes ?? []).map(at))].sort(before);
  const narration: AiVoicesResponse['narration'] = [];
  for (const p of points) {
    const now = latest(narr, p);
    if (!now) continue;
    const who = now[2] >= 0 ? now[2] : now[3];
    const g = who >= 0 && v.cast[who] ? soundAt(v.cast[who], p) : 'N';
    const voice = g === 'N' ? null : g;
    const prev = narration.at(-1);
    if (prev && prev[0] === p[0] && prev[1] === p[1]) prev[2] = voice;
    else if (!prev || prev[2] !== voice) narration.push([p[0], p[1], voice]);
  }
  // A later change at the same paragraph can make two in a row the same again.
  const tidy = narration.filter((n, i) => i === 0 || n[2] !== narration[i - 1][2]);
  const spans = v.spans.flatMap(([s, b, start, end, g]): AiVoicesResponse['spans'] => (g === 'N' ? [] : [[s, b, start, end, g]]));

  // Character voices: who says each line, who tells the story, the voices picked and everyone's id across the series, by key.
  const keyOf = (i: number) => {
    const c = v.cast[i];
    if (i < 0 || !c || GENERIC_SPEAKERS.includes(c.id)) return -1;
    return i;
  };
  const who: number[] = [];
  for (const [, , , , g, i] of v.spans) {
    if (g !== 'N') who.push(keyOf(i));
  }
  const tellers: Array<[number, number, number]> = [];
  for (const [s, b, teller] of narr) {
    const k = keyOf(teller);
    const prev = tellers.at(-1);
    if (!prev || prev[2] !== k) tellers.push([s, b, k]);
  }
  const picks: Array<[number, string]> = [];
  const ids: Array<[number, string]> = [];
  for (const [i, c] of v.cast.entries()) {
    if (keyOf(i) < 0) continue;
    // A voice from before ADR 0005 (Piper's and Kokoro's) isn't one the app has: no pick.
    if (c.voice && 'phonon' in c.voice) picks.push([i, c.voice.phonon]);
    ids.push([i, seriesId(c.id)]);
  }
  return { made: f.made, sections: f.sections, narration: tidy, spans, who, tellers, picks, ids };
}

/**
 * Who reads whom, for a reader at p: everyone but the generic speakers who has said a line by
 * then, or whose voice the narration has taken, the most to say first. It needs only the marks,
 * so a book marked before the marker picked voices has its cast too, without them. Each goes by
 * the name the book has given them by then, from their Revisit entry or the marker's pinned names
 * (the first one, should they speak before it), and sounds as the reader believes they do.
 * Nobody further on, and no line from further on counted.
 */
export function castFor(f: { made: string; voices: Voices; people: AiEntry[] }, p: AiAt | null): AiCastResponse {
  const v = f.voices;
  const said = new Map<number, number>();
  const met = new Map<number, AiAt>();
  const meet = (who: number, where: AiAt) => {
    const was = met.get(who);
    if (!was || before(where, was) < 0) met.set(who, where);
  };
  for (const [s, b, , , , who] of v.spans) {
    if (p && !le([s, b], p)) continue;
    said.set(who, (said.get(who) ?? 0) + 1);
    meet(who, [s, b]);
  }
  for (const [s, b, who, pov] of v.narration) {
    if (p && !le([s, b], p)) continue;
    if (who >= 0) meet(who, [s, b]);
    if (pov >= 0) meet(pov, [s, b]);
  }

  const notes = new Map(f.people.map((e) => [e.id, e]));
  const people: AiCastMember[] = [];
  for (const key of met.keys()) {
    const c = v.cast[key];
    // A crowd, someone unnamed: read in her voice or his.
    if (!c || GENERIC_SPEAKERS.includes(c.id)) continue;
    // Their Revisit entry's names, or else the ones the marker pinned, or else the cast's name.
    let names = c.names ?? [];
    const entry = notes.get(c.id);
    if (entry) names = entry.names;
    let name = c.name;
    if (names.length) {
      // Before the book names them, the name it first gives them.
      const named = latest(names, p) ?? upTo(names, null)[0];
      name = named[2];
    }
    let g = c.g;
    const change = latest(c.changes ?? [], p);
    if (change) g = change[2];
    people.push({ key, id: seriesId(c.id), name, g, lines: said.get(key) ?? 0, voice: phononOf(c.voice) });
  }
  people.sort((a, b) => b.lines - a.lines || before(met.get(a.key)!, met.get(b.key)!));
  return { made: f.made, upTo: p, people };
}
