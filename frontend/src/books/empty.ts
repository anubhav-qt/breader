import { decodeText } from './decode';
import type { Format } from './types';

/** Text files up to this size are read to see whether they hold only spaces; a bigger one never does. */
const BLANK_CHECK_BYTES = 64 * 1024;

/** A file with nothing in it to read: no bytes at all, or a text file of only spaces and line breaks. */
export async function isEmptyFile(file: Blob, format: Format): Promise<boolean> {
  if (file.size === 0) return true;
  const isText = format === 'TXT' || format === 'MD';
  if (!isText) return false;
  if (file.size > BLANK_CHECK_BYTES) return false;
  const text = decodeText(new Uint8Array(await file.arrayBuffer()));
  return text.trim() === '';
}
