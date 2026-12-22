/*
 * An entry that holds several chapters: "Vol.1 Ch.1-7 : Official Translation (Batch)". Suwayomi reads
 * its number as 1.7, which would sit between chapters 1 and 2 and open chapters 1 to 7 again.
 */

interface Entry {
  name: string;
  /** -1 when it has none. */
  chapterNumber: number;
}

/** Chapters A to B, by its name, and whether the name says outright that it's several. */
const RANGE = /(?:^|[^\p{L}])(chapters|chaps|chs|episodes|eps|chapter|chap|ch|episode|ep)\.?\s*(\d+(?:\.\d+)?)\s*(-|–|\u2014|~|to|through)\s*(?:(?:chapter|chap|ch|episode|ep)\.?\s*)?(\d+(?:\.\d+)?)(?!\.?\d)(?=\s*(?:$|[:\-–\u2014|,.()[\]~]))/iu;
const PLURAL = /s$/i;
/** One saying it holds more than this is no batch but something else with two numbers. */
const MOST_HELD = 2_000;
const BATCH = /\bbatch\b/i;

interface Range {
  from: number;
  to: number;
  /** "Chapters", "to" or "Batch": no part of a chapter is called so. */
  sure: boolean;
}

function rangeOf(name: string): Range | null {
  const m = RANGE.exec(name);
  if (!m) return null;
  const from = Number(m[2]);
  const to = Number(m[4]);
  if (to <= from || to - from > MOST_HELD) return null;
  const words = /^[a-z]/i.test(m[3]!);
  return { from, to, sure: words || PLURAL.test(m[1]!) || BATCH.test(name) };
}

/**
 * Whether "Ch. 7-8" is chapters 7 and 8 rather than the 8th part of 7: Suwayomi took it for 7.8, no other
 * part of 7 is here, and "Ch. 1-2" isn't beside a chapter 1 it could be the second part of.
 */
function isSeveral(e: Entry, r: Range, all: Entry[]): boolean {
  if (r.sure) return true;
  if (e.chapterNumber === r.from) return false;
  const others = all.filter((x) => x !== e);
  const parts = others.some((x) => {
    const other = /(\d+)\s*-\s*(\d+)/.exec(x.name);
    return other !== null && Number(other[1]) === r.from && x.name !== e.name;
  });
  if (parts) return false;
  return !(r.to === 2 && others.some((x) => x.chapterNumber === r.from));
}

/** Whether any chapter it holds is here by itself too. */
function isTwice(r: Range, singles: Set<number>): boolean {
  for (let n = Math.ceil(r.from); n <= r.to; n++) {
    if (singles.has(n)) return true;
  }
  return false;
}

/**
 * Each entry's own number, with those that hold several chapters put right: one whose chapters aren't
 * here by themselves is at its first (so it's read in its place), any other is an extra (-1).
 * holds: the first and last of its chapters, or null for one chapter. Its name says which, so it's shown whole.
 */
export function unbatched<T extends Entry>(entries: T[]): Array<T & { holds: [number, number] | null }> {
  const held = new Map<T, Range>();
  for (const e of entries) {
    const r = rangeOf(e.name);
    if (r && isSeveral(e, r, entries)) held.set(e, r);
  }
  const singles = new Set(entries.filter((e) => !held.has(e)).map((e) => Math.floor(e.chapterNumber)));
  return entries.map((e) => {
    const r = held.get(e);
    if (!r) return { ...e, holds: null };
    let chapterNumber = r.from;
    if (isTwice(r, singles)) chapterNumber = -1;
    return { ...e, chapterNumber, holds: [r.from, r.to] };
  });
}
