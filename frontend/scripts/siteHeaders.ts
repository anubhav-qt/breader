/*
 * The headers Breader's pages are sent with, written into the build as Cloudflare Pages' _headers.
 * The policy is what stands behind the sanitizer (src/books/sanitize.ts): should something in a book
 * get past it, the page still runs only its own scripts and talks only to Breader's own servers.
 * The hosts come from the build's settings, so a new server in VITE_API_SERVERS is allowed by itself.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { serverList, standbyList, type ServerEnv } from '../src/lib/servers';

export interface SiteEnv extends ServerEnv {
  VITE_PAGES_URL?: string;
  VITE_SENTRY_DSN?: string;
  /** Where files are kept when it isn't R2: a local stack's own storage. */
  VITE_FILES_URL?: string;
}

/** Cloudflare Pages leaves out a line longer than this. */
const LONGEST_LINE = 2000;

/** Where books, sounds and covers kept in R2 are read and sent, by a link the server signs (server/src/lib/storage.ts). */
const R2 = 'https://*.r2.cloudflarestorage.com';
/** The panel model's runtime (vite.config.ts, ORT). */
const RUNTIME = 'https://cdn.jsdelivr.net/npm/';
/** The typefaces (src/styles/fonts.css): their styles, and their files. The service worker fetches both itself. */
const FONT_STYLES = 'https://fonts.googleapis.com';
const FONT_FILES = 'https://fonts.gstatic.com';

/** The site an address is on; none for one left out. */
function siteOf(address: string | undefined): string[] {
  if (!address) return [];
  return [new URL(address).origin];
}

/** A policy's name for the scripts written into a page, by what's in them. */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const [, attributes, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attributes)) continue;
    // Facts for search engines, which no browser runs.
    if (/application\/ld\+json/i.test(attributes)) continue;
    out.push(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
  }
  return out;
}

/** What the app's pages may run, show and ask. */
export function pagePolicy(env: SiteEnv, scripts: string[]): string {
  const home = serverList(env, 'http://localhost');
  const servers = [...home, ...standbyList(env, home)].flatMap(siteOf);
  const pages = siteOf(env.VITE_PAGES_URL);
  const files = env.VITE_FILES_URL ? siteOf(env.VITE_FILES_URL) : [R2];
  const allowed: Record<string, string[]> = {
    'default-src': ["'self'"],
    // The voices and the panel model are WebAssembly.
    'script-src': ["'self'", "'wasm-unsafe-eval'", ...scripts],
    'style-src': ["'self'", "'unsafe-inline'", FONT_STYLES],
    'font-src': ["'self'", FONT_FILES],
    // A book may keep its pictures on any web site (src/books/sanitize.ts).
    'img-src': ["'self'", 'blob:', 'data:', 'https:', 'http:'],
    'media-src': ["'self'", 'blob:', ...servers, ...files],
    'connect-src': ["'self'", 'blob:', 'data:', ...servers, ...pages, ...files, RUNTIME, FONT_STYLES, FONT_FILES, ...siteOf(env.VITE_SENTRY_DSN)],
    'worker-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(allowed).map(([what, from]) => `${what} ${[...new Set(from)].join(' ')}`).join('; ');
}

/** Every header the site's pages and files are sent with. */
export function siteHeaders(env: SiteEnv, scripts: string[]): Record<string, string> {
  return {
    'Content-Security-Policy': pagePolicy(env, scripts),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), display-capture=()',
  };
}

/** Cloudflare Pages' _headers file, for every address. */
export function headersFile(headers: Record<string, string>): string {
  const lines = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
  const long = lines.find((line) => line.length > LONGEST_LINE);
  if (long) throw new Error(`Cloudflare Pages leaves out a header this long (${long.length} characters): ${long.slice(0, 60)}`);
  return `/*\n${lines.join('\n')}\n`;
}

/** The headers in a _headers file headersFile wrote. */
export function headersIn(file: string): Array<[string, string]> {
  const lines = file.split('\n').filter((line) => line.startsWith('  '));
  return lines.map((line) => {
    const colon = line.indexOf(': ');
    return [line.slice(0, colon).trim(), line.slice(colon + 2)];
  });
}

export function sendsSiteHeaders(): Plugin {
  let env: SiteEnv = {};
  let out = '';
  return {
    name: 'breader-site-headers',
    configResolved(config) {
      env = config.env;
      out = resolve(config.root, config.build.outDir);
    },
    // Once every page is written, so the scripts named are the ones sent.
    writeBundle() {
      const pages = readdirSync(out).filter((name) => name.endsWith('.html'));
      const scripts = pages.flatMap((name) => inlineScripts(readFileSync(join(out, name), 'utf8')));
      writeFileSync(join(out, '_headers'), headersFile(siteHeaders(env, scripts)));
    },
    // `vite preview` sends them too, so a build is tried as readers get it.
    configurePreviewServer(server) {
      const headers = headersIn(readFileSync(join(out, '_headers'), 'utf8'));
      server.middlewares.use((_, res, next) => {
        for (const [name, value] of headers) res.setHeader(name, value);
        next();
      });
    },
  };
}
