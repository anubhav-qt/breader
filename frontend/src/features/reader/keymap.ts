import { actionOf, keyOf, readBindings, type ShortcutId } from '../keys/bindings';

/*
 * The keys a video player has, for the voice and Immersive's light (Reader.tsx), and the page's
 * own. Which key does what is the reader's to change (features/keys/bindings.ts); by default
 * Space and K play and pause, J and L go back and on ten seconds, the arrows five, and so on.
 * Seconds are words at the pace it reads. 0 to 9 always go that far into the chapter.
 */

export type PlayerKey =
  | { do: 'toggle' }
  | { do: 'seek'; seconds: number }
  | { do: 'step'; dir: 1 | -1 }
  | { do: 'volume'; by: number }
  | { do: 'mute' }
  | { do: 'speed'; dir: 1 | -1 }
  | { do: 'full' }
  | { do: 'chapter'; at: number }
  | { do: 'size'; dir: 1 | -1 }
  | { do: 'find' }
  | { do: 'keys' };

const DOES: Partial<Record<ShortcutId, PlayerKey>> = {
  toggle: { do: 'toggle' },
  back10: { do: 'seek', seconds: -10 },
  on10: { do: 'seek', seconds: 10 },
  back5: { do: 'seek', seconds: -5 },
  on5: { do: 'seek', seconds: 5 },
  louder: { do: 'volume', by: 0.05 },
  softer: { do: 'volume', by: -0.05 },
  mute: { do: 'mute' },
  full: { do: 'full' },
  prev: { do: 'step', dir: -1 },
  next: { do: 'step', dir: 1 },
  slower: { do: 'speed', dir: -1 },
  faster: { do: 'speed', dir: 1 },
  start: { do: 'chapter', at: 0 },
  end: { do: 'chapter', at: 1 },
  bigger: { do: 'size', dir: 1 },
  smaller: { do: 'size', dir: -1 },
  find: { do: 'find' },
  keys: { do: 'keys' },
};

const plain = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;

/** What a key press does, if it's one of these. */
export function playerKey(e: KeyboardEvent): PlayerKey | null {
  if (plain(e) && /^[0-9]$/.test(e.key)) return { do: 'chapter', at: Number(e.key) / 10 };
  const id = actionOf(e, ['play', 'book']);
  if (!id) return null;
  return DOES[id] ?? null;
}

/** Keys the browser scrolls a page with. */
const SCROLL_KEYS = new Set([' ', 'Shift+ ', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/** Whether the page has its own use for a key: it turns or scrolls it until there's a voice or a light to move. */
export function isPageKey(e: KeyboardEvent): boolean {
  const combo = keyOf(e);
  if (!combo) return false;
  if (SCROLL_KEYS.has(combo)) return true;
  const b = readBindings();
  return b.nextPage.includes(combo) || b.prevPage.includes(combo);
}

/**
 * Which way a key turns: on, back, or not at all, by the next and previous keys given (pages or
 * a zoomed panel's). Right to left, the arrows swap, as the page goes the other way.
 */
export function turnOf(e: KeyboardEvent, rtl: boolean, on: ShortcutId, back: ShortcutId): 1 | -1 | 0 {
  const combo = keyOf(e);
  if (!combo) return 0;
  const b = readBindings();
  let dir: 1 | -1 | 0 = 0;
  if (b[on].includes(combo)) dir = 1;
  else if (b[back].includes(combo)) dir = -1;
  if (!dir) return 0;
  const arrow = combo === 'ArrowLeft' || combo === 'ArrowRight';
  if (rtl && arrow) return dir === 1 ? -1 : 1;
  return dir;
}

/** Whether a key press is Space, with Shift or not: scrolled pages leave it to the browser. */
export function isSpace(e: KeyboardEvent): boolean {
  const combo = keyOf(e);
  return combo === ' ' || combo === 'Shift+ ';
}
