import { useSyncExternalStore } from 'react';
import { readLocal, writeLocal } from '../../lib/store';
import { KEYS_STORE } from './store';

/*
 * Every keyboard shortcut Breader has, and the keys the reader gave each one, on this device (and
 * their account's while logged in, account.ts)
 * (Settings, Keyboard shortcuts: Shortcuts.tsx). Each handler asks here which action a key press is
 * (the reader's keymap.ts, MangaZoom, the guide's ? in App.tsx, Undo in Toast.tsx).
 *
 * A key is kept as a combo: Mod (Cmd or Ctrl), Alt and Shift first, then the key as the browser
 * names it, lower case for a letter (`Mod+f`, `Shift+ `, `ArrowLeft`, `?`). Shift is part of a
 * symbol's own key (`?`, `<`, `+`), so it's only written for letters and named keys.
 * Only the actions the reader changed are kept; the rest follow their defaults.
 */

export type ShortcutId =
  | 'nextPage' | 'prevPage'
  | 'toggle' | 'back5' | 'on5' | 'back10' | 'on10' | 'prev' | 'next'
  | 'back' | 'bigger' | 'smaller' | 'find' | 'full' | 'slower' | 'faster' | 'louder' | 'softer' | 'mute'
  | 'light' | 'start' | 'end' | 'jump' | 'keys'
  | 'nextPanel' | 'prevPanel' | 'unzoom'
  | 'undo' | 'guide';

export type GroupId = 'pages' | 'play' | 'book' | 'zoom' | 'library';

export interface Shortcut {
  id: ShortcutId;
  group: GroupId;
  name: string;
  /** The keys it has until the reader changes them. */
  keys: string[];
  /** Keys shown beside the others that can't be changed, as they're named. */
  fixed?: string[];
}

/**
 * Where a group's keys work. Two actions can't share a key where they both work: a key another
 * action has there is refused (holdersOf). Turning pages shares its keys with reading aloud on
 * purpose: the page takes them until there's a voice or a light to move, then the voice does
 * (Reader.tsx, keyWanted). With a book's other actions it shares only the page's own keys
 * (`PAGE_OWN`), so F can't be both Next page and Full screen.
 */
export const GROUPS: Array<{ id: GroupId; title: string; where: string[] }> = [
  { id: 'pages', title: 'Turning pages', where: ['page'] },
  { id: 'play', title: 'Reading aloud and audiobooks', where: ['book', 'library'] },
  { id: 'book', title: 'In a book', where: ['book'] },
  { id: 'zoom', title: 'Zoomed into a manga panel', where: ['zoom'] },
  { id: 'library', title: 'In the library', where: ['library'] },
];

/** Every shortcut, the most used first in each group. */
export const SHORTCUTS: Shortcut[] = [
  { id: 'nextPage', group: 'pages', name: 'Next page', keys: ['ArrowRight', 'PageDown', ' '] },
  { id: 'prevPage', group: 'pages', name: 'Previous page', keys: ['ArrowLeft', 'PageUp', 'Shift+ '] },
  { id: 'toggle', group: 'play', name: 'Play or pause', keys: [' ', 'k'], fixed: ['Media keys'] },
  { id: 'back5', group: 'play', name: 'Back 5 seconds', keys: ['ArrowLeft'] },
  { id: 'on5', group: 'play', name: 'On 5 seconds', keys: ['ArrowRight'] },
  { id: 'back10', group: 'play', name: 'Back 10 seconds', keys: ['j'] },
  { id: 'on10', group: 'play', name: 'On 10 seconds', keys: ['l'] },
  { id: 'prev', group: 'play', name: 'The sentence before', keys: [','] },
  { id: 'next', group: 'play', name: 'The sentence after', keys: ['.'] },
  { id: 'back', group: 'book', name: 'Close what’s open, or back to the library', keys: [], fixed: ['Esc'] },
  { id: 'bigger', group: 'book', name: 'Bigger text', keys: ['+', '='] },
  { id: 'smaller', group: 'book', name: 'Smaller text', keys: ['-'] },
  { id: 'find', group: 'book', name: 'Find in the book', keys: ['/', 'Mod+f'] },
  { id: 'full', group: 'book', name: 'Full screen', keys: ['f'] },
  { id: 'slower', group: 'book', name: 'Slower', keys: ['<'] },
  { id: 'faster', group: 'book', name: 'Faster', keys: ['>'] },
  { id: 'louder', group: 'book', name: 'Voice louder', keys: ['ArrowUp'] },
  { id: 'softer', group: 'book', name: 'Voice softer', keys: ['ArrowDown'] },
  { id: 'mute', group: 'book', name: 'Mute the voice', keys: ['m'] },
  { id: 'light', group: 'book', name: 'Start or pause Immersive’s light', keys: ['Enter'] },
  { id: 'start', group: 'book', name: 'The chapter’s start', keys: ['Home'] },
  { id: 'end', group: 'book', name: 'The chapter’s last sentence', keys: ['End'] },
  { id: 'jump', group: 'book', name: 'That far into the chapter', keys: [], fixed: ['0 to 9'] },
  { id: 'keys', group: 'book', name: 'These keys', keys: ['?'] },
  { id: 'nextPanel', group: 'zoom', name: 'Next panel', keys: ['ArrowRight', 'PageDown', ' '] },
  { id: 'prevPanel', group: 'zoom', name: 'Previous panel', keys: ['ArrowLeft', 'PageUp', 'Shift+ '] },
  { id: 'unzoom', group: 'zoom', name: 'Put the page back', keys: [], fixed: ['Esc'] },
  { id: 'undo', group: 'library', name: 'Undo', keys: ['Mod+z'] },
  { id: 'guide', group: 'library', name: 'The guide', keys: ['?'] },
];

