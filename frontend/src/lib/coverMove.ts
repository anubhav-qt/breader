import { nextMangaServer } from './api';

/** `list` (a picture's src or srcset) with every address on server `from` moved to server `to`. */
export function movedList(list: string, from: string, to: string): string {
  return list.split(`${from}/`).join(`${to}/`);
}

/**
 * A manga picture that failed to load: loads it from the next server when its own is away, the
 * same way a manga request moves on (lib/api.ts). Once from each server, so it never goes round.
 * Says whether it moved.
 */
export async function moveCover(img: HTMLImageElement): Promise<boolean> {
  const failed = img.currentSrc || img.src;
  const move = await nextMangaServer(failed);
  if (move === null) return false;
  const tried = (img.dataset.triedOn ?? '').split(' ').filter((s) => s !== '');
  tried.push(move.from);
  if (tried.includes(move.to)) return false;
  img.dataset.triedOn = tried.join(' ');
  if (img.srcset) img.srcset = movedList(img.srcset, move.from, move.to);
  img.src = movedList(img.src, move.from, move.to);
  return true;
}

/** onError for a manga picture with nothing else to show instead. */
export function onCoverError(e: { currentTarget: HTMLImageElement }) {
  void moveCover(e.currentTarget);
}

/** onError for a picture that shows something else instead: `broken` once it can't move on. */
export function coverErrorOr(broken: () => void) {
  return (e: { currentTarget: HTMLImageElement }) => {
    void moveCover(e.currentTarget).then((moved) => {
      if (!moved) broken();
    });
  };
}
