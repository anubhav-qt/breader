/*
 * The random id this browser sends with its feedback, so the server can tell it what came of it
 * even with no library (server routes/feedback.ts). Made once and kept on this device.
 */

const KEY = 'breader.feedbackSender.v1';
const SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

/** This browser's sender id, made the first time. Undefined where storage is blocked. */
export function feedbackSender(): string | undefined {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept && SHAPE.test(kept)) return kept;
    const made = crypto.randomUUID();
    localStorage.setItem(KEY, made);
    return made;
  } catch {
    return undefined;
  }
}
