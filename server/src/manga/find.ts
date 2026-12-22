import { isOneshot, listedApart, namesOf, sameKind, sameNames, seriesName, knownKind, type MangaFound, type MangaFoundIn, type MangaKind, type MangaSearchResult, type MangaSort } from '@breader/shared';
import { log } from '../log.ts';
import { namedWhole } from './names.ts';

/*
 * One search across every place Breader looks for manga: MangaDex and each source of its Suwayomi
 * server. Every place is asked at once, each for its next lot, and what they found is shown
 * together. The same series found in three places comes three times, side by side, each with the
 * names it goes by keyed (seriesName), so the app shows it as one: those whose title is what was
 * searched for first, then those found in more places, then the places taken in turn. No place
 * goes first because of what it is.
 */

/** How long a search waits for each place. One slower is asked again with the next lot, by when what it found is kept. */
export const DEADLINE = 12_000;
/**
 * Once a place has brought something, how much longer the others are waited for: a reader sees
 * what's come, and a slow site's series join with the next lot. Not for a sheet's look for its
 * series' other copies, which waits for every place it can.
 */
export const GRACE = 1_500;
/** How long a lot waits in all when every place is late, for the first to come: within the app's 20 s for a search. */
const LONGEST = 18_000;
/** Series checked ahead of readers in MangaDex's Popular and Updated, when it's browsed: their first 12 lots. */
export const WARM = 120;
/** The most places one search asks. */
const MOST_PLACES = 50;

/** What a reader searches for, everywhere. */
export interface Wanted {
  q?: string;
  /** One language, or several with a comma between (langsIn); any, left out. */
  lang?: string;
  sort?: MangaSort;
  adult: boolean;
  /** 18+ series alone (adult is on too). */
  adultOnly?: boolean;
  doujinshi: boolean;
  /** At least one. */
  kinds: MangaKind[];
  /** Only series going by one of these names (seriesName keys): a series' sheet looking for its other copies. */
  names?: string[];
}

/**
 * A series of this kind is one a search wants. One of no known kind (a comic, or one no one named)
 * never shows in Browse's lists, but in any search by name, and as one series' copy.
 */
export function wantedKind(kind: MangaKind | null, w: Wanted): boolean {
  const known = knownKind(kind);
  if (known !== null) return w.kinds.includes(known);
  if (w.q) return true;
  return w.names !== undefined;
}

/**
 * A doujinshi or an anthology going by these names is one a search wants: with its doujinshi switch,
 * or when what's searched for is its whole name over 90% right (names.ts). Never when looking for
 * one series' copies.
 */
export function wantedSide(titles: string[], w: Wanted): boolean {
  if (w.doujinshi) return true;
  if (!w.q || w.names) return false;
  return namedWhole(w.q, titles);
}

/** A series going by these names is one a search wants: any, unless it asked for some names only. */
export function wantedName(titles: string[], w: Wanted): boolean {
  if (!w.names) return true;
  // Its main titles too: "Frieren" is looked for as "Frieren: Beyond Journey's End" (sameNames).
  const { keys, stems } = namesOf(titles);
  return [...keys, ...stems].some((k) => w.names!.includes(k));
}

/** Words this short ("no", "wa") say too little on their own: a search of only these goes by its whole name. */
const SHORT = 3;

