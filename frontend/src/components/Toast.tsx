import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { springs } from '../lib/springs';
import { IconClose } from './icons';
import { isKeyFor, namesOf, useBindings } from '../features/keys/bindings';

export interface ToastMessage {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
  /** A second choice, after the action, on a message that stays. */
  also?: { label: string; run: () => void; title?: string };
  /** Move focus to the action, when the change was made from the keyboard. */
  focus?: boolean;
  /** Stays until the reader picks the action or closes it. */
  stay?: boolean;
  /** One thin strip, for a quiet word that needs no answer. */
  thin?: boolean;
  /** How long it shows, when that isn't the usual. */
  ms?: number;
  /** The longest it may say (a count at 3 digits): its width is kept for that, on one line. */
  room?: string;
  /** Offers Check: it goes as Check opens, and once nothing is left to check. */
  check?: boolean;
}

const SHOW_MS = 2600;
const ACTION_MS = 6000;

export function Toast({ toast, onDone, className }: { toast: ToastMessage | null; onDone: (id: number) => void; className?: string }) {
  return (
    <div className={`toast-host${className ? ` ${className}` : ''}`} aria-live="polite">
      <AnimatePresence>
        {toast && <ToastItem key={toast.id} toast={toast} onDone={onDone} />}
      </AnimatePresence>
    </div>
  );
}

/**
 * A message with an action stays longer, and doesn't go while the pointer or focus is on it.
 * Its action also runs on Undo's keys (⌘Z or Ctrl+Z, unless the reader changed them), unless a
 * text field is being edited. One that stays has a
 * close button instead, and its action isn't an undo.
 */
function ToastItem({ toast, onDone }: { toast: ToastMessage; onDone: (id: number) => void }) {
  const [held, setHeld] = useState(false);
  const { id, action, stay, ms } = toast;
  const bindings = useBindings();
  const undoKey = namesOf(bindings, 'undo')[0];

  useEffect(() => {
    if (held || stay) return;
    let wait = SHOW_MS;
    if (action) wait = ACTION_MS;
    if (ms) wait = ms;
    const t = window.setTimeout(() => onDone(id), wait);
    return () => window.clearTimeout(t);
  }, [held, stay, id, action, ms, onDone]);

  useEffect(() => {
    if (!action || stay) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isKeyFor(e, 'undo')) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      action.run();
      onDone(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [action, stay, id, onDone]);

  // A message that stays keeps its choices together, so on a narrow screen they go under it as one.
  const choices = (
    <>
      {action && (
        <button
          type="button"
          className="toast-action"
          autoFocus={toast.focus}
          title={stay ? undefined : undoKey}
          onClick={() => { action.run(); onDone(id); }}
        >
          {action.label}
        </button>
      )}
      {stay && toast.also && (
        <button type="button" className="toast-action" title={toast.also.title} onClick={() => { toast.also!.run(); onDone(id); }}>
          {toast.also.label}
        </button>
      )}
      {stay && (
        <button type="button" className="toast-close" aria-label="Close" onClick={() => onDone(id)}>
          <IconClose width={14} height={14} />
        </button>
      )}
    </>
  );

  let text = <span className="toast-text">{toast.text}</span>;
  if (toast.room) {
    text = (
      <span className="toast-text has-room">
        <span>{toast.text}</span>
        <span className="toast-room" aria-hidden="true">{toast.room}</span>
      </span>
    );
  }

  return (
    <motion.div
      className={`toast${action ? ' has-action' : ''}${stay ? ' is-stay' : ''}${toast.thin ? ' is-thin' : ''}`}
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, transition: { duration: 0.15 } }}
      transition={springs.snappy}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {text}
      {stay ? <span className="toast-choices">{choices}</span> : choices}
    </motion.div>
  );
}
