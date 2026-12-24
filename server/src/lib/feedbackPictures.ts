import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { PICTURE_SIDE } from '@breader/shared';
import type { KeptPicture } from '../db/schema.ts';
import { log } from '../log.ts';
import { pictureType } from '../manga/disk.ts';
import { ApiError } from './errors.ts';
import type { Storage } from './storage.ts';
import { STORE_QUICK_MS } from './storeLimits.ts';

/*
 * The pictures a reader sends with feedback (routes/feedback.ts). Each is made again here, so nothing
 * of the file itself is kept: not where a photo was taken, nor on what. Kept in the private bucket,
 * and only the admin page gets them back (routes/admin.ts).
 */

/** What every picture is kept as. */
export const PICTURE_TYPE = 'image/webp';
const TAKEN = new Set(['image/png', 'image/jpeg', 'image/webp']);
const QUALITY = 85;
/** The most pixels a picture may open to, which is the most the app sends: a small file can hold far more than a server's memory. */
const MOST_PIXELS = PICTURE_SIDE * PICTURE_SIDE;
const MOST_SECONDS = 20;

interface MadePicture extends KeptPicture {
  body: Buffer;
}

const unreadable = () => new ApiError(400, 'bad_picture', 'One of the pictures can’t be read. Send it as a PNG, JPEG or WebP.');
/** A 503, so the app tries its next server. */
export const picturesAway = () => new ApiError(503, 'pictures_away', 'Pictures can’t be kept or shown just now. Try again in a minute.');

/** The picture made again, turned the way its camera meant, at most PICTURE_SIDE each way; null when it can't be read. */
async function makeOne(sent: Buffer): Promise<MadePicture | null> {
  const type = pictureType(sent);
  if (!type || !TAKEN.has(type)) return null;
  try {
    const { data, info } = await sharp(sent, { limitInputPixels: MOST_PIXELS })
      .autoOrient()
      .resize({ width: PICTURE_SIDE, height: PICTURE_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: QUALITY })
      .timeout({ seconds: MOST_SECONDS })
      .toBuffer({ resolveWithObject: true });
    const hash = createHash('sha256').update(data).digest('hex');
    return { key: `feedback/${hash}.webp`, w: info.width, h: info.height, bytes: data.length, body: data };
  } catch {
    return null;
  }
}

/** The last picture asked for: the next one starts after it, whoever sent it. */
let last: Promise<unknown> = Promise.resolve();

/** makeOne, one picture at a time on this server, so a few at once never fill its memory. */
function makeInTurn(sent: Buffer): Promise<MadePicture | null> {
  const made = last.then(() => makeOne(sent));
  last = made;
  return made;
}

/** Runs one ask of the file store; one it doesn't answer is picturesAway. */
async function askStore<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    log.warn({ err }, 'the file store didn’t answer about a feedback picture');
    throw picturesAway();
  }
}

/**
 * Keeps the pictures sent, in base64, and says what was kept. All are read before the first is
 * stored, so one that can't be read leaves nothing behind. The same picture always goes under the
 * same key, so an ask sent again writes over its own.
 */
export async function keepPictures(storage: Storage, pictures: string[]): Promise<KeptPicture[]> {
  const made: MadePicture[] = [];
  for (const picture of pictures) {
    const one = await makeInTurn(Buffer.from(picture, 'base64'));
    if (!one) throw unreadable();
    made.push(one);
  }
  const bodies = new Map(made.map(({ key, body }) => [key, body]));
  for (const [key, body] of bodies) {
    await askStore(() => storage.write(key, body, AbortSignal.timeout(STORE_QUICK_MS), PICTURE_TYPE));
  }
  return made.map(({ key, w, h, bytes }) => ({ key, w, h, bytes }));
}

/** A kept picture's bytes; null when the store hasn't it. */
export function readPicture(storage: Storage, picture: KeptPicture): Promise<Buffer | null> {
  return askStore(() => storage.read(picture.key, AbortSignal.timeout(STORE_QUICK_MS)));
}
