import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The service worker (public/sw.js), run against a fake browser: it keeps the app whole for
 * offline, a build at a time, and never keeps the app's page in place of a file a new release took
 * away.
 */

type Event = { request?: Request; data?: unknown; respondWith: (p: Promise<Response>) => void; waitUntil: (p: Promise<unknown>) => void };
type Answer = (path: string) => Response | Promise<Response>;

const HOME = 'https://breader.site';
const DAY = 24 * 3_600_000;
const SHELL = 'breader-shell-v1';
const FILES = 'breader-files-v1';

const script = (text = 'export {}') => new Response(text, { headers: { 'content-type': 'text/javascript' } });
const html = (text = '<!doctype html>', status = 200) => new Response(text, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const never = () => new Promise<Response>(() => {});
const offline = () => { throw new TypeError('Failed to fetch'); };

/** A build: its page names its main file and its list, which has the pieces loaded on demand too. */
function build(hash: string, pieces = ['Reader', 'epub', 'pdf']) {
  const main = `/assets/main-${hash}.js`;
  const list = `/assets/files-${hash}.json`;
  const later = pieces.map((name) => `/assets/${name}-${hash}.js`);
  const page = `<!doctype html><meta name="app-files" content="${list}"><script type="module" src="${main}"></script>`;
  const answer: Answer = (path) => {
    if (path === '/') return html(page);
    if (path === list) return Response.json([main, ...later]);
    if (path === main || later.includes(path)) return script(path);
    // What Pages gives for a file it hasn't got.
    if (path.startsWith('/assets/')) return html('<!doctype html>Not found', 404);
    return new Response('icon');
  };
  return { main, list, later, page, answer };
}
const OLD = build('aaaaaaaa');
const NEW = build('bbbbbbbb');

function boot(first: Answer, options: { saveData?: boolean; free?: number } = {}) {
  const stores = new Map<string, Map<string, Response>>();
  const full = { on: false };
  const broken = { on: false };
  const key = (r: Request | string) => (typeof r === 'string' ? new URL(r, HOME).href : r.url);
  const caches = {
    open: async (name: string) => {
      if (broken.on) throw new Error('UnknownError');
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name)!;
      const put = async (r: Request | string, res: Response) => {
        if (full.on) throw new Error('QuotaExceededError');
        m.set(key(r), res);
      };
      return {
        match: async (r: Request | string) => m.get(key(r))?.clone(),
        put,
        keys: async () => [...m.keys()].map((u) => new Request(u)),
        delete: async (r: Request | string) => m.delete(key(r)),
        addAll: async (paths: string[]) => { for (const p of paths) await put(p, await fetch(p)); },
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
  };
  const handlers: Record<string, (e: Event) => void> = {};
  const navigator = {
    connection: { saveData: options.saveData ?? false },
    storage: { estimate: async () => ({ quota: options.free ?? 10_000_000_000, usage: 0 }) },
  };
  const self = { addEventListener: (t: string, h: (e: Event) => void) => { handlers[t] = h; }, location: { origin: HOME }, navigator, skipWaiting: () => {}, clients: { claim: () => {} } };
  const network = { answer: first, asked: [] as string[] };
  const fetch = async (r: Request | string) => {
    const path = new URL(key(r)).pathname;
    network.asked.push(path);
    return network.answer(path);
  };
  new Function('self', 'caches', 'fetch', readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'))(self, caches, fetch);

  /** Sends the worker an event; what it answers, and when everything it does behind that is done. */
  function send(type: string, more: Partial<Event> = {}) {
    let answer: Promise<Response> | undefined;
    const work: Array<Promise<unknown>> = [];
    handlers[type]({ ...more, respondWith: (p) => { answer = p; }, waitUntil: (p) => { work.push(p); } });
    return { answer, done: Promise.all(work) };
  }
  const get = async (path: string) => send('fetch', { request: new Request(HOME + path) }).answer;
  // Node makes no navigation requests of its own.
  const navigate = (path = '/') => send('fetch', { request: { method: 'GET', mode: 'navigate', url: HOME + path } as Request });
  /** Opens the page and waits for the worker to finish behind it. */
  const open = async (path = '/') => {
    const { answer, done } = navigate(path);
    const text = await (await answer!).text();
    await done;
    return text;
  };
  const install = () => send('install').done;
  /** The page has loaded these and is idle (lib/keepLoaded.ts). */
  const idle = (loaded: string[] = []) => send('message', { data: { keep: loaded } }).done;
  const kept = async (path: string, cache = FILES) => (await (await caches.open(cache)).match(path)) ?? null;
  const filesKept = () => [...(stores.get(FILES)?.keys() ?? [])].map((u) => new URL(u).pathname).sort();
  return { get, navigate, open, install, idle, kept, filesKept, network, full, broken, caches, send };
}

const whole = (b: ReturnType<typeof build>) => [b.main, b.list, ...b.later].sort();

/** A browser with this build kept whole. */
async function withBuild(b: ReturnType<typeof build>, options = {}) {
  const sw = boot(b.answer, options);
  await sw.install();
  await sw.open();
  await sw.idle([b.main]);
  return sw;
}

describe('the service worker', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('keeps a build’s file for offline', async () => {
    const sw = boot(() => script());
    const res = await sw.get('/assets/LoginDialog-abc123.js');
    expect(await res!.text()).toBe('export {}');
    expect(await (await sw.kept('/assets/LoginDialog-abc123.js'))!.text()).toBe('export {}');
  });

  it('never keeps the app’s page in place of a file a new release took away', async () => {
    const sw = boot(() => html());
    const res = await sw.get('/assets/LoginDialog-old999.js');
    expect(res!.headers.get('content-type')).toContain('text/html');
    expect(await sw.kept('/assets/LoginDialog-old999.js')).toBeNull();
  });

  it('still gives a file when there’s no room to keep it', async () => {
    const sw = boot(() => script());
    sw.full.on = true;
    expect(await (await sw.get('/assets/Reader-abc123.js'))!.text()).toBe('export {}');
  });

  it('keeps the whole app once the page is idle, pieces never opened too', async () => {
    const sw = await withBuild(OLD);
    expect(sw.filesKept()).toEqual(whole(OLD));
    sw.network.answer = offline;
    expect(await sw.open()).toBe(OLD.page);
    expect(await (await sw.get(OLD.later[1]))!.text()).toBe(OLD.later[1]);
  });

  it('fetches nothing ahead before the page is idle', async () => {
    const sw = boot(OLD.answer);
    await sw.install();
    await sw.open();
    expect(sw.network.asked.filter((p) => p.startsWith('/assets/'))).toEqual([]);
  });

  it('asks for no file twice', async () => {
    const sw = await withBuild(OLD);
    sw.network.asked = [];
    await sw.idle([OLD.main]);
    expect(sw.network.asked).toEqual([]);
  });

  describe('a new release', () => {
    it('opens offline once all its files are kept', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      await sw.open();
      await sw.idle();
      sw.network.answer = offline;
      expect(await sw.open()).toBe(NEW.page);
    });

    it('opens the old page once more, and the new one from then on', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      expect(await sw.open()).toBe(OLD.page);
      await sw.idle([OLD.main]);
      expect(await sw.open()).toBe(NEW.page);
    });

    it('comes from the network while its files aren’t all here', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      expect(await sw.open()).toBe(OLD.page);
      // Closed before it was idle, so none of its files came.
      expect(await sw.open()).toBe(NEW.page);
    });

    it('is fetched only once the old page is idle, never while it opens', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      sw.network.asked = [];
      await sw.open();
      expect(sw.network.asked).toEqual(['/']);
    });

    it('leaves the old page opening while its own files aren’t here', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      await sw.open();
      sw.network.answer = offline;
      await sw.idle();
      expect(await sw.open()).toBe(OLD.page);
      for (const file of whole(OLD)) expect(await sw.kept(file)).not.toBeNull();
    });

    it('leaves the old page opening while a piece the old one had isn’t here, and goes on where it stopped', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = (path) => (path === NEW.later[2] ? offline() : NEW.answer(path));
      await sw.open();
      await sw.idle([NEW.main]);
      expect(await sw.kept(NEW.later[0])).not.toBeNull();
      sw.network.answer = offline;
      expect(await sw.open()).toBe(OLD.page);

      sw.network.answer = NEW.answer;
      sw.network.asked = [];
      await sw.idle([NEW.main]);
      expect(sw.network.asked).toEqual([NEW.later[2]]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(NEW.page);
    });

    it('never takes the app’s page for one of its files', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = (path) => (path === NEW.later[0] ? html() : NEW.answer(path));
      await sw.open();
      await sw.idle([NEW.main]);
      expect(await sw.kept(NEW.later[0])).toBeNull();
      sw.network.answer = offline;
      expect(await sw.open()).toBe(OLD.page);
    });

    it('leaves the old page opening when there’s no room for the new files', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      await sw.open();
      sw.full.on = true;
      await sw.idle([NEW.main]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(OLD.page);
    });

    it('leaves the old build’s pieces here while its page is open', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      expect(await sw.open()).toBe(OLD.page);
      await sw.idle([OLD.main]);
      // Opened for the first time now, and the release took it away.
      expect(await (await sw.get(OLD.later[2]))!.text()).toBe(OLD.later[2]);
    });

    it('lets go of the last build’s files nobody opened once the new one has opened', async () => {
      const sw = await withBuild(OLD);
      await sw.get(OLD.main);
      sw.network.answer = NEW.answer;
      await sw.open();
      await sw.idle([OLD.main]);
      expect(await sw.open()).toBe(NEW.page);
      await sw.idle([NEW.main]);
      // The main file was used, so a tab still open on the old build may ask for it.
      expect(sw.filesKept()).toEqual([OLD.main, OLD.list, ...whole(NEW)].sort());
    });
  });

  describe('a slow network', () => {
    beforeEach(() => { vi.useFakeTimers(); });

    it('opens the kept page at once, whatever the network does', async () => {
      const sw = await withBuild(OLD);
      // A phone just unlocked: its connection is dead, and nothing says so.
      sw.network.answer = never;
      expect(await (await sw.navigate().answer!).text()).toBe(OLD.page);
    });

    it('opens the same build at once, though its page is never written quite the same', async () => {
      const sw = await withBuild(OLD);
      // Cloudflare adds a script of its own to the page, which may change by itself.
      sw.network.answer = (path) => (path === '/' ? html(`${OLD.page}<script src="https://static.cloudflareinsights.com/beacon.min.js/v2"></script>`) : OLD.answer(path));
      await sw.open();
      sw.network.answer = never;
      expect(await (await sw.navigate().answer!).text()).toContain(OLD.main);
    });

    it('opens the kept page after 3 seconds, not before, while a new build’s files aren’t all here', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = NEW.answer;
      await sw.open();
      sw.network.answer = never;
      const opened = vi.fn();
      void sw.navigate().answer!.then(opened);
      await vi.advanceTimersByTimeAsync(2900);
      expect(opened).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(await opened.mock.calls[0][0].text()).toBe(OLD.page);
    });

    it('still takes the newer page and its files for next time', async () => {
      const sw = await withBuild(OLD);
      let arrive: (page: Response) => void = () => {};
      sw.network.answer = (path) => (path === '/' ? new Promise((done) => { arrive = done; }) : NEW.answer(path));
      const { answer, done } = sw.navigate();
      expect(await (await answer!).text()).toBe(OLD.page);
      const idle = sw.idle([OLD.main]);
      await vi.advanceTimersByTimeAsync(5000);
      arrive(html(NEW.page));
      await Promise.all([done, idle]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(NEW.page);
    });

    it('waits for the network when the kept page has files missing', async () => {
      const sw = boot(offline);
      await (await sw.caches.open(SHELL)).put('/', html(OLD.page));
      sw.network.answer = async (path) => {
        await new Promise((done) => setTimeout(done, 5000));
        return NEW.answer(path);
      };
      const { answer } = sw.navigate();
      await vi.advanceTimersByTimeAsync(5100);
      expect(await (await answer!).text()).toBe(NEW.page);
    });

    it('waits for any page but the app’s own', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = async () => {
        await new Promise((done) => setTimeout(done, 5000));
        return html('Privacy');
      };
      const { answer } = sw.navigate('/privacy');
      await vi.advanceTimersByTimeAsync(5100);
      expect(await (await answer!).text()).toBe('Privacy');
    });
  });

  it('keeps the other pages as they come, and gives the app’s for one never kept', async () => {
    const sw = await withBuild(OLD);
    sw.network.answer = () => html('Privacy');
    await sw.open('/privacy');
    sw.network.answer = offline;
    expect(await sw.open('/privacy')).toBe('Privacy');
    expect(await sw.open('/admin')).toBe(OLD.page);
  });

  it('opens from the network when what’s kept can’t be read', async () => {
    const sw = await withBuild(OLD);
    sw.broken.on = true;
    expect(await (await sw.navigate().answer!).text()).toBe(OLD.page);
    expect(await (await sw.get(OLD.main))!.text()).toBe(OLD.main);
  });

  it('never keeps a page that says it failed', async () => {
    const sw = await withBuild(OLD);
    sw.network.answer = () => html('Bad gateway', 502);
    await sw.open();
    sw.network.answer = offline;
    expect(await sw.open()).toBe(OLD.page);
  });

  describe('where data is saved', () => {
    it('fetches ahead only what the page itself needs', async () => {
      const sw = await withBuild(OLD, { saveData: true });
      expect(sw.filesKept()).toEqual([OLD.main, OLD.list].sort());
      sw.network.answer = offline;
      expect(await sw.open()).toBe(OLD.page);
    });

    it('keeps a new page only once it has the pieces the old one had', async () => {
      const sw = await withBuild(OLD, { saveData: true });
      await sw.get(OLD.later[0]);
      sw.network.answer = NEW.answer;
      await sw.open();
      await sw.idle([NEW.main]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(OLD.page);

      // Its files aren't fetched ahead here, so the network's page opens, and the pieces come as they're used.
      sw.network.answer = NEW.answer;
      expect(await sw.open()).toBe(NEW.page);
      await sw.idle([NEW.main, NEW.later[0]]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(NEW.page);
    });
  });

  it('fetches ahead only what the page itself needs where little room is left', async () => {
    const sw = await withBuild(OLD, { free: 1_000_000 });
    expect(sw.filesKept()).toEqual([OLD.main, OLD.list].sort());
  });

  describe('the clean-up', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

    it('lets go of files unasked for 30 days, never the kept page’s', async () => {
      const sw = await withBuild(OLD);
      const early = '/assets/Reader-00000000.js';
      sw.network.answer = () => script();
      await sw.get(early);
      vi.setSystemTime(Date.now() + 29 * DAY);
      sw.network.answer = offline;
      await sw.idle();
      expect(await sw.kept(early)).not.toBeNull();
      vi.setSystemTime(Date.now() + 2 * DAY);
      await sw.idle();
      expect(await sw.kept(early)).toBeNull();
      expect(sw.filesKept()).toEqual(whole(OLD));
    });

    it('keeps what has come so far of a build still coming', async () => {
      const sw = await withBuild(OLD);
      sw.network.answer = (path) => (path === NEW.later[2] ? offline() : NEW.answer(path));
      await sw.open();
      await sw.idle([NEW.main]);
      vi.setSystemTime(Date.now() + 31 * DAY);
      await sw.idle();
      expect(await sw.kept(NEW.later[0])).not.toBeNull();
    });
  });

  describe('taking over from the worker before', () => {
    /** What that one left: its page kept at once, the files it had used. */
    async function before(b: ReturnType<typeof build>, files: string[]) {
      const sw = boot(NEW.answer);
      await (await sw.caches.open(SHELL)).put('/', html(b.page.replace(/<meta[^>]*>/, '')));
      const c = await sw.caches.open(FILES);
      for (const file of files) await c.put(file, new Response(file, { headers: { 'x-breader-asked': String(Date.now()) } }));
      return sw;
    }

    it('leaves its page and files alone until the new build is here', async () => {
      const sw = await before(OLD, [OLD.main, OLD.later[0]]);
      await sw.install();
      await sw.send('activate').done;
      sw.network.answer = (path) => (path === NEW.later[0] ? offline() : NEW.answer(path));
      await sw.idle([NEW.main]);
      sw.network.answer = offline;
      expect(await sw.open()).toContain(OLD.main);
      expect(await (await sw.get(OLD.later[0]))!.text()).toBe(OLD.later[0]);

      sw.network.answer = NEW.answer;
      await sw.idle([NEW.main]);
      sw.network.answer = offline;
      expect(await sw.open()).toBe(NEW.page);
    });
  });
});
