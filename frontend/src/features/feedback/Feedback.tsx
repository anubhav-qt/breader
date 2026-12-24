import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FEEDBACK_CHARS } from '@breader/shared/feedback';
import { BigPicture } from '../../components/BigPicture';
import { IconClose, IconPlus } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { addPictures, allPictures, changeDraft, removePicture, useDraft, type Picture } from './draft';
import { KINDS, PICKS, withPick, type Kind } from './picks';
import { pasted } from './pictures';
import { QuickPick } from './QuickPick';
import { canSend, sendDraft } from './send';
import { land } from './shutter';
import './feedback.css';

/**
 * Asking for a feature or reporting a bug, in words, pictures or both, read on the admin page.
 * Opened from settings and What's new, and by the camera button, which brings a picture of the page.
 */
export function Feedback({ onClose, onSent }: { onClose: () => void; onSent: () => void }) {
  const state = useDraft();
  const { draft, sending, error } = state;
  const over = useDropAndPaste();
  // On a touch screen the keyboard waits for a tap in the box.
  const [types] = useState(() => !window.matchMedia('(hover: none)').matches);
  const length = draft.body.trim().length;
  const hint = KINDS.find((k) => k.kind === draft.kind)!.hint;

  const send = async () => {
    if (await sendDraft()) onSent();
  };

  let box = 'fb-box';
  if (over) box += ' is-over';

  return (
    <Modal title="Request Feature / Report Bug" head={<Kinds kind={draft.kind} disabled={sending} />} onClose={onClose} width={460} className="fb">
      <div className={box}>
        <textarea
          className="fb-text"
          aria-label={hint}
          placeholder={hint}
          autoFocus={types}
          readOnly={sending}
          value={draft.body}
          maxLength={FEEDBACK_CHARS + 200}
          onChange={(e) => changeDraft({ body: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(); }}
        />
        <Pictures pictures={allPictures(draft)} shot={draft.shot} disabled={sending} />
      </div>
      {error && <p className="fb-error" role="alert">{error}</p>}
      {length > FEEDBACK_CHARS * 0.8 && (
        <p className={length > FEEDBACK_CHARS ? 'fb-count is-over' : 'fb-count'}>{`${length} / ${FEEDBACK_CHARS}`}</p>
      )}
      <div className="fb-picks">
        {PICKS[draft.kind].map((pick) => (
          <QuickPick
            key={pick.key}
            pick={pick}
            value={draft.picks[pick.key]}
            disabled={sending}
            onPick={(value) => changeDraft({ picks: withPick(draft.picks, pick.key, value) })}
          />
        ))}
      </div>
      <div className="fb-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!canSend(state)} onClick={() => void send()}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </Modal>
  );
}

function Kinds({ kind, disabled }: { kind: Kind; disabled: boolean }) {
  return (
    <div className="fb-kinds" role="radiogroup" aria-label="What is it?">
      {KINDS.map((k) => (
        <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} disabled={disabled} className="fb-kind" onClick={() => changeDraft({ kind: k.kind })}>
          {k.label}
        </button>
      ))}
    </div>
  );
}

/** The pictures under the words, the screenshot first, and the + that adds more from the device. */
function Pictures({ pictures, shot, disabled }: { pictures: Picture[]; shot: Picture | null; disabled: boolean }) {
  const files = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [large, setLarge] = useState<Picture | null>(null);

  // The cross goes with its picture: the keyboard stays beside it.
  const remove = (picture: Picture) => {
    removePicture(picture.id);
    add.current?.focus({ preventScroll: true });
  };

  return (
    <div className="fb-pics">
      {pictures.map((p) => (
        <Thumb key={p.id} picture={p} name={p === shot ? 'Screenshot' : 'Picture'} disabled={disabled} onLarge={() => setLarge(p)} onRemove={() => remove(p)} />
      ))}
      <button ref={add} type="button" className="fb-add" aria-label="Add pictures" title="Add pictures" disabled={disabled} onClick={() => files.current?.click()}>
        <IconPlus />
      </button>
      <input
        ref={files}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          void addPictures([...(e.target.files ?? [])]);
          // The same one can be added again after it's taken off.
          e.target.value = '';
        }}
      />
      {large && <BigPicture url={large.url} onClose={() => setLarge(null)} />}
    </div>
  );
}

interface ThumbProps {
  picture: Picture;
  name: string;
  disabled: boolean;
  onLarge: () => void;
  onRemove: () => void;
}

function Thumb({ picture, name, disabled, onLarge, onRemove }: ThumbProps) {
  const img = useRef<HTMLImageElement>(null);
  // A screenshot just taken flies in from the page.
  useLayoutEffect(() => { void land(img.current!); }, []);
  return (
    <div className="fb-pic">
      <button type="button" className="fb-thumb" aria-label={name} onClick={onLarge}>
        <img ref={img} src={picture.url} alt="" />
      </button>
      <button type="button" className="fb-x" aria-label={`Remove ${name.toLowerCase()}`} disabled={disabled} onClick={onRemove}>
        <IconClose />
      </button>
    </div>
  );
}

/** Pictures pasted or dropped anywhere while the dialog is open are added. True while one is held over it. */
function useDropAndPaste(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    // Off the window altogether, not from one part of it to the next.
    const onLeave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false); };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(false);
      void addPictures([...e.dataTransfer!.files]);
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = pasted(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void addPictures(files);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, []);
  return over;
}
