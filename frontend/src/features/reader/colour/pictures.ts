import { isSpread, LOOK_H, LOOK_W, lookOf, type Look, type Match, type PageLooks } from './match';

/*
 * Coloured's pictures (tint.ts): how a page looks, small, to find it by, and the colour page drawn
 * to the grey one's shape.
 */

/** The colour page and the grey one this near the same shape, it's shown as it is; else drawn to the grey's. */
const SAME_SHAPE = 0.015;
/** This far off the grey's shape, it's stretched to fit (scans of one page differ ~5%); further, fitted whole on white. */
const STRETCH = 0.08;

/** A pixel this far from grey (its brightest channel over its dimmest, of 255) is in colour. */
const CHROMA = 48;
/** A page with this share of its pixels in colour is in colour already: a cover, a colour page. */
const COLOUR_SHARE = 0.05;

/** A page's looks, from its file; its shape, its height over its width; and whether it's in colour already. */
export async function pageLooks(file: Blob): Promise<{ looks: PageLooks; shape: number; coloured: boolean }> {
  const picture = await createImageBitmap(file);
  try {
    const { width, height } = picture;
    const pixels = pixelsIn(picture, 0, width);
    let halves: PageLooks['halves'] = null;
    if (isSpread(width, height)) {
      const half = Math.floor(width / 2);
      halves = [lookIn(pixelsIn(picture, half, width - half)), lookIn(pixelsIn(picture, 0, half))];
    }
    return {
      looks: { whole: lookIn(pixels), halves },
      shape: height / width,
      coloured: inColour(pixels),
    };
  } finally {
    picture.close();
  }
}

/** Whether a small picture is in colour already: a cover, or a page printed in colour. */
export function inColour(rgba: Uint8ClampedArray): boolean {
  return colourShare(rgba) >= COLOUR_SHARE;
}

/** The share of a small picture's pixels in colour. */
export function colourShare(rgba: Uint8ClampedArray): number {
  const count = rgba.length / 4;
  let inColour = 0;
  for (let p = 0; p < count; p++) {
    const r = rgba[p * 4];
    const g = rgba[p * 4 + 1];
    const b = rgba[p * 4 + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > CHROMA) inColour++;
  }
  return inColour / count;
}

/** Canvases to draw small on, made once: a middle size first, so the small one is smooth. */
let middle: CanvasRenderingContext2D | null = null;
let small: CanvasRenderingContext2D | null = null;

function canvasOf(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No canvas to look at pages on.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/** A picture's columns from x, w wide, top to bottom, drawn small: their pixels. */
function pixelsIn(picture: ImageBitmap, x: number, w: number): Uint8ClampedArray {
  middle ??= canvasOf(LOOK_W * 4, LOOK_H * 4);
  small ??= canvasOf(LOOK_W, LOOK_H);
  middle.drawImage(picture, x, 0, w, picture.height, 0, 0, LOOK_W * 4, LOOK_H * 4);
  small.drawImage(middle.canvas, 0, 0, LOOK_W * 4, LOOK_H * 4, 0, 0, LOOK_W, LOOK_H);
  return small.getImageData(0, 0, LOOK_W, LOOK_H).data;
}

/** The look of a small picture's pixels. */
function lookIn(rgba: Uint8ClampedArray): Look {
  const grey = new Float32Array(LOOK_W * LOOK_H);
  for (let p = 0; p < grey.length; p++) {
    grey[p] = 0.2126 * rgba[p * 4] + 0.7152 * rgba[p * 4 + 1] + 0.0722 * rgba[p * 4 + 2];
  }
  return lookOf(grey);
}

/**
 * The colour page as shown: the part found (a spread's half), drawn to the grey page's shape, its
 * sides on white where the two differ much; the file as it is when they're the same shape already.
 */
export async function drawn(file: Blob, match: Match, shape: number): Promise<Blob | null> {
  const picture = await createImageBitmap(file);
  try {
    let x = 0;
    let w = picture.width;
    if (match.half !== null) {
      const half = Math.floor(picture.width / 2);
      if (match.half === 0) {
        x = half;
        w = picture.width - half;
      } else {
        w = half;
      }
    }
    const h = picture.height;
    const own = h / w;
    if (match.half === null && Math.abs(own / shape - 1) < SAME_SHAPE) return file;
    const outW = w;
    const outH = Math.round(w * shape);
    const ctx = canvasOf(outW, outH);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, outW, outH);
    // A little off, stretched to fit; more, fitted whole, centred.
    let dw = outW;
    let dh = outH;
    if (Math.abs(own / shape - 1) > STRETCH) {
      if (own > shape) dw = Math.round(outH / own);
      else dh = Math.round(outW * own);
    }
    ctx.drawImage(picture, x, 0, w, h, Math.round((outW - dw) / 2), Math.round((outH - dh) / 2), dw, dh);
    return await new Promise<Blob | null>((done) => ctx.canvas.toBlob(done, 'image/jpeg', 0.92));
  } finally {
    picture.close();
  }
}
