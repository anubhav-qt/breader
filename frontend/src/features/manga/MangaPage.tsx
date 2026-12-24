import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { namesIn, seriesName, shownKind, type AniCard, type AniListAbout, type AniRelation, type MangaChapter, type MangaFound, type MangaSeries, type SourceSeries } from '@breader/shared/manga';
import { IconBack, IconCamera, IconCheck, IconDownload, IconOrder, IconOut, IconPlus, IconTrash } from '../../components/icons';
import { BulkBar, type BulkAction } from '../../components/BulkBar';
import { FULL, keepChapters, letGo, stopChapter, useKept } from '../../books/kept';
import { useLabels } from '../../data/labels';
import { filledIn, laidOut, listOf, madeBy, pickChapters, remoteOf, startOf, withAlso, type Fill } from '../../books/remote';
import type { BookRecord, Position, RemoteChapter } from '../../books/types';
import { ApiError } from '../../lib/api';
import { shortDate } from '../../lib/format';
import { usePageTitle } from '../../lib/pageTitle';
import { anilist, byLang, kindName, langName, mangadex, RATING_NAME, sources, STATUS_NAME, type MangaPrefs } from '../../lib/mangadex';
import { springs } from '../../lib/springs';
import { readLocal, writeLocal } from '../../lib/store';
import { AniTile } from './AniTile';
import { MangaCover } from './MangaCover';
import { stillCovered } from './covered';
import { useAniFound } from './aniPick';
import type { AniShown } from './aniShown';
import { coversAt } from './found';
import { alsoOf, alsoUrls, copyKey, sharpest, urlOf, useCopies, type Copy, type Place } from './copies';
import { colourCopyOf, noteColourCopy, placeIds, setColoured, useColoured } from './coloured';
import { fillersIn, firstLang, libraryPlace, openingOf, placesIn, type ReadPlace, type Told } from './pageLang';
import './manga.css';
import { Ring } from '../../components/Ring';
import { ChapterSkeleton } from './ChapterSkeleton';
import { keepable, keepStateOf, pickedWork, pickRun, type KeepView } from './keep';
import { KeepButton } from './KeepButton';

/*
 * A series' page, with an address of its own (#/manga/<id>), so a chapter read from it comes back
 * to it: what it is, and its chapters, each with the group that made it. Found in several places
 * (found.ts), each place, and each group that made most of it there, is a copy (copies.ts), and
 * readers don't pick one: Breader reads each chapter from the sharpest copy that has it, the
 * sharpest copy's own and the rest filled in from the next sharpest in turn. One in My manga is
 * read from what it was until every copy's measured, and from the best of them once it's read
 * again, its place kept, as places go by chapter number. Read starts it (or carries on) in the
 * reader, adding it to My manga; a chapter tapped starts there. A MangaDex chapter its
 * publisher puts up itself opens on their site. All of it is in one language (pageLang.ts). The
 * chapters go oldest or newest first, as the reader last had them on this device.
 */

/** Whether a series' chapters go newest first, on this device. */
const NEWEST_FIRST = 'breader.manga.newestFirst.v1';

/** What the series is, from where it was picked: for its card in My manga. */
export type About = { kind: 'mangadex'; series: MangaSeries } | { kind: 'source'; series: SourceSeries };

/**
 * The copy to read: its place, its group, and the language MangaDex's chapters are in. also: the
 * urls of the copies filling in the chapters it hasn't got, in turn (copies.ts alsoOf).
 */
export interface Picked {
  found: MangaFound;
  group: string | null;
  lang: string;
  also: string[];
}

interface Props {
  /** Everywhere the series was found, the first the one picked. */
  found: MangaFound[];
  prefs: MangaPrefs;
  /** The series in My manga, by the id of a place it's in. */
  recordOf: (id: string) => BookRecord | undefined;
  /** The number of the chapter a series in My manga is at, the same on every site. */
  placeOf: (rec: BookRecord) => number | null;
  onRead: (about: About, picked: Picked, had: BookRecord | undefined, from: Position | undefined, rect: DOMRect | undefined) => Promise<void> | void;
  /** Puts the series in My manga if it isn't, as Read does, so its chapters can be kept here. */
  onKeep: (about: About, picked: Picked) => Promise<BookRecord>;
  /** Read before every copy was measured: the better copy found after is read from the next chapter on. */
  onBetter: (rec: BookRecord, picked: Picked) => void;
  /** A message at the foot of the screen, with an action such as Undo. */
  say: (text: string, more?: { action?: { label: string; run: () => void }; focus?: boolean }) => void;
  /** The Add to list, for this series: every library it can go in, My manga one of them. */
  onAddTo: (about: About, picked: Picked, had: BookRecord | undefined) => void;
  /** Whether a series in My manga goes to the reader's connected trackers. */
  trackedOf: (rec: BookRecord) => boolean;
  /** Sends it to them, or keeps it off. */
  onTrack: (rec: BookRecord, on: boolean) => void;
  /** What its Back goes back to: Browse, My manga, or the series it was opened from. */
  from: string;
  /** Its AniList id, when it was picked from AniList: what's related to it and like it, at once. */
  al?: number;
  /** Opened from a library's card (Personal, Shared or Public): it's in a library. */
  kept?: boolean;
  /** A related or similar series picked, found where it can be read. */
  onOpen: (found: MangaFound[], card: AniCard) => void;
  /** Under the reader, a chapter read from it open over it. */
  covered: boolean;
  onBack: () => void;
  /** Takes a picture of the page and opens it on Report Bug (features/feedback). */
  onScreenshot: () => void;
}

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; value: T };

