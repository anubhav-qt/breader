import { useEffect, type RefObject } from 'react';

/**
 * A field opened by a button and closed with the focus still in it (Enter or Escape on a new name)
 * gives the focus back to that button, so Tab carries on from there. Left alone where it went on.
 */
export function useFocusBack(open: boolean, button: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    return () => {
      if (document.activeElement !== document.body) return;
      // eslint-disable-next-line react-hooks/exhaustive-deps
      button.current?.focus({ preventScroll: true });
    };
  }, [open, button]);
}
