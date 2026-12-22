import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { ANILIST_SORTS, FIND_STEP, MANGA_KINDS, seriesName, type AniCard, type AniListPage, type AniListSort, type MangaFound, type MangaKind, type MangaSearchResult, type MangaSort, type SavedSeries } from '@breader/shared/manga';
import { IconCheck, IconPlus } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { useLabels } from '../../data/labels';
import { anilist, LANGS, langName, mangadex, saved, writeMangaPrefs, type BrowseSort, type MangaPrefs } from '../../lib/mangadex';
import { onCoverError } from '../../lib/coverMove';
import { AniTile } from './AniTile';
import { primeFound, useAniFound } from './aniPick';
import { endOf, liveWanted, nothingBy, notSaved } from './findMore';
import { entriesOf, viewOf, type Entry, type EntryView } from './found';
import { SearchBox } from './SearchBox';
import { ownExt, picksOf, readSources, useSources, type Picks } from './sources';
import { pickedLangs, useKeptLangs } from './sourceLangs';
import { SourcesButton, SourcesWindow } from './SourcesPicker';
import './manga.css';
import { Ring } from '../../components/Ring';

/*
 * The Manga shelf's Browse, opened by its button in the header: one search across every place Breader's computer looks (MangaDex
 * and its Suwayomi sources), by name or by what's popular, just updated or top rated, in a language. The
 * same series found in several places is one card (found.ts), saying where under the title. Under
 * the search, one line holds the order, the kinds to show, 18+ and the language, each a
 * dot that lights when it's on, sliding sideways where it doesn't all fit. Series for adults show only once 18+ is on, which asks
 * whether they show alone or mixed in with the rest. Picking one opens its
 * page (MangaPage.tsx), to pick a copy, read it or add it to My manga.
 * Popular, Trending and Top rated are AniList's lists, which hold series rather than copies: a card
 * from one is looked for in every place when it's picked (AniTile.tsx). Updated is the sites' own,
 * as only they know what's just had a chapter. A search shows the closest series the manga walk
 * saved first (the server's shelf, manga/shelf.ts), which takes spaces and spelling loosely where the
 * sites don't ("yunna" finds Yuuna), then the sites' own that aren't one of them, a few of each at a
 * time with Find more after them (findMore.ts).
 */

interface Props {
  hidden: boolean;
  /** Series already in My manga: MangaDex ids, and source ids (sw:<source>:<address>). */
  have: ReadonlySet<string>;
  prefs: MangaPrefs;
  onPrefs: (p: MangaPrefs) => void;
  /** 18+ being turned on, here or by the header's 18+: asked whether it's those series alone, or mixed in with the rest. */
  asking18: boolean;
  onAsking18: (asking: boolean) => void;
  /** A series picked: everywhere it was found, the first the one it opens at; al: its AniList id, picked from AniList. */
  onPick: (found: MangaFound[], al?: number) => void;
  /** A library on the server, made quietly if there's none: the Sources window keeps its picks there. */
  onLibrary: () => Promise<void>;
}

// No New: a source has no list of series just added, so New was its latest list, the same series Updated shows.
const SORTS: Array<{ v: BrowseSort; label: string }> = [
  { v: 'popular', label: 'Popular' },
  { v: 'trending', label: 'Trending' },
  { v: 'latest', label: 'Updated' },
  { v: 'rated', label: 'Top rated' },
];

const KINDS: Array<{ v: MangaKind; label: string; about: string }> = [
  { v: 'manga', label: 'Manga', about: 'Manga: from Japan' },
  { v: 'manhwa', label: 'Manhwa', about: 'Manhwa: from Korea, mostly webtoons' },
  { v: 'manhua', label: 'Manhua', about: 'Manhua: from China' },
];
const SHOWN_KINDS = KINDS.map((k) => k.v);

/** The kinds a saved choice still asks for, as Comics isn't offered; with none left, every kind shown. */
function shownKinds(saved: MangaKind[]): MangaKind[] {
  const kept = saved.filter((k) => SHOWN_KINDS.includes(k));
  if (kept.length === 0) return SHOWN_KINDS;
  return kept;
}

/**
 * ask: the search these are for (askKey), so a lot asked for by an earlier one is never added.
 * next: where the next lot starts, as the server said, or null once every place is done. coming:
 * the first lot is still coming in, a place at a time. short: a source didn't answer. closest: the
 * names nearest one nothing goes by.
 */
type Found =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; ask: string; items: MangaFound[]; next: string | null; coming?: boolean; short?: boolean; closest?: string[] };

/** What one lot found, and where the one after it starts. */
type Lot = MangaSearchResult;

