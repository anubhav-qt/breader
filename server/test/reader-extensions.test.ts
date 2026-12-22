import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { EXTENSION_PKG, FAILS_OFF, GONE_SOURCES, MOST_EXTENSIONS, type ExtensionAdminRow, type ExtensionsAnswer } from '@breader/shared';
import { extensions, languageAsks, libraryExtensions } from '../src/db/schema.ts';
import { extensionsClient, type ExtensionsClient, type StoreExtension } from '../src/extensions/client.ts';
import { DEFAULT_SOURCES } from '../src/extensions/defaults.ts';
import { copyStore, keepInstalled, keepWanted, queueTrials, tryNext } from '../src/extensions/keeper.ts';
import { WORKED_2026_12_05 } from '../src/extensions/worked.ts';
import { readerSources, readersOwn } from '../src/extensions/sources.ts';
import { runTrial, searchWords } from '../src/extensions/trial.ts';
import { browser, env, primary, registered } from './helpers.ts';

/*
 * Readers' own sources: the trial on the test Suwayomi, the keeper on home's, and the routes a
 * library adds, drops and asks with. Suwayomi is a fake that keeps what's installed.
 */

const db = primary.db;
const pkgOf = (name: string) => `eu.kanade.tachiyomi.extension.en.${name}`;

/** How a fake extension behaves in a trial. */
interface Behaviour {
  /** The step it fails at, if any. */
  failAt?: 'install' | 'list' | 'search' | 'chapters' | 'pages' | 'pictures';
  /** The step it hangs at, if any. */
  hangAt?: 'list';
}

function fakeSuwayomi(store: StoreExtension[] = [], behaviours: Record<string, Behaviour> = {}) {
  const installed = new Set(store.filter((x) => x.isInstalled).map((x) => x.pkgName));
  const calls: string[] = [];
  /** Down or still starting: it doesn't answer. */
  const state = { down: false };
  let current = '';
  const fails = (step: Behaviour['failAt']) => behaviours[current]?.failAt === step;
  const client: ExtensionsClient = {
    async answers() {
      return !state.down;
    },
    async list() {
      return store.map((x) => ({ ...x, isInstalled: installed.has(x.pkgName) }));
    },
    async install(pkg) {
      calls.push(`install ${pkg}`);
      current = pkg;
      if (fails('install')) throw new Error('Failed to download');
      installed.add(pkg);
    },
    async update(pkg) {
      return pkg;
    },
    async uninstall(pkg) {
      calls.push(`uninstall ${pkg}`);
      installed.delete(pkg);
    },
    async sourcesOf(pkg) {
      return [
        { id: '1', name: 'French', lang: 'fr' },
        { id: '2', name: pkg, lang: 'en' },
      ];
    },
    async listOf(source, type, q) {
      calls.push(`${type} ${source}`);
      if (type === 'SEARCH') calls.push(`searched ${q}`);
      if (type === 'POPULAR' && behaviours[current]?.hangAt === 'list') await new Promise(() => {});
      if (type === 'POPULAR' && fails('list')) return [];
      if (type === 'SEARCH' && fails('search')) return [];
      return [{ id: 7, title: '[Some Group] A Long Series Title (Official)' }];
    },
    async chapters() {
      if (fails('chapters')) return [];
      return [1, 2, 3];
    },
    async pages(chapter) {
      if (fails('pages')) return [];
      return [1, 2, 3, 4].map((n) => `/api/v1/manga/7/chapter/${chapter}/page/${n}`);
    },
    async picture() {
      if (fails('pictures')) throw new Error('The page answered 500.');
      return 1000;
    },
  };
  return { client, installed, calls, state };
}

const storeEntry = (name: string, over: Partial<StoreExtension> = {}): StoreExtension => ({
  pkgName: pkgOf(name),
  name,
  lang: 'en',
  isNsfw: false,
  isInstalled: false,
  hasUpdate: false,
  ...over,
});

/** Puts an extension in the table as the store's copy would, in a state. */
async function known(name: string, state = 'new', over: Partial<typeof extensions.$inferInsert> = {}) {
  await db
    .insert(extensions)
    .values({ pkg: pkgOf(name), name, lang: 'en', state, ...over })
    .onConflictDoUpdate({ target: extensions.pkg, set: { state, listed: true, ...over } });
}

const rowOf = async (name: string) => (await db.select().from(extensions).where(eq(extensions.pkg, pkgOf(name))))[0];

beforeEach(async () => {
  // Only this file touches these tables, and files run one at a time.
  await db.delete(extensions);
  await db.delete(languageAsks);
});

describe('asking whether a Suwayomi is there', () => {
  const askedWith = (reply: () => Promise<Response>) => extensionsClient('http://suwayomi-trial:4567', vi.fn(reply) as unknown as typeof fetch);

  it('says yes once it tells its name', async () => {
    const client = askedWith(async () => Response.json({ data: { aboutServer: { name: 'Suwayomi-Server' } } }));
    expect(await client.answers()).toBe(true);
  });

  it('says no while it is down, starting or not itself', async () => {
    const down = askedWith(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await down.answers()).toBe(false);
    expect(await askedWith(async () => new Response('Bad Gateway', { status: 502 })).answers()).toBe(false);
    expect(await askedWith(async () => Response.json({ errors: [{ message: 'not ready' }] })).answers()).toBe(false);
    expect(await askedWith(async () => Response.json({ data: null })).answers()).toBe(false);
  });
});