function errorText(e: unknown): string {
  if (e instanceof ApiError && e.code === 'laptop_off') return 'Breader’s computer can’t be reached right now.';
  if (e instanceof Error) return e.message;
  return 'Breader couldn’t reach it.';
}

/** A switch under the series' buttons: Sync to connected trackers, Coloured. */
function TickBox({ on, label, onFlip }: { on: boolean; label: string; onFlip: (on: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className="mds-track" onClick={() => onFlip(!on)}>
      <span className="mds-box">{on && <IconCheck />}</span>
      <span>{label}</span>
    </button>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The place a copy key is in: sw:<source>:<address> of sw:<source>:<address>#official. */
function placeIdOf(key: string): string {
  const hash = key.indexOf('#');
  if (hash < 0) return key;
  return key.slice(0, hash);
}

/**
 * The copy a key names. One without a group (kept before copies were) is its place's first copy,
 * the group that made the most of it there, as that's the one it's been read in.
 */
function copyAt(key: string, places: Place[]): Copy | null {
  for (const p of places) {
    if (p.state !== 'ready') continue;
    for (const c of p.copies) {
      if (c.key === key) return c;
    }
    if (p.found.card.id === key && p.copies.length > 0) return p.copies[0];
  }
  return null;
}

function SeriesPage({ found: start, prefs: asked, recordOf, placeOf, onRead, onKeep, onBetter, say, onAddTo, trackedOf, onTrack, from, al, kept, onOpen, covered, onBack, onScreenshot }: Props) {
  const labels = useLabels();
  const main = start[0];
  // A series in one of the reader's libraries opens, 18+ or not, whatever Browse's 18+ is.
  const inLibrary = !!kept || start.some((f) => recordOf(f.card.id) !== undefined);
  const prefs = useMemo(() => {
    if (!inLibrary || asked.adult) return asked;
    return { ...asked, adult: true };
  }, [asked, inLibrary]);
  const pageRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  /** Its title is up in the bar, once the page's own has scrolled under it. */
  const [scrolled, setScrolled] = useState(false);
  const [newest, setNewest] = useState(() => readLocal<unknown>(NEWEST_FIRST, false) === true);
  const [about, setAbout] = useState<Load<About>>({ state: 'loading' });
  const [list, setList] = useState<Load<MangaChapter[]>>({ state: 'loading' });
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const coverRef = useRef<HTMLDivElement>(null);
  const hereRef = useRef<HTMLLIElement>(null);
  /** Picking chapters to download or remove together, and those picked, by id. */
  const [picking, setPicking] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  /** The last row picked or unpicked: a Shift-click picks every row from it. */
  const lastTick = useRef<string | null>(null);
  const pickingRef = useRef(false);
  pickingRef.current = picking;
  /** Until when a tap on a row does nothing: the bar's second tap of a quick double tap lands on one once it's gone. */
  const quietUntil = useRef(0);
  const stopPicking = () => {
    quietUntil.current = performance.now() + 500;
    setPicking(false);
  };
  const quiet = () => performance.now() < quietUntil.current;
  /** Download chapters, and the list, so focus never falls to the page's top as the button and the bar come and go. */
  const selectRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const pickFromKeyboard = useRef(false);
  useEffect(() => {
    if (picking) {
      if (!pickFromKeyboard.current) return;
      pickFromKeyboard.current = false;
      listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
      return;
    }
    // Focus was on the bar, now gone: back to Download chapters.
    if (document.activeElement === document.body) selectRef.current?.focus();
  }, [picking]);

  // The page's one language: where it's read in My manga as it opened, else its first place's, or the
  // one picked of MangaDex's since, on this page.
  const a = about.state === 'ready' ? about.value : null;
  const [library] = useState(() => libraryPlace(start, recordOf));
  const [chosen, setChosen] = useState<ReadPlace | null>(null);
  const told: Told = { coming: about.state === 'loading' };
  if (a?.kind === 'source') told.readIn = a.series.readIn;
  if (a?.kind === 'mangadex') told.langs = a.series.langs;
  const opening = openingOf(start, library, prefs.lang, told);
  const { at, lang } = chosen ?? opening;
  const sure = chosen !== null || opening.sure;
  const wait = chosen === null && opening.wait;
  const inOne = placesIn(start, { at, lang });
  const { places, settled, kept: keptPlaces } = useCopies(inOne, namesIn(start), prefs.adult, lang, wait);
  usePageTitle(main.card.title);

  // The page has the keys while it's up, and gives them back to the card it was opened from.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => { prev?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (!covered) pageRef.current?.focus({ preventScroll: true });
  }, [covered]);

  // Escape leaves the page.
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // A dialog over the page closes on its own.
      if (document.querySelector('[role="dialog"]')) return;
      // Picking stops first; the page goes on the next.
      if (pickingRef.current) {
        stopPicking();
        return;
      }
      backRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered]);

  useEffect(() => {
    const root = pageRef.current;
    const title = titleRef.current;
    if (!root || !title) return;
    const io = new IntersectionObserver(([e]) => setScrolled(!e.isIntersecting), { root, rootMargin: '-64px 0px 0px 0px' });
    io.observe(title);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    let going: Promise<About>;
    if (main.kind === 'mangadex') going = mangadex.series(main.card.id, prefs.adult).then((series) => ({ kind: 'mangadex', series }));
    else going = sources.series(main.card.id, prefs.adult).then((series) => ({ kind: 'source', series }));
    going.then(
      (value) => { if (live) setAbout({ state: 'ready', value }); },
      (e) => { if (live) setAbout({ state: 'error', message: errorText(e) }); },
    );
    return () => { live = false; };
  }, [main.kind, main.card.id, prefs.adult]);

  // What AniList says came before and after it, and is like it: by its AniList id when that's known
  // (picked from AniList, or in MangaDex's links), or else by its title, if AniList's series goes by
  // one of its names.
  let alId: number | null = al ?? null;
  if (alId === null && a?.kind === 'mangadex') {
    for (const l of a.series.links) {
      const m = /anilist\.co\/manga\/(\d+)/.exec(l.url);
      if (m) alId = Number(m[1]);
    }
  }
  const waitAbout = alId === null && about.state === 'loading';
  const [rel, setRel] = useState<AniListAbout | null>(null);
  useEffect(() => {
    if (waitAbout) return;
    let live = true;
    let going: Promise<AniListAbout | null>;
    if (alId !== null) {
      going = anilist.about(alId, prefs.adult);
    } else {
      const mine = new Set(namesIn(start));
      going = anilist.find(main.card.title, prefs.adult).then((r) => {
        if (!r.about) return null;
        if (!r.about.names.some((n) => mine.has(seriesName(n).key))) return null;
        return r.about;
      });
    }
    going.then((v) => { if (live) setRel(v); }, () => {});
    return () => { live = false; };
    // The names it's found by are its first place's, which don't change on its page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alId, waitAbout, main.card.title, prefs.adult]);

  /**
   * Reading a series not in My manga adds it first, which takes as long as its cover does (half a
   * minute from some sites), so the buttons wait for it rather than add it again.
   */
  const once = (go: () => Promise<void> | void) => {
    if (busy) return;
    setBusy(true);
    void Promise.resolve(go()).finally(() => setBusy(false));
  };

  // In My manga by any of its places, one in another language than the one picked here too.
  let had: BookRecord | undefined;
  for (const f of [...places.map((p) => p.found), ...start]) {
    if (!had) had = recordOf(f.card.id);
  }
  const hadAt = had ? remoteOf(had.url) : null;
  // Only in the reader's shared library, it isn't in My manga.
  const inPersonal = !!had && !had.sharedOnly;
  /** The reader's own series from a site, which can go to their trackers. */
  let own: BookRecord | undefined;
  if (had && inPersonal && had.source === 'remote') own = had;
  let hadKey: string | null = null;
  if (hadAt && hadAt.kind === 'mangadex') hadKey = copyKey(hadAt.series, hadAt.group);
  else if (hadAt) hadKey = copyKey(hadAt.id, hadAt.group);

  // The copy read: the sharpest once all are measured; until then the one in My manga, else the
  // sharpest the walk kept, else where it was found.
  const best = sharpest(places);
  let shownKey = inOne[0].card.id;
  if (settled && best) shownKey = best.key;
  else if (hadKey) shownKey = hadKey;
  else if (keptPlaces && best) shownKey = best.key;
  const shownCopy = copyAt(shownKey, places);
  let shown = inOne[0];
  let group: string | null = null;
  if (shownCopy) {
    shown = shownCopy.found;
    if (shownCopy.group) group = shownCopy.group.id;
  } else {
    const p = places.find((x) => x.found.card.id === placeIdOf(shownKey));
    if (p) shown = p.found;
  }

  // A site's chapters are in its own language: only MangaDex's are asked for in one, once it's known.
  let askLang: string | null = null;
  if (shown.kind === 'mangadex') askLang = lang;
  const waitList = shown.kind === 'mangadex' && wait;
  useEffect(() => {
    let live = true;
    setList({ state: 'loading' });
    if (waitList) return;
    let going: Promise<{ chapters: MangaChapter[] }>;
    if (askLang !== null) going = mangadex.chapters(shown.card.id, askLang);
    else going = sources.chapters(shown.card.id);
    going.then(
      (r) => { if (live) setList({ state: 'ready', value: r.chapters }); },
      (e) => { if (live) setList({ state: 'error', message: errorText(e) }); },
    );
    return () => { live = false; };
  }, [shown.card.id, askLang, waitList]);

  // The chapters it hasn't got, from the next best copies elsewhere, once every copy's measured. Until
  // then, one in My manga fills in from those it did last time, and another from those the walk kept.
  let fillers: Copy[] = [];
  if (settled || (keptPlaces && !had)) fillers = alsoOf(places, shown.card.id);
  let also = alsoUrls(fillers, lang);
  /** The one in My manga is read in the page's language, not in one it was in before another was picked here. */
  let hadInLang = lang === opening.lang;
  if (hadAt && hadAt.kind === 'mangadex') hadInLang = hadAt.lang === lang;
  if (!settled && had) {
    also = [];
    if (hadInLang) also = fillersIn(had.url, lang);
  }
  const fillKey = also.join('|');
  const [fills, setFills] = useState<Fill[]>([]);
  useEffect(() => {
    let live = true;
    setFills([]);
    const sites = new Map(fillers.map((c) => [urlOf(c.found, c.group?.id ?? null, lang), c.found.source]));
    const going = also.map(async (url): Promise<Fill | null> => {
      const w = remoteOf(url);
      if (!w) return null;
      try {
        return { site: sites.get(url) || (w.kind === 'mangadex' ? 'MangaDex' : 'its site'), chapters: pickChapters(await listOf(w), w.group) };
      } catch {
        return null;
      }
    });
    void Promise.all(going).then((got) => { if (live) setFills(got.filter((f): f is Fill => f !== null)); });
    return () => { live = false; };
    // The copies filling in, by their urls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey]);
  const picked = useMemo(() => (list.state === 'ready' ? filledIn(pickChapters(list.value, group), fills) : []), [list, group, fills]);
  const { chapters, total } = useMemo(() => laidOut(picked), [picked]);
  const rect = () => coverRef.current?.getBoundingClientRect();
  const pickedNow: Picked = { found: shown, group, lang, also };

  // Read from here before every copy was measured, in this language: once they are, the record goes
  // to the best copy, and the book opens from it the next time, at the next chapters (books/load.ts).
  const readIn = useRef<string | null>(null);
  const read = (a: About, from: Position | undefined) => {
    readIn.current = lang;
    return onRead(a, pickedNow, had, from, rect());
  };
  const pickedUrl = withAlso(urlOf(shown, group, lang), also);
  useEffect(() => {
    if (!settled || !had || readIn.current !== lang) return;
    if (had.url === pickedUrl) return;
    onBetter(had, pickedNow);
    // The copy picked, by its url.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, pickedUrl, had?.id, had?.url, lang]);

  // Coloured, where a copy is in colour and isn't the one read already: noted by every place it's read
  // from, so the reader finds it as it opens.
  const colourCopy = colourCopyOf(places, lang);
  const coloured = useColoured(colourCopy);
  const showColour = colourCopy !== null && colourCopy.id !== shown.card.id;
  const colourKey = colourCopy ? `${colourCopy.id} ${colourCopy.url}` : '';
  useEffect(() => {
    if (!colourCopy || !sure) return;
    const ids = [...placeIds(urlOf(inOne[0], null, lang)), ...placeIds(pickedUrl)];
    if (hadInLang) ids.push(...placeIds(had?.url));
    noteColourCopy([...new Set(ids)], colourCopy);
    // The copy, by its id and url.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colourKey, sure, pickedUrl, had?.url, hadInLang, at.card.id, lang]);

  // What's known of it: from where it was picked once that answers, from its card until then.
  let cover: string | null = null;
  let alt: string | undefined;
  let people: string[] = [];
  const meta: Array<string | number> = [];
  const chips: Array<{ name: string; rating: boolean }> = [];
  let description = '';
  if (main.kind === 'mangadex') {
    const s = a && a.kind === 'mangadex' ? a.series : null;
    const card = s ?? main.card;
    if (card.cover) cover = mangadex.coverUrl(main.card.id, card.cover, 512);
    people = card.authors;
    if (s) {
      alt = s.altTitles.find((t) => /^[\x20-\x7e’‘“”]+$/.test(t));
      people = [...new Set([...s.authors, ...s.artists])];
      description = s.description;
    }
    if (card.year) meta.push(card.year);
    if (card.status) meta.push(STATUS_NAME[card.status]);
    if (s) {
      const named = kindName(s.kind);
      if (named) meta.push(named);
      if (s.demographic) meta.push(s.demographic[0].toUpperCase() + s.demographic.slice(1));
      meta.push(`From ${langName(s.original)}`);
    }
    if (card.rating !== 'safe') chips.push({ name: RATING_NAME[card.rating], rating: true });
    for (const t of s?.tags ?? []) {
      if (t.group === 'genre' || t.group === 'theme') chips.push({ name: t.name, rating: false });
    }
  } else {
    const s = a && a.kind === 'source' ? a.series : null;
    if (main.card.cover) cover = sources.coverUrl(main.card.cover);
    if (s) {
      people = s.authors;
      description = s.description;
      const named = kindName(shownKind(s.kind, s.guess));
      if (named) meta.push(named);
    }
    const status = s?.status ?? main.card.status;
    if (status) meta.push(STATUS_NAME[status]);
    if (s?.adult ?? main.card.adult) chips.push({ name: '18+', rating: true });
    for (const g of s?.genres ?? []) chips.push({ name: g, rating: false });
  }

  // Its covers, the first that comes shown: the one tapped in Browse, its own site's, the other places', AniList's.
  const covers: string[] = [];
  if (al !== undefined) covers.push(anilist.coverUrl(al, 512));
  if (cover) covers.push(cover);
  covers.push(...coversAt(places.map((p) => p.found)));
  if (rel) covers.push(anilist.coverUrl(rel.id, 512));

  // MangaDex's chapters come in languages; a source's in its own.
  // Once one is picked here, a site's sharper copy in it doesn't take the pick away.
  let dex: MangaFound | null = null;
  if (shown.kind === 'mangadex') dex = shown;
  else if (chosen) dex = chosen.at;
  let langs: string[] = [];
  if (dex && dex.kind === 'mangadex') {
    langs = dex.card.langs;
    if (a && a.kind === 'mangadex' && a.series.id === dex.card.id) langs = a.series.langs;
    if (langs.length === 0) langs = ['en'];
    langs = byLang(langs, firstLang(prefs.lang));
  }

  let canRead = false;
  if (a) {
    if (shown.kind === 'mangadex') canRead = total > 0;
    else canRead = chapters.length > 0;
  }
  // In My manga, it carries on; in another language than the one kept, it's read in that one from now on.
  let readLabel = 'Read';
  if (had) {
    readLabel = 'Carry on';
    if (hadAt && hadAt.kind === 'mangadex' && hadAt.lang !== lang) readLabel = 'Read';
  }

  // In My manga: the chapter it's at, lit, those before it read, and a way down to it in a long list.
  const here = had ? placeOf(had) : null;
  let hereAt = -1;
  if (here !== null) hereAt = chapters.findIndex((c) => c.number !== null && Math.round(c.number * 100) === Math.round(here * 100));
  const toHere = () => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    hereRef.current?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  };

  // Counted as the reader counts them ("Ch. 12 of 147"): by whole numbers, the halves and extras besides.
  let count = 'Chapters';
  if (list.state === 'ready') {
    const whole = new Set(chapters.filter((c) => c.number !== null && c.number >= 1 && Number.isInteger(c.number)).map((c) => c.number)).size;
    const extras = chapters.length - whole;
    if (!whole) count = plural(chapters.length, 'chapter');
    else count = extras ? `${plural(whole, 'chapter')} · ${plural(extras, 'extra')}` : plural(whole, 'chapter');
  }

  // Oldest first, as they're read; newest first, the numbered ones turned round, the extras after them still.
  const order = chapters.map((_, i) => i);
  if (newest) {
    const numbered = order.filter((i) => chapters[i].number !== null).reverse();
    order.splice(0, order.length, ...numbered, ...order.filter((i) => chapters[i].number === null));
  }
  const flipOrder = () => {
    setNewest(!newest);
    writeLocal(NEWEST_FIRST, !newest);
  };

  // Chapters kept here to read offline: each row's own button, or picked together.
  const keeping = useKept(hadAt?.key);
  const view: KeepView = { kept: keeping.kept, now: keeping.now, waiting: new Set(keeping.waiting), missed: new Set(keeping.missed) };
  const keepableIds = order.filter((i) => keepable(chapters[i])).map((i) => chapters[i].id);
  // Why this series' chapters didn't come: the device out of room, or the last trouble.
  let keepTrouble: string | null = null;
  if (keepableIds.some((id) => view.missed.has(id))) {
    if (keeping.full) keepTrouble = FULL;
    else keepTrouble = keeping.failed;
  }
  const keepThese = (these: RemoteChapter[]) => {
    if (these.length === 0) return;
    // Kept for good, so the browser doesn't clear it to make room.
    void navigator.storage?.persist?.().catch(() => false);
    if (hadAt) {
      keepChapters(hadAt.key, these);
      return;
    }
    // Not in My manga yet: it goes in first, as what's kept of a series not in a library goes.
    if (!a) return;
    once(async () => {
      const rec = await onKeep(a, pickedNow);
      const key = remoteOf(rec.url)?.key;
      if (key) keepChapters(key, these);
    });
  };
  const dropThese = (these: RemoteChapter[], fromKeyboard: boolean) => {
    const key = hadAt?.key;
    if (!key || these.length === 0) return;
    const removing = letGo(key, these.map((c) => c.id));
    // Undo downloads them again, once they're gone, so what's left of them isn't taken for kept.
    const undo = async () => {
      await removing.catch(() => {});
      keepChapters(key, these);
    };
    let text = `${plural(these.length, 'chapter')} removed from this device`;
    if (these.length === 1) text = `${these[0].label} removed from this device`;
    say(text, { action: { label: 'Undo', run: () => void undo() }, focus: fromKeyboard });
  };
  const onKeepButton = (c: RemoteChapter, fromKeyboard: boolean) => {
    const now = keepStateOf(c.id, view).state;
    if (now === 'waiting' || now === 'going') {
      stopChapter(c.id);
    } else if (now === 'done') {
      dropThese([c], fromKeyboard);
    } else {
      keepThese([c]);
    }
  };

  /** A row tapped: reads from that chapter. */
  const readFrom = (c: RemoteChapter) => {
    if (quiet() || !a) return;
    once(() => read(a, startOf(c)));
  };
  const startPicking = (fromKeyboard: boolean) => {
    pickFromKeyboard.current = fromKeyboard;
    setTicked(new Set());
    lastTick.current = null;
    setPicking(true);
  };
  /** A row picked or unpicked; with Shift, every row from the last one picked. */
  const tick = (id: string, run: boolean) => {
    let next: Set<string>;
    if (run) {
      next = pickRun(ticked, keepableIds, lastTick.current, id);
    } else {
      next = new Set(ticked);
      if (next.has(id)) next.delete(id);
      else next.add(id);
    }
    lastTick.current = id;
    setTicked(next);
  };
  // Only those still on the list count: another language's go.
  const tickedCount = keepableIds.filter((id) => ticked.has(id)).length;
  const allTicked = keepableIds.length > 0 && tickedCount === keepableIds.length;
  const tickAll = () => {
    if (allTicked) setTicked(new Set());
    else setTicked(new Set(keepableIds));
  };
  const work = pickedWork(ticked, chapters, view);
  const bulkActions: BulkAction[] = [
    {
      key: 'download',
      label: 'Download',
      icon: <IconDownload />,
      disabled: work.get.length === 0 || (!hadAt && !a) || busy,
      run: () => {
        keepThese(work.get);
        stopPicking();
      },
    },
    {
      key: 'remove',
      label: 'Remove downloads',
      icon: <IconTrash />,
      danger: true,
      disabled: work.drop.length === 0,
      run: (fromKeyboard) => {
        dropThese(work.drop, fromKeyboard);
        stopPicking();
      },
    },
  ];

  return (
    <motion.div
      className="mdp"
      ref={pageRef}
      role="main"
      aria-label={main.card.title}
      tabIndex={-1}
      inert={covered}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.15 } }}
      transition={springs.snappy}
    >
      <header className={`mdp-bar${scrolled ? ' is-scrolled' : ''}`}>
        <button type="button" className="mdp-back" onClick={onBack}><IconBack /><span>{` ${from}`}</span></button>
        <span className="mdp-name" aria-hidden="true">{main.card.title}</span>
        <button type="button" className="btn btn-ghost hdr-icon mdp-camera" onClick={onScreenshot} aria-label="Report bug" title="Report bug"><IconCamera /></button>
      </header>
      <div className="mdp-in">
        <div className="mds-top">
          <div className="mds-cover" ref={coverRef}>
            <MangaCover title={main.card.title} src={covers[0]} others={covers.slice(1)} />
          </div>
          <div className="mds-info">
            <h1 className="mds-title" ref={titleRef}>{main.card.title}</h1>
            {alt && <p className="mds-alt">{alt}</p>}
            {people.length > 0 && <p className="mds-by">{people.join(', ')}</p>}
            <p className="mds-meta">{meta.join(' · ')}</p>
            {chips.length > 0 && (
              <div className="mds-tags">
                {chips.slice(0, 15).map((c) => <span key={c.name} className={c.rating ? 'chip is-rating' : 'chip'}>{c.name}</span>)}
              </div>
            )}
          </div>
          <div className="mds-actions">
            <button type="button" className="btn btn-primary" disabled={!canRead || busy} onClick={() => a && once(() => read(a, undefined))}>{readLabel}</button>
            <button type="button" className="btn btn-quiet mds-add" disabled={!a} onClick={() => a && onAddTo(a, pickedNow, had)}><IconPlus /><span> Add to</span></button>
            {inPersonal && <span className="mds-in"><IconCheck /><span>{` In ${labels.mine}`}</span></span>}
            {own && <TickBox on={trackedOf(own)} label="Sync to connected trackers" onFlip={(on) => onTrack(own, on)} />}
            {showColour && <TickBox on={coloured} label="Coloured" onFlip={(on) => setColoured(colourCopy, on)} />}
            {!settled && <span className="mdc-note"><Ring size={14} /><span className="sr-only">Finding copies…</span></span>}
          </div>
        </div>

        {about.state === 'error' && <p className="mds-error">{about.message}</p>}
        {description && (
          <div className={`mds-desc${more ? ' is-open' : ''}`}>
            <p>{description}</p>
            {description.length > 320 && <button type="button" className="mds-more" onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button>}
          </div>
        )}
        <Links about={a} />
        {rel && <Related about={rel} prefs={asked} onOpen={onOpen} />}

        <div className="mds-ch-head is-chapters">
          <span>{count}</span>
          <span className="mds-ch-tools">
            {hereAt >= 0 && <button type="button" className="mds-here" onClick={toHere}>{`You’re on Ch. ${here ?? ''}`}</button>}
            {keepableIds.length > 0 && !picking && (
              <button ref={selectRef} type="button" className="mds-order mds-select" onClick={(e) => startPicking(e.detail === 0)}>
                <IconDownload />
                <span>Download chapters</span>
              </button>
            )}
            {chapters.length > 1 && (
              <button type="button" className="mds-order" onClick={flipOrder}>
                <IconOrder />
                <span>{newest ? 'Newest first' : 'Oldest first'}</span>
              </button>
            )}
            {dex && (
              <label className="mdx-lang">
                <span className="sr-only">Chapters in</span>
                <select value={lang} onChange={(e) => setChosen({ at: dex, lang: e.target.value })}>
                  {langs.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
                </select>
              </label>
            )}
          </span>
        </div>
        {list.state === 'loading' && <ChapterSkeleton />}
        {list.state === 'error' && <p className="mds-error">{list.message}</p>}
        {keepTrouble && <p className="mds-error" role="status">{keepTrouble}</p>}
        {chapters.length > 0 && (
          <ol ref={listRef} className={`mds-chapters${picking ? ' is-picking' : ''}`}>
            {order.map((i) => {
              const c = chapters[i];
              const body = (
                <>
                  <span className="mds-ch-n">{c.label}</span>
                  <span className="mds-ch-t">{c.number !== null && c.title ? c.title : ''}</span>
                  <span className="mds-ch-g">{c.external ? '' : madeBy(c)}</span>
                  <span className="mds-ch-d">{c.external ? <IconOut /> : shortDate(picked[i].at)}</span>
                </>
              );
              if (c.external && picking) {
                // Read on its publisher's site: nothing to keep, so nothing to pick.
                return (
                  <li key={c.id}>
                    <span className="mds-ch is-out is-off"><span className="mds-pick is-none" />{body}</span>
                  </li>
                );
              }
              if (c.external) {
                return (
                  <li key={c.id}>
                    <a className="mds-ch is-out" href={c.external} target="_blank" rel="noopener noreferrer">{body}</a>
                  </li>
                );
              }
              let cls = 'mds-ch';
              if (i === hereAt) cls += ' is-here';
              else if (i < hereAt) cls += ' is-read';
              if (picking && !keepable(c)) {
                // No pages to keep: nothing to pick.
                return (
                  <li key={c.id} ref={i === hereAt ? hereRef : undefined}>
                    <span className={`${cls} is-off`}><span className="mds-pick is-none" />{body}</span>
                  </li>
                );
              }
              if (picking) {
                const on = ticked.has(c.id);
                if (on) cls += ' is-picked';
                return (
                  <li key={c.id} ref={i === hereAt ? hereRef : undefined}>
                    <button type="button" className={cls} aria-pressed={on} onClick={(e) => tick(c.id, e.shiftKey)}>
                      <span className={`mds-pick${on ? ' is-on' : ''}`}>{on && <IconCheck />}</span>
                      {body}
                    </button>
                  </li>
                );
              }
              return (
                <li key={c.id} ref={i === hereAt ? hereRef : undefined}>
                  <button type="button" className={cls} aria-current={i === hereAt ? 'step' : undefined} disabled={!a || busy} onClick={() => readFrom(c)}>{body}</button>
                  {keepable(c) && <KeepButton keep={keepStateOf(c.id, view)} label={c.label} disabled={busy && !hadAt} onClick={(fromKeyboard) => { if (!quiet()) onKeepButton(c, fromKeyboard); }} />}
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {picking && (
        <div className="mds-bulk">
          <BulkBar count={tickedCount} all={allTicked} onAll={tickAll} actions={bulkActions} onDone={stopPicking} />
        </div>
      )}
    </motion.div>
  );
}

/** Not drawn again while the reader covers it (covered.ts). */
export const MangaPage = memo(SeriesPage, stillCovered);

const RELATION_NAME: Record<AniRelation, string> = {
  prequel: 'Prequel',
  sequel: 'Sequel',
  parent: 'Main story',
  side_story: 'Side story',
  spin_off: 'Spin-off',
  alternative: 'Alternative',
  character: 'Same characters',
  summary: 'Summary',
  other: 'Related',
};

/** What came before and after it and beside it, and what readers say is like it, as AniList has them: each opens where it can be read. */
function Related({ about, prefs, onOpen }: { about: AniListAbout; prefs: Props['prefs']; onOpen: Props['onOpen'] }) {
  // Each shown only once a site has it (aniPick.ts).
  const related = useAniFound(about.related, prefs).shown;
  const similar = useAniFound(about.similar, prefs).shown;
  if (related.length === 0 && similar.length === 0) return null;
  const row = <C extends AniCard>(cards: AniShown<C>[], label: (c: C) => string | undefined) => (
    <ul className="mds-rel-row">
      {cards.map(({ card, found }) => (
        <li key={card.id}>
          <AniTile card={card} label={label(card)} onPick={() => onOpen(found, card)} sizes="132px" />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {related.length > 0 && (
        <section className="mds-rel" aria-label="Related">
          <div className="mds-ch-head"><span>Related</span></div>
          {row(related, (c) => RELATION_NAME[c.relation])}
        </section>
      )}
      {similar.length > 0 && (
        <section className="mds-rel" aria-label="Similar">
          <div className="mds-ch-head"><span>Similar</span></div>
          {row(similar, () => undefined)}
        </section>
      )}
    </>
  );
}

/** Where to read or buy it, as where it was picked says. */
function Links({ about }: { about: About | null }) {
  if (!about) return null;
  if (about.kind === 'source') {
    const s = about.series;
    if (!s.link) return null;
    return (
      <div className="mds-links">
        <a className="btn btn-quiet" href={s.link} target="_blank" rel="noopener noreferrer"><IconOut /><span>{` ${s.source}`}</span></a>
      </div>
    );
  }
  const s = about.series;
  const official = s.links.filter((l) => l.kind === 'official');
  const others = s.links.filter((l) => l.kind !== 'official');
  return (
    <div className="mds-links">
      {official.map((l) => (
        <a key={l.url} className="btn btn-quiet" href={l.url} target="_blank" rel="noopener noreferrer"><IconOut /><span>{` ${l.label}`}</span></a>
      ))}
      <a className="btn btn-ghost" href={s.page} target="_blank" rel="noopener noreferrer"><IconOut /><span> MangaDex</span></a>
      {others.map((l) => (
        <a key={l.url} className="mds-link" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>
      ))}
    </div>
  );
}
