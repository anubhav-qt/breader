import { decoded } from '@breader/shared';

/*
 * A series' description as a site writes it (Markdown, BBCode or HTML), as plain text: only what
 * tells of the story. Lines that are only links, or only facts the page shows elsewhere (the year, the
 * views), are left out.
 */

/** What a fact on a line of its own is called. One alone counts only under one of these. */
const FACTS = /^(?:year|released?|release date|published|publication|views?|status|authors?|artists?|rating|score|rank|follow(?:s|ers)|type|format|genres?|tags?|demographic|language|chapters?|volumes?|updated|last updated|alt(?:ernative)? (?:names?|titles?)|links?|source)$/i;
/** `**Year:** 2018`, its name and what it is. A longer one is a sentence. */
const FACT = /^\s*(?:[-*•]\s+)?(?:\*\*|__)([^*_\n]{1,30}?)\s*(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*:)\s*([^\n]{0,80})$/;
const BETWEEN = /\s+[·|•]\s+/;
const LINK = /!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/g;
/** What stands over a list of links. */
const LINKS_HEAD = /^\s*#*\s*(?:\*\*|__)?(?:(?:official|external|tracking|other|useful) )?links?\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;

/** A line of facts alone: two or more of them, or one of a name that says so. */
function onlyFacts(line: string): boolean {
  const parts = line.split(BETWEEN);
  const found = parts.map((p) => FACT.exec(p));
  if (found.some((f) => f === null)) return false;
  if (found.length > 1) return true;
  return FACTS.test(found[0]![1]!.trim());
}

/** A line of addresses alone, or of a list of links. One named link by itself may be the end of a thought. */
function onlyLinks(line: string): boolean {
  const links = line.match(LINK);
  if (!links) return false;
  if (/[\p{L}\p{N}]/u.test(line.replace(LINK, ''))) return false;
  if (links.length > 1 || links[0].startsWith('http')) return true;
  return /^\s*[-*•]\s/.test(line);
}

function saysSomething(line: string): boolean {
  if (LINKS_HEAD.test(line)) return false;
  return !onlyFacts(line) && !onlyLinks(line);
}

export function plain(s: string): string {
  return decoded(
    s
      .replace(/\r\n?/g, '\n')
      .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
      .replace(/<\/?(?:p|div|span|a|b|i|u|s|em|strong|small|ul|ol|li|h[1-6]|hr|img)(?:\s[^<>]*)?\/?>/gi, '')
      .split('\n')
      .filter(saysSomething)
      .join('\n')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\/?[a-z*]+(=[^\]]*)?\]/gi, '')
      .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gm, '$1$2')
      .replace(/^[ \t]*#+[ \t]*/gm, '')
      .replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 6000);
}
