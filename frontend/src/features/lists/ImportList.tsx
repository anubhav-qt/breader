import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { TRACKER_USER } from '@breader/shared/manga';
import { SYNC_TRACKERS, type SyncTracker, type TrackerLinkView } from '@breader/shared/trackers';
import { Modal } from '../../components/Modal';
import { ApiError } from '../../lib/api';
import { lists } from '../../lib/mangadex';
import { readLocal, writeLocal } from '../../lib/store';
import '../add/add.css';
import { lotOf, type ListLots } from './bringIn';
import { backSite, finishLogin, readBakaList, startLogin, takeBack, trackersNow, type Finish } from './trackers';
import { failedWords, nameError, SITE_NAMES } from './words';
import './lists.css';

/** The list last brought in on this device, to bring in again. */
const LAST = 'breader.import.last.v1';

interface Last {
  tracker: SyncTracker;
  user: string;
}

function readLast(): Last {
  const last = readLocal<Partial<Last>>(LAST, {});
  let tracker: SyncTracker = 'anilist';
  if (last.tracker && SYNC_TRACKERS.includes(last.tracker)) tracker = last.tracker;
  let user = '';
  if (typeof last.user === 'string') user = last.user;
  return { tracker, user };
}

/** MangaBaka here: this server's app on it (null where it has none), and the library's login. */
interface Baka {
  client: string | null;
  link: TrackerLinkView | null;
}

interface Props {
  /** The library on the server first: a MangaBaka login is kept for a library. */
  ready: () => Promise<void>;
  onClose: () => void;
  /** The list's first lot read: the dialog closes and the shelf fills, the rest coming in as it does. */
  onList: (tracker: SyncTracker, lots: ListLots) => void;
}

/** The MangaBaka user linked here, while the login works; null otherwise. */
function linkedUser(baka: Baka | null): string | null {
  const link = baka?.link;
  if (!link || link.broken) return null;
  return link.user;
}

/**
 * The list to bring in: AniList's and MyAnimeList's by user name, whole; MangaBaka's by the login
 * linked here, a page at a time. Null when it has no manga.
 */
async function listOf(tracker: SyncTracker, user: string): Promise<ListLots | null> {
  if (tracker === 'mangabaka') return readBakaList();
  const entries = await lists.read(tracker, user);
  if (entries.length === 0) return null;
  return lotOf(entries);
}

/**
 * Bring in a reader's list: a public AniList or MyAnimeList list by their user name, with no login,
 * or the list of their MangaBaka account, linked here first (Link) or in Settings, Connect Trackers.
 */
