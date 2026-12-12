/*
 * Answers that are the same for every reader: manga pages, a source chapter's page count, covers,
 * and shared read-only manga catalog JSON (Browse, AniList, saved shelf, series, chapters, copies, places, copies down).
 * Anyone may fetch them, with no cookie, and Cloudflare keeps them near the reader (ADR 0001).
 * Its Cache Rule on api.breader.site lists these same paths (infra/README.md).
 */

/** Pages, page counts, and covers: already fetched without cookies and served with wildcard CORS. */
const PUBLIC_MEDIA_PATHS: RegExp[] = [
  /^\/v1\/manga\/chapter\//,
  /^\/v1\/manga\/source\/chapter\//,
  /^\/v1\/manga\/cover\//,
  /^\/v1\/manga\/anilist\/cover\//,
  /^\/v1\/manga\/source\/[^/]+\/cover$/,
  /^\/v1\/shared\/cover\/[^/]+\.webp$/,
];

/** Shared read-only manga catalog JSON (Browse, AniList, saved shelf, series, chapters, copies, places). */
const PUBLIC_CATALOG_PATHS: RegExp[] = [
  /^\/v1\/manga\/anilist$/,
  /^\/v1\/manga\/anilist\/(?:find|search|names|found|mal|[0-9]+)$/,
  /^\/v1\/manga\/anilist\/[0-9]+\/found$/,
  /^\/v1\/manga\/saved$/,
  /^\/v1\/manga\/saved\/names$/,
  /^\/v1\/manga\/down$/,
  /^\/v1\/manga\/series\/[^/]+$/,
  /^\/v1\/manga\/series\/[^/]+\/(?:chapters|copies|places)$/,
  /^\/v1\/manga\/source\/[^/]+$/,
  /^\/v1\/manga\/source\/[^/]+\/(?:chapters|copies|places)$/,
];

function matchesAny(patterns: readonly RegExp[], path: string): boolean {
  for (const pattern of patterns) {
    if (pattern.test(path)) return true;
  }
  return false;
}

/** Whether the browser omits cookies on GET for this path (query string left off). */
export function isCookieFreePath(path: string): boolean {
  if (matchesAny(PUBLIC_MEDIA_PATHS, path)) return true;
  if (matchesAny(PUBLIC_CATALOG_PATHS, path)) return true;
  return false;
}

/** Whether the server replies with wildcard CORS and `public` caching for this GET path. */
export function isPublicPath(path: string): boolean {
  if (matchesAny(PUBLIC_MEDIA_PATHS, path)) return true;
  if (matchesAny(PUBLIC_CATALOG_PATHS, path)) return true;
  return false;
}
