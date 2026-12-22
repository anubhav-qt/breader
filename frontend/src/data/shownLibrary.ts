/*
 * The library Shared shows, kept for this tab alone, so a reload stays on it. A new tab opens at
 * the reader's default. Kept as 'own' or the library's id, never its token.
 */

const SHOWN = 'breader.shownLibrary';

/** What this tab last showed, or null: nothing kept, or a browser that keeps nothing. */
export function readShown(): string | null {
  try {
    return sessionStorage.getItem(SHOWN);
  } catch {
    return null;
  }
}

export function keepShown(library: string | null) {
  try {
    if (library === null) {
      sessionStorage.removeItem(SHOWN);
    } else {
      sessionStorage.setItem(SHOWN, library);
    }
  } catch {
    // This browser keeps nothing: a reload opens at the default.
  }
}
