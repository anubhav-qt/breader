import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { ANILIST_SORTS, MANGA_KINDS, sameSeries, seriesName, type AniCard, type AniListPage, type AniListSort, type MangaFound, type MangaKind, type MangaSort } from '@breader/shared/manga';
import { IconCheck } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { useLabels } from '../../data/labels';
import { anilist, LANGS, langName, mangadex, writeMangaPrefs, type BrowseSort, type MangaPrefs } from '../../lib/mangadex';
import { AniTile } from './AniTile';
import { primeFound, useAniFound } from './aniPick';
import { entriesOf, viewOf } from './found';
import { SearchBox } from './SearchBox';
import './manga.css';
import { Loader } from '../../components/Loader';

/*
 * The Manga shelf's Browse, opened by its button in the header: one search across every place Breader's computer looks (MangaDex
 * and its Suwayomi sources), by name or by what's popular, just updated or top rated, in a language. The
 * same series found in several places is one card (found.ts), saying where under the title. Under
 * the search, one line holds the order, the kinds to show, Doujinshi, 18+ and the language, each a
 * dot that lights when it's on, sliding sideways where it doesn't all fit. Series for adults show only once 18+ is on, which asks
 * whether they show alone or mixed in with the rest. Picking one opens its
 * page (MangaPage.tsx), to pick a copy, read it or add it to My manga.
 * Popular, Trending and Top rated are AniList's lists, which hold series rather than copies: a card
 * from one is looked for in every place when it's picked (AniTile.tsx). Updated is the sites' own,
 * as only they know what's just had a chapter. A search shows AniList's best matches first, as it
 * takes spaces and spelling loosely where the sites don't ("full metal alchemist"), then what the
 * sites found that isn't one of them.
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
 * the first lot is still coming in, a place at a time.
 */
type Found =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; ask: string; items: MangaFound[]; next: string | null; coming?: boolean };

/** What one lot found, and where the one after it starts. */
type Lot = { items: MangaFound[]; next: string | null };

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

/** AniList's best matches for the last few searches, by aniQKey, so going back to one shows them at once. */
const matches = new Map<string, AniCard[]>();
const MATCHES = 20;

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

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return 'Breader couldn’t reach it.';
}

