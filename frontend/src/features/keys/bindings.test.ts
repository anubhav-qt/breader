import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * Keyboard shortcuts: how a key press is named, how a key moves between actions, what's refused,
 * what's kept on the device (bad values and all), and how the reader's handlers read them back.
 */

const KEY = 'breader.keys.v1';

function fakeStorage(start: Record<string, string> = {}) {
  const m = new Map(Object.entries(start));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

async function load(start: Record<string, string> = {}) {
  vi.resetModules();
  const ls = fakeStorage(start);
  vi.stubGlobal('localStorage', ls);
  vi.stubGlobal('indexedDB', undefined);
  const keys = await import('./bindings.ts');
  const keymap = await import('../reader/keymap.ts');
  const kept = () => JSON.parse(ls.getItem(KEY) ?? 'null');
  return { ...keys, ...keymap, kept };
}

afterEach(() => vi.unstubAllGlobals());

const press = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe('comboOf', () => {
  it('names letters, symbols and named keys', async () => {
    const { comboOf } = await load();
    expect(comboOf(press('k'))).toBe('k');
    expect(comboOf(press('K'))).toBe('k'); // caps lock
    expect(comboOf(press('K', { shiftKey: true }))).toBe('Shift+k');
    expect(comboOf(press('?', { shiftKey: true }))).toBe('?');
    expect(comboOf(press('>', { shiftKey: true }))).toBe('>');
    expect(comboOf(press(' '))).toBe(' ');
    expect(comboOf(press(' ', { shiftKey: true }))).toBe('Shift+ ');
    expect(comboOf(press('ArrowLeft', { shiftKey: true }))).toBe('Shift+ArrowLeft');
    expect(comboOf(press('f', { metaKey: true }), true)).toBe('Mod+f');
    expect(comboOf(press('f', { ctrlKey: true }), false)).toBe('Mod+f');
    expect(comboOf(press('z', { ctrlKey: true, altKey: true, shiftKey: true }), false)).toBe('Mod+Alt+Shift+z');
    expect(comboOf(press('+', { metaKey: true }), true)).toBe('Mod++');
  });

  it('takes Cmd as Mod on a Mac and Ctrl elsewhere, and leaves the other to the system', async () => {
    const { comboOf } = await load();
    expect(comboOf(press('z', { ctrlKey: true }), true)).toBeNull();
    expect(comboOf(press('z', { metaKey: true }), false)).toBeNull();
    expect(comboOf(press('z', { metaKey: true, ctrlKey: true }), true)).toBeNull();
    expect(comboOf(press('z', { metaKey: true }), true)).toBe('Mod+z');
    expect(comboOf(press('z', { ctrlKey: true }), false)).toBe('Mod+z');
  });

  it('is nothing for a modifier alone or a key the browser can’t name', async () => {
    const { comboOf } = await load();
    for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified', 'Process', '']) {
      expect(comboOf(press(k))).toBeNull();
    }
  });
});

describe('keyName', () => {
  it('says a combo as its key caps do, on a Mac and elsewhere', async () => {
    const { keyName } = await load();
    expect(keyName('Mod+f', true)).toBe('⌘ F');
    expect(keyName('Mod+f', false)).toBe('Ctrl F');
    expect(keyName('Alt+Shift+k', true)).toBe('⌥ Shift K');
    expect(keyName('Shift+ ', false)).toBe('Shift Space');
    expect(keyName('Mod++', false)).toBe('Ctrl +');
    expect(keyName('+', false)).toBe('+');
    expect(keyName('-', false)).toBe('−');
    expect(keyName('ArrowRight', false)).toBe('→');
    expect(keyName('PageDown', false)).toBe('Page Down');
    expect(keyName('F5', false)).toBe('F5');
    expect(keyName('й', false)).toBe('Й');
  });
});

describe('resetOne', () => {
  it('puts the default keys back', async () => {
    const { assign, defaults, resetOne } = await load();
    const moved = assign(defaults(), 'mute', 0, 'n');
    const { next, held } = resetOne(moved, 'mute');
    expect(next).toEqual(defaults());
    expect(held).toEqual([]);
  });

  it('leaves a default key with the action that has it now, and says which', async () => {
    const { assign, defaults, resetOne } = await load();
    const freed = assign(defaults(), 'mute', 0, 'n');
    const given = assign(freed, 'toggle', -1, 'm');
    const { next, held } = resetOne(given, 'mute');
    expect(next.mute).toEqual([]);
    expect(next.toggle).toEqual([' ', 'k', 'm']);
    expect(held).toEqual([{ combo: 'm', holders: ['toggle'] }]);
  });
});

