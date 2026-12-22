import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { headersFile, headersIn, inlineScripts, pagePolicy, siteHeaders } from './siteHeaders';

const ENV = {
  VITE_API_SERVERS: 'https://api.test, https://us.test/',
  VITE_API_STANDBY: 'https://standby.test',
  VITE_PAGES_URL: 'https://pages.test/chapters',
  VITE_SENTRY_DSN: 'https://key@errors.test/42',
};

/** What one line of the policy allows. */
function allowed(policy: string, what: string): string[] {
  const line = policy.split('; ').find((l) => l.startsWith(`${what} `));
  return line?.split(' ').slice(1) ?? [];
}

describe('the page’s policy', () => {
  it('lets the app ask every server it may pick, and the bucket its pages are in', () => {
    const policy = pagePolicy(ENV, []);
    expect(allowed(policy, 'connect-src')).toEqual(expect.arrayContaining(['https://api.test', 'https://us.test', 'https://standby.test', 'https://pages.test']));
    expect(allowed(policy, 'connect-src')).toContain('https://errors.test');
    expect(allowed(policy, 'media-src')).toEqual(expect.arrayContaining(['blob:', 'https://api.test']));
  });

  it('shows a picture from any site, as a book may name one, and plays, runs or asks nothing from just anywhere', () => {
    const policy = pagePolicy(ENV, ["'sha256-x'"]);
    expect(allowed(policy, 'script-src')).toEqual(["'self'", "'wasm-unsafe-eval'", "'sha256-x'"]);
    expect(allowed(policy, 'img-src')).toEqual(["'self'", 'blob:', 'data:', 'https:', 'http:']);
    for (const line of policy.split('; ').filter((l) => !l.startsWith('img-src'))) {
      expect(line.split(' ')).not.toEqual(expect.arrayContaining(['*']));
      expect(line.split(' ')).not.toEqual(expect.arrayContaining(['https:']));
    }
    expect(allowed(policy, 'frame-ancestors')).toEqual(["'none'"]);
    expect(allowed(policy, 'object-src')).toEqual(["'none'"]);
    expect(allowed(policy, 'base-uri')).toEqual(["'none'"]);
  });

  it('lets the app take its files from R2, or from the storage a build names instead', () => {
    const r2 = 'https://*.r2.cloudflarestorage.com';
    const own = pagePolicy({ ...ENV, VITE_FILES_URL: 'http://storage.test:9000' }, []);
    for (const what of ['connect-src', 'media-src']) {
      expect(allowed(pagePolicy(ENV, []), what)).toContain(r2);
      expect(allowed(own, what)).toContain('http://storage.test:9000');
      expect(allowed(own, what)).not.toContain(r2);
    }
  });

  it('names nothing for what a build leaves out', () => {
    const policy = pagePolicy({ VITE_API_SERVERS: 'https://api.test' }, []);
    expect(policy).not.toMatch(/undefined|null/);
    expect(allowed(policy, 'connect-src')).toContain('https://api.test');
  });
});

describe('a page’s own scripts', () => {
  it('are named by what is in them, spaces and all; ones from a file, and facts for search engines, aren’t', () => {
    const code = '\n  let a = 1;\n';
    const html = `<script type="module" src="/a.js"></script><script type="application/ld+json">{}</script><script>${code}</script>`;
    expect(inlineScripts(html)).toEqual([`'sha256-${createHash('sha256').update(code).digest('base64')}'`]);
  });
});

describe('the _headers file', () => {
  it('sends every header with every address', () => {
    const headers = siteHeaders(ENV, []);
    const file = headersFile(headers);
    expect(file.startsWith('/*\n  Content-Security-Policy: ')).toBe(true);
    expect(headersIn(file)).toEqual(Object.entries(headers));
    expect(headers).toMatchObject({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
  });

  it('stops the build rather than lose a line Cloudflare would leave out', () => {
    const servers = Array.from({ length: 40 }, (_, i) => `https://server-number-${i}.test`).join(',');
    expect(() => headersFile(siteHeaders({ VITE_API_SERVERS: servers }, []))).toThrow(/leaves out/);
  });
});