/** A search's words, keyed as names are (seriesName). */
function wordsOf(q: string): string[] {
  const parts = q.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const p of parts) {
    const k = seriesName(p).key;
    if (k.length >= SHORT && k !== 'the' && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * A series going by these names (seriesName keys) is one a search by name wants: one of them has
 * the whole of it, or every word of it, or half its words and its longest. A site's search that
 * also turns up whatever's like it in some way (MangaFire's does) loses what isn't.
 */
export function namedLike(q: string, names: Iterable<string>): boolean {
  const whole = seriesName(q).key;
  if (!whole) return true;
  const words = wordsOf(q);
  let longest = '';
  for (const w of words) if (w.length > longest.length) longest = w;
  for (const n of names) {
    if (n.includes(whole)) return true;
    if (!words.length) continue;
    let hit = 0;
    for (const w of words) if (n.includes(w)) hit += 1;
    if (hit === words.length || (hit * 2 >= words.length && n.includes(longest))) return true;
  }
  return false;
}

/** A series a place found, and the names it goes by there, to tell the same series in another place. */
export interface Found {
  item: MangaFoundIn;
  names: string[];
  /** Who made it, when the place says: one name the other's main title is the same series only by them. */
  people?: string[];
}

export interface Lot {
  found: Found[];
  /** Where that place carries on, or null when it has nothing more. */
  next: string | null;
}

/** One place a search looks. */
export interface Place {
  /** Its part of where a search carries on: md, or sw and the source's id. */
  key: string;
  /** Shown under the title of each series it found. */
  name: string;
  /** A reader's own source (extensions/sources.ts): left out first when there are too many places. */
  own?: boolean;
  /** Its next lot, from where it had got to ('0' at the start). */
  lot(at: string): Promise<Lot>;
}

interface Answer {
  lot: Lot | null;
  /** Didn't answer in time. */
  late: boolean;
  error: unknown;
}

/** A place's lot, or that it was late or failed. */
function within(going: Promise<Lot>, ms: number): Promise<Answer> {
  return new Promise((done) => {
    const timer = setTimeout(() => done({ lot: null, late: true, error: null }), ms);
    going.then(
      (lot) => {
        clearTimeout(timer);
        done({ lot, late: false, error: null });
      },
      (error) => {
        clearTimeout(timer);
        done({ lot: null, late: false, error });
      },
    );
  });
}

/**
 * Each place's lot, or that it was late or failed: each waited for up to `deadline`, and once one
 * has brought something, the rest only `grace` longer. onLot: each lot as it comes, in time.
 */
function answersOf(going: Promise<Lot>[], deadline: number, grace: number | null, onLot?: (i: number, lot: Lot) => void): Promise<Answer[]> {
  return new Promise((done) => {
    const answers: Array<Answer | undefined> = going.map(() => undefined);
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    let left = going.length;
    let over = false;
    let graced = false;
    const finish = () => {
      if (over) return;
      over = true;
      for (const t of timers) clearTimeout(t);
      done(answers.map((a) => a ?? { lot: null, late: true, error: null }));
    };
    if (left === 0) {
      finish();
      return;
    }
    timers.push(setTimeout(finish, deadline));
    going.forEach((g, i) => {
      g.then(
        (lot) => {
          if (over) return;
          answers[i] = { lot, late: false, error: null };
          onLot?.(i, lot);
          left -= 1;
          if (left === 0) finish();
          else if (grace !== null && !graced && lot.found.length > 0) {
            graced = true;
            timers.push(setTimeout(finish, grace));
          }
        },
        (error) => {
          if (over) return;
          answers[i] = { lot: null, late: false, error };
          left -= 1;
          if (left === 0) finish();
        },
      );
    });
  });
}

/** Waits until the first of these lots comes or fails, or ms pass. */
function firstOf(going: Promise<Lot>[], ms: number): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      done();
    };
    for (const g of going) {
      g.then(stop, stop);
    }
  });
}

/** Whether every place asked was late. */
function allLate(answers: Answer[]): boolean {
  if (answers.length === 0) return false;
  for (const a of answers) {
    if (!a.late) return false;
  }
  return true;
}

/** Where each place had got to, by its key. Without next, every place from the start. */
function startsAt(places: Place[], next: string | undefined): Map<string, string> {
  const at = new Map<string, string>();
  if (!next) {
    for (const p of places) at.set(p.key, '0');
    return at;
  }
  for (const part of next.split(',')) {
    const colon = part.indexOf(':');
    at.set(part.slice(0, colon), part.slice(colon + 1));
  }
  return at;
}

/** Series that go by the same name, found in one place or several. */
interface Group {
  side: boolean;
  /** A oneshot's: never joined with the series it shares names with. */
  oneshot: boolean;
  /** The first known kind of its series: one of another kind is another series. */
  kind: MangaKind | null;
  names: Set<string>;
  stems: Set<string>;
  people: Set<string>;
  places: Set<string>;
  /** Its first series' turn. */
  first: number;
  items: MangaFound[];
}

/**
 * What every place found, in the order a reader sees it: series grouped by name, each group's
 * cards side by side. Doujinshi and anthologies go last, and make groups of their own. strict: a
 * search by name keeps only series that go by it (namedLike), any of a group's names will do.
 */
