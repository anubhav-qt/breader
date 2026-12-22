import { seriesOf, shownKind, type MangaFound, type MangaKind } from '@breader/shared/manga';
import { kindName, mangadex, RATING_NAME, sources, STATUS_NAME } from '../../lib/mangadex';
import { byPicked } from './pageLang';

/*
 * The same series found in several places, or twice in one, is one entry: one card in Browse, its
 * copies listed on its page (MangaPage.tsx). Series are the same by name (shared sameSeries), when
 * both are doujinshi or neither, and their kinds don't clash.
 */

/** A series as one card: everywhere it was found, the first the one it opens at. */
export interface Entry {
  /** The first found's id, naming the card. */
  key: string;
  found: MangaFound[];
}

/** A series' card in Browse. */
export interface EntryView {
  key: string;
  title: string;
  /** The quiet line under the title: where it's from, then what else is known. */
  meta: string;
  /** A MangaDex cover comes in two sizes, a source's in one. */
  cover: { src: string; srcSet: string | undefined } | null;
  /** Its covers from the other places it was found, for when that one doesn't come. */
  otherCovers: string[];
  adult: boolean;
}

/**
 * What a search found, as cards: each series joins the first card it's the same series as, in order.
 * picked: the languages picked (MangaPrefs.lang); a card found in several opens in the one liked best.
 */
export function entriesOf(items: MangaFound[], picked = ''): Entry[] {
  return seriesOf(items).map((same) => {
    const found = byPicked(same, picked);
    return { key: found[0].card.id, found };
  });
}

function coverOf(f: MangaFound): EntryView['cover'] {
  if (f.kind === 'mangadex') {
    const c = f.card;
    if (!c.cover) return null;
    const small = mangadex.coverUrl(c.id, c.cover, 256);
    const big = mangadex.coverUrl(c.id, c.cover, 512);
    return { src: small, srcSet: `${small} 256w, ${big} 512w` };
  }
  if (!f.card.cover) return null;
  // The laptop makes each source's cover at both widths (server manga/covers.ts).
  const small = sources.coverUrl(`${f.card.cover}?size=256`);
  const big = sources.coverUrl(`${f.card.cover}?size=512`);
  return { src: small, srcSet: `${small} 256w, ${big} 512w` };
}

/** Its cover at 512 wide in each place that has one, in the places' order. */
export function coversAt(found: MangaFound[]): string[] {
  const out: string[] = [];
  for (const f of found) {
    let url: string | null = null;
    if (f.kind === 'mangadex' && f.card.cover) url = mangadex.coverUrl(f.card.id, f.card.cover, 512);
    if (f.kind === 'source' && f.card.cover) url = sources.coverUrl(f.card.cover);
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

function adultOf(f: MangaFound): boolean {
  if (f.kind === 'mangadex') return f.card.rating === 'erotica' || f.card.rating === 'pornographic';
  return f.card.adult;
}

/** Where a series was found: its one site, or how many. */
function placesOf(found: MangaFound[]): string {
  const sites = new Set(found.map((f) => f.source));
  if (sites.size === 1) return found[0].source;
  return `${sites.size} sites`;
}

/** The kind a found series is shown as: its own, or Manga when that's a site series' guess. */
function shownOf(f: MangaFound): MangaKind | null {
  if (f.kind === 'source') return shownKind(f.card.kind, f.card.guess);
  return f.card.kind;
}

/** An entry's card: the first found's title, the first cover any has, and what they know between them. */
export function viewOf(e: Entry): EntryView {
  let kind: MangaKind | null = null;
  let status: string | null = null;
  let year: number | null = null;
  let suggestive = false;
  let cover: EntryView['cover'] = null;
  const otherCovers = coversAt(e.found);
  otherCovers.shift();
  let adult = false;
  for (const f of e.found) {
    if (!kind) kind = shownOf(f);
    if (!status && f.card.status) status = f.card.status;
    if (!cover) cover = coverOf(f);
    if (adultOf(f)) adult = true;
    if (f.kind === 'mangadex') {
      if (!year && f.card.year) year = f.card.year;
      if (f.card.rating === 'suggestive') suggestive = true;
    }
  }
  const meta = [placesOf(e.found)];
  const named = kindName(kind);
  if (named) meta.push(named);
  if (year) meta.push(String(year));
  if (status) meta.push(STATUS_NAME[status]);
  if (suggestive) meta.push(RATING_NAME.suggestive);
  return { key: e.key, title: e.found[0].card.title, meta: meta.join(' · '), cover, otherCovers, adult };
}
