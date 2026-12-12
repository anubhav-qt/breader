import { useEffect, useRef, useState, type RefObject } from 'react';
import { COPY_DOWN, SWAP_COPY, toTell } from '../../books/down';
import { remoteOf } from '../../books/remote';
import type { BookRecord, LoadedBook, Position } from '../../books/types';
import type { ToastMessage } from '../../components/Toast';

/*
 * A series whose copy stopped answering while it's read (books/down.ts): its next best copy takes its
 * place where the reader is, with no loader (SWAP_COPY, App.tsx), and says so once, in the reader's toast.
 */

/** The toast's id, apart from the reader's other toasts. */
const TOAST_ID = 2;

/** Moves the series on to its next best copy when its own goes down; the toast saying so, or null. */
export function useCopyDown(book: LoadedBook, record: BookRecord, here: RefObject<Position | null>): [ToastMessage | null, () => void] {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const moved = useRef(false);

  useEffect(() => {
    moved.current = false;
    if (book.kind !== 'manga') return;
    const instead = book.remote?.instead;
    if (!instead || !book.remote) return;
    if (!toTell(record.id, instead)) return;
    setToast({ id: TOAST_ID, text: `${instead} isn’t responding, switched to ${book.remote.name}`, thin: true });
  }, [book, record.id]);

  useEffect(() => {
    const key = remoteOf(record.url)?.key;
    if (!key) return;
    const onDown = (e: Event) => {
      const said = (e as CustomEvent<{ key?: string }>).detail?.key;
      if (said !== key || moved.current) return;
      const pos = here.current;
      if (!pos) return;
      moved.current = true;
      window.dispatchEvent(new CustomEvent(SWAP_COPY, { detail: { pos } }));
    };
    window.addEventListener(COPY_DOWN, onDown);
    return () => window.removeEventListener(COPY_DOWN, onDown);
  }, [record.url, here]);

  return [toast, () => setToast(null)];
}