export type Bindings = Record<ShortcutId, string[]>;

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));
export const shortcut = (id: ShortcutId) => BY_ID.get(id)!;
/** Whether the reader can give it keys: Esc and 0 to 9 stay as they are. */
export const changeable = (id: ShortcutId) => shortcut(id).keys.length > 0 || !shortcut(id).fixed;

export function defaults(): Bindings {
  const b = {} as Bindings;
  for (const s of SHORTCUTS) b[s.id] = [...s.keys];
  return b;
}

/* Combos */

const PREFIXES = ['Mod+', 'Alt+', 'Shift+'] as const;
/** Keys that are only half a key press, or none. */
const NOT_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'AltGraph', 'Dead', 'Unidentified', 'Process', 'Compose']);

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * What a key press is, as a combo; null for a modifier on its own or a key the browser can't name.
 * Mod is Cmd on a Mac and Ctrl elsewhere. Ctrl on a Mac and the Windows key are the system's: a
 * press with them is no shortcut of Breader's.
 */
export function comboOf(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, mac = isMac): string | null {
  if (!e.key || NOT_KEYS.has(e.key)) return null;
  let mod = e.ctrlKey;
  let system = e.metaKey;
  if (mac) {
    mod = e.metaKey;
    system = e.ctrlKey;
  }
  if (system) return null;
  const single = e.key.length === 1;
  let key = e.key;
  if (single) key = e.key.toLowerCase();
  // A symbol (?, <, +) is already its shifted self. A letter or a named key isn't.
  const symbol = single && e.key !== ' ' && e.key.toLowerCase() === e.key.toUpperCase();
  let combo = '';
  if (mod) combo += 'Mod+';
  if (e.altKey) combo += 'Alt+';
  if (e.shiftKey && !symbol) combo += 'Shift+';
  return combo + key;
}

/** A combo's modifiers and its key. The key itself may be `+`. */
export function splitCombo(combo: string): { mods: string[]; key: string } {
  const mods: string[] = [];
  let rest = combo;
  let found = true;
  while (found && rest.length > 1) {
    found = false;
    for (const p of PREFIXES) {
      if (rest.startsWith(p) && rest.length > p.length) {
        mods.push(p.slice(0, -1));
        rest = rest.slice(p.length);
        found = true;
      }
    }
  }
  return { mods, key: rest };
}

const NAMES: Record<string, string> = {
  ' ': 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', '-': '−',
  PageUp: 'Page Up', PageDown: 'Page Down', Escape: 'Esc', Backspace: '⌫', Delete: 'Delete',
};

/** A combo as a key cap says it: `⌘ F`, `Shift Space`, `←`. */
export function keyName(combo: string, mac = isMac): string {
  const { mods, key } = splitCombo(combo);
  const words: string[] = [];
  for (const m of mods) {
    if (m === 'Mod') words.push(mac ? '⌘' : 'Ctrl');
    else if (m === 'Alt') words.push(mac ? '⌥' : 'Alt');
    else words.push('Shift');
  }
  let name = NAMES[key];
  if (!name && key.length === 1) name = key.toUpperCase();
  if (!name) name = key;
  words.push(name);
  return words.join(' ');
}

/* Changing them, on a set of bindings (the store below keeps the reader's) */

