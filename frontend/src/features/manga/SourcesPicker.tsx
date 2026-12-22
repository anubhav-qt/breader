import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { MOST_LANGUAGE_NAME, type ExtensionCard, type ExtensionsAnswer } from '@breader/shared/extensions';
import { IconCaret, IconCheck, IconSliders } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { RequestedTag, RequestField } from '../../components/Request';
import { Ring } from '../../components/Ring';
import { keepAsking, type Failed } from '../../lib/keepTrying';
import { langName } from '../../lib/mangadex';
import { askableFor, askLanguage, askSource, byName, firstThenByName, isLastOn, isOn, lookOf, messageOf, orderOnce, pickSource, readSources, readStore, shownOf, sourcesNow, useSources } from './sources';
import { canAskLang, inLangs, keepLangs, langsOf, pickedLangs, pickedName, sourceLangName, useKeptLangs, withLang } from './sourceLangs';
import '../add/addTo.css';
import '../gallery/groups.css';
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

/** Said under the last ticked source when the reader tries to untick it. */
const LAST_ONE = 'At least one source must be selected.';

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
  /** A library on the server, made quietly if there's none. */
  onLibrary: () => Promise<void>;
  onClose: () => void;
}

/**
 * One source, with its tick. grey: for a language not picked, never asked, its tick dimmed; it still
 * ticks and unticks. last: the reader tried to untick the last one ticked. Its name names
 * the tick, and the red line under it describes it, so the line isn't read as part of the name.
 */
function SourceRow({ card, on, grey, busy, last, onFlip }: { card: ExtensionCard; on: boolean; grey: boolean; busy: boolean; last: boolean; onFlip: () => void }) {
  const id = useId();
  const nameId = `${id}-name`;
  const adultId = `${id}-adult`;
  const saidId = `${id}-said`;
  let labelledBy = nameId;
  if (card.adult) labelledBy = `${nameId} ${adultId}`;
  let look = 'at-row';
  if (grey) look = 'at-row srcs-grey';
  if (last) look = 'at-row srcs-last';
  let describedBy: string | undefined;
  if (last) describedBy = saidId;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-busy={busy || undefined}
      aria-invalid={last || undefined}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={look}
      onClick={onFlip}
    >
      <span className="at-icon srcs-letter" aria-hidden="true">{letterOf(card.name)}</span>
      <span className="srcs-name">
        <span className="at-name" id={nameId}>{card.name}</span>
        {card.adult && <span className="srcs-adult" id={adultId}>18+</span>}
      </span>
      <span className="at-box">{on && <IconCheck />}</span>
      {last && <span className="srcs-last-said" id={saidId} role="alert">{LAST_ONE}</span>}
    </button>
  );
}

/**
 * The languages the window lists and a search asks, in the library's dropdown look: one or more
 * ticked, kept on this device. It stays open while languages are ticked, until a tap outside it or
 * Escape. At its foot, a language's name asks the owner for it, and it shows as Requested.
 */
