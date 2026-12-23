import { hex } from '../../lib/hex';
import { store } from '../../lib/store';
import { READING, type PdfText } from './book';

/*
 * A PDF read once stays read: its chapters are kept on this device by the file's own print, so a
 * long one opens at once the next time. The oldest go first; one gone is read again.
 */

const LIST = 'pdf-texts';
const MOST = 20;

interface Kept {
  reading: number;
  text: PdfText;
}

/** What a file is known by: its own bytes. The ids PDFs carry are the same in a file and its later version. */
export async function printOfFile(data: ArrayBuffer): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', data));
}

const keyOf = (print: string) => `pdf-text:${print}`;

export async function keptText(print: string): Promise<PdfText | null> {
  const kept = await store.find<Kept>(keyOf(print));
  if (kept?.reading !== READING) return null;
  return kept.text;
}

export async function keepText(print: string, text: PdfText): Promise<void> {
  const others = ((await store.find<string[]>(LIST)) ?? []).filter((f) => f !== print);
  const list = [...others, print];
  const gone = list.splice(0, Math.max(0, list.length - MOST));
  await Promise.all(gone.map((f) => store.del(keyOf(f))));
  await store.set(LIST, list);
  const onDisk = await store.set(keyOf(print), { reading: READING, text } satisfies Kept);
  // With no room on the disk it would fill this tab's memory instead.
  if (!onDisk) await store.del(keyOf(print));
}