export function Browse({ hidden, have, prefs, onPrefs, asking18, onAsking18, onPick }: Props) {
  const labels = useLabels();
  const [text, setText] = useState(() => kept?.text ?? '');
  const [q, setQ] = useState(() => kept?.text.trim() ?? '');
  const [found, setFound] = useState<Found>(() => kept?.found ?? { state: 'loading' });
  const [ani, setAni] = useState<AniFound>(() => keptAni?.found ?? { state: 'loading' });
  /** AniList's best matches for a search: ask is the search they're for (aniQKey). */
  const [matched, setMatched] = useState<{ ask: string; items: AniCard[] } | null>(null);
  /** Where to scroll back to, once Browse is on screen, and what it came back with. */
  const back = useRef(!kept?.text.trim() && isAni(prefs.sort) ? keptAni?.top ?? 0 : kept?.top ?? 0);
  const restored = useRef(kept?.found);
  const aniRestored = useRef(keptAni?.found);
  const [tries, setTries] = useState(0);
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

  // Searching, the best match comes first; otherwise the order picked. AniList's lists aren't searches.
  const aniSort: AniListSort | null = !q && isAni(prefs.sort) ? prefs.sort : null;
  let sort: MangaSort = prefs.sort === 'trending' ? 'popular' : prefs.sort;
  if (q) sort = 'relevance';
  const askKey = JSON.stringify({ q, lang: prefs.lang, sort, adult: prefs.adult, adultOnly: prefs.adultOnly, doujinshi: prefs.doujinshi, kinds });
  const aniKey = JSON.stringify({ sort: aniSort, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  const aniPage = (page: number) => anilist.list({ sort: aniSort ?? 'popular', page, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  const aniQKey = JSON.stringify({ q, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds });
  const matchedNow = !!q && matched !== null && matched.ask === aniQKey;
  // AniList's cards shown: a list's, or a search's best matches.
  const aniCards = useMemo(() => {
    if (aniSort) {
      if (ani.state === 'ready' && ani.ask === aniKey) return ani.items;
      return [];
    }
    if (matchedNow) return matched!.items;
    return [];
  }, [aniSort, ani, aniKey, matchedNow, matched]);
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
  const searchOf = (next: string | null) => ({ q, lang: prefs.lang || undefined, sort, adult: prefs.adult, adultOnly: prefs.adultOnly, doujinshi: prefs.doujinshi, kinds, next: next ?? undefined });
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
    const add = (items: MangaFound[], next: string | null, coming: boolean) => {
      if (!live) return;
      setFound((f) => {
        if (had && f.state === 'ready' && f.ask === ask) return { ...f, items: joined(f.items, items, q) };
        let shown: MangaFound[] = [];
        if (f.state === 'ready' && f.ask === ask) shown = f.items;
        return { state: 'ready', ask, items: joined(shown, items, q), next, coming };
      });
    };
    mangadex.searchAsItComes(searchOf(null), (items) => add(items, null, true)).then(
      (r) => {
        const l = lots.get(ask);
        if (l) l.at = Date.now();
        add(r.items, r.next, false);
      },
      (e) => {
        // One shown from before stays, rather than going to an error.
        if (live) setFound((f) => (had && f.state === 'ready' && f.ask === ask ? f : { state: 'error', message: messageOf(e) }));
      },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, tries, aniSort]);

  // AniList's best matches for a search, beside the sites'. Not reaching AniList leaves the sites' alone.
  useEffect(() => {
    if (!q) return;
    const ask = aniQKey;
    const had = matches.get(ask);
    if (had) {
      setMatched({ ask, items: had });
      return;
    }
    let live = true;
    const keep = (items: AniCard[]) => {
      matches.delete(ask);
      matches.set(ask, items);
      if (matches.size > MATCHES) matches.delete(matches.keys().next().value!);
    };
    anilist.search({ q, adult: prefs.adult, adultOnly: prefs.adultOnly, kinds }).then(
      (r) => {
        keep(r.items);
        if (live) setMatched({ ask, items: r.items });
      },
      () => { if (live) setMatched({ ask, items: [] }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aniQKey]);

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

  // Within a screen and a half of the end, the next lot shows. A short or empty one leaves the end
  // that near, so the one after it shows straight away too. Another search started meanwhile (a dot
  // flipped, say) may have got just as far, so a lot is added only to the search it's for.
  useEffect(() => {
    const el = end.current;
    if (aniSort || !el || !ready?.next || hidden) return;
    if (ready.ask !== askKey) return;
    const ask = ready.ask;
    const at = ready.next;
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting || loadingMore.current === ask) return;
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
            return { state: 'ready', ask, items: [...f.items, ...fresh], next: r.next };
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
    }, { root: scroller.current, rootMargin: '150% 0px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hidden, askKey]);

  // One card a series, however many places have it. A later lot's copy joins the card it's the
  // same series as. What's in My manga shows as it changes, without asking again.
  const items = useMemo(() => {
    if (!ready) return [];
    return entriesOf(ready.items).map((e) => ({
      ...viewOf(e),
      found: e.found,
      have: e.found.some((f) => have.has(f.card.id)),
      pick: () => onPick(e.found),
    }));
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

  // A search's AniList matches go first, and the sites' series that are one of them aren't shown twice.
  let matchTiles: typeof aniShown = [];
  if (q) matchTiles = aniShown;
  const matchesComing = !!q && (!matchedNow || !aniSettled);
  let siteItems = items;
  if (matchTiles.length > 0) siteItems = items.filter((c) => !matchTiles.some((m) => c.found.some((f) => sameSeries(m.found, f))));
  const haveOf = (f: MangaFound[]) => f.some((x) => have.has(x.card.id));

  let nothing = '';
  if (q) {
    nothing = `Nothing goes by “${q}”`;
    if (prefs.lang) nothing += ` in ${langName(prefs.lang)}`;
    nothing += '.';
  }

  let body;
  if (aniSort) {
    if (ani.state === 'error') {
      body = (
        <div className="mdx-note">
          <p>{ani.message}</p>
          <button type="button" className="btn btn-quiet" onClick={() => setTries((n) => n + 1)}>Try again</button>
        </div>
      );
    } else if (ani.state === 'loading' || ani.ask !== aniKey || (aniShown.length === 0 && (!aniSettled || ani.next))) {
      // Shown only once a site has it: until the first is found, as a list loading.
      body = (
        <>
          <div className="mdx-grid" aria-busy="true">
            {Array.from({ length: 12 }, (_, i) => <span key={i} className="mdx-card is-ghost"><span className="mdx-cover" /></span>)}
          </div>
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
                <AniTile card={card} onPick={() => onPick(f, card.id)} sizes="(max-width: 720px) 32vw, 190px" />
              </li>
            ))}
          </ul>
          <div ref={end} className="mdx-end">{ani.next || !aniSettled ? <Loader /> : null}</div>
        </>
      );
    }
  } else if (found.state === 'error' && matchTiles.length === 0 && !matchesComing) {
    body = (
      <div className="mdx-note">
        <p>{found.message}</p>
        <button type="button" className="btn btn-quiet" onClick={() => setTries((n) => n + 1)}>Try again</button>
      </div>
    );
  } else if (matchTiles.length === 0 && (found.state !== 'ready' || (siteItems.length === 0 && matchesComing))) {
    body = (
      <div className="mdx-grid" aria-busy="true">
        {Array.from({ length: 12 }, (_, i) => <span key={i} className="mdx-card is-ghost"><span className="mdx-cover" /></span>)}
      </div>
    );
  } else if (found.state === 'ready' && siteItems.length === 0 && matchTiles.length === 0 && !found.next) {
    if (q) body = <div className="mdx-note"><p>{nothing}</p></div>;
  } else {
    const coming = found.state === 'loading' || (found.state === 'ready' && (!!found.next || !!found.coming)) || matchesComing;
    body = (
      <>
        <ul className="mdx-grid">
          {matchTiles.map(({ card, found: f }) => (
            <li key={`al:${card.id}`}>
              <AniTile card={card} have={haveOf(f)} onPick={() => onPick(f, card.id)} sizes="(max-width: 720px) 32vw, 190px" />
            </li>
          ))}
          {siteItems.map((c) => (
            <li key={c.key}>
              <button type="button" className="mdx-card" onClick={c.pick}>
                <span className="mdx-cover">
                  {c.cover ? (
                    <img src={c.cover.src} srcSet={c.cover.srcSet} sizes="(max-width: 720px) 32vw, 190px" alt="" loading="lazy" decoding="async" draggable={false} />
                  ) : (
                    <span className="mdx-nocover">{c.title}</span>
                  )}
                  {c.have && <span className="mdx-have" title={`In ${labels.mine}`}><IconCheck /></span>}
                  {c.adult && <span className="mdx-badge">18+</span>}
                </span>
                <span className="mdx-title">{c.title}</span>
                <span className="mdx-meta">{c.meta}</span>
              </button>
            </li>
          ))}
        </ul>
        {found.state === 'error' && (
          <div className="mdx-note">
            <p>{found.message}</p>
            <button type="button" className="btn btn-quiet" onClick={() => setTries((n) => n + 1)}>Try again</button>
          </div>
        )}
        <div ref={end} className="mdx-end">{coming ? <Loader /> : null}</div>
      </>
    );
  }

  return (
    <section aria-label="Browse" hidden={hidden} className="gallery mdx" ref={scroller} onScroll={(e) => {
      const top = e.currentTarget.scrollTop;
      if (aniSort) { if (keptAni) keptAni.top = top; } else if (kept) kept.top = top;
    }}>
      <div className="mdx-bar">
        <SearchBox text={text} most={SEARCH_MOST} adult={prefs.adult} adultOnly={prefs.adultOnly} kinds={kinds} onText={setText} onSearch={(next) => setQ(next.trim())} />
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
              <button type="button" className="mdx-dot" aria-pressed={prefs.doujinshi} disabled={!!aniSort} title={aniSort ? 'AniList’s lists have no doujinshi' : 'Doujinshi (fan-made works) and anthologies too'} onClick={() => set({ doujinshi: !prefs.doujinshi })}>
                <span className="mdx-led" />
                <span>Doujin</span>
              </button>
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
