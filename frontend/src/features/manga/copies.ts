import { useEffect, useState } from 'react';
import { namesIn, sameSeries, type MangaCopies, type MangaFound, type MangaGroup, type SavedPlaces } from '@breader/shared/manga';
import { remoteUrl, sourceUrl } from '../../books/remote';
import { mangadex, sources, type MangaPrefs } from '../../lib/mangadex';
import { picksFor } from './sources';

/*
 * A series' copies, for its page (MangaPage.tsx): everywhere it's found, by the same name looked
 * for again, and in each place each group that made most of it, its pages measured by the laptop.
 * Each chapter is read from the sharpest copy that has it (alsoOf), as one copy, Breader's. A
 * place's copies are asked once a visit.
 */

/** One way to read the series: a group's uploads in one place, or the place's as they come. */
export interface Copy {
  /** Its place's id and its group's: sw:<source>:<address>#official. */
  key: string;
  found: MangaFound;
  group: MangaGroup | null;
  chapters: number;
  /** How many chapters the series has in that place. */
  of: number;
  width: number | null;
}

/** A place the series is in, and its copies once measured. */
export type Place = { found: MangaFound; state: 'measuring' | 'failed' } | { found: MangaFound; state: 'ready'; copies: Copy[] };

/** A copy's key, from its place's id and its group's. */
export function copyKey(id: string, group: string | null): string {
  if (group === null) return id;
  return `${id}#${group}`;
}

/** The url a series is read from in this copy (books/remote.ts). */
export function urlOf(found: MangaFound, group: string | null, lang: string): string {
  if (found.kind === 'mangadex') return remoteUrl(found.card.id, lang, group);
  return sourceUrl(found.card.id, group);
}

const measured = new Map<string, Promise<MangaCopies>>();

/** A place's copies, asked once a visit. One that failed is asked again next time. */
function copiesIn(found: MangaFound, lang: string): Promise<MangaCopies> {
  let key = found.card.id;
  if (found.kind === 'mangadex') key += `:${lang}`;
  let going = measured.get(key);
  if (!going) {
    if (found.kind === 'mangadex') going = mangadex.copies(found.card.id, lang);
    else going = sources.copies(found.card.id);
    measured.set(key, going);
    going.catch(() => measured.delete(key));
  }
  return going;
}

/**
 * The first three lots of a search for the title, which is where the same series turns up. Every
 * place is asked, each checking only series of the same name, so a slow site checks one or two.
 */
async function lookFor(title: string, names: string[], prefs: MangaPrefs): Promise<MangaFound[]> {
  let only: string[] | undefined = undefined;
  if (names.length > 0) only = names;
  const out: MangaFound[] = [];
  let next: string | undefined = undefined;
  const picks = await picksFor();
  for (let lot = 0; lot < 3; lot++) {
    const r = await mangadex.search({ q: title, lang: prefs.lang || undefined, adult: prefs.adult, doujinshi: true, names: only, next, ext: picks.ext, off: picks.off });
    out.push(...r.items);
    if (!r.next) break;
    next = r.next;
  }
  return out;
}

/** Whether two places share a name whole, not just one's title starting the other's. */
const wholly = (a: MangaFound, b: MangaFound) => a.keys.some((k) => b.keys.includes(k));

/**
 * The places that are this series, as its chapters are read from all of them: those going by a name
 * of a place before them whole. Browse puts "Vagabond - … Exhibition Catalog" on Vagabond's card,
 * by its title starting the same and its author, but not one of its chapters is Vagabond's.
 */
function ofOneSeries(found: MangaFound[]): MangaFound[] {
  const out: MangaFound[] = [];
  for (const f of found) {
    if (out.length === 0 || out.some((x) => wholly(x, f))) out.push(f);
  }
  return out;
}

/**
 * The places known, with what a search found added: the same series, or a place already known
 * found again, which knows more of itself than one opened from My manga.
 */