const whereOf = (id: ShortcutId) => GROUPS.find((g) => g.id === shortcut(id).group)!.where;
const overlap = (a: ShortcutId, b: ShortcutId) => whereOf(a).some((w) => whereOf(b).includes(w));

/** Keys a page always has a use for, turning or scrolling it: the only ones it shares with a book's actions. */
export const PAGE_OWN = new Set([' ', 'Shift+ ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/** Whether a page's action and a book's (not reading aloud's) are given the same key. */
function pageAndBook(a: ShortcutId, b: ShortcutId): boolean {
  const ga = shortcut(a).group;
  const gb = shortcut(b).group;
  if (ga === 'pages' && gb === 'book') return true;
  return ga === 'book' && gb === 'pages';
}

/** Whether two actions can't both have this key (see GROUPS). */
function clash(a: ShortcutId, b: ShortcutId, combo: string): boolean {
  if (overlap(a, b)) return true;
  if (!pageAndBook(a, b)) return false;
  return !PAGE_OWN.has(combo);
}

/** Why a key can't be one of this action's, or null when it can. */
export function refused(id: ShortcutId, combo: string): string | null {
  if (combo === 'Tab' || combo === 'Shift+Tab') return 'Tab stays for moving around.';
  if (combo === 'Escape') return 'Esc stays as it is.';
  const inBook = whereOf(id).includes('book') || whereOf(id).includes('page');
  if (/^[0-9]$/.test(combo) && inBook) return '0 to 9 go into the chapter.';
  return null;
}

/**
 * The actions that have this key where this one works too. While any does, the key can't be this
 * one's: the reader frees it there first, or picks another.
 */
export function holdersOf(b: Bindings, id: ShortcutId, combo: string): ShortcutId[] {
  const holders: ShortcutId[] = [];
  for (const s of SHORTCUTS) {
    if (s.id === id) continue;
    if (!b[s.id].includes(combo)) continue;
    if (clash(s.id, id, combo)) holders.push(s.id);
  }
  return holders;
}

/** Gives an action a key: in place of its key at `at`, or as one more when `at` is -1. Ask holdersOf first. */
export function assign(b: Bindings, id: ShortcutId, at: number, combo: string): Bindings {
  const own = [...b[id]];
  if (own.includes(combo)) {
    // Already one of its own: a key changed to it just goes, the rest stay.
    if (at >= 0 && own[at] !== combo) own.splice(at, 1);
  } else if (at >= 0 && at < own.length) {
    own[at] = combo;
  } else {
    own.push(combo);
  }
  return { ...b, [id]: own };
}

/** A default key Reset left where it is, and the actions that have it now. */
export interface Held { combo: string; holders: ShortcutId[] }

/** An action's own keys back, but for any another action now has where both work. */
export function resetOne(b: Bindings, id: ShortcutId): { next: Bindings; held: Held[] } {
  let next: Bindings = { ...b, [id]: [] };
  const held: Held[] = [];
  for (const combo of shortcut(id).keys) {
    const holders = holdersOf(next, id, combo);
    if (holders.length) {
      held.push({ combo, holders });
      continue;
    }
    next = assign(next, id, -1, combo);
  }
  return { next, held };
}

export function removeAt(b: Bindings, id: ShortcutId, at: number): Bindings {
  return { ...b, [id]: b[id].filter((_, i) => i !== at) };
}

export function isChanged(b: Bindings, id: ShortcutId): boolean {
  const own = b[id];
  const first = shortcut(id).keys;
  if (own.length !== first.length) return true;
  return own.some((k, i) => k !== first[i]);
}

/** Which action a combo is, among the given groups'. */
export function actionIn(b: Bindings, combo: string, groups: GroupId[]): ShortcutId | null {
  for (const s of SHORTCUTS) {
    if (groups.includes(s.group) && b[s.id].includes(combo)) return s.id;
  }
  return null;
}

/* Kept on this device */


/** What was kept, over the defaults: anything not an action or not a list of keys is left out. */
export function parseKept(raw: unknown): Bindings {
  const b = defaults();
  if (!raw || typeof raw !== 'object') return b;
  for (const [id, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (!BY_ID.has(id as ShortcutId) || !changeable(id as ShortcutId) || !Array.isArray(keys)) continue;
    const good = keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
    b[id as ShortcutId] = [...new Set(good)];
  }
  return b;
}

function toKeep(b: Bindings): Partial<Bindings> {
  const kept: Partial<Bindings> = {};
  for (const s of SHORTCUTS) {
    if (isChanged(b, s.id)) kept[s.id] = b[s.id];
  }
  return kept;
}

let bindings = parseKept(readLocal<unknown>(KEYS_STORE, null));
const subs = new Set<() => void>();
/** Told of each change, and whether it was made in this tab (watchBindings). */
const watchers = new Set<(here: boolean) => void>();

function put(next: Bindings) {
  bindings = next;
  writeLocal(KEYS_STORE, toKeep(next));
  subs.forEach((f) => f());
  watchers.forEach((f) => f(true));
}

// Changed in another tab: this one follows.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== KEYS_STORE) return;
    bindings = parseKept(readLocal<unknown>(KEYS_STORE, null));
    subs.forEach((f) => f());
    watchers.forEach((f) => f(false));
  });
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => { subs.delete(f); };
};