describe('installing on a Suwayomi', () => {
  const PKG = 'eu.kanade.tachiyomi.extension.en.good';

  /** A Suwayomi that knows PKG once it has fetched the store's list (or from the start), and notes each call. */
  function suwayomiThat({ knows = false, storeHas = true, broken = false, stale = false } = {}) {
    const calls: string[] = [];
    let known = knows;
    let old = stale;
    const reply = async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string };
      if (query.includes('extensionStores')) {
        return Response.json({ data: { extensionStores: { nodes: [{ indexUrl: 'https://store.test/index.pb' }] } } });
      }
      if (query.includes('fetchExtensions')) {
        calls.push('list');
        if (storeHas) {
          known = true;
          old = false;
        }
        return Response.json({ data: { fetchExtensions: { extensions: [] } } });
      }
      calls.push('change');
      if (broken) return Response.json({ errors: [{ message: 'out of memory' }] });
      if (old) return Response.json({ errors: [{ message: 'Exception while fetching data (/updateExtension) : HTTP error 404' }] });
      let extension = null;
      if (known) extension = { name: 'Good', versionName: '1.4.2' };
      return Response.json({ data: { updateExtension: { extension } } });
    };
    const client = extensionsClient('http://suwayomi-trial:4567', vi.fn(reply) as unknown as typeof fetch);
    return { client, calls };
  }

  it('fetches the store’s list first when it is new to the store, then installs', async () => {
    const sw = suwayomiThat();
    await sw.client.install(PKG);
    expect(sw.calls).toEqual(['change', 'list', 'change']);
  });

  it('installs at once when it knows the extension', async () => {
    const sw = suwayomiThat({ knows: true });
    await sw.client.install(PKG);
    expect(sw.calls).toEqual(['change']);
  });

  it('says so when the store has no such extension', async () => {
    const sw = suwayomiThat({ storeHas: false });
    await expect(sw.client.install(PKG)).rejects.toThrow(`Suwayomi has no ${PKG} in its store list.`);
    expect(sw.calls).toEqual(['change', 'list', 'change']);
  });

  it('fetches the store’s list again when its list asks for a file the store no longer has, then installs', async () => {
    const sw = suwayomiThat({ knows: true, stale: true });
    await sw.client.install(PKG);
    expect(sw.calls).toEqual(['change', 'list', 'change']);
  });

  it('tries only once more when the file is still gone', async () => {
    const sw = suwayomiThat({ knows: true, stale: true, storeHas: false });
    await expect(sw.client.install(PKG)).rejects.toThrow('HTTP error 404');
    expect(sw.calls).toEqual(['change', 'list', 'change']);
  });

  it('fails at once on any other error, without fetching the list', async () => {
    const sw = suwayomiThat({ broken: true });
    await expect(sw.client.install(PKG)).rejects.toThrow('Suwayomi said: out of memory');
    expect(sw.calls).toEqual(['change']);
  });

  it('never fetches the list to update or remove one it doesn’t know', async () => {
    const sw = suwayomiThat();
    await expect(sw.client.update(PKG)).rejects.toThrow('in its store list');
    await expect(sw.client.uninstall(PKG)).rejects.toThrow('in its store list');
    expect(sw.calls).toEqual(['change', 'change']);
  });
});

describe('a trial', () => {
  it('reads an English source as a reader would, then removes the extension', async () => {
    const sw = fakeSuwayomi();
    const r = await runTrial(sw.client, pkgOf('good'), 1_000);
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.step)).toEqual(['install', 'list', 'search', 'chapters', 'pages', 'pictures']);
    expect(sw.calls).toContain('POPULAR 2');
    expect(sw.calls).toContain('searched A Long Series');
    expect(sw.calls.at(-1)).toBe(`uninstall ${pkgOf('good')}`);
    expect(sw.installed.size).toBe(0);
  });

  it('stops at the first failed step, says why, and still removes it', async () => {
    for (const step of ['install', 'list', 'search', 'chapters', 'pages', 'pictures'] as const) {
      const sw = fakeSuwayomi([], { [pkgOf('bad')]: { failAt: step } });
      const r = await runTrial(sw.client, pkgOf('bad'), 1_000);
      expect(r.ok, step).toBe(false);
      const last = r.steps.at(-1)!;
      expect(last.step).toBe(step);
      expect(last.ok).toBe(false);
      expect(last.said).toBeTruthy();
      expect(sw.calls.at(-1)).toBe(`uninstall ${pkgOf('bad')}`);
    }
  });

  it('searches by a title’s first 3 words outside brackets', () => {
    expect(searchWords('Jitoku o Oboeru Suki mo Nai. MTL')).toBe('Jitoku o Oboeru');
    expect(searchWords('[Hotate Chanpon (Hotate-chan)] Deriheru yondara wakareta')).toBe('Deriheru yondara wakareta');
    expect(searchWords('Tokar 浵卡 (laurus0711) cosplay Iuno')).toBe('Tokar 浵卡 cosplay');
    expect(searchWords('【Tag】  Solo  ')).toBe('Solo');
    expect(searchWords('One')).toBe('One');
    expect(searchWords('[Only Brackets]')).toBe('[Only Brackets]');
    expect(searchWords('(unclosed title here and more')).toBe('(unclosed title here');
    expect(searchWords('')).toBe('');
  });

  it('fails a step that takes too long', async () => {
    const sw = fakeSuwayomi([], { [pkgOf('slow')]: { hangAt: 'list' } });
    const r = await runTrial(sw.client, pkgOf('slow'), 50);
    expect(r.ok).toBe(false);
    expect(r.steps.at(-1)).toMatchObject({ step: 'list', ok: false });
    expect(r.steps.at(-1)!.said).toMatch(/took over/);
  });
});

