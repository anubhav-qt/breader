// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PICTURE_SIDE } from '@breader/shared/feedback';
import { bytesOf, pasted, pictureOf, sizeWithin, smallPicture } from './pictures';

/** A canvas of a browser that can write these types. Asked for another, it gives a PNG, as Safari does. */
function canvasThatWrites(...types: string[]): HTMLCanvasElement {
  const toBlob = (done: BlobCallback, type = 'image/png') => {
    done(new Blob(['picture'], { type: types.includes(type) ? type : 'image/png' }));
  };
  return { toBlob } as unknown as HTMLCanvasElement;
}

describe('sizeWithin', () => {
  it('shrinks the longest side to the most a picture may have, and the other with it', () => {
    expect(sizeWithin(PICTURE_SIDE * 2, 1000)).toEqual({ width: PICTURE_SIDE, height: 500 });
    expect(sizeWithin(1170, 2532)).toEqual({ width: 924, height: PICTURE_SIDE });
  });

  it('leaves a small picture as it is', () => {
    expect(sizeWithin(300, 200)).toEqual({ width: 300, height: 200 });
    expect(sizeWithin(PICTURE_SIDE, PICTURE_SIDE)).toEqual({ width: PICTURE_SIDE, height: PICTURE_SIDE });
  });

  it('keeps a pixel of a very thin one', () => {
    expect(sizeWithin(50_000, 3)).toEqual({ width: PICTURE_SIDE, height: 1 });
  });
});

describe('pictureOf', () => {
  it('is a WebP where the browser writes one', async () => {
    expect((await pictureOf(canvasThatWrites('image/webp', 'image/jpeg'))).type).toBe('image/webp');
  });

  it('is a JPEG where asking for a WebP quietly gives a PNG', async () => {
    expect((await pictureOf(canvasThatWrites('image/jpeg'))).type).toBe('image/jpeg');
  });

  it('rejects where neither can be written, or nothing is', async () => {
    await expect(pictureOf(canvasThatWrites())).rejects.toThrow('can’t write');
    const none = { toBlob: (done: BlobCallback) => done(null) } as HTMLCanvasElement;
    await expect(pictureOf(none)).rejects.toThrow('can’t write');
  });
});

describe('bytesOf', () => {
  it('gives the bytes in base64, with nothing before them', async () => {
    expect(await bytesOf(new Blob([new Uint8Array([0, 255, 16, 32])]))).toBe('AP8QIA==');
  });

  it('gives nothing for an empty file', async () => {
    expect(await bytesOf(new Blob([]))).toBe('');
  });
});

describe('smallPicture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects what isn’t a picture, and lets go of its address', async () => {
    const letGo = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:it', revokeObjectURL: letGo }));
    vi.stubGlobal('Image', class { decode = () => Promise.reject(new Error('Not a picture')); });
    await expect(smallPicture(new Blob(['hello']))).rejects.toThrow('Not a picture');
    expect(letGo).toHaveBeenCalledWith('blob:it');
  });
});

describe('pasted', () => {
  const file = new File(['x'], 'cells.png', { type: 'image/png' });
  const clipboard = (files: File[], ...types: string[]) => ({ files, types }) as unknown as DataTransfer;

  it('gives the pictures copied, from a page or a folder', () => {
    expect(pasted(clipboard([file], 'Files'))).toEqual([file]);
    expect(pasted(clipboard([file], 'text/html', 'Files'))).toEqual([file]);
    expect(pasted(clipboard([file], 'text/plain', 'Files'))).toEqual([file]);
  });

  it('gives none for words, though a sheet’s cells come with a picture of them', () => {
    expect(pasted(clipboard([file], 'text/plain', 'text/html', 'Files'))).toEqual([]);
    expect(pasted(clipboard([], 'text/plain'))).toEqual([]);
    expect(pasted(null)).toEqual([]);
  });
});