export const useBindings = () => useSyncExternalStore(subscribe, () => bindings);
export const readBindings = () => bindings;
/** Calls `f` after every change, saying whether this tab made it; the returned function stops it. */
export function watchBindings(f: (here: boolean) => void) {
  watchers.add(f);
  return () => { watchers.delete(f); };
}

/** What this device keeps, as the account keeps it too (account.ts). */
export const keptNow = () => toKeep(bindings);
/** What another device kept, in the same shape and order as keptNow gives. */
export const keptAs = (raw: unknown) => toKeep(parseKept(raw));
/** The account's entries for actions this build doesn't have: an older app keeps them as they are. */
export function othersOf(raw: unknown): Record<string, string[]> {
  const others: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object') return others;
  for (const [id, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (BY_ID.has(id as ShortcutId) || !Array.isArray(keys)) continue;
    others[id] = keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
  }
  return others;
}
/** Takes the account's shortcuts in place of this device's. */
export function takeKept(raw: unknown) {
  put(parseKept(raw));
}

/** Gives an action a key, unless other actions have it (see holdersOf): then it names them and changes nothing. */
export function setKey(id: ShortcutId, at: number, combo: string): ShortcutId[] {
  const holders = holdersOf(bindings, id, combo);
  if (holders.length) return holders;
  put(assign(bindings, id, at, combo));
  return [];
}

export function removeKey(id: ShortcutId, at: number) {
  put(removeAt(bindings, id, at));
}

/** Puts an action's own keys back (see resetOne); says which stayed with other actions. */
export function resetKeys(id: ShortcutId): Held[] {
  const { next, held } = resetOne(bindings, id);
  put(next);
  return held;
}

export function resetAllKeys() {
  put(defaults());
}

/** Shift and a letter, as the letter alone; null for any other combo. */
function shiftless(combo: string): string | null {
  if (!combo.startsWith('Shift+')) return null;
  const key = combo.slice('Shift+'.length);
  if (key.length !== 1 || key === ' ') return null;
  return key;
}

/**
 * The combo a key press is looked up as: as pressed, but Shift and a letter no action has is the
 * letter alone, so Shift+K plays and pauses as K does.
 */
export function keyOf(e: KeyboardEvent): string | null {
  const combo = comboOf(e);
  if (!combo) return null;
  const plain = shiftless(combo);
  if (!plain) return combo;
  const taken = SHORTCUTS.some((s) => bindings[s.id].includes(combo));
  if (taken) return combo;
  return plain;
}

/** The action a key press is, among the given groups'. */
export function actionOf(e: KeyboardEvent, groups: GroupId[]): ShortcutId | null {
  const combo = keyOf(e);
  if (!combo) return null;
  return actionIn(bindings, combo, groups);
}

/** Whether a key press is one of an action's keys. */
export function isKeyFor(e: KeyboardEvent, id: ShortcutId): boolean {
  const combo = keyOf(e);
  if (!combo) return false;
  return bindings[id].includes(combo);
}

/** An action's keys as their caps say them, its fixed ones too. */
export function namesOf(b: Bindings, id: ShortcutId): string[] {
  return [...b[id].map((k) => keyName(k)), ...(shortcut(id).fixed ?? [])];
}

/** The keys a guide line shows: all of one action's, or the first of each of several. */
export function capsOf(b: Bindings, ids: ShortcutId[]): string[] {
  if (ids.length === 1) return namesOf(b, ids[0]);
  const caps: string[] = [];
  for (const id of ids) {
    const first = namesOf(b, id)[0];
    if (first) caps.push(first);
  }
  return caps;
}

/** Names as a sentence lists them: "A", "A and B", "A, B and C". */
export function andList(names: string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
