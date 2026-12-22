import { useEffect, type RefObject } from 'react';
import { whenInView } from '../lib/inView';
import { wantShelfCover } from './shelf';
import { wantCover, type ShelfItem } from './useLibrary';

/**
 * A card asks for its book's cover as it first comes near the screen: the reader's own from this
 * browser, someone's shared one from the server.
 */
export function useCover(ref: RefObject<HTMLElement | null>, book: Pick<ShelfItem, 'id' | 'source' | 'coverUrl'>) {
  const { id, source } = book;
  const wants = !book.coverUrl;
  useEffect(() => {
    const el = ref.current;
    if (!wants || !el) return;
    return whenInView(el, () => {
      if (source === 'shelf') wantShelfCover(id);
      else wantCover(id);
    });
  }, [ref, wants, id, source]);
}
