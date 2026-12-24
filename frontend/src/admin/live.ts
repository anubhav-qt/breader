import { HOME, servers, type ApiBase } from '../lib/api';
import { tryOrder } from '../lib/servers';
import type { FeedbackItem } from '@breader/shared/feedback';
import type { ExtensionsAdminAnswer, LanguageAsksAnswer } from '@breader/shared/extensions';
import type { TrackerAsksAnswer } from '@breader/shared/trackers';
import { STEPS, UPLOAD_STEPS, type Admin, type AdminStep, type Marker, type Snapshot, type Working } from './types';

/*
 * The admin page's server: /admin/stream pushes everything the page shows the moment it changes
 * (server/src/routes/admin.ts), read with fetch so it can carry the admin token, and each button
 * posts to /admin. It talks to the home server, and to the next server while home doesn't answer,
 * asking home again every minute (lib/api.ts, lib/servers.ts). The AI accounts are home's only.
 *
 * The token is kept for the tab (sessionStorage), never anywhere else.
 */

const TOKEN_KEY = 'breader.admin';
/** How long to wait for the stream to start, and between tries after it breaks. */
const OPEN_MS = 6000;
const AGAIN_MS = [1000, 2000, 5000, 10_000];
/** Nothing down the stream for this long, not even its ping every 20 s, means it's gone. */
const SILENT_MS = 50_000;
const PROBE_MS = 60_000;
const GATEWAY = new Set([502, 503, 504, 530]);
/** How long a sign-in has to finish once its address is pasted. */
const SIGN_IN_MS = 60_000;

export function savedToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string | null) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* kept for this page only */
  }
}

/** The server turned the token down. */
export class NotAdmin extends Error {}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** What the server sends, with the marker's view made safe for the page: an older marker says less. */
export function snapshotOf(raw: Snapshot & { request?: Snapshot['status']['request'] }): Snapshot {
  const status = { ...raw.status };
  if (raw.request) status.request = raw.request;
  if (!status.request) status.request = { ip: '', from: '', headers: {} };
  return { status, marker: markerOf(raw.marker), accounts: raw.accounts ?? null, infra: raw.infra ?? null };
}

function markerOf(m: Marker | null): Marker | null {
  if (!m || !m.settings) return null;
  const working = (m.working ?? []).map((w): Working => {
    let steps: AdminStep[] = STEPS[w.task] ?? STEPS.marks;
    if (w.upload) steps = UPLOAD_STEPS;
    let step = w.step;
    if (!steps.some((s) => s.key === step)) step = steps[0].key;
    return {
      ...w,
      step,
      skipped: (w.skipped ?? []).filter((k) => k !== step),
      since: w.since ?? m.at,
      stepSince: w.stepSince ?? w.since ?? m.at,
      parts: w.parts ?? [],
      model: w.model ?? null,
      account: w.account ?? null,
      calls: w.calls ?? 0,
      log: w.log ?? [],
    };
  });
  return { ...m, working, queue: (m.queue ?? []).filter((q) => q.id) };
}

/** Each "event: …" and "data: …" block of a stream, as it arrives. */
function* events(text: string): Generator<{ event: string; data: string }> {
  for (const block of text.split('\n\n')) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) yield { event, data: data.join('\n') };
  }
}

