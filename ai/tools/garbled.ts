import type { Judge } from './nim.ts';

/** How much of an answer, in characters, comes in before it can be called garbled. */
const JUDGED_FROM = 2000;
/** An answer with fewer lines than this is short, not garbled: "none", or a line or two. */
const FEWEST_LINES = 8;

/**
 * A judge of answers made of lines (nim.ts): one where most lines fit no shape is garbled, and is
 * stopped and asked again instead of saved. Marks have their own (mark.ts).
 */
export function garbledLines(what: string, fits: (line: string) => boolean): Judge {
  return (text, whole) => {
    if (!whole && text.length < JUDGED_FROM) return null;
    const lines = text.split(/\r?\n/);
    // The last line may not be finished yet.
    if (!whole) lines.pop();
    const said = lines.filter((l) => l.trim() && !/^\s*```/.test(l));
    if (said.length < FEWEST_LINES) return null;
    const good = said.filter(fits).length;
    if (good * 2 >= said.length) return null;
    return `a garbled answer: ${good} of its ${said.length} lines read as ${what}`;
  };
}
