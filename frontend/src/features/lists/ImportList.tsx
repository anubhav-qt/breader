import { useRef, useState, type KeyboardEvent } from 'react';
import { TRACKER_USER, TRACKERS, type ListEntry, type Tracker } from '@breader/shared/manga';
import { Modal } from '../../components/Modal';
import { lists } from '../../lib/mangadex';
import { readLocal, writeLocal } from '../../lib/store';
import '../add/add.css';
import { nameError } from './words';
import './lists.css';

/** The list last brought in on this device, to bring in again. */
const LAST = 'breader.import.last.v1';

const NAMES: Record<Tracker, string> = { anilist: 'AniList', mal: 'MyAnimeList' };

interface Last {
  tracker: Tracker;
  user: string;
}

function readLast(): Last {
  const last = readLocal<Partial<Last>>(LAST, {});
  let tracker: Tracker = 'anilist';
  if (last.tracker && TRACKERS.includes(last.tracker)) tracker = last.tracker;
  let user = '';
  if (typeof last.user === 'string') user = last.user;
  return { tracker, user };
}

interface Props {
  onClose: () => void;
  /** The list read: the dialog closes and the shelf fills. */
  onList: (tracker: Tracker, entries: ListEntry[]) => void;
}

/** Bring in a reader's public AniList or MyAnimeList list by their user name: no login. */
export function ImportList({ onClose, onList }: Props) {
  const [tracker, setTracker] = useState<Tracker>(() => readLast().tracker);
  const [user, setUser] = useState(() => readLast().user);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Closed while the list was being read: it isn't brought in after all. */
  const closed = useRef(false);
  /** Asking now: a second click before the button greys out asks nothing more. */
  const asking = useRef(false);
  const close = () => {
    closed.current = true;
    onClose();
  };
  const name = user.trim();
  const typed = nameError(user);
  const ready = TRACKER_USER.test(name) && !busy;

  const read = async () => {
    if (!ready || asking.current) return;
    asking.current = true;
    setBusy(true);
    setError(null);
    try {
      const entries = await lists.read(tracker, name);
      asking.current = false;
      if (closed.current) return;
      if (entries.length === 0) {
        setError('That list has no manga.');
        setBusy(false);
        return;
      }
      writeLocal(LAST, { tracker, user: name });
      onList(tracker, entries);
    } catch (e) {
      asking.current = false;
      if (closed.current) return;
      setError(e instanceof Error ? e.message : 'Breader couldn’t read that list.');
      setBusy(false);
    }
  };

  const shown = error ?? typed;

  const pick = (t: Tracker) => {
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
    const at = TRACKERS.indexOf(tracker);
    const next = TRACKERS[(at + step + TRACKERS.length) % TRACKERS.length];
    pick(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-site="${next}"]`)?.focus();
  };

  return (
    <Modal title="Import list" onClose={close} width={420} className="il">
      <div className="il-sites" role="radiogroup" aria-label="From" onKeyDown={arrows}>
        {TRACKERS.map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            data-site={t}
            aria-checked={tracker === t}
            tabIndex={tracker === t ? 0 : -1}
            className="il-site"
            disabled={busy}
            onClick={() => pick(t)}
          >
            {NAMES[t]}
          </button>
        ))}
      </div>
      <label className="add-label" htmlFor="il-user">{`${NAMES[tracker]} user name`}</label>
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
      <div className="il-foot">
        {shown && <p className="il-error" role="alert">{shown}</p>}
      </div>
      <div className="il-actions">
        <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void read()}>
          {busy ? 'Reading…' : 'Import'}
        </button>
      </div>
    </Modal>
  );
}