describe('the keeper', () => {
  it('copies the store and unlists one gone from it', async () => {
    await known('gone', 'approved');
    const sw = fakeSuwayomi([storeEntry('one'), storeEntry('two', { isNsfw: true })]);
    expect(await copyStore(db, sw.client, [])).toEqual({ listed: 2, approved: 0 });
    expect(await rowOf('two')).toMatchObject({ state: 'new', adult: true, listed: true });
    expect(await rowOf('gone')).toMatchObject({ state: 'approved', listed: false });
  });

  it('approves those that worked in the trial, unless refused or turned off since', async () => {
    await known('passed', 'passed');
    await known('refused', 'refused');
    await known('off', 'off');
    const names = ['worked', 'passed', 'refused', 'off', 'untried'];
    const sw = fakeSuwayomi(names.map((n) => storeEntry(n)));
    const worked = ['worked', 'passed', 'refused', 'off'].map(pkgOf);
    expect(await copyStore(db, sw.client, worked)).toEqual({ listed: 5, approved: 2 });
    expect(await rowOf('worked')).toMatchObject({ state: 'approved', fails: 0 });
    expect(await rowOf('passed')).toMatchObject({ state: 'approved' });
    expect(await rowOf('refused')).toMatchObject({ state: 'refused' });
    expect(await rowOf('off')).toMatchObject({ state: 'off' });
    expect(await rowOf('untried')).toMatchObject({ state: 'new' });
    // Copied again the next day, it changes nothing.
    expect(await copyStore(db, sw.client, worked)).toEqual({ listed: 5, approved: 0 });
  });

  it('approves the default sources as the store is copied, never one refused or off', async () => {
    const [english, korean, refusedOne] = ['eu.kanade.tachiyomi.extension.en.mangago', 'eu.kanade.tachiyomi.extension.ko.toon11', 'eu.kanade.tachiyomi.extension.zh.dm5'];
    expect(DEFAULT_SOURCES).toEqual(expect.arrayContaining([english, korean, refusedOne]));
    await db.insert(extensions).values({ pkg: refusedOne, name: 'Dm5', lang: 'zh', state: 'refused' });
    const entry = (pkg: string) => ({ ...storeEntry('x'), pkgName: pkg, name: pkg.split('.').pop() ?? pkg });
    const sw = fakeSuwayomi([entry(english), entry(korean), entry(refusedOne), storeEntry('untried')]);
    expect(await copyStore(db, sw.client)).toEqual({ listed: 4, approved: 2 });
    const states = await db.select({ pkg: extensions.pkg, state: extensions.state }).from(extensions);
    const stateOf = (pkg: string) => states.find((row) => row.pkg === pkg)?.state;
    expect(stateOf(english)).toBe('approved');
    expect(stateOf(korean)).toBe('approved');
    expect(stateOf(refusedOne)).toBe('refused');
    expect(stateOf(pkgOf('untried'))).toBe('new');
  });

  it('approves the 422 left of those that read through to pictures on 2026-12-05', () => {
    expect(WORKED_2026_12_05).toHaveLength(422);
    expect(new Set(WORKED_2026_12_05).size).toBe(422);
  });

  it('installs every approved one ahead, added by a library or not, and never one not approved', async () => {
    await known('added', 'approved');
    await known('ahead', 'approved');
    await known('core', 'approved');
    await known('off', 'off');
    await known('asked', 'queued');
    const { libraryId } = await registered();
    await db.insert(libraryExtensions).values([{ libraryId, pkg: pkgOf('added') }, { libraryId, pkg: pkgOf('off') }]);
    const names = ['added', 'ahead', 'off', 'asked'];
    const sw = fakeSuwayomi([...names.map((n) => storeEntry(n)), storeEntry('core', { isInstalled: true })]);
    const start = new Date('2026-12-01T00:00:00Z');

    const r = await keepInstalled(db, sw.client, start);
    expect(new Set(r.installed)).toEqual(new Set([pkgOf('added'), pkgOf('ahead')]));
    expect(r.removed).toEqual([]);
    expect((await rowOf('ahead')).installedAt).toEqual(start);
    // The core was there already: never marked as installed here, so never removed.
    expect(await rowOf('core')).toMatchObject({ core: true, installedAt: null });
    expect(sw.installed.has(pkgOf('off'))).toBe(false);
    expect(sw.installed.has(pkgOf('asked'))).toBe(false);
    // Run again, it has nothing to do.
    expect(await keepInstalled(db, sw.client, start)).toEqual({ installed: [], removed: [] });
  });

  it('removes one put on for readers at once when it’s turned off or refused, never the core', async () => {
    await known('dead', 'approved');
    await known('refused', 'approved');
    await known('kept', 'approved');
    const names = ['dead', 'refused', 'kept'];
    const sw = fakeSuwayomi([...names.map((n) => storeEntry(n)), storeEntry('core', { isInstalled: true })]);
    await keepInstalled(db, sw.client);
    await db.update(extensions).set({ state: 'off' }).where(eq(extensions.pkg, pkgOf('dead')));
    await db.update(extensions).set({ state: 'refused' }).where(eq(extensions.pkg, pkgOf('refused')));
    await db.update(extensions).set({ state: 'off' }).where(eq(extensions.pkg, pkgOf('core')));

    const r = await keepInstalled(db, sw.client);
    expect(new Set(r.removed)).toEqual(new Set([pkgOf('dead'), pkgOf('refused')]));
    expect(sw.installed.has(pkgOf('dead'))).toBe(false);
    expect(sw.installed.has(pkgOf('refused'))).toBe(false);
    expect(sw.installed.has(pkgOf('kept'))).toBe(true);
    expect(sw.installed.has(pkgOf('core'))).toBe(true);
    expect((await rowOf('dead')).installedAt).toBeNull();
  });

  it('never takes one it put on for the core, and marks one that failed to go on as not there', async () => {
    // Put on, then the worker stopped before it could say so: marked first, so it's still a reader's.
    await known('half', 'approved', { installedAt: new Date() });
    await known('broken', 'approved');
    const sw = fakeSuwayomi([storeEntry('half', { isInstalled: true }), storeEntry('broken')], { [pkgOf('broken')]: { failAt: 'install' } });
    expect(await keepInstalled(db, sw.client)).toEqual({ installed: [], removed: [] });
    expect(await rowOf('half')).toMatchObject({ core: false });
    expect((await rowOf('broken')).installedAt).toBeNull();
  });

  it('tries the queued one asked for first, and marks it passed or failed', async () => {
    await known('fine', 'queued');
    await known('broken', 'queued');
    const sw = fakeSuwayomi([], { [pkgOf('broken')]: { failAt: 'pages' } });
    const first = await tryNext(db, sw.client, new Date(), 1_000);
    const second = await tryNext(db, sw.client, new Date(), 1_000);
    expect([first, second].map((t) => t?.pkg).sort()).toEqual([pkgOf('broken'), pkgOf('fine')]);
    expect(await rowOf('fine')).toMatchObject({ state: 'passed' });
    expect(await rowOf('broken')).toMatchObject({ state: 'failed' });
    expect((await rowOf('broken')).trial?.steps.at(-1)?.step).toBe('pages');
    expect(await tryNext(db, sw.client, new Date(), 1_000)).toBeNull();
  });

  it('tries nothing while the test Suwayomi is down or starting, so no source fails for it', async () => {
    await known('asked', 'queued');
    await known('daily', 'approved', { installedAt: new Date() });
    const sw = fakeSuwayomi();
    sw.state.down = true;
    const day = new Date('2026-12-01T00:00:00Z');
    expect(await tryNext(db, sw.client, day, 1_000)).toBeNull();
    expect(sw.calls).toEqual([]);
    expect(await rowOf('asked')).toMatchObject({ state: 'queued', trial: null });
    expect(await rowOf('daily')).toMatchObject({ state: 'approved', fails: 0, checkedAt: null });
    sw.state.down = false;
    expect(await tryNext(db, sw.client, day, 1_000)).toMatchObject({ pkg: pkgOf('asked'), kind: 'trial', ok: true });
  });

  it('turns one off for everyone after failing its daily check 3 times in a row', async () => {
    await known('flaky', 'approved', { installedAt: new Date() });
    const sw = fakeSuwayomi([], { [pkgOf('flaky')]: { failAt: 'list' } });
    let day = new Date('2026-12-01T00:00:00Z');
    for (let i = 1; i <= FAILS_OFF; i++) {
      expect(await tryNext(db, sw.client, day, 1_000)).toMatchObject({ kind: 'check', ok: false });
      day = new Date(day.getTime() + 25 * 3_600_000);
    }
    expect(await rowOf('flaky')).toMatchObject({ state: 'off', fails: FAILS_OFF });
  });

  it('counts only failures in a row, and checks each once a day', async () => {
    await known('mostly', 'approved', { installedAt: new Date(), fails: FAILS_OFF - 1 });
    const sw = fakeSuwayomi();
    const day = new Date('2026-12-01T00:00:00Z');
    expect(await tryNext(db, sw.client, day, 1_000)).toMatchObject({ kind: 'check', ok: true });
    expect(await rowOf('mostly')).toMatchObject({ state: 'approved', fails: 0 });
    expect(await tryNext(db, sw.client, new Date(day.getTime() + 3_600_000), 1_000)).toBeNull();
  });

  it('checks an approved one no library added yet, so the picker offers no dead one', async () => {
    await known('unused', 'approved');
    const sw = fakeSuwayomi([], { [pkgOf('unused')]: { failAt: 'list' } });
    const day = new Date('2026-12-01T00:00:00Z');
    expect(await tryNext(db, sw.client, day, 1_000)).toMatchObject({ pkg: pkgOf('unused'), kind: 'check', ok: false });
    expect(await rowOf('unused')).toMatchObject({ state: 'approved', fails: 1 });
  });

  it('checks an off one each day, and brings it back once it passes', async () => {
    await known('back', 'off', { fails: FAILS_OFF });
    const failing = fakeSuwayomi([], { [pkgOf('back')]: { failAt: 'pictures' } });
    let day = new Date('2026-12-01T00:00:00Z');
    expect(await tryNext(db, failing.client, day, 1_000)).toMatchObject({ kind: 'check', ok: false });
    expect(await rowOf('back')).toMatchObject({ state: 'off', fails: FAILS_OFF + 1 });
    day = new Date(day.getTime() + 25 * 3_600_000);
    expect(await tryNext(db, fakeSuwayomi().client, day, 1_000)).toMatchObject({ kind: 'check', ok: true });
    expect(await rowOf('back')).toMatchObject({ state: 'approved', fails: 0 });
  });

  it('never checks one new, passed, failed or refused', async () => {
    for (const state of ['new', 'passed', 'failed', 'refused']) await known(`left-${state}`, state);
    expect(await tryNext(db, fakeSuwayomi().client, new Date(), 1_000)).toBeNull();
  });

  it('tries a reader’s ask before a due check', async () => {
    await known('due', 'approved');
    await known('asked', 'queued');
    const sw = fakeSuwayomi();
    expect(await tryNext(db, sw.client, new Date(), 1_000)).toMatchObject({ pkg: pkgOf('asked'), kind: 'trial' });
    expect(await tryNext(db, sw.client, new Date(), 1_000)).toMatchObject({ pkg: pkgOf('due'), kind: 'check' });
  });

  it('leaves one the owner refused during its check refused', async () => {
    await known('meanwhile', 'off', { fails: FAILS_OFF });
    const sw = fakeSuwayomi();
    const picture = sw.client.picture;
    sw.client.picture = async (path) => {
      await db.update(extensions).set({ state: 'refused' }).where(eq(extensions.pkg, pkgOf('meanwhile')));
      return picture(path);
    };
    expect(await tryNext(db, sw.client, new Date(), 1_000)).toMatchObject({ kind: 'check', ok: true });
    expect(await rowOf('meanwhile')).toMatchObject({ state: 'refused' });
  });

  it('queues only those standing in the states given', async () => {
    await known('fresh', 'new');
    await known('yes', 'approved');
    await queueTrials(db, [pkgOf('fresh'), pkgOf('yes')], ['new']);
    expect((await rowOf('fresh')).state).toBe('queued');
    expect((await rowOf('yes')).state).toBe('approved');
  });
});

