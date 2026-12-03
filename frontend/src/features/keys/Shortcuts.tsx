import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Modal } from '../../components/Modal';
import {
  GROUPS, SHORTCUTS, andList, changeable, comboOf, isChanged, isMac, keyName, readBindings, refused, removeKey, resetAllKeys,
  resetKeys, setKey, shortcut, useBindings, type Held, type Shortcut, type ShortcutId,
} from './bindings';
import './shortcuts.css';

/*
 * Settings, Keyboard shortcuts: every shortcut, grouped where it works, the most used first. A key
 * clicked listens for the one to put in its place, + listens for one more, × takes one away. A key
 * another action has where both work is refused, and the line under it says which has it; the cap
 * keeps listening for another. Esc stops listening. Kept on this device (bindings.ts), and for the
 * account while logged in (account.ts).
 */

/** Which key is listening: the one at `at`, or a new one when `at` is -1. */
interface Listening { id: ShortcutId; at: number }
interface Note { id: ShortcutId; text: string; warn: boolean }

export function Shortcuts({ onClose }: { onClose: () => void }) {
  const bindings = useBindings();
  const [listening, setListening] = useState<Listening | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const body = useRef<HTMLDivElement>(null);
  // The key just pressed: its own key up mustn't press the key cap that has the focus.
  const pressed = useRef<string | null>(null);

  /** Puts the focus back on a key cap, the one before it when it's gone, or else the row's +. */
  const focusAfter = (id: ShortcutId, at: number) => {
    requestAnimationFrame(() => {
      const root = body.current;
      if (!root) return;
      const cap = root.querySelector<HTMLElement>(`[data-cap="${id}:${at}"]`);
      const before = root.querySelector<HTMLElement>(`[data-cap="${id}:${at - 1}"]`);
      const add = root.querySelector<HTMLElement>(`[data-add="${id}"]`);
      (cap ?? before ?? add)?.focus();
    });
  };

  useEffect(() => {
    if (!listening) return;
    const { id, at } = listening;
    const onKey = (e: KeyboardEvent) => {
      // Nothing else hears it: not the dialog's Esc, not a button's Enter, not the library's keys.
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (e.key === 'Escape') {
        setListening(null);
        focusAfter(id, at);
        return;
      }
      const combo = comboOf(e);
      if (!combo) return;
      // Its key up mustn't press a button either: Space would stop the listening cap.
      pressed.current = e.key;
      const why = refused(id, combo);
      if (why) {
        setNote({ id, text: why, warn: true });
        return;
      }
      const holders = setKey(id, at, combo);
      if (holders.length) {
        setNote({ id, text: hasIt(holders, combo), warn: true });
        return;
      }
      setListening(null);
      setNote(null);
      focusAfter(id, Math.max(0, keysIndex(id, combo)));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening]);

  // A key pressed while listening comes up after: held back once, so Space or Enter doesn't press
  // the key cap the focus is on.
  useEffect(() => {
    const onUp = (e: KeyboardEvent) => {
      if (pressed.current !== e.key) return;
      pressed.current = null;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keyup', onUp, true);
    return () => window.removeEventListener('keyup', onUp, true);
  }, []);

  const listen = (id: ShortcutId, at: number) => {
    setNote(null);
    setListening({ id, at });
  };

  const stop = () => setListening(null);

  const remove = (id: ShortcutId, at: number) => {
    setNote(null);
    removeKey(id, at);
    focusAfter(id, at);
  };

  const reset = (id: ShortcutId) => {
    stop();
    const held = resetKeys(id);
    if (held.length) setNote({ id, text: stayed(held), warn: false });
    else setNote(null);
    focusAfter(id, 0);
  };

  const anyChanged = SHORTCUTS.some((s) => isChanged(bindings, s.id));

  const row = (s: Shortcut) => {
    const keys = bindings[s.id];
    const own = listening?.id === s.id ? listening : null;
    const changed = isChanged(bindings, s.id);
    return (
      <div key={s.id} className={`ks-row${changed ? ' is-changed' : ''}`}>
        <span className="ks-name">
          <span>{s.name}</span>
          {changed && (
            <button type="button" className="login-link ks-reset" aria-label={`Reset ${s.name}`} onClick={() => reset(s.id)}>
              Reset
            </button>
          )}
        </span>
        <span className="ks-keys">
          {keys.map((k, i) => {
            const name = keyName(k);
            if (own?.at === i) return <ListenCap key={k} onStop={stop} />;
            return (
              <span key={k} className="ks-key">
                <button
                  type="button"
                  className="ks-cap"
                  data-cap={`${s.id}:${i}`}
                  aria-label={`${name}, for ${s.name}. Change it`}
                  onClick={() => listen(s.id, i)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
                    e.preventDefault();
                    remove(s.id, i);
                  }}
                >
                  <span>{name}</span>
                </button>
                <button type="button" className="ks-x" tabIndex={-1} aria-label={`Remove ${name} from ${s.name}`} onClick={() => remove(s.id, i)}>
                  <span aria-hidden="true">×</span>
                </button>
              </span>
            );
          })}
          {(s.fixed ?? []).map((f) => <kbd key={f} className="ks-cap is-fixed"><span>{f}</span></kbd>)}
          {!keys.length && !s.fixed && own?.at !== -1 && <span className="ks-none">No key</span>}
          {changeable(s.id) && own?.at === -1 && <ListenCap onStop={stop} />}
          {changeable(s.id) && own?.at !== -1 && (
            <button type="button" className="ks-cap ks-add" data-add={s.id} aria-label={`Add a key for ${s.name}`} onClick={() => listen(s.id, -1)}>
              <span aria-hidden="true">+</span>
            </button>
          )}
        </span>
        {note?.id === s.id && <span className={`ks-say${note.warn ? ' is-warn' : ''}`} role="status">{note.text}</span>}
      </div>
    );
  };

  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={560} className="ks">
      <p className="ks-tip">{`Hold Shift, Alt or ${MOD} while pressing a key to make a combo.`}</p>
      <div ref={body}>
        {GROUPS.map((g) => (
          <section key={g.id} className="ks-set" aria-labelledby={`ks-${g.id}`}>
            <h3 id={`ks-${g.id}`}>{g.title}</h3>
            {SHORTCUTS.filter((s) => s.group === g.id).map(row)}
          </section>
        ))}
      </div>
      {anyChanged && (
        <div className="ks-foot">
          <button type="button" className="login-link" onClick={() => { setNote(null); stop(); resetAllKeys(); }}>Reset all</button>
        </div>
      )}
    </Modal>
  );
}

const MOD = isMac ? 'Cmd' : 'Ctrl';

const namesOfAll = (ids: ShortcutId[]) => andList(ids.map((h) => shortcut(h).name));

/** The line a refused key gets: "Full screen already has F." */
function hasIt(holders: ShortcutId[], combo: string): string {
  const verb = holders.length > 1 ? 'have' : 'has';
  return `${namesOfAll(holders)} already ${verb} ${keyName(combo)}.`;
}

/** The line after Reset left keys where they are: "F stays with Next page." */
function stayed(held: Held[]): string {
  return held.map((h) => `${keyName(h.combo)} stays with ${namesOfAll(h.holders)}.`).join(' ');
}

/** Where a combo is in an action's keys, once it's set. */
function keysIndex(id: ShortcutId, combo: string): number {
  return readBindings()[id].indexOf(combo);
}

/**
 * The key cap that's listening: a click on it stops, and so does leaving it. The second click of
 * the double click that started it doesn't.
 */
function ListenCap({ onStop }: { onStop: () => void }) {
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 1) return;
    onStop();
  };
  return (
    <button type="button" className="ks-cap is-listening" aria-pressed="true" autoFocus onClick={onClick} onBlur={onStop}>
      <span>Press a key</span>
    </button>
  );
}