export function ImportList({ ready, onClose, onList }: Props) {
  // Back from MangaBaka's login started here: MangaBaka is picked.
  const [tracker, setTracker] = useState<SyncTracker>(() => backSite() ?? readLast().tracker);
  const [user, setUser] = useState(() => readLast().user);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** MangaBaka's link, once asked; null till then. */
  const [baka, setBaka] = useState<Baka | null>(null);
  /** On the way to MangaBaka's login, or finishing the one it sent back. */
  const [linking, setLinking] = useState(false);
  /** Closed while the list was being read: it isn't brought in after all. */
  const closed = useRef(false);
  /** Asking now: a second click before the button greys out asks nothing more. */
  const asking = useRef(false);
  /** Still open: answers coming after it closed change nothing. */
  const open = useRef(true);
  /** Held apart, so a new one each render doesn't ask again. */
  const readyNow = useRef(ready);
  readyNow.current = ready;
  /**
   * The login the site sent back, taken once, and its finishing: React runs the effect below
   * twice while developing, and the login must be sent once.
   */
  const back = useRef<Finish | 'refused' | null | undefined>(undefined);
  const finishing = useRef<Promise<TrackerLinkView> | null>(null);

  const close = () => {
    closed.current = true;
    onClose();
  };

  const loadBaka = useCallback(async () => {
    try {
      await readyNow.current();
      const now = await trackersNow();
      if (!open.current) return;
      const link = now.links.find((l) => l.tracker === 'mangabaka') ?? null;
      setBaka({ client: now.clients.mangabaka, link });
    } catch (e) {
      if (open.current) setError(failedWords(e));
    }
  }, []);

  useEffect(() => {
    open.current = true;
    if (back.current === undefined) back.current = takeBack();
    const login = back.current;
    if (login === null || login === 'refused') return () => { open.current = false; };
    setLinking(true);
    finishing.current ??= readyNow.current().then(() => finishLogin(login));
    finishing.current
      .catch((e: unknown) => { if (open.current) setError(failedWords(e)); })
      .finally(() => {
        if (!open.current) return;
        setLinking(false);
        setBaka(null);
      });
    return () => { open.current = false; };
  }, []);

  // MangaBaka picked: whether it's linked here is asked, again after each change to it.
  const onBaka = tracker === 'mangabaka';
  useEffect(() => {
    if (onBaka && baka === null && !linking) void loadBaka();
  }, [onBaka, baka, linking, loadBaka]);

  // Back from MangaBaka's page without logging in, a browser may show this as it was left: still linking.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) setLinking(false);
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  const name = user.trim();
  const bakaUser = linkedUser(baka);
  let canRead = TRACKER_USER.test(name);
  if (onBaka) canRead = bakaUser !== null;
  if (busy || linking) canRead = false;
  let typed: string | null = null;
  if (!onBaka) typed = nameError(user);
  if (onBaka && baka !== null && baka.client === null) typed = 'This server can’t link MangaBaka.';

  const read = async () => {
    if (!canRead || asking.current) return;
    asking.current = true;
    setBusy(true);
    setError(null);
    try {
      const lots = await listOf(tracker, name);
      asking.current = false;
      if (closed.current) return;
      if (lots === null) {
        setError('That list has no manga.');
        setBusy(false);
        return;
      }
      writeLocal(LAST, { tracker, user: name });
      onList(tracker, lots);
    } catch (e) {
      asking.current = false;
      if (closed.current) return;
      // MangaBaka took the login back: Link again.
      if (e instanceof ApiError && e.code === 'tracker_unlinked') setBaka(null);
      setError(failedWords(e));
      setBusy(false);
    }
  };

  const link = async () => {
    const client = baka?.client;
    if (!client || linking) return;
    setLinking(true);
    setError(null);
    try {
      await startLogin('mangabaka', client, 'import');
    } catch (e) {
      if (!open.current) return;
      setLinking(false);
      setError(failedWords(e));
    }
  };

  const shown = error ?? typed;

  const pick = (t: SyncTracker) => {
    setTracker(t);
    setError(null);
  };
  /** The arrows move between the sites as in any radio group, and focus goes with the pick. */
  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    let step = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') step = 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') step = -1;
    if (step === 0) return;
    e.preventDefault();
    const at = SYNC_TRACKERS.indexOf(tracker);
    const next = SYNC_TRACKERS[(at + step + SYNC_TRACKERS.length) % SYNC_TRACKERS.length];
    pick(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-site="${next}"]`)?.focus();
  };

  let action = (
    <button type="button" className="btn btn-primary" disabled={!canRead} onClick={() => void read()}>
      {busy ? 'Reading…' : 'Import'}
    </button>
  );
  if (onBaka && baka !== null && bakaUser === null) {
    action = (
      <button type="button" className="btn btn-primary" disabled={!baka.client || linking} onClick={() => void link()}>
        {linking ? 'Linking…' : 'Link'}
      </button>
    );
  }

  let field = (
    <>
      <label className="add-label" htmlFor="il-user">{`${SITE_NAMES[tracker]} user name`}</label>
      <input
        id="il-user"
        className="add-input"
        value={user}
        autoFocus
        maxLength={40}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        disabled={busy}
        onChange={(e) => { setUser(e.target.value); setError(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') void read(); }}
      />
    </>
  );
  if (onBaka) {
    // Still asking: an empty box, so nothing jumps.
    let account = <output className="add-input il-account" aria-busy="true" />;
    if (baka !== null) account = <output className="add-input il-account il-none">Not linked</output>;
    if (bakaUser !== null) account = <output className="add-input il-account">{bakaUser}</output>;
    field = (
      <>
        <p className="add-label">MangaBaka account</p>
        {account}
      </>
    );
  }

  return (
    <Modal title="Import list" onClose={close} width={420} className="il">
      <div className="il-sites" role="radiogroup" aria-label="From" onKeyDown={arrows}>
        {SYNC_TRACKERS.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            data-site={t}
            aria-checked={tracker === t}
            tabIndex={tracker === t ? 0 : -1}
            className="il-site"
            disabled={busy || linking}
            onClick={() => pick(t)}
          >
            {SITE_NAMES[t]}
          </button>
        ))}
      </div>
      {field}
      <div className="il-foot">
        {shown && <p className="il-error" role="alert">{shown}</p>}
      </div>
      <div className="il-actions">
        <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
        {action}
      </div>
    </Modal>
  );
}
