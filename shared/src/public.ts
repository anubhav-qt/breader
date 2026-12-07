/*
 * Answers that are the same for every reader: manga pages, a source chapter's page count, covers,
 * and shared read-only manga catalog JSON (Browse, AniList, saved shelf, series, chapters, copies).
 * Anyone may fetch them, with no cookie, and Cloudflare keeps them near the reader (ADR 0001).
 * Its Cache Rule on api.breader.site lists these same paths (infra/README.md).
 *
 * Two-step rollout for catalog JSON (so open tabs sending credentials: 'include' never hit CORS):
 *   1. admin_state.catalogCache starts false: browsers stop sending cookies (isCookieFreePath),
 *      while the server keeps echoing the request origin with normal CORS and `private` Cache-Control.
 *   2. After tabs refresh (~1 day), toggle catalogCache on via the admin Health tab (POST /admin/catalog-cache)
 *      and update the Cloudflare Cache Rule; every API copy picks it up within 15s with no redeploy.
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

/** Shared read-only manga catalog JSON (Browse, AniList, saved shelf, series, chapters, copies). */
const PUBLIC_CATALOG_PATHS: RegExp[] = [
  /^\/v1\/manga\/anilist$/,
  /^\/v1\/manga\/anilist\/(?:find|search|names|found|mal|[0-9]+)$/,
  /^\/v1\/manga\/anilist\/[0-9]+\/found$/,
  /^\/v1\/manga\/saved$/,
  /^\/v1\/manga\/saved\/names$/,
  /^\/v1\/manga\/series\/[^/]+$/,
  /^\/v1\/manga\/series\/[^/]+\/(?:chapters|copies)$/,
  /^\/v1\/manga\/source\/[^/]+$/,
  /^\/v1\/manga\/source\/[^/]+\/(?:chapters|copies)$/,
];

/** Set true in step 2 (after browsers refresh without cookies on catalog reads). */
export const PUBLIC_CATALOG_OPEN = false;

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
export function isPublicPath(path: string, catalogOpen = PUBLIC_CATALOG_OPEN): boolean {
  if (matchesAny(PUBLIC_MEDIA_PATHS, path)) return true;
  if (catalogOpen && matchesAny(PUBLIC_CATALOG_PATHS, path)) return true;
  return false;
}
