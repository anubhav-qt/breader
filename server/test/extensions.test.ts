import { describe, expect, it } from 'vitest';
import { extensionsClient } from '../src/extensions/client.ts';
import { updateExtensions } from '../src/extensions/update.ts';

/*
 * The daily update of Suwayomi's extensions, and the store it reads them from, against a Suwayomi
 * of our own answering GraphQL as the real one does.
 */

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function fakeSuwayomi(extensions: Array<{ name: string; isInstalled: boolean; hasUpdate: boolean }>, broken: string[] = []) {
  const updates: string[] = [];
  const fetch = (async (_input: string | URL | Request, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body));
    if (body.query.includes('extensionStores')) {
      return json({ data: { extensionStores: { nodes: [{ indexUrl: 'https://store.test/index.pb' }] } } });
    }
    if (body.query.includes('fetchExtensions')) {
      const list = extensions.map((x) => ({ ...x, pkgName: `eu.kanade.tachiyomi.extension.en.${x.name.toLowerCase()}` }));
      return json({ data: { fetchExtensions: { extensions: list } } });
    }
    const name = String(body.variables.id).split('.').pop();
    updates.push(String(name));
    if (broken.includes(String(name))) return json({ data: null, errors: [{ message: 'Failed to download\n\tat somewhere' }] });
    return json({ data: { updateExtension: { extension: { name, versionName: '1.6.2' } } } });
  }) as typeof globalThis.fetch;
  return { fetch, updates };
}

describe('Suwayomi’s extensions', () => {
  it('updates each installed extension that has a newer version, and nothing else', async () => {
    const sw = fakeSuwayomi([
      { name: 'Old', isInstalled: true, hasUpdate: true },
      { name: 'Fresh', isInstalled: true, hasUpdate: false },
      { name: 'Elsewhere', isInstalled: false, hasUpdate: true },
    ]);
    expect(await updateExtensions('http://suwayomi.test/', sw.fetch)).toEqual({ updated: ['old 1.6.2'], failed: [] });
    expect(sw.updates).toEqual(['old']);
  });

  it('says nothing when none has a newer version', async () => {
    const sw = fakeSuwayomi([{ name: 'Fresh', isInstalled: true, hasUpdate: false }]);
    expect(await updateExtensions('http://suwayomi.test', sw.fetch)).toBeNull();
  });

  it('goes on past one that fails, and fails only when every one did', async () => {
    const some = fakeSuwayomi(
      [
        { name: 'Broken', isInstalled: true, hasUpdate: true },
        { name: 'Fine', isInstalled: true, hasUpdate: true },
      ],
      ['broken'],
    );
    expect(await updateExtensions('http://suwayomi.test', some.fetch)).toEqual({ updated: ['fine 1.6.2'], failed: ['Broken'] });

    const all = fakeSuwayomi([{ name: 'Broken', isInstalled: true, hasUpdate: true }], ['broken']);
    await expect(updateExtensions('http://suwayomi.test', all.fetch)).rejects.toThrow('No extension could be updated: Broken');
  });
});

describe('the store Suwayomi reads its extensions from', () => {
  const GOOD = { pkgName: 'eu.kanade.tachiyomi.extension.en.good', name: 'Good', lang: 'en', isNsfw: false, isInstalled: false, hasUpdate: false };

  /** A Suwayomi with these stores, that lists GOOD only while it has one. storeAway: a store can't be added. */
  function suwayomiWith(stores: string[], storeAway = false) {
    const added: string[] = [];
    const fetch = (async (_input: string | URL | Request, init: RequestInit = {}) => {
      const { query, variables } = JSON.parse(String(init.body));
      if (query.includes('addExtensionStore')) {
        if (storeAway) return json({ data: null, errors: [{ message: 'HTTP error 503' }] });
        added.push(variables.url);
        stores.push(variables.url);
        return json({ data: { addExtensionStore: { clientMutationId: null } } });
      }
      if (query.includes('extensionStores')) {
        return json({ data: { extensionStores: { nodes: stores.map((indexUrl) => ({ indexUrl })) } } });
      }
      let extensions: unknown[] = [];
      if (stores.length > 0) extensions = [GOOD];
      return json({ data: { fetchExtensions: { extensions } } });
    }) as typeof globalThis.fetch;
    return { client: extensionsClient('http://suwayomi.test', fetch), added };
  }

  it('is given back when Suwayomi forgot it, as it does when it starts while the store is away', async () => {
    const sw = suwayomiWith([]);
    expect(await sw.client.list()).toEqual([GOOD]);
    expect(sw.added).toEqual(['https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.pb']);
  });

  it('is left as it is when Suwayomi has one', async () => {
    const sw = suwayomiWith(['https://store.test/index.pb']);
    expect(await sw.client.list()).toEqual([GOOD]);
    expect(sw.added).toEqual([]);
  });

  it('fails while the store is still away, rather than listing nothing', async () => {
    const sw = suwayomiWith([], true);
    await expect(sw.client.list()).rejects.toThrow('HTTP error 503');
  });
});
