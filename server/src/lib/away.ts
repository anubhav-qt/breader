import type pg from 'pg';
import { heardFrom } from '../mirror/standby.ts';
import { ApiError } from './errors.ts';

/** The ThinkPad's MACHINE, the one that keeps the comics nobody opened for a while (jobs/comics.ts). */
export const HOME_MACHINE = 'laptop';

/**
 * Asks for a file that's kept only on the ThinkPad, so its worker puts it back in R2. Returns when
 * it's there; until then it throws, and the app asks again by itself while the file is on its way.
 */
export async function askBack(primary: pg.Pool, fileId: string) {
  await primary.query(
    `UPDATE blobs SET wanted_at = now()
     WHERE id = $1 AND away_since IS NOT NULL AND (wanted_at IS NULL OR wanted_at < away_since)`,
    [fileId],
  );
  const { rows: [file] } = await primary.query<{ away: boolean }>('SELECT away_since IS NOT NULL AS away FROM blobs WHERE id = $1', [fileId]);
  if (!file?.away) return;
  if (await heardFrom(primary, HOME_MACHINE)) {
    throw new ApiError(409, 'coming_back', 'This comic is on its way. Open it again in a minute.');
  }
  throw new ApiError(409, 'home_away', 'This comic is on Breader’s computer, which can’t be reached just now.');
}