export function rank(q: string | undefined, lots: Array<{ place: Place; found: Found[] }>, strict = false): MangaFound[] {
  // Each place's series take turns: every place's first, then every place's second, and so on.
  const turns: Array<{ found: Found; place: string; at: number }> = [];
  for (let p = 0; p < lots.length; p++) {
    const { place, found } = lots[p];
    for (let i = 0; i < found.length; i++) turns.push({ found: found[i], place: place.key, at: i * lots.length + p });
  }
  turns.sort((a, b) => a.at - b.at);

  const groups: Group[] = [];
  for (const turn of turns) {
    const item: MangaFound = { ...turn.found.item, ...namesOf(turn.found.names, turn.found.people) };
    const side = item.card.side;
    const oneshot = isOneshot(item.card.title);
    const kind = item.card.kind;
    const names = item.keys;
    const named = (g: Group) => sameNames({ keys: [...g.names], stems: [...g.stems], people: [...g.people], edition: null }, item);
    // One site's "X" and "X - subtitle" are two works (listedApart).
    const apart = (g: Group) => g.items.some((x) => listedApart(x, item));
    let group = groups.find((g) => g.side === side && g.oneshot === oneshot && sameKind(g.kind, kind) && named(g) && !apart(g));
    if (!group) {
      group = { side, oneshot, kind, names: new Set(), stems: new Set(), people: new Set(), places: new Set(), first: turn.at, items: [] };
      groups.push(group);
    }
    if (group.kind === null) group.kind = kind;
    for (const n of names) group.names.add(n);
    for (const n of item.stems) group.stems.add(n);
    for (const n of item.people) group.people.add(n);
    group.places.add(turn.place);
    group.items.push(item);
  }

  const wanted = seriesName(q ?? '').key;
  const exact = (g: Group) => wanted !== '' && g.names.has(wanted);
  groups.sort((a, b) => {
    if (a.side !== b.side) {
      if (a.side) return 1;
      return -1;
    }
    if (exact(a) !== exact(b)) {
      if (exact(a)) return -1;
      return 1;
    }
    if (a.places.size !== b.places.size) return b.places.size - a.places.size;
    return a.first - b.first;
  });
  let shown = groups;
  if (strict && q) shown = groups.filter((g) => namedLike(q, g.names));
  return shown.flatMap((g) => g.items);
}

/**
 * The next lot from every place, from where next says each had got to. A place that fails is left
 * out from then on; one that's late is asked again next time. Only when every place failed is that
 * the answer. When every place is late, a lot with nothing in it would only be asked for again, so
 * it waits a while longer for the first to come. grace: null waits out the deadline for every place.
 * strict: only series going by what was searched for (rank). onSome: what's come so far, as each
 * place brings something, before the lot's whole.
 */
export async function find(places: Place[], q: string | undefined, next: string | undefined, deadline = DEADLINE, grace: number | null = GRACE, strict = false, onSome?: (items: MangaFound[]) => void): Promise<MangaSearchResult> {
  const byName = [...places].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  // Too many: a reader's own sources are left out first, so they never push out the rest.
  const shared = byName.filter((p) => !p.own);
  const own = byName.filter((p) => p.own);
  const kept = new Set([...shared, ...own].slice(0, MOST_PLACES));
  const known = byName.filter((p) => kept.has(p));
  const at = startsAt(known, next);
  const asked = known.filter((p) => at.has(p.key));
  const going = asked.map((p) => p.lot(at.get(p.key)!));
  // What's come so far, ranked as the whole lot will be, each time a place brings something.
  const come: Array<{ place: Place; found: Found[] } | null> = asked.map(() => null);
  let onLot: ((i: number, lot: Lot) => void) | undefined;
  if (onSome) {
    onLot = (i, lot) => {
      if (lot.found.length === 0) return;
      come[i] = { place: asked[i], found: lot.found };
      const items = rank(q, come.filter((x) => x !== null), strict);
      if (items.length > 0) onSome(items);
    };
  }
  let answers = await answersOf(going, deadline, grace, onLot);
  if (allLate(answers)) {
    await firstOf(going, LONGEST - deadline);
    // Those come by now answer straight away; the rest are late.
    answers = await Promise.all(going.map((g) => within(g, 0)));
  }

  const lots: Array<{ place: Place; found: Found[] }> = [];
  const carry: string[] = [];
  let answered = false;
  let failed: unknown = null;
  let short = false;
  for (let i = 0; i < asked.length; i++) {
    const place = asked[i];
    const answer = answers[i];
    if (answer.lot) {
      answered = true;
      lots.push({ place, found: answer.lot.found });
      if (answer.lot.next !== null) carry.push(`${place.key}:${answer.lot.next}`);
    } else if (answer.late) {
      answered = true;
      short = true;
      carry.push(`${place.key}:${at.get(place.key)}`);
    } else {
      log.warn({ err: answer.error, place: place.name }, 'a place couldn’t be searched, so the search goes on without it');
      if (failed === null) failed = answer.error;
      short = true;
    }
  }
  if (!answered && failed !== null) throw failed;

  let carryOn: string | null = null;
  if (carry.length > 0) carryOn = carry.join(',');
  const result: MangaSearchResult = { items: rank(q, lots, strict), next: carryOn };
  if (short) result.short = true;
  return result;
}