export function liveAdmin(token: string): Admin {
  let via: ApiBase = HOME;
  /** The server after `first` to try: the next in the list (the admin page doesn't time them). */
  const nextAfter = (first: ApiBase): ApiBase | null => tryOrder([...servers()], first, new Map())[1] ?? null;

  const headers = (json: boolean): HeadersInit => {
    const h: Record<string, string> = { authorization: `Bearer ${token}` };
    if (json) h['content-type'] = 'application/json';
    return h;
  };

  /** One try at one copy of the server: null when it can't be reached. */
  async function attempt(base: ApiBase, path: string, init: RequestInit): Promise<Response | null> {
    try {
      const res = await fetch(base + path, { ...init, cache: 'no-store' });
      if (GATEWAY.has(res.status)) return null;
      return res;
    } catch {
      return null;
    }
  }

  /** A request where the stream is, then the other copy when that one can't be reached. The answer, or what went wrong. */
  async function ask(method: string, path: string, body?: unknown, raw?: string): Promise<Response> {
    const init: RequestInit = { method, headers: headers(body !== undefined || raw !== undefined) };
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) init.body = JSON.stringify(body);
    const other = nextAfter(via);
    let res = await attempt(via, path, init);
    if (!res && other) res = await attempt(other, path, init);
    if (!res) throw new Error('Neither server answered.');
    if (res.ok) return res;
    const data = await res.json().catch(() => null);
    if (res.status === 401) throw new NotAdmin(data?.message ?? 'That isn’t the admin token.');
    throw new Error(data?.message ?? `The server answered ${res.status}.`);
  }

  /** The same, for its JSON. */
  async function send<T>(method: string, path: string, body?: unknown, raw?: string): Promise<T> {
    const res = await ask(method, path, body, raw);
    return (await res.json().catch(() => null)) as T;
  }

  /** The home server alone: the AI accounts are only there. */
  async function laptop<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, headers: headers(body !== undefined) };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await attempt(HOME, path, init);
    if (!res) throw new Error('The home server isn’t answering.');
    const data = await res.json().catch(() => null);
    if (res.status === 401) throw new NotAdmin(data?.message ?? 'That isn’t the admin token.');
    if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}.`);
    return data as T;
  }

  /** Buttons don't wait: what went wrong goes to the page's error line. */
  let failed: (message: string) => void = () => {};
  const fire = (method: string, path: string, body?: unknown) => {
    send(method, path, body).catch((e: unknown) => failed(e instanceof Error ? e.message : String(e)));
  };
  const queue = (action: string, id: string, task: string, held?: boolean) => fire('POST', '/admin/queue', { action, id, task, held });

  return {
    watch(on, link, error) {
      let stopped = false;
      let ctrl: AbortController | null = null;
      let probe = 0;
      if (error) failed = error;

      /** Reads one stream until it ends, breaks, or goes quiet. */
      const read = async (base: ApiBase): Promise<'ended' | 'unreachable'> => {
        ctrl = new AbortController();
        const mine = ctrl;
        const opening = window.setTimeout(() => mine.abort(), OPEN_MS);
        let res: Response;
        try {
          res = await fetch(`${base}/admin/stream`, { headers: headers(false), cache: 'no-store', signal: mine.signal });
        } catch {
          return 'unreachable';
        } finally {
          window.clearTimeout(opening);
        }
        if (res.status === 401) {
          const data = await res.json().catch(() => null);
          throw new NotAdmin(data?.message ?? 'That isn’t the admin token.');
        }
        if (!res.ok || !res.body || GATEWAY.has(res.status)) return 'unreachable';
        via = base;
        watchLaptop();
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let quiet = window.setTimeout(() => mine.abort(), SILENT_MS);
        let rest = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return 'ended';
            window.clearTimeout(quiet);
            quiet = window.setTimeout(() => mine.abort(), SILENT_MS);
            rest += value;
            const end = rest.lastIndexOf('\n\n');
            if (end < 0) continue;
            const whole = rest.slice(0, end);
            rest = rest.slice(end + 2);
            for (const e of events(whole)) {
              if (e.event !== 'snapshot') continue;
              on(snapshotOf(JSON.parse(e.data)));
              link?.('live');
            }
          }
        } catch {
          return 'ended';
        } finally {
          window.clearTimeout(quiet);
        }
      };

      /** While on another server, home is asked every minute whether it's back, and taken back to. */
      const watchLaptop = () => {
        window.clearInterval(probe);
        if (via === HOME) return;
        probe = window.setInterval(async () => {
          const res = await attempt(HOME, '/health', {});
          if (res?.ok) {
            via = HOME;
            window.clearInterval(probe);
            ctrl?.abort();
          }
        }, PROBE_MS);
      };

      const run = async () => {
        let tries = 0;
        while (!stopped) {
          link?.('connecting');
          const first = via;
          const other = nextAfter(first);
          try {
            let how = await read(first);
            if (how === 'unreachable' && !stopped && other) how = await read(other);
            if (how === 'ended') tries = 0;
          } catch (e) {
            if (e instanceof NotAdmin) {
              link?.('denied');
              return;
            }
          }
          if (stopped) return;
          const wait = AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)];
          tries++;
          await sleep(wait);
        }
      };
      void run();

      return () => {
        stopped = true;
        window.clearInterval(probe);
        ctrl?.abort();
      };
    },
    settings: (patch) => fire('POST', '/admin/settings', patch),
    stages: (picks, ids) => fire('POST', '/admin/stages', ids ? { picks, ids } : { picks }),
    checkModels: (id) => fire('POST', '/admin/models/check', id ? { id } : {}),
    next: (id, task) => queue('next', id, task),
    hold: (id, task, held) => queue('hold', id, task, held),
    retry: (id, task) => queue('retry', id, task),
    stop: (id, task) => queue('stop', id, task),
    redoStep: (id, task) => queue('redo', id, task),
    stopCall: (key) => fire('POST', '/admin/calls/stop', { key }),
    first: (library, id) => fire('POST', '/admin/first', { library, id }),
    runJob: (name) => fire('POST', `/admin/jobs/${encodeURIComponent(name)}/run`, {}),
    jobOn: (name, on) => fire('POST', `/admin/jobs/${encodeURIComponent(name)}/on`, { on }),
    useFirst: (id) => {
      laptop('POST', `/admin/accounts/${encodeURIComponent(id)}/first`, {}).catch((e: unknown) => failed(e instanceof Error ? e.message : String(e)));
    },
    async removeAccount(id) {
      await laptop('DELETE', `/admin/accounts/${encodeURIComponent(id)}`);
    },
    async startSignIn(kind) {
      return laptop<{ url: string; state: string }>('POST', '/admin/accounts/connect', { kind });
    },
    async finishSignIn(state, address) {
      await laptop('POST', '/admin/accounts/finish', { state, redirectUrl: address });
      const until = Date.now() + SIGN_IN_MS;
      while (Date.now() < until) {
        const s = await laptop<{ status: 'wait' | 'ok' | 'error'; error?: string }>('GET', `/admin/accounts/status?state=${encodeURIComponent(state)}`);
        if (s.status === 'ok') return;
        if (s.status === 'error') throw new Error(s.error ?? 'The sign-in failed.');
        await sleep(1000);
      }
      throw new Error('The sign-in didn’t finish. Try again.');
    },
    async uploadMusic(text) {
      try {
        JSON.parse(text);
      } catch {
        throw new Error('That file isn’t JSON.');
      }
      const r = await send<{ cues: number; tracks: number; soundtrack: number }>('POST', '/admin/music', undefined, text);
      return `${r.cues} cues, ${r.tracks} tracks`;
    },
    async feedback() {
      const { items } = await send<{ items: FeedbackItem[] }>('GET', '/admin/feedback');
      // A server from before pictures and picks says nothing of them.
      return items.map((f) => ({ ...f, picks: f.picks ?? {}, pictures: f.pictures ?? [] }));
    },
    async feedbackPicture(id, n) {
      return (await ask('GET', `/admin/feedback/${id}/pictures/${n}`)).blob();
    },
    async feedbackDone(id, done, reply) {
      await send('POST', `/admin/feedback/${id}/done`, reply === undefined ? { done } : { done, reply });
    },
    async feedbackWorking(id, working) {
      await send('POST', `/admin/feedback/${id}/working`, { working });
    },
    async sources(all) {
      let path = '/admin/extensions';
      if (all) path += '?all=1';
      return (await send<ExtensionsAdminAnswer>('GET', path)).rows;
    },
    async sourcesAct(pkgs, act) {
      return (await send<{ changed: number }>('POST', '/admin/extensions', { pkgs, act })).changed;
    },
    async trackerAsks() {
      return (await send<TrackerAsksAnswer>('GET', '/admin/trackers/asks')).rows;
    },
    async trackerAsksDone(keys) {
      return (await send<{ done: number }>('POST', '/admin/trackers/asks/done', { keys })).done;
    },
    async languageAsks() {
      return (await send<LanguageAsksAnswer>('GET', '/admin/languages/asks')).rows;
    },
    async languageAsksDone(keys) {
      return (await send<{ done: number }>('POST', '/admin/languages/asks/done', { keys })).done;
    },
  };
}
