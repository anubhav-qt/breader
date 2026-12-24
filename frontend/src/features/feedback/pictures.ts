import { PICTURE_SIDE } from '@breader/shared/feedback';

/*
 * The pictures in a bug report, made small on the reader's device before they're sent.
 */

/** Enough to read small words by, and a tenth of what a phone's photo weighs. */
const QUALITY = 0.85;

/** A picture's size with its longest side at most PICTURE_SIDE; one already smaller stays as it is. */
export function sizeWithin(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PICTURE_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** What's on a canvas as a file. Rejects when a picture from another site is on it. */
export function written(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((done) => canvas.toBlob(done, type, QUALITY));
}

/** What's on a canvas, as WebP, or as JPEG where there's no writing WebP: Safari gives a PNG and says nothing. */
export async function pictureOf(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const type of ['image/webp', 'image/jpeg']) {
    const picture = await written(canvas, type);
    if (picture?.type === type) return picture;
  }
  throw new Error('This browser can’t write a picture.');
}

/**
 * Any picture a reader gives, made small and written afresh: that turns it as its camera meant, and
 * leaves out what the camera wrote in it, like where it was taken. Rejects what isn't a picture.
 */
export async function smallPicture(file: Blob): Promise<Blob> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const { width, height } = sizeWithin(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    // A JPEG has no see-through: what is would come out black.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return await pictureOf(canvas);
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** A picture's bytes in base64, as an ask carries them. */
export function bytesOf(blob: Blob): Promise<string> {
  return new Promise((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The pictures in what's pasted. None for words: a sheet's cells come as words, with a picture of them beside. */
export function pasted(clipboard: DataTransfer | null): File[] {
  if (!clipboard) return [];
  const { files, types } = clipboard;
  // A picture copied from a page has no plain words, and a file copied from a folder has only its name.
  if (types.includes('text/plain') && types.includes('text/html')) return [];
  return [...files];
}
