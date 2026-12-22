/*
 * A text file's words, whatever it was saved in. Most are UTF-8; older ones, and those Windows
 * saved, are often something else, which read as UTF-8 shows broken letters. In order: the mark a
 * file may start with, UTF-16 without one, UTF-8, the older encodings told by their language's
 * everyday letters, and else Windows-1252, which western Europe's old files are in.
 */

/** The text, or null where the bytes aren't all in this encoding. */
function strictly(label: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function countOf(text: string, found: RegExp): number {
  return text.match(found)?.length ?? 0;
}

/** The encoding a file's first bytes name (its byte order mark). */
function markedAs(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

/** Spaces and line breaks, which any text has. The other way round they're rare or no letters at all. */
const SPACES = /[ \r\n]/g;

/**
 * UTF-16 with no mark: half the bytes of its spaces and line breaks are zeros, which no other text
 * has. Of its two byte orders, the right one is where those zeros make spaces.
 */
function asUtf16(bytes: Uint8Array): string | null {
  if (!bytes.includes(0)) return null;
  const little = strictly('utf-16le', bytes);
  const big = strictly('utf-16be', bytes);
  const inLittle = countOf(little ?? '', SPACES);
  const inBig = countOf(big ?? '', SPACES);
  let text = big;
  if (inLittle > inBig) text = little;
  if (inLittle === inBig || text?.includes('\0')) return null;
  return text;
}

/** UTF-8, with a few bytes broken at most: a file cut short, or joined from two. */
function asUtf8(bytes: Uint8Array): string | null {
  const strict = strictly('utf-8', bytes);
  if (strict !== null) return strict;
  const text = new TextDecoder().decode(bytes);
  const broken = countOf(text, /\ufffd/g);
  const whole = countOf(text, /[^\0-\x7f\ufffd]/g);
  if (whole > broken) return text;
  return null;
}

/**
 * Older encodings of one language each, and the letters that language can't do without: these are
 * at least `share` of all its letters, and next to none in a file of another language or encoding.
 */
const OLDER = [
  { label: 'shift_jis', everyday: /[ぁ-ん]/g, share: 0.2 },
  { label: 'gb18030', everyday: /[的一是不了在人有我他]/g, share: 0.05 },
  { label: 'windows-1251', everyday: /[оеаинт]/gi, share: 0.33 },
];

function asOlder(bytes: Uint8Array): string | null {
  for (const { label, everyday, share } of OLDER) {
    const text = strictly(label, bytes);
    if (text === null) continue;
    if (countOf(text, everyday) > countOf(text, /\p{L}/gu) * share) return text;
  }
  return null;
}

export function decodeText(bytes: Uint8Array): string {
  const label = markedAs(bytes);
  if (label) return new TextDecoder(label).decode(bytes);
  return asUtf16(bytes) ?? asUtf8(bytes) ?? asOlder(bytes) ?? new TextDecoder('windows-1252').decode(bytes);
}