/** How long a lot that got nowhere, every place late, waits before it's asked for again. */
const STILL_MS = 5_000;

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/**
 * What Browse last showed, and how far down it was. Reading a chapter takes the library off the
 * screen, Browse with it, so coming back finds the same series where they were, not asked for again.
 */
let kept: { text: string; found: Extract<Found, { state: 'ready' }>; top: number } | null = null;

/** An AniList list's cards as far as they've been shown. ask: the list they're of (aniKey). */
type AniFound = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; ask: string; items: AniCard[]; next: number | null };
/** The AniList list last shown, and how far down it was, as kept is for the sites'. */
let keptAni: { found: Extract<AniFound, { state: 'ready' }>; top: number } | null = null;

/** The longest search the server takes (MangaSearchQuery). */
const SEARCH_MOST = 200;

/**
 * The series the manga walk saved for a search, as far as Find more has gone. ask: the search
 * they're for (shelfKeyOf). steps: Find more pressed. exact: the first page held only the series
 * going by the very name searched for. asking: a page is coming. failed: why a page didn't come.
 */
type Shelf = { ask: string; items: SavedSeries[]; exact: boolean; more: boolean; steps: number; asking: boolean; failed: string | null };

/** The last few searches' saved series, by shelfKeyOf, so going back to one shows it as it was. */
const shelves = new Map<string, Shelf>();
const SHELVES = 20;
/** A saved series' id, as the server's shelf keys it. */
function savedId(s: SavedSeries): string {
  if (s.al) return `al:${s.al.id}`;
  return s.found[0].card.id;
}
const shelfKeyOf = (q: string, lang: string, adult: boolean, adultOnly: boolean, kinds: MangaKind[]) => JSON.stringify({ q, lang, adult, adultOnly, kinds });

/** Whether an order is one of AniList's lists. */
const isAni = (sort: BrowseSort): sort is AniListSort => (ANILIST_SORTS as readonly string[]).includes(sort);

/**
 * The last few searches shown (an order, the dots, a search typed), by askKey, and when each was
 * last asked of the server. Going back to one shows it at once and asks again quietly, what's new
 * joining the end; one older than LOT_MS is asked afresh, as Popular and Updated move on.
 */
const lots = new Map<string, { found: Extract<Found, { state: 'ready' }>; at: number }>();
const LOTS = 6;
const LOT_MS = 10 * 60_000;

/**
 * What's shown, with what's come since added: the cards already shown stay where they are, as a
 * reader may be looking at them, and new ones follow, those going by the very name searched for
 * ahead of the rest.
 */
function joined(shown: MangaFound[], come: MangaFound[], q: string): MangaFound[] {
  const seen = new Set(shown.map((x) => x.card.id));
  const fresh = come.filter((x) => !seen.has(x.card.id));
  if (!fresh.length) return shown;
  const wanted = seriesName(q).key;
  const exact = (x: MangaFound) => wanted !== '' && x.keys.includes(wanted);
  return [...shown.filter(exact), ...fresh.filter(exact), ...shown.filter((x) => !exact(x)), ...fresh.filter((x) => !exact(x))];
}

/** A site series' card: how it looks, whether it's in My manga, and what picking it opens. */
type Card = EntryView & { found: MangaFound[]; have: boolean; pick: () => void };

function cardOf(e: Entry, have: ReadonlySet<string>, onPick: (found: MangaFound[]) => void): Card {
  return {
    ...viewOf(e),
    found: e.found,
    have: e.found.some((f) => have.has(f.card.id)),
    pick: () => onPick(e.found),
  };
}

/** How wide a card shows, for its cover's sizes. */
const TILE_SIZES = '(max-width: 720px) 32vw, 190px';

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Breader couldn’t reach it.';
}

