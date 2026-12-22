import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, with no types
import { listOf, packagesOf, withList } from './thirdParty.mjs';

const lock = {
  packages: {
    app: { dependencies: { '@us/shared': '*', a: '1' }, devDependencies: { tester: '1' } },
    shared: { dependencies: { b: '1' } },
    'node_modules/@us/shared': { resolved: 'shared', link: true },
    'node_modules/a': { license: 'MIT', dependencies: { b: '2' }, optionalDependencies: { native: '1', gone: '1', mac: '1', 'lib-linux-musl': '1', arm: '1' } },
    'node_modules/a/node_modules/b': { license: 'ISC', dependencies: { a: '1' } },
    'node_modules/b': { license: 'MIT' },
    'node_modules/native': { os: ['linux'], cpu: ['x64'] },
    'node_modules/mac': { license: 'MIT', os: ['darwin'] },
    'node_modules/lib-linux-musl': { license: 'MIT', os: ['linux'], cpu: ['x64'] },
    'node_modules/arm': { license: 'MIT', os: ['linux'], cpu: ['arm'] },
    'node_modules/tester': { license: 'MIT' },
  },
};

describe('the third-party list', () => {
  const found = packagesOf(lock, 'app');

  it('has what the app needs and what that brings, never our own, what only tests use, or a build for another machine', () => {
    expect([...found.keys()].sort()).toEqual(['a', 'b', 'native']);
  });

  it('takes the copy each package would load, so two copies give both licences', () => {
    expect([...found.get('b')].sort()).toEqual(['ISC', 'MIT']);
  });

  it('asks the installed package for a licence the lockfile lacks', () => {
    const asked = packagesOf(lock, 'app', () => 'Zlib');
    expect([...asked.get('native')]).toEqual(['Zlib']);
    expect([...asked.get('a')]).toEqual(['MIT']);
  });

  it('groups by licence, and says when none is stated', () => {
    expect(listOf(found)).toBe('- **MIT** (2): a, b\n- **ISC** (1): b\n- **not stated here** (1): native');
  });

  it('changes only what is between the marks', () => {
    const page = 'top\n<!-- npm: start -->\nold\n<!-- npm: end -->\nfoot';
    expect(withList(page, 'new')).toBe('top\n<!-- npm: start -->\nnew\n<!-- npm: end -->\nfoot');
    expect(() => withList('no marks', 'new')).toThrow('lost its marks');
  });
});
