/*
 * Whether a series' address stays on its source's own site. An id can be written by anyone, and
 * Suwayomi's sources ask for their site's address with a series' put right after it, so one like
 * "@elsewhere.example/x" or ".elsewhere.example/x" would send them to another site, or into the
 * network Suwayomi is on. What real sources use is let through: a path, a bare id or name, and a
 * whole address on the source's own site.
 */

/** Characters no address has, that are read in more ways than one: a backslash, and control characters. */
// eslint-disable-next-line no-control-regex
const ODD = /[\\\u0000-\u001f\u007f]/;
const WHOLE = /^https?:/i;
/** What a page's file name ends with. No site's name ends so, so these lead nowhere else. */
const PAGE = /\.(html?|php|aspx?|jsp)$/i;

/** The part a bare address would add to the site's name: up to its first slash, as it's read once unescaped. */
function firstPart(address: string): string {
  const part = address.split(/[/?#]/, 1)[0];
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Two names of one site: the same, or one under the other, "www." aside. */
function sameSite(a: string, b: string): boolean {
  const x = a.replace(/^www\./, '');
  const y = b.replace(/^www\./, '');
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

function hostOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.hostname;
  } catch {
    return null;
  }
}

/** Whether an address is a whole one, naming its site itself. */
export const namesSite = (address: string) => WHOLE.test(address);

/** Whether an address stays on its source's site (`site`: its own address, null when it isn't known). */
export function staysOnSite(address: string, site: string | null): boolean {
  if (!address || ODD.test(address) || address !== address.trim()) return false;
  if (address.startsWith('//')) return false;
  if (namesSite(address)) {
    const host = hostOf(address);
    const own = site === null ? null : hostOf(site);
    return host !== null && own !== null && sameSite(host, own);
  }
  if (/^[/?#]/.test(address)) return true;
  const first = firstPart(address);
  if (/[@/\\]/.test(first)) return false;
  if (PAGE.test(first)) return true;
  // "5521", "chapter-1.5" and "solo-leveling" are ids. A dot and letters after it make a name of a site.
  return !/\.[^\d.\s][^.\s]*\.?$/.test(first);
}