export function Browse({ hidden, have, prefs, onPrefs, asking18, onAsking18, onPick, onLibrary }: Props) {
  const labels = useLabels();
  const [text, setText] = useState(() => kept?.text ?? '');
  const [q, setQ] = useState(() => kept?.text.trim() ?? '');
  const [found, setFound] = useState<Found>(() => kept?.found ?? { state: 'loading' });
  const [ani, setAni] = useState<AniFound>(() => keptAni?.found ?? { state: 'loading' });
  const [shelf, setShelf] = useState<Shelf | null>(() => shelves.get(shelfKeyOf(kept?.text.trim() ?? '', prefs.lang, prefs.adult, prefs.adultOnly, shownKinds(prefs.kinds))) ?? null);
  /** The search a Find more page is being asked for. */
  const findingMore = useRef<string | null>(null);
  /** Where to scroll back to, once Browse is on screen, and what it came back with. */
  const back = useRef(!kept?.text.trim() && isAni(prefs.sort) ? keptAni?.top ?? 0 : kept?.top ?? 0);
  const restored = useRef(kept?.found);
  const aniRestored = useRef(keptAni?.found);
  const [tries, setTries] = useState(0);
  /** Try again pressed under the saved half's error. */
  const [shelfTries, setShelfTries] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  /** The line of dots, sliding sideways on a phone: whether there's more of it either way. */
  const [more, setMore] = useState({ l: false, r: false });
  const scroller = useRef<HTMLDivElement>(null);
  /** The search a next lot is being added to, if any. */
  const loadingMore = useRef<string | null>(null);
  /** The next lot, asked for as soon as the one before it came: the search it's for, and where it starts. */
  const ahead = useRef<{ ask: string; at: string; lot: Promise<Lot> } | null>(null);
  /** An AniList list's next page, asked for and looked up as soon as the one before it is shown. */
  const aniAhead = useRef<{ ask: string; page: number; lot: Promise<AniListPage> } | null>(null);

  const kinds = shownKinds(prefs.kinds);

  // The library's own sources, asked too, and the defaults it turned off or for a language not picked,
  // not asked. A search waits for the list the first time; while the Sources window is open it keeps
  // the picks it had, and searches again as it closes.
  const sources = useSources();
  const keptLangs = useKeptLangs();
  const [picking, setPicking] = useState(false);
  const [heldPicks, setHeldPicks] = useState<Picks | null>(null);
  let ownNow: string[] = [];
  let picksLive: Picks = {};
  if (sources.state === 'ready') {
    ownNow = ownExt(sources.list);
    picksLive = picksOf(sources.list, pickedLangs(keptLangs));
  }
  const picks = heldPicks ?? picksLive;
  const picksKey = JSON.stringify(picks);
  const sourcesRead = sources.state !== 'loading';
  const openSources = () => {
    setHeldPicks(picksLive);
    setPicking(true);
  };
  const closeSources = () => {
    setPicking(false);
    setHeldPicks(null);
  };
  useEffect(() => {
    if (!hidden) void readSources();
  }, [hidden]);

  // Searching, the best match comes first; otherwise the order picked. AniList's lists aren't searches.
  const aniSort: AniListSort | null = !q && isAni(prefs.sort) ? prefs.sort : null;
  let sort: MangaSort = prefs.sort === 'trending' ? 'popular' : prefs.sort;
  if (q) sort = 'relevance';
  const askKey = JSON.stringify({ q, lang: prefs.lang, sort, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds, picks: picksKey });
  const aniKey = JSON.stringify({ sort: aniSort, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  const aniPage = (page: number) => anilist.list({ sort: aniSort ?? 'popular', page, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  const shelfKey = shelfKeyOf(q, prefs.lang, prefs.adult, prefs.adultOnly, kinds);
  let shelfNow: Shelf | null = null;
  if (q && shelf && shelf.ask === shelfKey) shelfNow = shelf;
  // AniList's cards shown: a list's, or a search's saved ones.
  const aniCards = useMemo(() => {
    const cards: AniCard[] = [];
    if (aniSort) {
      if (ani.state === 'ready' && ani.ask === aniKey) return ani.items;
      return cards;
    }
    if (!shelfNow) return cards;
    for (const s of shelfNow.items) {
      if (s.al) cards.push(s.al);
    }
    return cards;
  }, [aniSort, ani, aniKey, shelfNow]);
  // A list is long, so a card slow to be looked up is left out of it rather than hold the rest back.
  let aniList: string | undefined = undefined;
  if (aniSort) aniList = aniKey;
  const { shown: aniShown, settled: aniSettled } = useAniFound(aniCards, prefs, aniList);

  // A pause in typing searches.
  useEffect(() => {
    const t = window.setTimeout(() => setQ(text.trim()), 350);
    return () => window.clearTimeout(t);
  }, [text]);

  /**
   * A lot of results from every place, from where the search had got to. Only series that can be
   * read here show, and a slow place shows with the next lot, so a lot can be short or even empty.
   */
  const searchOf = (next: string | null) => {
    return { q, lang: prefs.lang || undefined, sort, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds, next: next ?? undefined, ext: picks.ext, off: picks.off };
  };
  const fetchLot = async (next: string | null): Promise<Lot> => {
    const r = await mangadex.search(searchOf(next));
    return { items: r.items, next: r.next };
  };

  /** The lot starting at `at`: the one already asked for ahead, or asked for now. */
  const lotAt = (ask: string, at: string): Promise<Lot> => {
    const a = ahead.current;
    if (a && a.ask === ask && a.at === at) return a.lot;
    const lot = fetchLot(at);
    ahead.current = { ask, at, lot };
    // One asked for ahead may fail before it's wanted, or get nowhere as every place was late. It's
    // forgotten, so it's asked for again then.
    const forget = () => {
      if (ahead.current && ahead.current.lot === lot) ahead.current = null;
    };
    void lot.then(
      (r) => {
        if (r.next === at) forget();
      },
      forget,
    );
    return lot;
  };

  useEffect(() => {
    if (aniSort) return;
    if (!sourcesRead) return;
    // Back from a chapter, with what was showing: it stays.
    if (found === restored.current && found.ask === askKey && !tries) return;
    let live = true;
    back.current = 0;
    const ask = askKey;
    const hit = lots.get(ask);
    const had = hit && Date.now() - hit.at < LOT_MS && !tries ? hit.found : null;
    setFound(had ?? { state: 'loading' });
    scroller.current?.scrollTo({ top: 0 });
    // The first lot shows as each place brings its series, not once the slowest has. Over one
    // shown from before, what's new joins quietly, and the next lot is still where it had got to.
    const add = ({ items, next, short, closest }: Lot, coming: boolean) => {
      if (!live) return;
      setFound((f) => {
        if (had && f.state === 'ready' && f.ask === ask) return { ...f, items: joined(f.items, items, q) };
        let shown: MangaFound[] = [];
        if (f.state === 'ready' && f.ask === ask) shown = f.items;
        return { state: 'ready', ask, items: joined(shown, items, q), next, coming, short, closest };
      });
    };
    mangadex.searchAsItComes(searchOf(null), (items) => add({ items, next: null }, true)).then(
      (r) => {
        const l = lots.get(ask);
        if (l) l.at = Date.now();
        add(r, false);
      },
      (e) => {
        // One shown from before stays, rather than going to an error.
        if (live) setFound((f) => (had && f.state === 'ready' && f.ask === ask ? f : { state: 'error', message: messageOf(e) }));
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, tries, aniSort, sourcesRead]);

  // The closest the walk saved for a search, beside the sites'. Not reaching them says so, with Try again.
  const shelfAsk = (skip: number) => saved.page({ q, skip, lang: prefs.lang, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  useEffect(() => {
    if (!q) return;
    const ask = shelfKey;
    const had = shelves.get(ask);
    if (had) {
      setShelf(had);
      return;
    }
    let live = true;
    setShelf({ ask, items: [], exact: false, more: false, steps: 0, asking: true, failed: null });
    shelfAsk(0).then(
      (r) => { if (live) setShelf({ ask, items: r.items, exact: r.exact, more: r.more, steps: 0, asking: false, failed: null }); },
      (e) => { if (live) setShelf({ ask, items: [], exact: false, more: false, steps: 0, asking: false, failed: messageOf(e) }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shelfKey, shelfTries]);

  useEffect(() => {
    if (!shelf || shelf.asking || shelf.failed) return;
    shelves.delete(shelf.ask);
    shelves.set(shelf.ask, shelf);
    if (shelves.size > SHELVES) shelves.delete(shelves.keys().next().value!);
  }, [shelf]);

  /** The saved series after those shown, as Find more pressed `steps` times asks. */
  const askMore = (s: Shelf, steps: number) => {
    const ask = s.ask;
    if (findingMore.current === ask) return;
    findingMore.current = ask;
    setShelf({ ...s, steps, asking: true, failed: null });
    shelfAsk(s.items.length).then(
      (r) => setShelf((f) => {
        if (!f || f.ask !== ask) return f;
        // The walk saves more as it goes, which moves the rest along: one shown already isn't shown twice.
        const shown = new Set(f.items.map(savedId));
        const fresh = r.items.filter((x) => !shown.has(savedId(x)));
        return { ...f, items: [...f.items, ...fresh], more: r.more, asking: false };
      }),
      (e) => setShelf((f) => {
        if (!f || f.ask !== ask) return f;
        return { ...f, more: false, asking: false, failed: messageOf(e) };
      }),
    ).finally(() => {
      if (findingMore.current === ask) findingMore.current = null;
    });
  };

  /** Find more: the next FIND_STEP saved, and as many more of the sites'. */
  const findMore = () => {
    if (!shelfNow || shelfNow.asking) return;
    const s = shelfNow;
    if (!s.more) {
      setShelf({ ...s, steps: s.steps + 1 });
      return;
    }
    askMore(s, s.steps + 1);
  };

  /** Try again on the saved half alone: the page that didn't come, the first or Find more's. */
  const retryShelf = () => {
    if (!shelfNow || shelfNow.asking) return;
    if (shelfNow.items.length > 0) {
      askMore(shelfNow, shelfNow.steps);
      return;
    }
    shelves.delete(shelfNow.ask);
    setShelfTries((n) => n + 1);
  };

  // An AniList list: its first page, then the rest as the end comes near, as the sites' lots are.
  useEffect(() => {
    if (!aniSort) return;
    if (ani === aniRestored.current && ani.state === 'ready' && ani.ask === aniKey && !tries) return;
    let live = true;
    back.current = 0;
    setAni({ state: 'loading' });
    scroller.current?.scrollTo({ top: 0 });
    aniPage(1).then(
      (r) => { if (live) setAni({ state: 'ready', ask: aniKey, items: r.items, next: r.next }); },
      (e) => { if (live) setAni({ state: 'error', message: messageOf(e) }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aniKey, tries]);

  useEffect(() => {
    if (ani.state !== 'ready') return;
    keptAni = { found: ani, top: keptAni?.found.ask === ani.ask ? keptAni.top : 0 };
  }, [ani]);

  useEffect(() => {
    const el = end.current;
    if (!aniSort || !el || ani.state !== 'ready' || !ani.next || hidden || !aniSettled) return;
    if (ani.ask !== aniKey) return;
    const ask = ani.ask;
    const page = ani.next;
    // Asked for now, and its cards looked up, so it's ready by the time the end comes near.
    const had = aniAhead.current;
    if (!had || had.ask !== ask || had.page !== page) {
      const lot = aniPage(page);
      aniAhead.current = { ask, page, lot };
      lot.then(
        (r) => primeFound(r.items, prefs),
        () => { if (aniAhead.current?.lot === lot) aniAhead.current = null; },
      );
    }
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting || loadingMore.current === ask) return;
      loadingMore.current = ask;
      const kept = aniAhead.current;
      let lot: Promise<AniListPage>;
      if (kept && kept.ask === ask && kept.page === page) lot = kept.lot;
      else lot = aniPage(page);
      lot.then(
        (r) => setAni((f) => {
          if (f.state !== 'ready' || f.ask !== ask || f.next !== page) return f;
          const seen = new Set(f.items.map((c) => c.id));
          return { ...f, items: [...f.items, ...r.items.filter((c) => !seen.has(c.id))], next: r.next };
        }),
        () => setAni((f) => (f.state === 'ready' && f.ask === ask ? { ...f, next: null } : f)),
      ).finally(() => {
        if (loadingMore.current === ask) loadingMore.current = null;
      });
    }, { root: scroller.current, rootMargin: '150% 0px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ani, hidden, aniKey, aniSettled]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || hidden || !back.current) return;
    el.scrollTop = back.current;
    back.current = 0;
  }, [hidden]);

  // The line fades out at an edge it goes on past, so it's plain that it slides.
  useEffect(() => {
    const el = row.current;
    if (!el || hidden) return;
    const look = () => {
      const l = el.scrollLeft > 2;
      const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setMore((m) => (m.l === l && m.r === r ? m : { l, r }));
    };
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    el.addEventListener('scroll', look, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener('scroll', look); };
  }, [hidden]);

  useEffect(() => {
    if (found.state !== 'ready' || found.coming) return;
    kept = { text, found, top: kept?.found.ask === found.ask ? kept.top : 0 };
    const at = lots.get(found.ask)?.at ?? Date.now();
    lots.delete(found.ask);
    lots.set(found.ask, { found, at });
    if (lots.size > LOTS) lots.delete(lots.keys().next().value!);
  }, [text, found]);

  // The next lot is asked for as soon as one comes, so it's mostly here before the end is.
  const ready = found.state === 'ready' ? found : null;
  useEffect(() => {
    if (aniSort || !ready?.next || hidden) return;
    if (ready.ask !== askKey) return;
    void lotAt(ready.ask, ready.next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hidden, askKey]);

  /**
   * The lot starting at `at` added to what's shown. Another search started meanwhile (a dot flipped,
   * say) may have got just as far, so a lot is added only to the search it's for.
   */
  const addLot = (ask: string, at: string) => {
    if (loadingMore.current === ask) return;
    loadingMore.current = ask;
    lotAt(ask, at).then(
      async (r) => {
        // Every place was late, so the search is where it was. Asked again straight away, an
        // answer that comes at once (a kept copy, say) would be asked for thousands of times.
        if (r.next === at && r.items.length === 0) await wait(STILL_MS);
        setFound((f) => {
          if (f.state !== 'ready' || f.ask !== ask || f.next !== at) return f;
          const seen = new Set(f.items.map((x) => x.card.id));
          const fresh = r.items.filter((x) => !seen.has(x.card.id));
          return { ...f, items: [...f.items, ...fresh], next: r.next, short: f.short || r.short };
        });
      },
      () => {
        setFound((f) => {
          if (f.state !== 'ready' || f.ask !== ask) return f;
          return { ...f, next: null };
        });
      },
    ).finally(() => {
      if (loadingMore.current === ask) loadingMore.current = null;
    });
  };

  // An order's list: within a screen and a half of the end, the next lot shows. A short or empty one
  // leaves the end that near, so the one after it shows straight away too. A search goes by Find more.
  useEffect(() => {
    const el = end.current;
    if (q || aniSort || !el || !ready?.next || hidden) return;
    if (ready.ask !== askKey) return;
    const ask = ready.ask;
    const at = ready.next;
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) addLot(ask, at);
    }, { root: scroller.current, rootMargin: '150% 0px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hidden, askKey]);

  // One card a series, however many places have it. A later lot's copy joins the card it's the
  // same series as. What's in My manga shows as it changes, without asking again.
  const items = useMemo(() => {
    if (!ready) return [];
    return entriesOf(ready.items).map((e) => cardOf(e, have, onPick));
  }, [ready, have, onPick]);

  const set = (p: Partial<MangaPrefs>) => {
    const next = { ...prefs, ...p };
    writeMangaPrefs(next);
    onPrefs(next);
  };

  /** Off at once; on asks first, Mixed or Only 18+. The header's 18+ does the same (App.tsx). */
  const flip18 = () => {
    if (prefs.adult) set({ adult: false, adultOnly: false });
    else onAsking18(true);
  };

  const flipKind = (kind: MangaKind) => {
    const on = kinds.includes(kind);
    // One kind stays on, as a search for none would find nothing.
    if (on && kinds.length === 1) return;
    let next: MangaKind[];
    if (on) next = kinds.filter((k) => k !== kind);
    else next = MANGA_KINDS.filter((k) => k === kind || kinds.includes(k));
    set({ kinds: next });
  };

  const haveOf = (f: MangaFound[]) => f.some((x) => have.has(x.card.id));

  // A search: the saved series, then the sites' that aren't one of them, as many as Find more asked for.
  const lookedUp = new Map(aniShown.map((a) => [a.card.id, a]));
  /** Whether a saved series shows a tile: a site's, or an AniList one with copies here, or still being looked up. */
  const shows = (s: SavedSeries | undefined): boolean => {
    if (!s) return false;
    if (s.found) return s.found.length > 0;
    if (lookedUp.has(s.al.id)) return true;
    return !aniSettled;
  };
  const savedFound: MangaFound[][] = [];
  for (const s of shelfNow?.items ?? []) {
    if (s.found) {
      savedFound.push(s.found);
      continue;
    }
    const a = lookedUp.get(s.al.id);
    if (a) savedFound.push(a.found);
  }
  const liveAll = notSaved(items, savedFound);
  const steps = shelfNow?.steps ?? 0;
  // The very name searched for holds the sites' back only while it shows: one with no copy to read
  // here (another language, 18+ off) leaves its place to them.
  let exact = false;
  if (shelfNow?.exact) exact = shows(shelfNow.items[0]);
  const wanted = liveWanted(steps, exact);
  const savedSettled = !!shelfNow && !shelfNow.asking && aniSettled;
  // The sites' new ones wait for the saved ones before them, so a card never shows and then goes.
  let wantedNow = wanted;
  if (!savedSettled) wantedNow = steps === 0 ? 0 : liveWanted(steps - 1, exact);
  const liveShown = liveAll.slice(0, wantedNow);
  let liveComing = false;
  if (found.state === 'loading') liveComing = true;
  if (found.state === 'ready' && found.next) liveComing = true;
  if (found.state === 'ready' && found.coming) liveComing = true;
  const searchEnd = endOf({ shelfAsking: !shelfNow || shelfNow.asking, shelfMore: !!shelfNow?.more, live: liveAll.length, wanted, liveComing, settled: aniSettled });

  // A search short of the sites' series wanted asks for their next lot.
  useEffect(() => {
    if (!q || aniSort || hidden || !ready?.next || ready.coming) return;
    if (ready.ask !== askKey) return;
    if (liveAll.length >= wanted) return;
    addLot(ready.ask, ready.next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hidden, askKey, liveAll.length, wanted]);

  let lang: string | null = null;
  if (prefs.lang) lang = langName(prefs.lang);
  const nothing = nothingBy(q, lang, !!ready?.short);
  const closest = ready?.closest ?? [];
  const searchFor = (name: string) => {
    setText(name);
    setQ(name);
  };

  const ghosts = (n: number) => (
    <div className="mdx-grid" aria-busy="true">
      {Array.from({ length: n }, (_, i) => <span key={i} className="mdx-card is-ghost"><span className="mdx-cover" /></span>)}
    </div>
  );
  const again = () => setTries((n) => n + 1);
  const failed = (message: string, retry: () => void = again) => (
    <div className="mdx-note">
      <p>{message}</p>
      <button type="button" className="btn btn-quiet" onClick={retry}>Try again</button>
    </div>
  );
  const siteCard = (c: Card) => (
    <button type="button" className="mdx-card" onClick={c.pick}>
      <span className="mdx-cover">
        {c.cover ? (
          <img src={c.cover.src} srcSet={c.cover.srcSet} sizes={TILE_SIZES} alt="" loading="lazy" decoding="async" draggable={false} onError={onCoverError} />
        ) : (
          <span className="mdx-nocover">{c.title}</span>
        )}
        {c.have && <span className="mdx-have" title={`In ${labels.mine}`}><IconCheck /></span>}
        {c.adult && <span className="mdx-badge">18+</span>}
      </span>
      <span className="mdx-title">{c.title}</span>
      <span className="mdx-meta">{c.meta}</span>
    </button>
  );

  let body;
  if (aniSort) {
    if (ani.state === 'error') {
      body = failed(ani.message);
    } else if (ani.state === 'loading' || ani.ask !== aniKey || (aniShown.length === 0 && (!aniSettled || ani.next))) {
      // Shown only once a site has it: until the first is found, as a list loading.
      body = (
        <>
          {ghosts(12)}
          {ani.state === 'ready' && ani.ask === aniKey && <div ref={end} className="mdx-end" />}
        </>
      );
    } else if (aniShown.length === 0) {
      body = <div className="mdx-note"><p>Nothing here yet.</p></div>;
    } else {
      body = (
        <>
          <ul className="mdx-grid">
            {aniShown.map(({ card, found: f }) => (
              <li key={card.id}>
                <AniTile card={card} onPick={() => onPick(f, card.id)} sizes={TILE_SIZES} />
              </li>
            ))}
          </ul>
          <div ref={end} className="mdx-end">{ani.next || !aniSettled ? <Ring size={22} /> : null}</div>
        </>
      );
    }
  } else if (q) {
    const tiles: ReactElement[] = [];
    for (const s of shelfNow?.items ?? []) {
      if (s.found) {
        if (s.found.length === 0) continue;
        const e: Entry = { key: s.found[0].card.id, found: s.found };
        tiles.push(<li key={`saved:${e.key}`}>{siteCard(cardOf(e, have, onPick))}</li>);
        continue;
      }
      const a = lookedUp.get(s.al.id);
      if (a) {
        tiles.push(
          <li key={`al:${a.card.id}`}>
            <AniTile card={a.card} have={haveOf(a.found)} onPick={() => onPick(a.found, a.card.id)} sizes={TILE_SIZES} />
          </li>,
        );
      } else if (!aniSettled) {
        tiles.push(<li key={`al:${s.al.id}`}><span className="mdx-card is-ghost"><span className="mdx-cover" /></span></li>);
      }
    }
    for (const c of liveShown) tiles.push(<li key={c.key}>{siteCard(c)}</li>);

    if (tiles.length === 0 && searchEnd === 'loading') {
      body = ghosts(FIND_STEP * 2);
    } else if (tiles.length === 0 && found.state === 'error') {
      body = failed(found.message);
    } else if (tiles.length === 0 && shelfNow?.failed) {
      body = failed(shelfNow.failed, retryShelf);
    } else if (tiles.length === 0 && searchEnd === 'none') {
      body = (
        <div className="mdx-note">
          <p>{nothing}</p>
          {closest.length > 0 && (
            <div className="mdx-close" role="group" aria-label="Did you mean">
              <span>Did you mean</span>
              {closest.map((name) => <button key={name} type="button" className="btn btn-quiet" translate="no" onClick={() => searchFor(name)}>{name}</button>)}
            </div>
          )}
        </div>
      );
    } else {
      body = (
        <>
          <ul className="mdx-grid">
            {tiles}
            {searchEnd === 'more' && (
              <li className="mdx-more-tile">
                <button type="button" className="mdx-card" onClick={findMore}>
                  <span className="mdx-cover mdx-more-cover"><IconPlus /></span>
                  <span className="mdx-title">Find more</span>
                </button>
              </li>
            )}
          </ul>
          {found.state === 'error' && failed(found.message)}
          {found.state !== 'error' && shelfNow?.failed && failed(shelfNow.failed, retryShelf)}
          <div ref={end} className="mdx-end">
            {searchEnd === 'loading' && <Ring size={22} />}
            {searchEnd === 'more' && <button type="button" className="btn btn-quiet mdx-more-end" onClick={findMore}>Find more</button>}
          </div>
        </>
      );
    }
  } else if (found.state === 'error') {
    body = failed(found.message);
  } else if (found.state !== 'ready') {
    body = ghosts(12);
  } else if (items.length > 0 || found.next) {
    const coming = !!found.next || !!found.coming;
    body = (
      <>
        <ul className="mdx-grid">
          {items.map((c) => <li key={c.key}>{siteCard(c)}</li>)}
        </ul>
        <div ref={end} className="mdx-end">{coming ? <Ring size={22} /> : null}</div>
      </>
    );
  }

  return (
    <section aria-label="Browse" hidden={hidden} className="gallery mdx" ref={scroller} onScroll={(e) => {
      const top = e.currentTarget.scrollTop;
      if (aniSort) { if (keptAni) keptAni.top = top; } else if (kept) kept.top = top;
    }}>
      <div className="mdx-bar">
        <SearchBox text={text} most={SEARCH_MOST} lang={prefs.lang} adult={prefs.adult} adultOnly={prefs.adultOnly} kinds={kinds} onText={setText} onSearch={(next) => setQ(next.trim())} end={<SourcesButton count={ownNow.length} onOpen={openSources} />} />
        <div className={`mdx-row${more.l ? ' is-more-l' : ''}${more.r ? ' is-more-r' : ''}`} ref={row}>
          <div className="mdx-sorts" role="radiogroup" aria-label="Order">
            {SORTS.map((s) => (
              <button key={s.v} type="button" role="radio" aria-checked={!q && prefs.sort === s.v} className="mdx-sort" disabled={!!q} onClick={() => set({ sort: s.v })}>{s.label}</button>
            ))}
          </div>
          <div className="mdx-right">
            <div className="mdx-dots" role="group" aria-label="Show">
              {KINDS.map((k) => (
                <button key={k.v} type="button" className="mdx-dot" aria-pressed={kinds.includes(k.v)} title={k.about} onClick={() => flipKind(k.v)}>
                  <span className="mdx-led" />
                  <span>{k.label}</span>
                </button>
              ))}
              <span className="mdx-rule" />
              <button type="button" className="mdx-dot" aria-pressed={prefs.adult} title={prefs.adultOnly ? 'Series for adults only' : 'Series for adults too'} onClick={flip18}>
                <span className="mdx-led" />
                <span>{prefs.adultOnly ? '18+ only' : '18+'}</span>
              </button>
            </div>
            <label className="mdx-lang">
              <span className="sr-only">Language</span>
              <select value={prefs.lang} onChange={(e) => set({ lang: e.target.value })}>
                <option value="">Any language</option>
                {LANGS.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
              </select>
            </label>
          </div>
        </div>
      </div>

      {body}

      <p className="mdx-credit">
        {aniSort && <><span>Lists from </span><a href="https://anilist.co" target="_blank" rel="noopener noreferrer">AniList</a><span>, read from </span></>}
        {!aniSort && q && <><span>Matches from </span><a href="https://anilist.co" target="_blank" rel="noopener noreferrer">AniList</a><span>, </span></>}
        {!aniSort && !q && <span>From </span>}
        <a href="https://mangadex.org" target="_blank" rel="noopener noreferrer">MangaDex</a><span> and Suwayomi’s sites.</span>
      </p>

      {createPortal(
        <AnimatePresence>
          {picking && <SourcesWindow key="sources" onLibrary={onLibrary} onClose={closeSources} />}
          {asking18 && (
            <Modal title="Show 18+ series" onClose={() => onAsking18(false)} width={420}>
              <div className="rm">
                <p className="rm-ask">Only series for adults, or mixed in with everything else?</p>
                <div className="rm-actions">
                  <button type="button" className="btn btn-quiet" onClick={() => { onAsking18(false); set({ adult: true, adultOnly: false }); }}>Mixed</button>
                  <button type="button" className="btn btn-primary" onClick={() => { onAsking18(false); set({ adult: true, adultOnly: true }); }}>Only 18+</button>
                </div>
              </div>
            </Modal>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </section>
  );
}
