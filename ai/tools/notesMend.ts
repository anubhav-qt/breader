/*
 * Slips in Revisit notes put right in code (notes.ts), so one never costs an entry or fails a
 * book: lines close to their shape, style slips in a text, and what's still wrong after the fixes.
 */
import { blockAt, cmp, parsePos, type Book, type Pos } from './lib.ts';
import { styleOf } from './validate.ts';

export interface Fact {
  at: string;
  text: string;
}

export interface Facts {
  names: Fact[];
  about: Fact[];
  events: Fact[];
}

export const ABOUT_CHARS = 320;
export const EVENT_CHARS = 240;
export const NAME_CHARS = 80;

const FACT = /^(name|about|event)s?:?\s+([a-z0-9-]+):?\s+\[?(\d+:\d+)\]?\s*[|:,]?\s*(.+)$/i;
const ENTRY = /^entry:?\s+(person|place|term)s?:?\s+([a-z0-9-]+)\b.*$/i;
const MERGE = /^merge:?\s+([a-z0-9-]+)\s+\[?(\d+:\d+)\]?\s+(?:into\s+)?([a-z0-9-]+)\.?$/i;

/** A line of an answer in its right shape, when it's close to one. */
export function mendLine(raw: string): string {
  const line = raw.trim().replace(/^[-*]\s+/, '').replace(/\*\*|`/g, '').trim();
  const fact = line.match(FACT);
  if (fact) return `${fact[1].toLowerCase()} ${fact[2].toLowerCase()} ${fact[3]} | ${fact[4]}`;
  const entry = line.match(ENTRY);
  if (entry) return `entry ${entry[1].toLowerCase()} ${entry[2].toLowerCase()}`;
  const merge = line.match(MERGE);
  if (merge) return `merge ${merge[1].toLowerCase()} ${merge[2]} ${merge[3].toLowerCase()}`;
  return line;
}

/** A name with its stray symbols and spaces gone. */
export function mendName(name: string): string {
  return name.replace(/[*_#`~|<>=^]/g, '').replace(/\s+/g, ' ').trim();
}

/** A text with its style slips put right (validate.ts, STYLE). What it says stays. */
export function mendText(text: string): string {
  let t = text
    .replace(/\p{Extended_Pictographic}️?/gu, '')
    .replace(/[*_#`~|<>=^]/g, '')
    .replace(/(\d)\s*[‒–—―]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[‒–—―]+\s*|\s+-\s+/g, ', ')
    .replace(/\s*[([{]([^()[\]{}]*)[)\]}]/g, ', $1,')
    .replace(/[()[\]{}]/g, '')
    .replace(/\band\s*[/\\]\s*or\b/gi, 'or')
    .replace(/\s*[/\\]\s*/g, ' or ')
    .replace(/\s*(?:…|\.{3,})\s*$/, '.')
    .replace(/\s*(?:…|\.{3,})\s*/g, ', ');
  t = t.replace(/(?:,\s*)+([.!?,;:])/g, '$1').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[-,;:\s]+/, '').replace(/[-,;:\s]+$/, '');
  if (!t) return '';
  t = t.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  if (!/[.!?][”’"']?$/.test(t)) t += '.';
  return t;
}

/** A text no longer than `limit`: its whole sentences that fit, or null when not even the first does. */
export function shorten(text: string, limit: number): string | null {
  if (text.length <= limit) return text;
  const ends = [...text.slice(0, limit).matchAll(/[.!?][”’"']?(?=\s)/g)];
  const last = ends.at(-1);
  if (!last) return null;
  return text.slice(0, last.index + last[0].length);
}

const pos = (at: string): Pos => parsePos(at)!;

/**
 * What's still wrong in an entry after the fixes, closed: a bad line goes and the good ones stay,
 * and a line before the first name, or a name before the first about, moves on to it. Moving on is
 * never a spoiler. Null when no name or no about is left.
 */
export function closeFacts(book: Book, e: Facts): Facts | null {
  const real = (f: Fact) => Boolean(blockAt(book, pos(f.at))?.text.trim());
  const told = (list: Fact[], limit: number): Fact[] => {
    const out: Fact[] = [];
    for (const f of list) {
      const text = shorten(f.text, limit);
      if (text === null || !real(f) || styleOf(text, 'text', limit).length) continue;
      out.push({ at: f.at, text });
    }
    return out.sort((a, b) => cmp(pos(a.at), pos(b.at)));
  };
  const names = e.names.filter((n) => real(n) && !styleOf(n.text, 'name', NAME_CHARS).length).sort((a, b) => cmp(pos(a.at), pos(b.at)));
  const about = told(e.about, ABOUT_CHARS);
  const events = told(e.events, EVENT_CHARS);
  if (!names.length || !about.length) return null;

  let start = names[0].at;
  if (cmp(pos(about[0].at), pos(start)) > 0) start = about[0].at;
  const from = (list: Fact[]) => list.map((f) => {
    if (cmp(pos(f.at), pos(start)) >= 0) return f;
    return { at: start, text: f.text };
  });
  return { names: from(names), about: from(about), events: from(events) };
}

/** An answer that came back with under half of what the entry had: cut short, so it only patches the entry. */
export function lost(old: Facts, sent: Facts): boolean {
  const size = (e: Facts) => e.names.length + e.about.length + e.events.length;
  return size(sent) * 2 < size(old);
}
