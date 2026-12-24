import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './big-picture.css';

/** A picture as large as the screen allows, over everything. A tap anywhere, Escape or Enter closes it. */
export function BigPicture({ url, onClose }: { url: string; onClose: () => void }) {
  const [prev] = useState(() => document.activeElement as HTMLElement | null);
  const close = useRef<HTMLButtonElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    close.current?.focus();
    // Before the dialog and the page under it, so Escape closes the picture alone and Tab stays here.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Tab') e.preventDefault();
      if (e.key === 'Escape') latest.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
  }, [prev]);

  return createPortal(
    <div className="big-pic" role="dialog" aria-modal="true" aria-label="Picture" onClick={onClose}>
      <img src={url} alt="" />
      <button ref={close} type="button" className="sr-only">Close</button>
    </div>,
    document.body,
  );
}
