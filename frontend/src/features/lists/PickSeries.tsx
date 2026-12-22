import { useEffect, useRef, useState } from 'react';
import type { MangaFound } from '@breader/shared/manga';
import { Ring } from '../../components/Ring';
import { keepAsking, whyNot, type Failed } from '../../lib/keepTrying';
import { mangadex } from '../../lib/mangadex';
import { entriesOf, viewOf, type Entry } from '../manga/found';
import { askedOf, MOST_ASKED } from './words';
import './lists.css';

/** Series shown at a time, and added by each Find more. */
const STEP = 3;
/** A pause in typing before the sites are asked. */
const TYPED_MS = 400;
interface Props {
  /** The series' title on the reader's list: what it's looked for by until they type. */
  listed: string;
  /** The copies the series in My manga is read from now: not shown as a match. */
  current: readonly string[];
  /** The languages picked (MangaPrefs.lang): a series found in several is put in as read in the one liked best. */
  lang: string;
  adult: boolean;
  /** Put in its place; resolves once it's there. */
  onPick: (found: MangaFound[]) => Promise<void>;
  /** None of these: out of My manga. */
  onDiscard: () => void;
}

type Found =
  | { state: 'loading' }
  | { state: 'ready'; entries: Entry[]; next: string | null }
  | { state: 'failed'; failed: Failed };

/**
 * Check, for a series found by its name alone that isn't the one on the list: the closest the sites
 * find by the list's title, as Browse searches, then whatever the reader types, then Discard.
 */
export function PickSeries({ listed, current, lang, adult, onPick, onDiscard }: Props) {
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState(() => askedOf(listed));
  const [found, setFound] = useState<Found>({ state: 'loading' });
  const [shown, setShown] = useState(STEP);
  const [more, setMore] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Why Find more's lot isn't here, while it's asked for again by itself. */
  const [moreFailed, setMoreFailed] = useState<Failed | null>(null);
  /** Stops asking for Find more's lot: as another search starts, or this closes. */
  const stopMore = useRef(() => {});
  const open = useRef(true);
  /** What's asked now, for an answer that comes after the reader typed something else. */
  const askedNow = useRef(asked);
  askedNow.current = asked;
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  // Typing asks for what's typed after a pause; an empty field goes back to the list's title.
  useEffect(() => {
    const q = typed.trim();
    let next = askedOf(listed);
    if (q.length > 0) next = askedOf(q);
    if (next === asked) return;
    const wait = window.setTimeout(() => setAsked(next), TYPED_MS);
    return () => window.clearTimeout(wait);
  }, [typed, listed, asked]);

  useEffect(() => {
    let live = true;
    setFound({ state: 'loading' });
    setShown(STEP);
    // A new search: what went wrong with the last one is past.
    setError(null);
    setMore(false);
    setMoreFailed(null);
    const search = async () => {
      const r = await mangadex.search({ q: asked, lang, sort: 'relevance', adult });
      if (live) setFound({ state: 'ready', entries: entriesOf(r.items, lang), next: r.next });
    };
    const stop = keepAsking(search, (failed) => setFound({ state: 'failed', failed }));
    return () => {
      live = false;
      stop();
      stopMore.current();
    };
  }, [asked, lang, adult]);

  const isCurrent = (e: Entry) => e.found.some((f) => current.includes(f.card.id));
  let entries: Entry[] = [];
  if (found.state === 'ready') entries = found.entries.filter((e) => !isCurrent(e));
  const visible = entries.slice(0, shown);
  const hasMore = found.state === 'ready' && entries.length > 0 && (entries.length > shown || found.next !== null);

  const findMore = () => {
    if (found.state !== 'ready' || more) return;
    if (entries.length > shown || found.next === null) {
      setShown(shown + STEP);
      return;
    }
    setMore(true);
    const ask = asked;
    const next = found.next;
    // An answer for a search the reader has typed over since changes nothing.
    const stale = () => !open.current || ask !== askedNow.current;
    const nextLot = async () => {
      const r = await mangadex.search({ q: ask, lang, sort: 'relevance', adult, next });
      if (stale()) return;
      setFound((f) => {
        if (f.state !== 'ready') return f;
        return { state: 'ready', entries: entriesOf([...f.entries.flatMap((e) => e.found), ...r.items], lang), next: r.next };
      });
      setShown(shown + STEP);
      setMore(false);
      setMoreFailed(null);
    };
    stopMore.current = keepAsking(nextLot, (failed) => {
      setMoreFailed(failed);
      setMore(failed.trying);
    });
  };

  // A page with nothing but the series itself: the next is asked for, not "No matches" yet.
  const onlyItself = found.state === 'ready' && entries.length === 0 && found.next !== null;
  const findMoreNow = useRef(findMore);
  findMoreNow.current = findMore;
  useEffect(() => {
    if (onlyItself && !more && moreFailed === null) findMoreNow.current();
  }, [onlyItself, more, moreFailed]);

  /** Why the series asked for aren't here, while they aren't. */
  let failed = moreFailed;
  if (found.state === 'failed') failed = found.failed;
  let waiting = found.state === 'loading' || onlyItself;
  if (failed) waiting = failed.trying;

  const pick = async (e: Entry, clicks: number) => {
    // A double click's second click may land on a row that Find more just put under the pointer.
    if (clicks > 1) return;
    if (picking !== null) return;
    setPicking(e.key);
    setError(null);
    try {
      await onPick(e.found);
    } catch (err) {
      if (open.current) setError(whyNot(err));
    } finally {
      if (open.current) setPicking(null);
    }
  };

  return (
    <div className="ps">
      <p className="ps-listed" translate="no">{listed}</p>
      <ul className="il-rows ps-rows" aria-busy={found.state === 'loading'}>
        {visible.map((e) => {
          const view = viewOf(e);
          return (
            <li key={e.key}>
              <button type="button" className="ps-row" disabled={picking !== null} onClick={(click) => void pick(e, click.detail)}>
                <span className="il-cover" style={{ backgroundImage: view.cover ? `url("${view.cover.src}")` : undefined }} aria-hidden="true" />
                <span className="il-names">
                  <span className="il-title" translate="no">{view.title}</span>
                  <span className="il-listed">{view.meta}</span>
                </span>
                {picking === e.key && <span className="ps-picking">Adding…</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {waiting && <p className="ps-wait" aria-hidden="true"><Ring size={16} /></p>}
      {found.state === 'ready' && entries.length === 0 && found.next === null && <p className="ps-wait">No matches</p>}
      {failed && <p className="il-error" role="alert">{failed.message}</p>}
      {hasMore && (
        <button type="button" className="btn btn-ghost ps-more" disabled={more || picking !== null} onClick={findMore}>
          {more ? 'Finding…' : 'Find more'}
        </button>
      )}
      <input
        className="add-input ps-search"
        type="search"
        value={typed}
        maxLength={MOST_ASKED}
        placeholder="Search"
        aria-label="Search for the series"
        spellCheck={false}
        autoComplete="off"
        disabled={picking !== null}
        onChange={(e) => setTyped(e.target.value)}
      />
      {error && <p className="il-error" role="alert">{error}</p>}
      <div className="il-actions">
        <button type="button" className="btn btn-ghost" disabled={picking !== null} onClick={onDiscard}>Discard</button>
      </div>
    </div>
  );
}
