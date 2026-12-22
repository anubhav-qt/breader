import { suwayomiAddress } from '../manga/suwayomi.ts';

/*
 * What Breader asks a Suwayomi about its extensions: the store's list, installing, updating and
 * removing one, and the few calls a trial makes (trial.ts). Home's Suwayomi and the test one
 * (SUWAYOMI_TRIAL_URL) are asked the same way.
 */

/** An extension as Suwayomi lists the store's. */
export interface StoreExtension {
  pkgName: string;
  name: string;
  lang: string;
  isNsfw: boolean;
  isInstalled: boolean;
  hasUpdate: boolean;
}

/** One of an extension's sources: a site in one language. */
export interface ExtensionSource {
  id: string;
  name: string;
  lang: string;
}

export interface Listed {
  id: number;
  title: string;
}

export interface ExtensionsClient {
  /** Whether it answers at all, asked quickly: false while it's down or still starting. */
  answers(): Promise<boolean>;
  /** The store's list, fetched again from the store. */
  list(): Promise<StoreExtension[]>;
  install(pkg: string): Promise<void>;
  update(pkg: string): Promise<string>;
  uninstall(pkg: string): Promise<void>;
  /** The sources an installed extension gives. */
  sourcesOf(pkg: string): Promise<ExtensionSource[]>;
  /** A source's popular list (POPULAR), or a search by name (SEARCH), its first page. */
  listOf(source: string, type: 'POPULAR' | 'SEARCH', q?: string): Promise<Listed[]>;
  /** A series' chapters, fetched from its site: their ids. */
  chapters(series: number): Promise<number[]>;
  /** A chapter's pages: the paths to fetch them at. */
  pages(chapter: number): Promise<string[]>;
  /** A picture's size in bytes. */
  picture(path: string): Promise<number>;
}

const ABOUT = 'query { aboutServer { name } }';
const LIST = 'mutation { fetchExtensions(input: {}) { extensions { pkgName name lang isNsfw isInstalled hasUpdate } } }';
const STORES = 'query { extensionStores { nodes { indexUrl } } }';
const ADD_STORE = 'mutation($url: String!) { addExtensionStore(input: { indexUrl: $url }) { clientMutationId } }';
const CHANGE = 'mutation($id: String!, $patch: UpdateExtensionPatchInput!) { updateExtension(input: { id: $id, patch: $patch }) { extension { name versionName } } }';
const SOURCES = 'query { sources { nodes { id name lang extension { pkgName } } } }';
const LISTED = 'mutation($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { mangas { id title } } }';
const CHAPTERS = 'mutation($id: Int!) { fetchChapters(input: { mangaId: $id }) { chapters { id } } }';
const PAGES = 'mutation($id: Int!) { fetchChapterPages(input: { chapterId: $id }) { pages } }';

/** The store every Suwayomi here starts with (EXTENSION_STORES, infra/compose.yml). */
const STORE = 'https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.pb';

/** How long Suwayomi has to say it's there. */
const ANSWERS_MS = 10_000;

/** A path Suwayomi gives a page at. */
const PAGE_PATH = /^\/api\/v1\/manga\/\d+\/chapter\/\d+\/page\/\d+$/;

/** Says a Suwayomi has no such extension in its store list: not loaded yet, or the store dropped it. */
class NotInList extends Error {}

/** How Suwayomi says the APK file it asked the store for is gone: its store list is old. */
const FILE_GONE = /HTTP error 404/;

/**
 * Whether installing may work once Suwayomi has fetched the store's list again: it didn't know the
 * extension yet, or it asked for an old version's file the store no longer has.
 */
function listMayHelp(err: unknown): boolean {
  if (err instanceof NotInList) return true;
  if (!(err instanceof Error)) return false;
  return FILE_GONE.test(err.message);
}

/** What Suwayomi said went wrong, its first line only. */
function firstLine(message: unknown): string {
  return String(message ?? '').split(/\r?\n/)[0].slice(0, 300);
}

