import { appendFile, mkdir, open, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { decoded, FIND_STEP, isGone, kindIn, knownKind, langsIn, MOST_KEPT, type AniCard, type MangaFound, type MangaKind, type SavedName, type SavedPage, type SavedSeries } from '@breader/shared';
import { log } from '../log.ts';
import { MOST_NAMES_SHOWN, NameIndex, type Hit, type Named, type NamesAsk } from './names.ts';

/*
 * The walk's shelf (walk.ts): every series it saved that a site has, kept on the ThinkPad's disk, a
 * line each, in the order saved (the most read first, as the walk goes down Browse's lists). A
 * search looks through it first (names.ts), FIND_STEP at a time, and the names dropping down under
 * Browse's search come only from it, so nothing is offered that can't be read here.
 */

/** What the shelf needs of what the server keeps, to fill in series the walk saved before it had one. */
export interface Kept {
  /** A series' AniList card, when one's kept. */
  card(id: number): Promise<AniCard | undefined>;
  /** Where some AniList series are read, as far as the server knows: one it doesn't is left out. */
  found(ids: number[], adult: boolean): Promise<Record<string, MangaFound[]>>;
}

/** The language the walk reads its series in (walk.ts): every site series on the shelf is read in it. */
export const SHELF_LANG = 'en';

export interface SavedShelf {
  /** A series saved, at the end; one on it already stays where it is. */
  add(series: SavedSeries): Promise<void>;
  /**
   * A search's closest series read in lang (any, left out), FIND_STEP from the skip-th on; the one it
   * names whole alone, at first.
   */
  page(ask: NamesAsk, skip: number, lang?: string): Promise<SavedPage>;
  /** The names closest to what's typed read in lang (any, left out), for the list under the search. */
  names(ask: NamesAsk, lang?: string): Promise<SavedName[]>;
  /** The AniList series among these walk ids (al:<id>) not on the shelf yet, put on it when a site has them. */
  fill(ids: Iterable<string>, kept: Kept): Promise<number>;
  size(): Promise<number>;
  /** The i-th series saved, in the order saved. */
  at(i: number): Promise<SavedSeries | undefined>;
  /**
   * The kinds the shelf knows for these site series of no known kind, by their ids: one saved as a
   * copy of a series of a kind, else one going by the whole name of saved series of one kind.
   */
  kinds(items: MangaFound[]): Promise<Map<string, MangaKind>>;
  /** Stops periodic file tailing, when active on follower API copies. */
  close?(): void;
}

export interface ShelfOptions {
  /** Periodically tail appended lines from disk (for follower API copies when copy 0 runs the walk). */
  tailMs?: number;
}

function idOf(series: SavedSeries): string {
  if (series.al) return `al:${series.al.id}`;
  return series.found[0].card.id;
}

function adultOf(f: MangaFound): boolean {
  if (f.kind === 'mangadex') return f.card.rating === 'erotica' || f.card.rating === 'pornographic';
  return f.card.adult;
}

function titleOf(series: SavedSeries): string {
  if (series.al) return series.al.title;
  return series.found[0].card.title;
}

function namedOf(series: SavedSeries): Named<SavedSeries> {
  if (series.al) {
    const card = series.al;
    return { item: series, kind: card.kind, adult: card.adult, names: [card.title, ...card.names] };
  }
  const names: string[] = [];
  let adult = false;
  let side = false;
  for (const f of series.found) {
    if (!names.includes(f.card.title)) names.push(f.card.title);
    if (adultOf(f)) adult = true;
    if (f.card.side) side = true;
  }
  // AniList lists no doujinshi: one saved from there is an original.
  return { item: series, kind: kindIn(series.found), adult, names, side };
}

/** A saved series' known kind: AniList's, else the one its copies name. */
function kindOfSeries(series: SavedSeries): MangaKind | null {
  if (series.al) {
    const kind = knownKind(series.al.kind);
    if (kind !== null) return kind;
  }
  return kindIn(series.found ?? []);
}

/**
 * What a search found, each series once. The walk may save a series from AniList's lists and again
 * from a site's: the AniList one stays, as it names the series every way, and a site's goes when it
 * goes by one of an AniList hit's names, or an earlier site's.
 */
function oneEach(found: Array<Hit<SavedSeries>>): Array<Hit<SavedSeries>> {
  const originals = new Set<string>();
  const sides = new Set<string>();
  for (const h of found) {
    if (!h.item.al) continue;
    for (const k of h.keys) originals.add(k);
  }
  const out: Array<Hit<SavedSeries>> = [];
  for (const h of found) {
    if (h.item.al) {
      out.push(h);
      continue;
    }
    // A doujinshi is never the same as an original of its name, only as another doujinshi.
    let seen = originals;
    if (h.side) seen = sides;
    if (h.keys.some((k) => seen.has(k))) continue;
    for (const k of h.keys) seen.add(k);
    out.push(h);
  }
  return out;
}

/** A saved series, each site's copy with the language it was read in: one saved before cards said it has none. */
function inShelfLang(series: SavedSeries): SavedSeries {
  if (!series.found) return series;
  const found = series.found.map((f): MangaFound => {
    if (f.kind !== 'source' || f.card.readIn) return f;
    return { ...f, card: { ...f.card, readIn: SHELF_LANG } };
  });
  return { ...series, found };
}

/**
 * Whether a hit may be read in lang (one, or several). A site's series was saved read in SHELF_LANG; an AniList one
 * may be read in others too, which the app looks up as it shows it.
 */
function readable(h: Hit<SavedSeries>, lang: string | undefined): boolean {
  const langs = langsIn(lang);
  if (langs.length === 0 || langs.includes(SHELF_LANG)) return true;
  if (h.item.al) return true;
  return false;
}

/** Whether a line read back is a series: a crash may leave the last one half written. */
function isSeries(x: unknown): x is SavedSeries {
  if (!x || typeof x !== 'object') return false;
  const s = x as { al?: { id?: unknown; title?: unknown }; found?: Array<{ card?: { id?: unknown } }> };
  if (s.al) return typeof s.al.id === 'number' && typeof s.al.title === 'string';
  return Array.isArray(s.found) && s.found.length > 0 && typeof s.found[0]?.card?.id === 'string';
}

export function makeShelf(file: string, opts: ShelfOptions = {}): SavedShelf {
  const index = new NameIndex<SavedSeries>();
  let count = 0;
  let offset = 0;
  /** Every series saved, in the order saved. */
  const order: SavedSeries[] = [];
  /** Each saved copy's series' known kind, by the copy's id. */
  const copyKinds = new Map<string, MangaKind>();

  /** A series on the shelf from now on: found by searches, and its copies' kind known. */
  function shelve(id: string, series: SavedSeries): void {
    index.add(id, namedOf(series), count);
    order.push(series);
    count += 1;
    const kind = kindOfSeries(series);
    if (kind === null) return;
    for (const f of series.found ?? []) copyKinds.set(f.card.id, kind);
  }

  function ingestLines(text: string): number {
    let bad = 0;
    for (const line of text.split('\n')) {
      if (!line) continue;
      let series: unknown;
      try {
        series = JSON.parse(line);
      } catch {
        bad += 1;
        continue;
      }
      if (!isSeries(series)) {
        bad += 1;
        continue;
      }
      // Saved before a source was taken away: one read nowhere else isn't on the shelf any more.
      if (series.found) series.found = series.found.filter((f) => !isGone(f.card.id));
      if (!series.al && series.found.length === 0) continue;
      // Saved before sites' HTML codes were read as letters.
      for (const f of series.found ?? []) {
        if (typeof f?.card?.title === 'string') f.card.title = decoded(f.card.title);
      }
      const id = idOf(series);
      if (index.has(id)) continue;
      shelve(id, series);
    }
    return bad;
  }

  async function read(): Promise<void> {
    let raw: Buffer;
    try {
      raw = await readFile(file);
    } catch (err) {
      // None yet is an empty shelf; one that can't be read is said, and read again at the next look.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        offset = 0;
        return;
      }
      throw err;
    }
    const lastNl = raw.lastIndexOf(0x0a);
    const complete = lastNl >= 0 ? raw.subarray(0, lastNl + 1) : raw;
    offset = lastNl >= 0 ? lastNl + 1 : 0;
    const bad = ingestLines(raw.toString('utf8'));
    if (lastNl < 0 && bad === 0 && complete.byteLength > 0) {
      offset = raw.byteLength;
    }
    if (bad > 0) log.warn({ bad }, 'some lines of the walk’s shelf couldn’t be read');
  }

  let tailing = false;
  async function tail(): Promise<void> {
    if (tailing || !loaded) return;
    tailing = true;
    try {
      const st = await stat(file).catch(() => null);
      if (!st?.isFile()) return;
      if (st.size < offset) {
        await read();
        return;
      }
      if (st.size === offset) return;
      const len = st.size - offset;
      const fh = await open(file, 'r');
      try {
        const buf = Buffer.allocUnsafe(len);
        const { bytesRead } = await fh.read(buf, 0, len, offset);
        const slice = buf.subarray(0, bytesRead);
        const lastNl = slice.lastIndexOf(0x0a);
        if (lastNl < 0) return;
        offset += lastNl + 1;
        const bad = ingestLines(slice.subarray(0, lastNl + 1).toString('utf8'));
        if (bad > 0) log.warn({ bad }, 'some appended lines of the walk’s shelf couldn’t be read');
      } finally {
        await fh.close();
      }
    } catch (err) {
      log.warn({ err }, 'couldn’t tail the walk’s shelf');
    } finally {
      tailing = false;
    }
  }

  let tailTimer: NodeJS.Timeout | null = null;
  if (opts.tailMs && opts.tailMs > 0) {
    tailTimer = setInterval(() => void tail(), opts.tailMs);
    tailTimer.unref();
  }

  let loaded: Promise<void> | null = null;
  const load = () => {
    if (!loaded) {
      loaded = read().catch((err: unknown) => {
        log.warn({ err }, 'the walk’s shelf couldn’t be read');
        loaded = null;
        throw err;
      });
    }
    return loaded;
  };

  /** One write at a time, so two lines never cross. */
  let writing: Promise<void> = Promise.resolve();
  /** Writes under way, by id, so a series added twice at once is written once. */
  const adding = new Map<string, Promise<void>>();

  /** On disk first, then found by searches: one that couldn't be written is tried again when next saved. */
  async function write(id: string, series: SavedSeries): Promise<void> {
    const line = `${JSON.stringify(series)}\n`;
    const turn = writing.catch(() => {}).then(async () => {
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, line);
    });
    writing = turn;
    await turn;
    if (index.has(id)) return;
    shelve(id, series);
  }

  async function add(series: SavedSeries): Promise<void> {
    await load();
    const id = idOf(series);
    if (index.has(id)) return;
    let going = adding.get(id);
    if (!going) {
      going = write(id, series).finally(() => adding.delete(id));
      adding.set(id, going);
    }
    await going;
  }

  return {
    add,

    async page(ask, skip, lang) {
      await load();
      const hits = oneEach(index.hits(ask)).filter((h) => readable(h, lang));
      const exact = hits.length > 0 && hits[0].exact;
      let take = FIND_STEP;
      if (skip === 0 && exact) take = 1;
      const items = hits.slice(skip, skip + take).map((h) => inShelfLang(h.item));
      return { items, exact: skip === 0 && exact, more: hits.length > skip + take };
    },

    async names(ask, lang) {
      await load();
      const out: SavedName[] = [];
      const titles = new Set<string>();
      const closest = oneEach(index.closest(ask, Infinity)).filter((h) => readable(h, lang));
      for (const { item: series } of closest) {
        if (out.length >= MOST_NAMES_SHOWN) break;
        const title = titleOf(series);
        const key = title.toLowerCase();
        if (titles.has(key)) continue;
        titles.add(key);
        out.push({ id: idOf(series), title });
      }
      return out;
    },

    async fill(ids, kept) {
      await load();
      const wanted: number[] = [];
      for (const id of ids) {
        if (!id.startsWith('al:') || index.has(id)) continue;
        const n = Number(id.slice(3));
        if (Number.isInteger(n) && n > 0) wanted.push(n);
      }
      let added = 0;
      for (let i = 0; i < wanted.length; i += MOST_KEPT) {
        const some = wanted.slice(i, i + MOST_KEPT);
        // The walk looked each up as its shelf asked, 18+ or not: either way counts.
        const safe = await kept.found(some, false);
        const adult = await kept.found(some.filter((id) => !safe[id]?.length), true);
        for (const id of some) {
          const found = safe[id] ?? adult[id];
          if (!found || found.length === 0) continue;
          const card = await kept.card(id);
          if (!card) continue;
          await add({ al: card });
          added += 1;
        }
      }
      return added;
    },

    async size() {
      await load();
      return count;
    },

    async at(i) {
      await load();
      return order[i];
    },

    async kinds(items) {
      await load();
      const out = new Map<string, MangaKind>();
      for (const f of items) {
        if (f.kind !== 'source') continue;
        if (knownKind(f.card.kind) !== null) continue;
        let kind = copyKinds.get(f.card.id) ?? null;
        if (kind === null) kind = index.kindNamed(f.card.title, f.card.side);
        if (kind !== null) out.set(f.card.id, kind);
      }
      return out;
    },

    close() {
      if (tailTimer) {
        clearInterval(tailTimer);
        tailTimer = null;
      }
    },
  };
}