describe('holdersOf', () => {
  it('names the action that has a key where both work', async () => {
    const { defaults, holdersOf } = await load();
    expect(holdersOf(defaults(), 'mute', 'k')).toEqual(['toggle']);
    expect(holdersOf(defaults(), 'mute', 'n')).toEqual([]);
    // Its own key is no one else's.
    expect(holdersOf(defaults(), 'mute', 'm')).toEqual([]);
  });

  it('lets a key be shared where the other action works elsewhere', async () => {
    const { defaults, holdersOf } = await load();
    // Turning pages shares with reading aloud on purpose.
    expect(holdersOf(defaults(), 'nextPage', 'l')).toEqual([]);
    // Space for Mute: Play or pause has it, Next page may keep it too.
    expect(holdersOf(defaults(), 'mute', ' ')).toEqual(['toggle']);
    // ? is the guide in the library and the keys in a book.
    expect(holdersOf(defaults(), 'guide', '/')).toEqual([]);
  });

  it('shares only the page’s own keys between turning pages and a book’s actions', async () => {
    const { defaults, holdersOf } = await load();
    expect(holdersOf(defaults(), 'nextPage', 'f')).toEqual(['full']);
    expect(holdersOf(defaults(), 'prevPage', 'Home')).toEqual([]);
    // A zoomed panel's keys are another place's.
    expect(holdersOf(defaults(), 'nextPanel', 'f')).toEqual([]);
  });

  it('names every action that has it where this one works', async () => {
    const { defaults, holdersOf } = await load();
    // Reading aloud works in a book and in the library: These keys and the guide both have ?.
    expect(holdersOf(defaults(), 'toggle', '?')).toEqual(['keys', 'guide']);
  });
});

describe('assign', () => {
  it('changes a key in place, or adds one', async () => {
    const { assign, defaults } = await load();
    expect(assign(defaults(), 'mute', 0, 'n').mute).toEqual(['n']);
    expect(assign(defaults(), 'mute', -1, 'n').mute).toEqual(['m', 'n']);
  });

  it('keeps one of each key', async () => {
    const { assign, defaults } = await load();
    expect(assign(defaults(), 'toggle', -1, 'k').toggle).toEqual([' ', 'k']);
    expect(assign(defaults(), 'toggle', 0, ' ').toggle).toEqual([' ', 'k']);
    // Space changed to K, which it has already: Space goes.
    expect(assign(defaults(), 'toggle', 0, 'k').toggle).toEqual(['k']);
  });

  it('removes a key, and tells a changed action apart', async () => {
    const { removeAt, defaults, isChanged } = await load();
    const b = removeAt(defaults(), 'bigger', 1);
    expect(b.bigger).toEqual(['+']);
    expect(isChanged(b, 'bigger')).toBe(true);
    expect(isChanged(b, 'smaller')).toBe(false);
    expect(removeAt(b, 'bigger', 0).bigger).toEqual([]);
  });
});