function LanguagePick({ list, langs, onError }: { list: ExtensionsAnswer; langs: string[]; onError: (message: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const all = langsOf(list);
  const asked = list.askedLangs;
  const canAsk = canAskLang(typed, all, asked);

  // A tap anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open]);

  // Opened, its first language takes the focus, so the arrows start there.
  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
  }, [open]);

  // A double click opens it once: its second click would only close it again.
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    setOpen(!open);
  };

  // Escape closes the menu alone, not the window, and goes back to its button.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    if (!open) return;
    e.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };

  // The arrows go from language to language; the field keeps its own keys.
  const onArrow = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="checkbox"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % items.length;
    if (e.key === 'ArrowUp') to = (at - 1 + items.length) % items.length;
    if (e.key === 'Home') to = 0;
    if (e.key === 'End') to = items.length - 1;
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  };

  const ask = async () => {
    if (!canAsk || askingNow.current) return;
    askingNow.current = true;
    setAsking(true);
    onError(null);
    try {
      await askLanguage(typed);
      setTyped('');
    } catch (e) {
      onError(messageOf(e));
    } finally {
      askingNow.current = false;
      setAsking(false);
    }
  };

  let controls: string | undefined;
  if (open) controls = menuId;
  return (
    <div className="groups-pick srcs-langs" ref={wrap} onKeyDown={onKey}>
      <button ref={button} type="button" className="groups-drop" aria-haspopup="true" aria-expanded={open} aria-controls={controls} onClick={toggle}>
        <span className="groups-name">{pickedName(langs)}</span>
        <IconCaret aria-hidden="true" />
      </button>
      {open && (
        <div ref={menu} id={menuId} className="groups-menu srcs-langs-menu" role="group" aria-label="Languages">
          <div className="srcs-langs-list" onKeyDown={onArrow}>
            {all.map((lang) => {
              const on = langs.includes(lang);
              return (
                <button key={lang} type="button" role="checkbox" aria-checked={on} tabIndex={-1} className="groups-item" onClick={() => keepLangs(withLang(langs, lang))}>
                  <span>{sourceLangName(lang)}</span>
                  {on && <IconCheck aria-hidden="true" />}
                </button>
              );
            })}
            {asked.map((name) => (
              <div key={name} className="groups-item srcs-lang-asked">
                <span>{name}</span>
                <RequestedTag />
              </div>
            ))}
          </div>
          <RequestField
            label="Request a Language"
            value={typed}
            maxLength={MOST_LANGUAGE_NAME}
            canAsk={canAsk}
            asking={asking}
            onChange={(value) => { setTyped(value); onError(null); }}
            onAsk={() => void ask()}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The library's sources: Breader's Default Sources on top, ticked until turned off, then every
 * approved one, ticked when the library added it: those ticked as the fresh list says first, so a
 * tick or an untick moves a row only the next time it opens. Rows wait for that list. A tick adds it at once, an untick drops it, but
 * never the last one ticked. Over the list, the languages picked (LanguagePick): only sources for
 * them show, but for every language's and those the library ticked as its own. At the foot, a store
 * extension's whole name asks the owner for it, and it shows in the list as Requested. A source
 * marked 18+ shows with 18+ off too: only its series marked 18+ hide.
 */
export function SourcesWindow({ onLibrary, onClose }: Props) {
  const sources = useSources();
  const keptLangs = useKeptLangs();
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  // The same, at once: a second click before the next draw finds its row still going.
  const going = useRef(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  // The last one ticked, which the reader tried to untick: red only while it's still the last.
  const [lastTried, setLastTried] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<ExtensionCard | null>(null);
  const [storeItems, setStoreItems] = useState<ExtensionCard[] | null>(null);
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);
  // The library's own ticked as the fresh list says, once: they go first until the window closes.
  const [firstOnes, setFirstOnes] = useState<ReadonlySet<string> | null>(null);
  /** Why the list isn't here, while it isn't. */
  const [failed, setFailed] = useState<Failed | null>(null);

  /** The list, fresh: a reader with no library gets one first. Its order is fixed the first time. */
  const load = async () => {
    await onLibrary().catch(() => {});
    await readSources();
    const read = sourcesNow();
    if (read.state === 'failed') throw read.why;
    setFirstOnes(orderOnce);
  };

  // As it opens: another device may have changed it.
  useEffect(() => {
    return keepAsking(load, setFailed);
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
    if (on && sources.state === 'ready') {
      const langs = pickedLangs(keptLangs);
      if (isLastOn(sources.list, card.pkg, langs)) {
        setLastTried(card.pkg);
        return;
      }
    }
    setLastTried(null);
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
  const found = askableFor(storeItems ?? [], typed, asked, picked);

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

  // Rows wait for the fresh list (firstOnes), so none moves under the pointer once they show.
  let body = <div className="srcs-wait"><Ring size={22} /></div>;
  if (sources.state === 'failed' && failed) {
    body = (
      <div className="srcs-failed">
        <p className="at-error" role="alert">{failed.message}</p>
        {failed.trying && <Ring size={16} />}
      </div>
    );
  } else if (sources.state === 'ready' && firstOnes) {
    const list = sources.list;
    const langs = pickedLangs(keptLangs);
    const row = (card: ExtensionCard) => {
      const on = isOn(list, card.pkg);
      const grey = lookOf(list, card, langs, firstOnes) === 'grey';
      return (
        <SourceRow
          key={card.pkg}
          card={card}
          on={on}
          grey={grey}
          busy={busy.has(card.pkg)}
          last={lastTried === card.pkg && isLastOn(list, card.pkg, langs)}
          onFlip={() => void flip(card, on)}
        />
      );
    };
    // Those for the languages picked first, then the grey ones.
    const core = shownOf(list, list.core, langs, firstOnes);
    const defaults = [...core.live, ...core.grey];
    const own = shownOf(list, list.approved, langs, firstOnes);
    const asked = list.asked.filter((card) => inLangs(card, langs));
    body = (
      <>
      <div className="srcs-top">
        <LanguagePick list={list} langs={langs} onError={setError} />
      </div>
      <div className="at-list">
        {defaults.length > 0 && (
          <div className="srcs-defaults" role="group" aria-labelledby="srcs-defaults-name">
            <p id="srcs-defaults-name" className="srcs-defaults-name">Breader’s Default Sources</p>
            {defaults.map(row)}
          </div>
        )}
        {firstThenByName(own.live, firstOnes).map(row)}
        {byName(own.grey).map(row)}
        {byName(asked).map((card) => (
          <div key={card.pkg} className="at-row srcs-asked">
            <span className="at-icon srcs-letter">{letterOf(card.name)}</span>
            <span className="at-name">{card.name}</span>
            <RequestedTag />
          </div>
        ))}
      </div>
      </>
    );
  }

  return (
    <Modal title="Sources" onClose={onClose} width={420} className="at srcs">
      {body}
      {sources.state !== 'failed' && (
        <RequestField
          label="Request a Source"
          value={typed}
          maxLength={MOST_NAME}
          canAsk={found.match !== null}
          asking={asking}
          onFocus={loadStore}
          onChange={(value) => { setTyped(value); setError(null); }}
          onAsk={() => void ask()}
        >
          {found.offered.length > 0 && (
            <div className="srcs-offered" role="group" aria-label="Sources to request">
              {found.offered.map((card) => (
                <button key={card.pkg} type="button" className="srcs-offer" onClick={() => pick(card)}>{offeredName(card)}</button>
              ))}
            </div>
          )}
        </RequestField>
      )}
      {error && <p className="at-error" role="alert">{error}</p>}
    </Modal>
  );
}
