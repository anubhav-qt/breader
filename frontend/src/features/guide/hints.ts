/** A tip (Hint.tsx). */
export interface HintSpec {
  id: string;
  text: string;
  /** Its buttons, in order; the last is the main one. */
  actions?: { label: string; run: () => void }[];
  /** Goes by itself after this long; otherwise it stays until it's closed. */
  ms?: number;
  /** Shown even with tips off, as books could be lost without it. */
  always?: boolean;
}

/** The first tip not yet told that tips as they are allow; none while held back. */
export function nextHint(hints: HintSpec[], kept: { tips: boolean; told: string[] }, held: boolean): HintSpec | undefined {
  if (held) return undefined;
  return hints.find((h) => {
    if (kept.told.includes(h.id)) return false;
    return kept.tips || h.always === true;
  });
}
