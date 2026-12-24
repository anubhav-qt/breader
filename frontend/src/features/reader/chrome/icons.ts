/*
 * The head's icons, drawn in square dots on the same 7-row grid as Doto's letters, so they sit
 * with "Aa" as if typed in it.
 */
export const PLAY = ['x....', 'xx...', 'xxx..', 'xxxx.', 'xxx..', 'xx...', 'x....'];
export const PAUSE = ['xx.xx', 'xx.xx', 'xx.xx', 'xx.xx', 'xx.xx', 'xx.xx', 'xx.xx'];
/** Full screen: corners going out to the screen's, and coming back in. */
export const GROW = ['xx...xx', 'x.....x', '.......', '.......', '.......', 'x.....x', 'xx...xx'];
export const SHRINK = ['.x...x.', 'xx...xx', '.......', '.......', '.......', 'xx...xx', '.x...x.'];
export const STOP = ['.....', 'xxxxx', 'xxxxx', 'xxxxx', 'xxxxx', 'xxxxx', '.....'];
export const PLUS = ['.....', '..x..', '..x..', 'xxxxx', '..x..', '..x..', '.....'];
export const MINUS = ['.....', '.....', '.....', 'xxxxx', '.....', '.....', '.....'];
export const CHECK = ['.......', '......x', '.....x.', 'x...x..', '.x.x...', '..x....', '.......'];
export const CROSS = ['.....', 'x...x', '.x.x.', '..x..', '.x.x.', 'x...x', '.....'];
/** A voice's waveform: the voices and how they read. Each line has a letter, for its colour while an AI reads along. */
export const VOICES = ['..b....', '..b.c..', 'a.b.c.d', 'a.b.c.d', 'a.b.c.d', '..b.c..', '..b....'];
/** Search: a magnifying glass. */
export const SEARCH = ['.xxx...', 'x...x..', 'x...x..', 'x...x..', '.xxx...', '....xx.', '.....xx'];
/** A camera: a picture of the page, to report a bug. */
export const CAMERA = ['.......', '..xxx..', 'xxxxxxx', 'x..x..x', 'x.x.x.x', 'x..x..x', 'xxxxxxx'];
/** Back and on, as a player has them: two chevrons each way. */
export const BACK = ['...x..x', '..x..x.', '.x..x..', 'x..x...', '.x..x..', '..x..x.', '...x..x'];
export const ON = ['x..x...', '.x..x..', '..x..x.', '...x..x', '..x..x.', '.x..x..', 'x..x...'];
/** Coloured: four swatches, plain while the pages are grey, each in its own colour while they're in colour. */
export const SWATCHES = ['aaa.bbb', 'aaa.bbb', 'aaa.bbb', '.......', 'ccc.ddd', 'ccc.ddd', 'ccc.ddd'];
/** Immersive: a page half dimmed, half lit. */
export const LIGHT = ['..xxx..', '.x.xxx.', 'x..xxxx', 'x..xxxx', 'x..xxxx', '.x.xxx.', '..xxx..'];
/** Up, for a row that opens upward. */
export const UP = ['.......', '...x...', '..xxx..', '.xx.xx.', 'xx...xx', '.......', '.......'];

/** A dot's classes: its letter when it has one, and lit while loading. */
export function dotClass(mark: string, lit: boolean): string | undefined {
  const names: string[] = [];
  if (mark !== 'x') names.push(`dot-${mark}`);
  if (lit) names.push('is-lit');
  if (names.length === 0) return undefined;
  return names.join(' ');
}