/**
 * A client for one Suwayomi. timeout: how long one call may take; the store's list and an install
 * take a while, so the default is long.
 */
export function extensionsClient(url: string, fetchFn: typeof fetch = fetch, timeout = 120_000): ExtensionsClient {
  const { base, login } = suwayomiAddress(url);

  async function ask<T>(query: string, variables: Record<string, unknown> = {}, ms = timeout): Promise<T> {
    const res = await fetchFn(`${base}/api/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...login },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(ms),
    });
    const body = (await res.json()) as { data?: T | null; errors?: Array<{ message?: string }> };
    const error = body.errors?.[0];
    if (error) throw new Error(`Suwayomi said: ${firstLine(error.message)}`);
    if (!body.data) throw new Error('Suwayomi didn’t say.');
    return body.data;
  }

  async function change(pkg: string, patch: Record<string, boolean>): Promise<string> {
    const r = await ask<{ updateExtension: { extension: { name: string; versionName: string } | null } | null }>(CHANGE, { id: pkg, patch });
    const x = r.updateExtension?.extension;
    if (!x) throw new NotInList(`Suwayomi has no ${pkg} in its store list.`);
    return `${x.name} ${x.versionName}`;
  }

  /** Gives Suwayomi its store back: one that couldn't reach it as it started forgets it. */
  async function keepStore() {
    const r = await ask<{ extensionStores: { nodes: Array<{ indexUrl: string }> } }>(STORES);
    if (r.extensionStores.nodes.length > 0) return;
    await ask(ADD_STORE, { url: STORE });
  }

  async function list(): Promise<StoreExtension[]> {
    await keepStore();
    const r = await ask<{ fetchExtensions: { extensions: StoreExtension[] } }>(LIST);
    return r.fetchExtensions.extensions;
  }

  return {
    async answers() {
      try {
        await ask<{ aboutServer: { name: string } }>(ABOUT, {}, ANSWERS_MS);
        return true;
      } catch {
        return false;
      }
    },

    list,

    async install(pkg) {
      try {
        await change(pkg, { install: true });
      } catch (err) {
        if (!listMayHelp(err)) throw err;
        // A Suwayomi new to the store (the test one, at its first trial) knows none of its
        // extensions until it has fetched the store's list once, and one whose list is old asks
        // for files the store has since replaced.
        await list();
        await change(pkg, { install: true });
      }
    },

    update: (pkg) => change(pkg, { update: true }),

    async uninstall(pkg) {
      await change(pkg, { uninstall: true });
    },

    async sourcesOf(pkg) {
      const r = await ask<{ sources: { nodes: Array<ExtensionSource & { extension: { pkgName: string } | null }> } }>(SOURCES);
      const out: ExtensionSource[] = [];
      for (const s of r.sources.nodes) {
        if (s.extension?.pkgName !== pkg) continue;
        out.push({ id: s.id, name: s.name, lang: s.lang });
      }
      return out;
    },

    async listOf(source, type, q = '') {
      const input = { source, type, page: 1, query: q };
      const r = await ask<{ fetchSourceManga: { mangas: Listed[] } }>(LISTED, { input });
      return r.fetchSourceManga.mangas;
    },

    async chapters(series) {
      const r = await ask<{ fetchChapters: { chapters: Array<{ id: number }> } }>(CHAPTERS, { id: series });
      return r.fetchChapters.chapters.map((c) => c.id);
    },

    async pages(chapter) {
      const r = await ask<{ fetchChapterPages: { pages: string[] } }>(PAGES, { id: chapter });
      return r.fetchChapterPages.pages;
    },

    async picture(path) {
      if (!PAGE_PATH.test(path)) throw new Error('Suwayomi gave a page at an odd path.');
      const res = await fetchFn(`${base}${path}`, { headers: login, signal: AbortSignal.timeout(timeout) });
      if (!res.ok) throw new Error(`The page answered ${res.status}.`);
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength === 0) throw new Error('The page was empty.');
      return bytes.byteLength;
    },
  };
}