describe('the fallback and the core', () => {
  it('puts Breader’s defaults then every approved one a library added on Azure’s Suwayomi, and removes none', async () => {
    const { libraryId } = await registered();
    const defaults = [pkgOf('zdefault'), pkgOf('adefault'), pkgOf('offdefault')];
    await known('zdefault', 'approved', { core: true });
    await known('adefault', 'approved');
    await known('offdefault', 'off');
    await known('wanted', 'approved');
    await known('picked', 'approved');
    await known('approved', 'approved');
    await known('there', 'approved');
    await known('refused', 'refused');
    await db.insert(libraryExtensions).values([
      { libraryId, pkg: pkgOf('wanted') },
      { libraryId, pkg: pkgOf('picked') },
      { libraryId, pkg: pkgOf('there') },
      { libraryId, pkg: pkgOf('refused') },
      { libraryId, pkg: pkgOf('adefault') },
    ]);
    const names = ['zdefault', 'adefault', 'offdefault', 'wanted', 'picked', 'approved', 'refused'];
    const azure = fakeSuwayomi([...names.map((name) => storeEntry(name)), storeEntry('there', { isInstalled: true }), storeEntry('extra', { isInstalled: true })]);
    const order = ['zdefault', 'adefault', 'picked', 'wanted'].map(pkgOf);
    expect(await keepWanted(db, azure.client, defaults)).toEqual(order);
    expect(azure.calls).toEqual(order.map((pkg) => `install ${pkg}`));
    expect(azure.installed).toEqual(new Set([...order, pkgOf('there'), pkgOf('extra')]));
    // It writes nothing: home keeps the rows.
    expect((await rowOf('wanted')).installedAt).toBeNull();
    expect((await rowOf('adefault')).core).toBe(false);
    expect(await keepWanted(db, azure.client, defaults)).toEqual([]);
  });

  it('puts on Breader’s own default sources when none is passed', async () => {
    const first = DEFAULT_SOURCES[0];
    await db.insert(extensions).values({ pkg: first, name: 'first', lang: 'en', state: 'approved' });
    const azure = fakeSuwayomi([{ ...storeEntry('first'), pkgName: first }]);
    expect(await keepWanted(db, azure.client)).toEqual([first]);
  });

  it('goes on past one that fails to go on, and tries it again next time', async () => {
    await known('broken', 'approved');
    await known('fine', 'approved');
    const azure = fakeSuwayomi([storeEntry('broken'), storeEntry('fine')], { [pkgOf('broken')]: { failAt: 'install' } });
    const defaults = [pkgOf('broken'), pkgOf('fine')];
    expect(await keepWanted(db, azure.client, defaults)).toEqual([pkgOf('fine')]);
    expect(azure.installed).toEqual(new Set([pkgOf('fine')]));
    expect(await keepWanted(db, azure.client, defaults)).toEqual([]);
    expect(azure.calls.filter((c) => c === `install ${pkgOf('broken')}`)).toHaveLength(2);
  });

  it('skips one the store no longer lists', async () => {
    await known('gone', 'approved');
    await known('kept', 'approved');
    const azure = fakeSuwayomi([storeEntry('kept')]);
    expect(await keepWanted(db, azure.client, [pkgOf('gone'), pkgOf('kept')])).toEqual([pkgOf('kept')]);
    expect(azure.calls).toEqual([`install ${pkgOf('kept')}`]);
  });

  it('asks nothing of Suwayomi when nothing is wanted', async () => {
    await known('approved', 'approved');
    await known('refused', 'refused');
    const azure = fakeSuwayomi();
    azure.client.list = async () => {
      throw new Error('asleep');
    };
    expect(await keepWanted(db, azure.client, [pkgOf('refused')])).toEqual([]);
  });

  it('marks home’s own extensions core, and asks a reader’s own only for them', async () => {
    const { libraryId } = await registered();
    await known('mangafire', 'new');
    await known('picked', 'approved');
    await known('shelved', 'approved');
    await db.insert(libraryExtensions).values({ libraryId, pkg: pkgOf('picked') });
    const home = fakeSuwayomi([storeEntry('mangafire', { isInstalled: true }), storeEntry('picked'), storeEntry('shelved')]);
    await keepInstalled(db, home.client);
    expect(await rowOf('mangafire')).toMatchObject({ core: true });
    expect(await rowOf('picked')).toMatchObject({ core: false });

    const sources = await readerSources(db)();
    expect(sources.readerOnly).toEqual(new Set([pkgOf('picked'), pkgOf('shelved')]));
    expect(readersOwn([pkgOf('picked'), pkgOf('mangafire'), 'odd'], sources)).toEqual(new Set([pkgOf('picked')]));
    expect(readersOwn(undefined, sources)).toEqual(new Set());

    // Taken off home by hand, it isn't core any more.
    home.installed.delete(pkgOf('mangafire'));
    await keepInstalled(db, home.client);
    expect(await rowOf('mangafire')).toMatchObject({ core: false });
  });

  it('puts Breader’s Default Sources on home as the core, takes one put on for readers, and forces none', async () => {
    const start = new Date('2026-12-01T00:00:00Z');
    await known('fresh', 'approved');
    await known('readers', 'approved', { installedAt: start });
    await known('dead', 'off');
    await known('refused', 'refused');
    await known('unchecked', 'new');
    await known('broken', 'approved');
    const defaults = ['fresh', 'readers', 'dead', 'refused', 'unchecked', 'broken', 'unknown'].map(pkgOf);
    const home = fakeSuwayomi(
      [storeEntry('fresh'), storeEntry('readers', { isInstalled: true }), storeEntry('dead'), storeEntry('refused'), storeEntry('unchecked'), storeEntry('broken')],
      { [pkgOf('broken')]: { failAt: 'install' } },
    );

    const r = await keepInstalled(db, home.client, start, defaults);
    expect(r).toEqual({ installed: [pkgOf('fresh')], removed: [] });
    expect(await rowOf('fresh')).toMatchObject({ core: true, installedAt: null });
    expect(await rowOf('readers')).toMatchObject({ core: true, installedAt: null });
    expect(home.installed.has(pkgOf('readers'))).toBe(true);
    for (const name of ['dead', 'refused', 'unchecked']) {
      expect(home.installed.has(pkgOf(name))).toBe(false);
      expect(await rowOf(name)).toMatchObject({ core: false });
    }
    expect(await rowOf('broken')).toMatchObject({ core: false, installedAt: null });

    // Next run: what's on stays, and the one that failed is tried again.
    expect(await keepInstalled(db, home.client, start, defaults)).toEqual({ installed: [], removed: [] });
    expect(home.calls.filter((c) => c === `install ${pkgOf('broken')}`)).toHaveLength(2);
    expect(home.calls.filter((c) => c === `install ${pkgOf('fresh')}`)).toHaveLength(1);
    expect(await rowOf('fresh')).toMatchObject({ core: true });
  });

  it('takes a source gone for everyone off home, the core or a reader’s, and never puts it back', async () => {
    await known('blocked', 'approved', { core: true });
    await known('fine', 'approved', { core: true });
    const home = fakeSuwayomi([storeEntry('blocked', { isInstalled: true }), storeEntry('fine', { isInstalled: true })]);
    const gone = [pkgOf('blocked')];
    expect(await keepInstalled(db, home.client, new Date(), [], gone)).toEqual({ installed: [], removed: gone });
    expect(home.installed.has(pkgOf('blocked'))).toBe(false);
    expect(home.installed.has(pkgOf('fine'))).toBe(true);
    expect(await rowOf('blocked')).toMatchObject({ state: 'refused', core: false, installedAt: null });
    expect(await rowOf('fine')).toMatchObject({ state: 'approved', core: true });
    // Next run: nothing more to do, though a list still names it.
    expect(await keepInstalled(db, home.client, new Date(), gone, gone)).toEqual({ installed: [], removed: [] });
    const sources = await readerSources(db)();
    expect(readersOwn(gone, sources)).toEqual(new Set());
  });

  it('never approves or lists as a default a source gone for everyone', () => {
    for (const { pkg } of GONE_SOURCES) {
      expect(DEFAULT_SOURCES).not.toContain(pkg);
      expect(WORKED_2026_12_05).not.toContain(pkg);
    }
  });

  it('keeps a default that went on before a crash as the core', async () => {
    // Put on for readers, then made a default: on home with its mark still set.
    await known('half', 'approved', { installedAt: new Date() });
    const home = fakeSuwayomi([storeEntry('half', { isInstalled: true })]);
    expect(await keepInstalled(db, home.client, new Date(), [pkgOf('half')])).toEqual({ installed: [], removed: [] });
    expect(await rowOf('half')).toMatchObject({ core: true, installedAt: null });
  });

  it('lists each default source once, every one a store package, and never MangaDex', () => {
    expect(DEFAULT_SOURCES.length).toBeGreaterThan(0);
    expect(new Set(DEFAULT_SOURCES).size).toBe(DEFAULT_SOURCES.length);
    for (const pkg of DEFAULT_SOURCES) expect(pkg).toMatch(EXTENSION_PKG);
    // MangaDex is read straight from MangaDex: its extension too would show it twice.
    expect(DEFAULT_SOURCES.some((pkg) => pkg.endsWith('.mangadex'))).toBe(false);
  });

  it('counts every one a reader asked for, or that was installed for them, as theirs; never the core or one still new', async () => {
    await known('core', 'approved', { core: true });
    await known('untouched', 'new');
    await known('byhand', 'new', { installedAt: new Date() });
    for (const state of ['queued', 'passed', 'failed', 'approved', 'refused', 'off']) await known(state, state);
    await known('night', 'approved', { adult: true });
    const sources = await readerSources(db)();
    const expected = ['byhand', 'queued', 'passed', 'failed', 'approved', 'refused', 'off', 'night'].map(pkgOf);
    expect(sources.readerOnly).toEqual(new Set(expected));
    expect(sources.approved).toEqual(new Set([pkgOf('core'), pkgOf('approved'), pkgOf('night')]));
    // One the store marks 18+ too (only its 18+ series hide); one not approved never.
    const sent = [pkgOf('approved'), pkgOf('night'), pkgOf('off')];
    expect(readersOwn(sent, sources)).toEqual(new Set([pkgOf('approved'), pkgOf('night')]));
  });

  it('keeps the last read while the database is away, and fails with none read', async () => {
    await known('picked', 'approved');
    let away = false;
    const flaky = new Proxy(db, {
      get(target, name, receiver) {
        if (name === 'select' && away) {
          return () => {
            throw new Error('database away');
          };
        }
        return Reflect.get(target, name, receiver);
      },
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(now);
      const read = readerSources(flaky);
      expect((await read()).readerOnly).toEqual(new Set([pkgOf('picked')]));
      away = true;
      // Two minutes later, past what's kept: the last read stands.
      clock.mockReturnValue(now + 120_000);
      expect((await read()).readerOnly).toEqual(new Set([pkgOf('picked')]));
      await expect(readerSources(flaky)()).rejects.toThrow('database away');
    } finally {
      clock.mockRestore();
    }
  });
});

describe('a library’s sources', () => {
  it('lists the approved ones, and adds and drops one', async () => {
    const { b } = await registered();
    await known('listed', 'approved');
    await known('waiting', 'passed');
    await known('everyones', 'approved', { core: true });
    let r = await b.get('/v1/extensions');
    expect(r.status).toBe(200);
    expect((r.body as ExtensionsAnswer).approved.map((x) => x.pkg)).toEqual([pkgOf('listed')]);

    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('listed') })).status).toBe(200);
    // Twice is the same as once.
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('listed') })).status).toBe(200);
    r = await b.get('/v1/extensions');
    expect(r.body.mine).toEqual([pkgOf('listed')]);

    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('listed') })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('listed') })).status).toBe(200);
    r = await b.get('/v1/extensions');
    expect(r.body.mine).toEqual([]);
  });

  it('turns away one not approved, unlisted, unknown or oddly named', async () => {
    const { b } = await registered();
    await known('passed', 'passed');
    await known('unlisted', 'approved', { listed: false });
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('passed') })).body.code).toBe('extension_not_approved');
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('unlisted') })).body.code).toBe('extension_not_approved');
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('nowhere') })).status).toBe(404);
    for (const pkg of ['', 'x', 'eu.kanade/../x.y', 'A.B.C', `${'a'.repeat(301)}.b.c`, 42]) {
      expect((await b.post('/v1/extensions/add', { pkg })).status, String(pkg).slice(0, 20)).toBe(400);
    }
    expect((await b.post('/v1/extensions/add', {})).status).toBe(400);
  });

  it('lists Breader’s Default Sources, MangaDex first, and turns one off and on for this library alone', async () => {
    const { b } = await registered();
    const { b: other } = await registered();
    await known('weebcentral', 'new', { core: true });
    await known('asurascans', 'approved', { core: true });
    let r = await b.get('/v1/extensions');
    const answer = r.body as ExtensionsAnswer;
    expect(answer.core.map((x) => x.name)).toEqual(['MangaDex', 'asurascans', 'weebcentral']);
    expect(answer.core[0]).toEqual({ pkg: 'mangadex', name: 'MangaDex', lang: 'all', adult: false });
    expect(answer.off).toEqual([]);

    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('weebcentral') })).status).toBe(200);
    // Twice is the same as once.
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(200);
    r = await b.get('/v1/extensions');
    expect([...r.body.off].sort()).toEqual(['mangadex', pkgOf('weebcentral')].sort());
    expect(r.body.mine).toEqual([]);
    expect((await other.get('/v1/extensions')).body.off).toEqual([]);

    expect((await b.post('/v1/extensions/add', { pkg: 'mangadex' })).status).toBe(200);
    expect((await b.post('/v1/extensions/add', { pkg: 'mangadex' })).status).toBe(200);
    expect((await b.get('/v1/extensions')).body.off).toEqual([pkgOf('weebcentral')]);
  });

  it('never says one is off once it is no longer a default', async () => {
    const { b } = await registered();
    await known('gone', 'approved', { core: true });
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('gone') })).status).toBe(200);
    await db.update(extensions).set({ core: false }).where(eq(extensions.pkg, pkgOf('gone')));
    expect((await b.get('/v1/extensions')).body.off).toEqual([]);
  });

  it('never turns off the last source on, a default or the library’s own', async () => {
    const { b } = await registered();
    await known('asurascans', 'approved', { core: true });
    await known('picked', 'approved');
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(200);
    let r = await b.post('/v1/extensions/remove', { pkg: pkgOf('asurascans') });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('extension_last');

    // One of its own on: the last default may go, and then its own is the last.
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('picked') })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('asurascans') })).status).toBe(200);
    r = await b.post('/v1/extensions/remove', { pkg: pkgOf('picked') });
    expect(r.body.code).toBe('extension_last');

    // One already off may be turned off again; one of its own that isn't approved counts for nothing.
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(200);
    await db.update(extensions).set({ state: 'off' }).where(eq(extensions.pkg, pkgOf('picked')));
    expect((await b.post('/v1/extensions/add', { pkg: 'mangadex' })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).body.code).toBe('extension_last');
  });

  it('counts a source the store marks 18+ for the last one on, as any other', async () => {
    const { b } = await registered();
    await known('asurascans', 'approved', { core: true });
    await known('nightcore', 'approved', { core: true, adult: true });
    await known('nightown', 'approved', { adult: true });
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('nightown') })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('asurascans') })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('nightcore') })).status).toBe(200);
    // The last one on is 18+ marked, and stays.
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('nightown') })).body.code).toBe('extension_last');
  });

  it('keeps each language a library asks for once, by any case, and lists it as asked', async () => {
    const { b } = await registered();
    expect((await b.post('/v1/extensions/ask-language', { name: '  Tagalog  ' })).status).toBe(200);
    expect((await b.post('/v1/extensions/ask-language', { name: 'TAGALOG' })).status).toBe(200);
    expect((await b.post('/v1/extensions/ask-language', { name: 'Old   Norse' })).status).toBe(200);
    expect((await b.get('/v1/extensions')).body.askedLangs).toEqual(['Tagalog', 'Old Norse']);
    expect((await b.post('/v1/extensions/ask-language', { name: '   ' })).status).toBe(400);
    expect((await b.post('/v1/extensions/ask-language', { name: 'x'.repeat(61) })).status).toBe(400);
    expect((await b.post('/v1/extensions/ask-language', {})).status).toBe(400);
    // Another library's asks are its own.
    const other = await registered();
    expect((await other.b.get('/v1/extensions')).body.askedLangs).toEqual([]);
  });

  it('never leaves none on when several go at once', async () => {
    const names = ['asurascans', 'bato', 'comick', 'demon'];
    for (const name of names) await known(name, 'approved', { core: true });
    const pkgs = ['mangadex', ...names.map(pkgOf)];
    for (let round = 0; round < 5; round++) {
      const { b } = await registered();
      const answers = await Promise.all(pkgs.map((pkg) => b.post('/v1/extensions/remove', { pkg })));
      expect(answers.filter((r) => r.status === 200)).toHaveLength(pkgs.length - 1);
      expect((await b.get('/v1/extensions')).body.off).toHaveLength(pkgs.length - 1);
    }
  });

  it('keeps a default on that the library added as its own while it was no default', async () => {
    const { b } = await registered();
    await known('roams', 'approved', { core: true });
    await known('stays', 'approved', { core: true });
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('roams') })).status).toBe(200);
    expect((await b.post('/v1/extensions/remove', { pkg: pkgOf('stays') })).status).toBe(200);
    await db.update(extensions).set({ core: false }).where(eq(extensions.pkg, pkgOf('roams')));
    await db.update(extensions).set({ core: false }).where(eq(extensions.pkg, pkgOf('stays')));
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('roams') })).status).toBe(200);
    await db.update(extensions).set({ core: true }).where(eq(extensions.pkg, pkgOf('roams')));
    await db.update(extensions).set({ core: true }).where(eq(extensions.pkg, pkgOf('stays')));
    // The one added is on; the one never added is off as the library left it.
    expect((await b.get('/v1/extensions')).body.off).toEqual([pkgOf('stays')]);
  });

  it('holds a library to its most', async () => {
    const { b } = await registered();
    for (let i = 0; i <= MOST_EXTENSIONS; i++) await known(`many${i}`, 'approved');
    for (let i = 0; i < MOST_EXTENSIONS; i++) {
      expect((await b.post('/v1/extensions/add', { pkg: pkgOf(`many${i}`) })).status).toBe(200);
    }
    // One it has already is still fine.
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('many0') })).status).toBe(200);
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf(`many${MOST_EXTENSIONS}`) })).body.code).toBe('extension_too_many');
  });

  it('asks for one, which queues a new one for a trial and shows as asked', async () => {
    const { b } = await registered();
    await known('wish', 'new');
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('wish'), note: '  Please  ' })).status).toBe(200);
    expect((await rowOf('wish')).state).toBe('queued');
    expect((await b.get('/v1/extensions')).body.asked.map((a: { pkg: string }) => a.pkg)).toEqual([pkgOf('wish')]);
    // Asked again, the note changes and nothing else.
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('wish') })).status).toBe(200);
  });

  it('turns away an ask for one approved, refused, off, unknown or with a long note', async () => {
    const { b } = await registered();
    await known('ok', 'approved');
    await known('no', 'refused');
    await known('dead', 'off');
    await known('fine', 'new');
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('ok') })).body.code).toBe('extension_approved');
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('no') })).body.code).toBe('extension_refused');
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('dead') })).body.code).toBe('extension_refused');
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('nowhere') })).status).toBe(404);
    expect((await b.post('/v1/extensions/ask', { pkg: pkgOf('fine'), note: 'x'.repeat(501) })).status).toBe(400);
  });

  it('lists the store without the approved, refused and off ones', async () => {
    const { b } = await registered();
    await known('ok', 'approved');
    await known('no', 'refused');
    await known('maybe', 'failed');
    const r = await b.get('/v1/extensions/store');
    expect(r.body.items.map((x: { pkg: string }) => x.pkg)).toEqual([pkgOf('maybe')]);
  });

  it('needs a library', async () => {
    const b = browser();
    expect((await b.get('/v1/extensions')).status).toBe(401);
    expect((await b.post('/v1/extensions/add', { pkg: pkgOf('x') })).status).toBe(401);
    expect((await b.post('/v1/extensions/remove', { pkg: 'mangadex' })).status).toBe(401);
  });
});

