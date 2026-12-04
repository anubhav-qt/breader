import { TRACKER_USER } from '@breader/shared/manga';

/* What Import list says: about a user name typed, and at the end of an import. */

/** What a name typed so far says, before it's asked for: nothing while it's fine or empty. */
export function nameError(user: string): string | null {
  const name = user.trim();
  if (!name || TRACKER_USER.test(name)) return null;
  if (/[^A-Za-z0-9_-]/.test(name)) return 'A user name has only letters, numbers, _ and -.';
  if (name.length > 20) return 'Too long for a user name.';
  // One letter so far: Import waits for more.
  return null;
}

/** What's left to say at the end: series to check, and those no site has. Nothing when it all went in. */
export function endWords(unsure: number, missing: number): string | null {
  const parts: string[] = [];
  if (unsure > 0) parts.push(`${unsure} to check`);
  if (missing > 0) parts.push(`${missing} not found`);
  if (parts.length === 0) return null;
  return parts.join(' · ');
}