function withFound(known: MangaFound[], items: MangaFound[]): MangaFound[] {
  const out = [...known];
  for (const f of items) {
    const at = out.findIndex((x) => x.card.id === f.card.id);
    if (at >= 0) out[at] = f;
  }
  for (const f of items) {
    if (out.some((x) => x.card.id === f.card.id)) continue;
    if (sameSeries(out, f) && out.some((x) => wholly(x, f))) out.push(f);
  }
  return out;
}

/** Wider pages first, to the nearest 50 pixels; then more of the place's chapters; then more chapters. */
function sharper(a: Copy, b: Copy): boolean {
  const aw = Math.round((a.width ?? 0) / 50);
  const bw = Math.round((b.width ?? 0) / 50);
  if (aw !== bw) return aw > bw;
  const ah = a.chapters / Math.max(1, a.of);
  const bh = b.chapters / Math.max(1, b.of);
  if (ah !== bh) return ah > bh;
  return a.chapters > b.chapters;
}

/** The copy read first: the sharpest measured, an edition (Color) only when there's nothing else. */
export function sharpest(places: Place[]): Copy | null {
  let best: Copy | null = null;
  let bestEdition: Copy | null = null;
  for (const p of places) {
    if (p.state !== 'ready') continue;
    for (const c of p.copies) {
      if (c.width === null) continue;
      if (p.found.edition) {
        if (!bestEdition || sharper(c, bestEdition)) bestEdition = c;
      } else if (!best || sharper(c, best)) {
        best = c;
      }
    }
  }
  if (best) return best;
  return bestEdition;
}

/** Every copy measured, sharpest first, editions after the rest. */
export function inOrder(places: Place[]): Copy[] {
  const plain: Copy[] = [];
  const editions: Copy[] = [];
  for (const p of places) {
    if (p.state !== 'ready') continue;
    for (const c of p.copies) {
      if (p.found.edition) editions.push(c);
      else plain.push(c);
    }
  }
  const order = (a: Copy, b: Copy) => {
    if (sharper(a, b)) return -1;
    if (sharper(b, a)) return 1;
    return 0;
  };
  return [...plain.sort(order), ...editions.sort(order)];
}

/** Copies filling in at most: past the sixth, a chapter none of them has is one no site has. */
const MOST_ALSO = 6;

/**
 * The copies filling in the chapters the one read (in the place `read`) hasn't got, in turn: the
 * sharpest of each other place, editions (Color) left out, as their chapters are drawn differently.
 */
export function alsoOf(places: Place[], read: string): Copy[] {
  const out: Copy[] = [];
  const seen = new Set([read]);
  for (const c of inOrder(places)) {
    if (c.found.edition || seen.has(c.found.card.id)) continue;
    seen.add(c.found.card.id);
    out.push(c);
    if (out.length === MOST_ALSO) break;
  }
  return out;
}

/** Their urls, for a series' url (books/remote.ts withAlso). */
export const alsoUrls = (also: Copy[], lang: string) => also.map((c) => urlOf(c.found, c.group?.id ?? null, lang));

/** Where the walk found the series, kept on the server: only places the reader's sources would ask. */
export async function keptPlaces(main: { kind: MangaFound['kind']; card: { id: string } }, prefs: MangaPrefs): Promise<SavedPlaces | null> {
  const picks = await picksFor();
  const asked = { ...picks, adult: prefs.adult };
  if (main.kind === 'mangadex') return mangadex.places(main.card.id, asked);
  return sources.places(main.card.id, asked);
}

/** The places the walk kept that aren't known yet, and the copies it measured in each, by answerKey. */
function fromKept(saved: SavedPlaces): { items: MangaFound[]; copies: Map<string, MangaCopies> } {
  const items: MangaFound[] = [];
  const copies = new Map<string, MangaCopies>();
  for (const p of saved.places) {
    items.push(p.found);
    if (p.copies) copies.set(answerKey(p.found, saved.lang), p.copies);
  }
  return { items, copies };
}

/**
 * The series' places and their copies, as they're found and measured. settled: the search is done
 * and every place measured, or failed to be. kept: the walk's places and copies came first, so the
 * best copy is known before the search is done; the search and measuring after it put it right.
 * lang: the language MangaDex's copies are in.
 */