describe('the admin page’s sources', () => {
  const admin = { authorization: `Bearer ${env.ADMIN_TOKEN}` };

  it('shows each language asked once with how many libraries asked, and Done clears it for all', async () => {
    const one = await registered();
    const two = await registered();
    await one.b.post('/v1/extensions/ask-language', { name: 'Tagalog' });
    await two.b.post('/v1/extensions/ask-language', { name: 'tagalog' });
    await two.b.post('/v1/extensions/ask-language', { name: 'Basque' });
    const b = browser();
    expect((await b.get('/admin/languages/asks')).status).toBe(401);
    const rows = (await b.get('/admin/languages/asks', admin)).body.rows as Array<{ key: string; name: string; libraries: number }>;
    // Asked most first, though Basque was asked last.
    expect(rows).toEqual([
      expect.objectContaining({ key: 'tagalog', name: 'Tagalog', libraries: 2 }),
      expect.objectContaining({ key: 'basque', name: 'Basque', libraries: 1 }),
    ]);
    expect((await b.get('/admin/status', admin)).body.languageAsks).toBe(2);
    expect((await b.post('/admin/languages/asks/done', { keys: [] }, admin)).status).toBe(400);
    expect((await b.post('/admin/languages/asks/done', { keys: ['tagalog'] })).status).toBe(401);
    expect((await b.post('/admin/languages/asks/done', { keys: ['tagalog'] }, admin)).body).toEqual({ done: 2 });
    expect((await b.get('/admin/status', admin)).body.languageAsks).toBe(1);
    expect((await one.b.get('/v1/extensions')).body.askedLangs).toEqual([]);
  });

  it('lists the asked-for and tried ones with their asks and libraries, or the whole store', async () => {
    const { b } = await registered();
    await known('quiet', 'new');
    await known('wish', 'new');
    await known('tried', 'passed', { trial: { at: '2026-12-01T00:00:00.000Z', ok: true, steps: [] } });
    await known('used', 'approved');
    await b.post('/v1/extensions/ask', { pkg: pkgOf('wish'), note: 'Please' });
    await b.post('/v1/extensions/add', { pkg: pkgOf('used') });

    const r = await browser().get('/admin/extensions', admin);
    expect(r.status).toBe(200);
    const rows = r.body.rows as ExtensionAdminRow[];
    expect(rows.map((x) => x.name)).toEqual(['tried', 'used', 'wish']);
    expect(rows.find((x) => x.name === 'wish')).toMatchObject({ state: 'queued', asks: [{ note: 'Please' }], libraries: 0 });
    expect(rows.find((x) => x.name === 'used')).toMatchObject({ libraries: 1, installed: false });
    expect(rows.find((x) => x.name === 'tried')?.trial).toMatchObject({ ok: true });

    const all = await browser().get('/admin/extensions?all=1', admin);
    expect(all.body.rows.map((x: ExtensionAdminRow) => x.name)).toEqual(['quiet', 'tried', 'used', 'wish']);
  });

  it('tries, approves and refuses some at once', async () => {
    await known('a', 'passed');
    await known('b', 'failed');
    await known('c', 'approved');
    const act = (pkgs: string[], what: string) => browser().post('/admin/extensions', { pkgs, act: what }, admin);

    // An approved one isn't queued: its daily check tries it.
    expect((await act([pkgOf('a'), pkgOf('c')], 'trial')).body).toEqual({ changed: 1 });
    expect((await rowOf('a')).state).toBe('queued');
    expect((await rowOf('c')).state).toBe('approved');

    // The owner's pick stands, even over a failed trial, and its failed checks start from none.
    await db.update(extensions).set({ fails: 2 }).where(eq(extensions.pkg, pkgOf('b')));
    expect((await act([pkgOf('a'), pkgOf('b')], 'approve')).body).toEqual({ changed: 2 });
    expect(await rowOf('b')).toMatchObject({ state: 'approved', fails: 0 });

    expect((await act([pkgOf('a')], 'refuse')).body).toEqual({ changed: 1 });
    expect((await rowOf('a')).state).toBe('refused');
    expect((await act([pkgOf('nowhere')], 'approve')).body).toEqual({ changed: 0 });
  });

  it('turns away an odd act, no pkgs, and anyone without the token', async () => {
    const b = browser();
    for (const bad of [{ pkgs: [pkgOf('a')], act: 'delete' }, { pkgs: [], act: 'approve' }, { pkgs: ['nope'], act: 'approve' }, { act: 'approve' }]) {
      expect((await b.post('/admin/extensions', bad, admin)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await b.get('/admin/extensions')).status).toBe(401);
    expect((await b.post('/admin/extensions', { pkgs: [pkgOf('a')], act: 'approve' })).status).toBe(401);
    expect((await b.get('/admin/extensions', { authorization: 'Bearer wrong' })).status).toBe(401);
  });
});
