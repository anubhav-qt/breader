import { useEffect, useRef, useState } from 'react';
import type { ExtensionCard } from '@breader/shared/extensions';
import { IconCheck, IconSliders } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { Ring } from '../../components/Ring';
import { langName } from '../../lib/mangadex';
import { askableFor, askSource, byName, forAdult, messageOf, pickSource, readSources, readStore, useSources } from './sources';
import '../add/addTo.css';
import './manga.css';

/** The longest name typed to ask for one. */
const MOST_NAME = 80;

/** Browse's Sources button, at the end of the search box: how many of its own the library added. */
export function SourcesButton({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" className="mdx-sources" aria-haspopup="dialog" onClick={onOpen}>
      <IconSliders />
      <span className="mdx-sources-word">Sources</span>
      {count > 0 && <span className="mdx-sources-n">{`${count}`}</span>}
    </button>
  );
}

/** A source's first letter, in place of an icon. */
function letterOf(name: string): string {
  const first = name.trim().charAt(0);
  if (first === '') return '?';
  return first.toUpperCase();
}

/** A store extension's name, with its language when it's for one other than English. */
function offeredName(card: ExtensionCard): string {
  if (card.lang === 'en' || card.lang === 'all') return card.name;
  return `${card.name} · ${langName(card.lang)}`;
}

interface Props {
  /** Browse's 18+: 18+ sources show only with it on. */
  adult: boolean;
  /** A library on the server, made quietly if there's none. */
  onLibrary: () => Promise<void>;
  onClose: () => void;
}

/**
 * The library's own sources: every approved one, ticked when the library added it. A tick adds it
 * at once, an untick drops it. At the foot, a store extension's whole name asks the owner for it,
 * and it shows in the list as Requested.
 */
export function SourcesWindow({ adult, onLibrary, onClose }: Props) {
  const sources = useSources();
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  // The same, at once: a second click before the next draw finds its row still going.
  const going = useRef(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<ExtensionCard | null>(null);
  const [storeItems, setStoreItems] = useState<ExtensionCard[] | null>(null);
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);

  /** The list, fresh: a reader with no library gets one first. */
  const load = () => {
    onLibrary().then(
      () => readSources(),
      () => readSources(),
    );
  };

  // As it opens: another device may have changed it.
  useEffect(() => {
    load();
    // Once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadStore = () => {
    if (storeItems) return;
    readStore().then(setStoreItems, (e) => setError(messageOf(e)));
  };

  const setBusyAt = (pkg: string, on: boolean) => {
    if (on) going.current.add(pkg);
    else going.current.delete(pkg);
    setBusy((b) => {
      const next = new Set(b);
      if (on) next.add(pkg);
      else next.delete(pkg);
      return next;
    });
  };

  const flip = async (card: ExtensionCard, on: boolean) => {
    if (going.current.has(card.pkg)) return;
    setBusyAt(card.pkg, true);
    setError(null);
    try {
      await pickSource(card.pkg, !on);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusyAt(card.pkg, false);
    }
  };

  let asked: ExtensionCard[] = [];
  if (sources.state === 'ready') asked = sources.list.asked;
  const found = askableFor(storeItems ?? [], typed, asked, adult, picked);

  const ask = async () => {
    const card = found.match;
    if (!card || askingNow.current) return;
    askingNow.current = true;
    setAsking(true);
    setError(null);
    try {
      await askSource(card);
      setTyped('');
      setPicked(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      askingNow.current = false;
      setAsking(false);
    }
  };

  const pick = (card: ExtensionCard) => {
    setTyped(card.name);
    setPicked(card);
    setError(null);
  };

  let body = null;
  if (sources.state === 'loading') {
    body = <div className="srcs-wait"><Ring size={22} /></div>;
  } else if (sources.state === 'failed') {
    body = (
      <div className="srcs-failed">
        <p className="at-error" role="alert">{sources.message}</p>
        <button type="button" className="btn btn-quiet" onClick={load}>Try again</button>
      </div>
    );
  } else {
    const mine = new Set(sources.list.mine);
    body = (
      <div className="at-list">
        {byName(forAdult(sources.list.approved, adult)).map((card) => {
          const on = mine.has(card.pkg);
          return (
            <button
              key={card.pkg}
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-busy={busy.has(card.pkg) || undefined}
              className="at-row"
              onClick={() => void flip(card, on)}
            >
              <span className="at-icon srcs-letter">{letterOf(card.name)}</span>
              <span className="srcs-name">
                <span className="at-name">{card.name}</span>
                {card.adult && <span className="srcs-adult">18+</span>}
              </span>
              <span className="at-box">{on && <IconCheck />}</span>
            </button>
          );
        })}
        {byName(forAdult(sources.list.asked, adult)).map((card) => (
          <div key={card.pkg} className="at-row srcs-asked">
            <span className="at-icon srcs-letter">{letterOf(card.name)}</span>
            <span className="at-name">{card.name}</span>
            <span className="srcs-tag">Requested</span>
          </div>
        ))}
      </div>
    );
  }

  let requestLook = 'btn-quiet';
  if (found.match) requestLook = 'btn-primary';

  return (
    <Modal title="Sources" onClose={onClose} width={420} className="at srcs">
      {body}
      {sources.state !== 'failed' && (
        <form className="srcs-ask" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <div className="at-new">
            <input
              value={typed}
              maxLength={MOST_NAME}
              placeholder="Request a Source"
              aria-label="Request a Source"
              autoComplete="off"
              spellCheck={false}
              onFocus={loadStore}
              onChange={(e) => { setTyped(e.target.value); setError(null); }}
            />
            <button type="submit" className={`btn ${requestLook}`} disabled={!found.match || asking}>Request</button>
          </div>
          {found.offered.length > 0 && (
            <div className="srcs-offered" role="group" aria-label="Sources to request">
              {found.offered.map((card) => (
                <button key={card.pkg} type="button" className="srcs-offer" onClick={() => pick(card)}>{offeredName(card)}</button>
              ))}
            </div>
          )}
        </form>
      )}
      {error && <p className="at-error" role="alert">{error}</p>}
    </Modal>
  );
}
