import { useCallback, useLayoutEffect, useState } from 'react';

/** Live content width of an element, from when it's first shown (it may not be at first). */
export function useElementWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  const ref = useCallback((node: T | null) => setEl(node), []);
  useLayoutEffect(() => {
    if (!el) return;
    // Hidden (in the library tab not showing), it keeps its width, to come back as it was.
    const read = () => { if (el.getClientRects().length) setWidth(el.clientWidth); };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, [el]);
  return [ref, width] as const;
}
