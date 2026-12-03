import { z } from 'zod';
import { PREFS_CHARS } from './limits.ts';

/**
 * A reader's keyboard shortcuts as the app keeps them (frontend features/keys/bindings.ts): only the
 * actions they changed, each with its keys. Kept for a logged-in account (server routes/keys.ts).
 */
export const KeysKept = z
  .record(z.string().min(1), z.array(z.string().min(1)))
  .refine((k) => JSON.stringify(k).length <= PREFS_CHARS, 'Shortcuts are too large');
export type KeysKept = z.infer<typeof KeysKept>;

export const KeysSave = z.strictObject({ keys: KeysKept });
export type KeysSave = z.infer<typeof KeysSave>;

/** `keys` is null while the account has none saved yet. */
export interface KeysAnswer {
  keys: KeysKept | null;
}
