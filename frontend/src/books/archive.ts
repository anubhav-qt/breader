import type JSZip from 'jszip';

/*
 * A book's archive, read with a limit on what comes out of it. A zip can hold a thousand times its
 * own size, and what its headers say of that may be a lie, so everything is counted as it unpacks,
 * and past the limit the reading stops there. The limits are far past any real book, so only a file
 * made to fill the memory of whoever opens it is refused.
 */

const MB = 1024 * 1024;

export const LIMITS = {
  /** Files in one archive: a novel of 2,300 chapters has under 5,000. */
  files: 50_000,
  /** One text file. A whole Bible, or a 1,500-page novel, in a single chapter is under 10 MB. */
  text: 64 * MB,
  /** All the text. The longest novels there are, 14 million words, are about 100 MB with their markup. */
  texts: 256 * MB,
  /** One picture. A page scanned at 600 dots an inch and kept unpacked is about 100 MB. */
  picture: 256 * MB,
  /** Everything, past the file's own size: pictures hardly shrink in a zip, so only text adds to it. */
  spare: 512 * MB,
};
export type Limits = typeof LIMITS;

export class BookTooBig extends Error {
  constructor() {
    super('This file unpacks to more than a book can hold, so it can’t be opened.');
  }
}

/** One file, unpacked a piece at a time, stopped once it's past `most` bytes. */
function unpack(file: JSZip.JSZipObject, most: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const pieces: Uint8Array[] = [];
    let size = 0;
    // JSZip has it, but not its types: async() is made of it, and only it says how much has come so far.
    const stream = (file as unknown as { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
    stream.on('data', (piece) => {
      size += piece.length;
      if (size > most) {
        stream.pause();
        pieces.length = 0;
        reject(new BookTooBig());
        return;
      }
      pieces.push(piece);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      const whole = new Uint8Array(size);
      let at = 0;
      for (const piece of pieces) {
        whole.set(piece, at);
        at += piece.length;
      }
      resolve(whole);
    });
    stream.resume();
  });
}

export interface Archive {
  /** A text file; nothing when the archive hasn't got it. */
  text(path: string): Promise<string | undefined>;
  /** A picture's bytes; nothing when the archive hasn't got it. */
  picture(path: string): Promise<Uint8Array | undefined>;
  /** Every file's path, folders left out. */
  paths: string[];
}

export async function openArchive(data: Blob | ArrayBuffer, limits: Limits = LIMITS): Promise<Archive> {
  const { default: Zip } = await import('jszip');
  const zip = await Zip.loadAsync(data).catch(() => { throw new Error('This file is broken, so it can’t be opened.'); });
  const paths = Object.keys(zip.files).filter((path) => !zip.files[path].dir);
  if (paths.length > limits.files) throw new BookTooBig();

  let textsLeft = limits.texts;
  let left = limits.spare + (data instanceof ArrayBuffer ? data.byteLength : data.size);
  const read = async (path: string, most: number) => {
    const file = zip.file(path);
    if (!file) return undefined;
    const bytes = await unpack(file, Math.min(most, left));
    left -= bytes.length;
    return bytes;
  };
  return {
    paths,
    async text(path) {
      const bytes = await read(path, Math.min(limits.text, textsLeft));
      if (!bytes) return undefined;
      textsLeft -= bytes.length;
      return new TextDecoder().decode(bytes);
    },
    picture: (path) => read(path, limits.picture),
  };
}
