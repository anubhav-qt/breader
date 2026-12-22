import { describe, expect, it } from 'vitest';
import { staysOnSite } from '../src/manga/address.ts';

const SITE = 'https://www.site.test';

describe('a series’ address', () => {
  it.each([
    '/title/zk12-goodnight-punpun',
    '/comic?name=Sui%27s%20Daily%20Slices&chapter=1',
    '/user/@someone/story',
    '/漫画/結奈 1',
    '/a//b/../c',
    '5521',
    'chapter-1.5',
    'RaJM9',
    'solo-leveling/12',
    'a/b.html',
    'solo-leveling.html',
    'manga.php?id=3',
    'Series.ASPX#top',
    '작품-12',
    '?id=9',
    '{"id":5}',
    'manga:55',
    'https://www.site.test/manga/x',
    'http://site.test/manga/x',
    'https://m.site.test/manga/x',
  ])('is on its site: %s', (address) => {
    expect(staysOnSite(address, SITE)).toBe(true);
  });

  it.each([
    '@elsewhere.test/x',
    'user:pass@elsewhere.test',
    '@api:8787/health',
    'x@localhost',
    '%40elsewhere.test/x',
    '.elsewhere.test/x',
    'abc.elsewhere.test/x',
    'abc%2eelsewhere%2etest/x',
    'abc.elsewhere.test./x',
    '.рф/x',
    'manga.php.elsewhere.test/x',
    'x@elsewhere.html',
    'manga.php:8080/x',
    '//elsewhere.test/x',
    '/\\elsewhere.test/x',
    '\\elsewhere.test',
    ' //elsewhere.test',
    '/x\r\nHost: api',
    '%2f%2felsewhere.test',
    'https://elsewhere.test/x',
    'https://notsite.test/x',
    'https://www.site.test@elsewhere.test/x',
    'https://www.site.test.elsewhere.test/x',
    'https:elsewhere.test/x',
    'HTTPS://elsewhere.test/x',
    'http://127.0.0.1:8787/health',
    'http://api:8787/health',
    'https://',
    '',
  ])('leads off it: %j', (address) => {
    expect(staysOnSite(address, SITE)).toBe(false);
  });

  it('can’t be a whole one while its site isn’t known', () => {
    expect(staysOnSite('https://www.site.test/x', null)).toBe(false);
    expect(staysOnSite('/x', null)).toBe(true);
  });
});