export function useCopies(title: string, start: MangaFound[], prefs: MangaPrefs, lang: string): { places: Place[]; settled: boolean; kept: boolean } {
  const [found, setFound] = useState<MangaFound[]>(() => ofOneSeries(start));
  const [looking, setLooking] = useState(true);
  const [answers, setAnswers] = useState<Map<string, MangaCopies | 'failed'>>(new Map());
  const [kept, setKept] = useState(false);

  useEffect(() => {
    let live = true;
    keptPlaces(start[0], prefs).then(
      (saved) => {
        if (!live || !saved) return;
        // Kept from a search in the walk's language: no use to a reader looking in another.
        if (prefs.lang && prefs.lang !== saved.lang) return;
        const { items, copies } = fromKept(saved);
        setFound((known) => withFound(known, items.filter((f) => !known.some((k) => k.card.id === f.card.id))));
        // What's measured now comes before what was kept.
        setAnswers((a) => {
          const next = new Map(a);
          for (const [key, c] of copies) {
            if (!next.has(key)) next.set(key, c);
          }
          return next;
        });
        setKept(true);
      },
      () => {},
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, prefs.lang, prefs.adult]);

  useEffect(() => {
    let live = true;
    lookFor(title, namesIn(start), prefs).then(
      (items) => {
        if (!live) return;
        setFound((known) => withFound(known, items));
        setLooking(false);
      },
      () => {
        if (live) setLooking(false);
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, prefs.lang, prefs.adult]);

  // Each place is asked once a visit (copiesIn), so asking again as more are found costs nothing.
  useEffect(() => {
    let live = true;
    for (const f of found) {
      const key = answerKey(f, lang);
      copiesIn(f, lang).then(
        (c) => {
          if (live) setAnswers((a) => new Map(a).set(key, c));
        },
        () => {
          if (live) setAnswers((a) => new Map(a).set(key, 'failed'));
        },
      );
    }
    return () => { live = false; };
  }, [found, lang]);

  const places: Place[] = found.map((f) => {
    const answer = answers.get(answerKey(f, lang));
    if (answer === undefined) return { found: f, state: 'measuring' };
    if (answer === 'failed') return { found: f, state: 'failed' };
    return readyPlace(f, answer);
  });
  let settled = !looking;
  for (const p of places) {
    if (p.state === 'measuring') settled = false;
  }
  return { places, settled, kept };
}

/** A place with its copies measured. */
function readyPlace(f: MangaFound, answer: MangaCopies): Place {
  const copies = answer.copies.map((c) => {
    let group: string | null = null;
    if (c.group) group = c.group.id;
    return { key: copyKey(f.card.id, group), found: f, group: c.group, chapters: c.chapters, of: answer.chapters, width: c.width };
  });
  return { found: f, state: 'ready', copies };
}

/** The places the walk kept with copies measured, as useCopies has them: MangaDex's only in its language. */
export function keptAsPlaces(saved: SavedPlaces, lang: string): Place[] {
  const out: Place[] = [];
  for (const p of saved.places) {
    if (!p.copies) continue;
    if (p.found.kind === 'mangadex' && saved.lang !== lang) continue;
    out.push(readyPlace(p.found, p.copies));
  }
  return out;
}

/** The colour copy: the sharpest copy of an edition (Color) measured, or null when there's none. */
export function sharpestColour(places: Place[]): Copy | null {
  let best: Copy | null = null;
  for (const p of places) {
    if (p.state !== 'ready' || !p.found.edition) continue;
    for (const c of p.copies) {
      if (c.width === null) continue;
      if (!best || sharper(c, best)) best = c;
    }
  }
  return best;
}

/** Where a place's copies are kept in answers: MangaDex's by language. */
function answerKey(f: MangaFound, lang: string): string {
  if (f.kind === 'mangadex') return `${f.card.id}:${lang}`;
  return f.card.id;
}