describe('andList', () => {
  it('lists names as a sentence does', async () => {
    const { andList } = await load();
    expect(andList([])).toBe('');
    expect(andList(['A'])).toBe('A');
    expect(andList(['A', 'B'])).toBe('A and B');
    expect(andList(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('refused', () => {
  it('keeps Tab, Esc and 0 to 9 as they are', async () => {
    const { refused } = await load();
    expect(refused('mute', 'Tab')).toMatch(/Tab/);
    expect(refused('mute', 'Shift+Tab')).toMatch(/Tab/);
    expect(refused('guide', 'Escape')).toMatch(/Esc/);
    expect(refused('mute', '5')).toMatch(/0 to 9/);
    expect(refused('toggle', '0')).toMatch(/0 to 9/);
    expect(refused('nextPage', '9')).toMatch(/0 to 9/);
    expect(refused('guide', '5')).toBeNull();
    expect(refused('nextPanel', '5')).toBeNull();
    expect(refused('mute', 'Mod+5')).toBeNull();
    expect(refused('mute', 'Enter')).toBeNull();
  });

  it('only lets the changeable ones change', async () => {
    const { changeable } = await load();
    expect(changeable('toggle')).toBe(true);
    expect(changeable('back')).toBe(false);
    expect(changeable('jump')).toBe(false);
    expect(changeable('unzoom')).toBe(false);
  });
});

describe('kept on this device', () => {
  it('keeps only what changed, and reads it back', async () => {
    const first = await load();
    first.setKey('mute', -1, 'n');
    first.removeKey('smaller', 0);
    expect(first.kept()).toEqual({ mute: ['m', 'n'], smaller: [] });
    const again = await load({ [KEY]: JSON.stringify(first.kept()) });
    expect(again.readBindings().mute).toEqual(['m', 'n']);
    expect(again.readBindings().smaller).toEqual([]);
    expect(again.readBindings().toggle).toEqual([' ', 'k']);
  });

  it('refuses a key another action has, and says which', async () => {
    const k = await load();
    expect(k.setKey('mute', 0, 'f')).toEqual(['full']);
    expect(k.readBindings().mute).toEqual(['m']);
    expect(k.readBindings().full).toEqual(['f']);
    expect(k.kept()).toBeNull();
  });

  it('takes a key once its action lets it go', async () => {
    const k = await load();
    k.removeKey('full', 0);
    expect(k.setKey('mute', 0, 'f')).toEqual([]);
    expect(k.kept()).toEqual({ mute: ['f'], full: [] });
  });

  it('resets one, or all', async () => {
    const k = await load();
    k.removeKey('full', 0);
    k.setKey('mute', 0, 'f');
    expect(k.resetKeys('full')).toEqual([{ combo: 'f', holders: ['mute'] }]);
    expect(k.readBindings().full).toEqual([]);
    k.removeKey('mute', 0);
    expect(k.resetKeys('full')).toEqual([]);
    expect(k.readBindings().full).toEqual(['f']);
    k.resetAllKeys();
    expect(k.readBindings().mute).toEqual(['m']);
    expect(k.kept()).toEqual({});
  });

  it('leaves out what isn’t an action, a changeable one, or a list of keys', async () => {
    const raw = { mute: ['n', 7, '', 'n', null], nope: ['x'], back: ['q'], full: 'f', toggle: [] };
    const { readBindings } = await load({ [KEY]: JSON.stringify(raw) });
    const b = readBindings();
    expect(b.mute).toEqual(['n']);
    expect(b.back).toEqual([]);
    expect(b.full).toEqual(['f']);
    expect(b.toggle).toEqual([]);
    expect('nope' in b).toBe(false);
  });

  it('starts from the defaults when what was kept is broken', async () => {
    for (const bad of ['not json', '[]', '"x"', 'null', '7']) {
      const { readBindings, defaults } = await load({ [KEY]: bad });
      expect(readBindings()).toEqual(defaults());
    }
  });
});

describe('the reader’s keys', () => {
  it('does what the keys say, changed ones too', async () => {
    const k = await load();
    expect(k.playerKey(press('k'))).toEqual({ do: 'toggle' });
    expect(k.playerKey(press('5'))).toEqual({ do: 'chapter', at: 0.5 });
    const mod = k.isMac ? { metaKey: true } : { ctrlKey: true };
    expect(k.playerKey(press('5', mod))).toBeNull();
    expect(k.playerKey(press('f', mod))).toEqual({ do: 'find' });
    expect(k.playerKey(press('x'))).toBeNull();
    k.setKey('mute', 0, 'x');
    expect(k.playerKey(press('x'))).toEqual({ do: 'mute' });
    expect(k.playerKey(press('m'))).toBeNull();
  });

  it('takes Shift and a letter no action has as the letter alone', async () => {
    const k = await load();
    const shiftK = press('K', { shiftKey: true });
    expect(k.keyOf(shiftK)).toBe('k');
    expect(k.playerKey(shiftK)).toEqual({ do: 'toggle' });
    expect(k.isKeyFor(press('F', { shiftKey: true }), 'full')).toBe(true);
    // Given to an action of its own, Shift+K is that action's.
    k.setKey('mute', -1, 'Shift+k');
    expect(k.keyOf(shiftK)).toBe('Shift+k');
    expect(k.playerKey(shiftK)).toEqual({ do: 'mute' });
    // Only a letter: Shift with Space or an arrow stays as it is.
    expect(k.keyOf(press(' ', { shiftKey: true }))).toBe('Shift+ ');
    expect(k.keyOf(press('ArrowLeft', { shiftKey: true }))).toBe('Shift+ArrowLeft');
    expect(k.keyOf(press('Shift', { shiftKey: true }))).toBeNull();
  });

  it('turns pages and panels by their keys, the arrows swapped right to left', async () => {
    const k = await load();
    expect(k.turnOf(press('ArrowRight'), false, 'nextPage', 'prevPage')).toBe(1);
    expect(k.turnOf(press('ArrowRight'), true, 'nextPage', 'prevPage')).toBe(-1);
    expect(k.turnOf(press('ArrowLeft'), true, 'nextPage', 'prevPage')).toBe(1);
    expect(k.turnOf(press('PageDown'), true, 'nextPage', 'prevPage')).toBe(1);
    expect(k.turnOf(press(' ', { shiftKey: true }), false, 'nextPanel', 'prevPanel')).toBe(-1);
    expect(k.turnOf(press('x'), false, 'nextPage', 'prevPage')).toBe(0);
    k.setKey('nextPage', -1, 'n');
    expect(k.turnOf(press('n'), true, 'nextPage', 'prevPage')).toBe(1);
  });

  it('tells the page’s own keys', async () => {
    const k = await load();
    expect(k.isPageKey(press('ArrowRight'))).toBe(true);
    expect(k.isPageKey(press('Home'))).toBe(true);
    expect(k.isPageKey(press('k'))).toBe(false);
    k.setKey('nextPage', -1, 'n');
    expect(k.isPageKey(press('n'))).toBe(true);
    k.removeKey('nextPage', 0);
    expect(k.isPageKey(press('ArrowRight'))).toBe(false);
  });

  it('shows a guide line’s keys as they are now', async () => {
    const k = await load();
    expect(k.capsOf(k.readBindings(), ['toggle'])).toEqual(['Space', 'K', 'Media keys']);
    expect(k.capsOf(k.readBindings(), ['bigger', 'smaller'])).toEqual(['+', '−']);
    expect(k.capsOf(k.readBindings(), ['jump'])).toEqual(['0 to 9']);
    k.removeKey('bigger', 0);
    k.removeKey('bigger', 0);
    expect(k.capsOf(k.readBindings(), ['bigger', 'smaller'])).toEqual(['−']);
  });
});
