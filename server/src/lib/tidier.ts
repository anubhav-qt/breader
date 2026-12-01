import { log } from '../log.ts';
import { nvidiaKey } from '../jobs/cliproxy.ts';
import { cliproxyFor, cliproxyKeys } from './cliproxy.ts';

/*
 * The model for the small jobs that tidy what readers see: filling in what nobody gave a book
 * (jobs/fill.ts), checking covers, books' languages and 18+. Codex's GPT-6.1 Terra at medium thinking,
 * through the worker's CLIProxyAPI, first. NVIDIA's Nemotron 3.5 Super, asked straight with the
 * NVIDIA key the marker uses, is the backup: a call Codex can't answer goes to it, and when Codex
 * is down NVIDIA keeps the calls for BACKUP_MS, then Codex is asked again. On NVIDIA a "low" job
 * has its thinking off: it answers in a few seconds and still right. Only the laptop asks
 * (api.ts); the fallback goes by what's been told already. Each answer is JSON, and every caller
 * keeps it with the model that gave it, so a thing is asked about once. Manga's (which series a
 * search found are one, manga/same.ts, and whether Browse's lists hold what their tab says,
 * manga/curate.ts) ask NVIDIA alone (makeTidiers), and only for readers (lib/unasked.ts). The
 * two take turns at the same AT_ONCE calls.
 */

export type Thinking = 'low' | 'medium' | 'high';
/** Codex's model for the small jobs, and how hard it thinks. */
export const CODEX_MODEL = 'gpt-6.1-terra';
const CODEX_EFFORT = 'medium';
/** NVIDIA's model for the small jobs, by its id there. */
export const NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const NIM_CHAT = 'https://integrate.api.nvidia.com/v1/chat/completions';
/** Room for the thinking and the answer. */
const MAX_TOKENS = 16_000;
/** Calls at once, both tidiers together: the rest wait their turn, so a busy Browse doesn't use up the accounts' limits. */
const AT_ONCE = 2;
/** How long NVIDIA keeps the calls once Codex is down. */
export const BACKUP_MS = 10 * 60_000;

/** A JSON answer, and the model that gave it, with its thinking, as kept beside each answer. */
export interface Told<T> {
  value: T;
  model: string;
}

/** How one call goes: how long it may take, how hard the model thinks, and a picture to look at. */
export interface Asking {
  timeout: number;
  thinking: Thinking;
  /** An image sent with the prompt, as a data URL (data:image/jpeg;base64,…). */
  image?: string;
  /** Background work: it waits until nothing else is waiting (jobs/covers.ts). */
  later?: boolean;
}

export interface Tidier {
  /** The model's JSON answer to the prompt, or a throw when it can't be had in time, counted from its turn. */
  json<T>(system: string, prompt: string, o: Asking): Promise<Told<T>>;
}

/** The user's turn: the prompt alone, or the prompt and its image. */
function userContent(prompt: string, image: string | undefined) {
  if (!image) return prompt;
  return [
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: image } },
  ];
}

/** Text the model wrote as JSON, with the fences it sometimes puts round it taken off. */
export function parseJson<T>(text: string): T {
  const bare = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(bare) as T;
}

/** One chat-completions endpoint the tidier asks: where, with which key, and what it adds to a call. */
interface Door {
  name: string;
  url: string;
  key: string;
  body(thinking: Thinking): Record<string, unknown>;
  model(thinking: Thinking): string;
}

/** A call that came back but wasn't an answer: the model was there, so Codex isn't down. */
class NotJson extends Error {}

/** A model that couldn't be connected to, or whose service said it's down. */
class Unreachable extends Error {}

/** Every model tried couldn't be connected to, or said it's down: none can answer now (jobs/langs.ts). */
export class ModelsOffline extends Error {}

/** Statuses that say the service is down, not that this call was refused. */
const DOWN = new Set([502, 503, 504]);

/** Whether a fetch that threw never reached the model: anything but running out of time. */
function neverConnected(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return false;
  return true;
}

function codexDoor(env: { ADMIN_TOKEN?: string; CLIPROXY_URL?: string }): Door | null {
  const proxy = cliproxyFor(env);
  if (!proxy || !env.ADMIN_TOKEN) return null;
  return {
    name: 'Codex',
    url: `${proxy.url}/v1/chat/completions`,
    key: cliproxyKeys(env.ADMIN_TOKEN).apiKey,
    body: () => ({ model: CODEX_MODEL, reasoning_effort: CODEX_EFFORT }),
    model: () => `${CODEX_MODEL}:${CODEX_EFFORT}`,
  };
}

function nvidiaDoor(key: string | null): Door | null {
  if (!key) return null;
  return {
    name: 'NVIDIA',
    url: NIM_CHAT,
    key,
    body: (thinking) => ({ model: NVIDIA_MODEL, chat_template_kwargs: { enable_thinking: thinking !== 'low' } }),
    model: (thinking) => `${NVIDIA_MODEL}:${thinking}`,
  };
}

/**
 * Codex first and NVIDIA behind it, or whichever of them is here; null where neither is (no
 * ADMIN_TOKEN for the proxy, and no NVIDIA key).
 */
export function makeTidier(
  env: { ADMIN_TOKEN?: string; CLIPROXY_URL?: string },
  fetcher: typeof fetch = fetch,
  key = keyFor(env),
  now: () => number = Date.now,
): Tidier | null {
  return tidierOf(codexDoor(env), nvidiaDoor(key), fetcher, now, makeTurns());
}

/** The server's two tidiers, which take turns at the same AT_ONCE calls. */
export interface Tidiers {
  /** Codex first, NVIDIA behind it: the book jobs. */
  books: Tidier | null;
  /** NVIDIA alone, never Codex: manga's (manga/same.ts, manga/curate.ts), asked only for readers (lib/unasked.ts). */
  manga: Tidier | null;
}

export function makeTidiers(
  env: { ADMIN_TOKEN?: string; CLIPROXY_URL?: string },
  fetcher: typeof fetch = fetch,
  key = keyFor(env),
): Tidiers {
  const turns = makeTurns();
  return {
    books: tidierOf(codexDoor(env), nvidiaDoor(key), fetcher, Date.now, turns),
    manga: tidierOf(null, nvidiaDoor(key), fetcher, Date.now, turns),
  };
}

/** Takes a call's turn: AT_ONCE at a time, background calls behind the rest. */
type Turns = <T>(fn: () => Promise<T>, later: boolean) => Promise<T>;

function makeTurns(): Turns {
  let going = 0;
  const waiting: Array<() => void> = [];
  /** Background calls: they wait behind every other call, and leave one place free for them. */
  const waitingLater: Array<() => void> = [];
  const roomFor = (later: boolean) => {
    if (later) return AT_ONCE - 1;
    return AT_ONCE;
  };
  async function turn<T>(fn: () => Promise<T>, later: boolean): Promise<T> {
    if (going >= roomFor(later)) {
      let line = waiting;
      if (later) line = waitingLater;
      await new Promise<void>((go) => line.push(go));
    }
    going += 1;
    try {
      return await fn();
    } finally {
      going -= 1;
      letNextGo();
    }
  }
  function letNextGo() {
    if (waiting.length) {
      waiting.shift()!();
      return;
    }
    if (waitingLater.length && going < roomFor(true)) waitingLater.shift()!();
  }
  return turn;
}

function tidierOf(codex: Door | null, nvidia: Door | null, fetcher: typeof fetch, now: () => number, turn: Turns): Tidier | null {
  if (!codex && !nvidia) return null;
  /** Until when NVIDIA has the calls, because Codex was down. */
  let backupUntil = 0;

  async function ask<T>(door: Door, system: string, prompt: string, o: Asking): Promise<Told<T>> {
    let res: Response;
    try {
      res = await post(door, system, prompt, o);
    } catch (err) {
      if (!neverConnected(err)) throw err;
      throw new Unreachable(`${door.name} couldn’t be reached: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (!res.ok) {
      const why = (await res.text().catch(() => '')).slice(0, 200);
      const said = `${door.name} answered ${res.status}: ${why}`;
      if (DOWN.has(res.status)) throw new Unreachable(said);
      throw new Error(said);
    }
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
    const text = body.choices?.[0]?.message?.content ?? '';
    try {
      return { value: parseJson<T>(text), model: door.model(o.thinking) };
    } catch (err) {
      log.warn({ err, text: text.slice(0, 200) }, `${door.name}’s answer wasn’t JSON`);
      throw new NotJson(`${door.name}’s answer wasn’t JSON`);
    }
  }

  /** One call to a door. */
  function post(door: Door, system: string, prompt: string, o: Asking): Promise<Response> {
    return fetcher(door.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${door.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...door.body(o.thinking),
        temperature: 0,
        max_tokens: MAX_TOKENS,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userContent(prompt, o.image) },
        ],
      }),
      signal: AbortSignal.timeout(o.timeout),
    });
  }

  /** The doors to try for one call, in order. */
  function doors(): Door[] {
    const order: Door[] = [];
    const codexUp = now() >= backupUntil;
    if (codex && codexUp) order.push(codex);
    if (nvidia) order.push(nvidia);
    // While NVIDIA has the calls, Codex is still asked when NVIDIA can't answer.
    if (codex && !codexUp) order.push(codex);
    return order;
  }

  return {
    json<T>(system: string, prompt: string, o: Asking) {
      // From its turn, so work queued behind a busy Browse isn't timed out waiting. Whoever's waiting
      // on an answer waits only so long anyway (manga/same.ts).
      return turn(async () => {
        let last: unknown = null;
        /** Whether every door so far couldn't be reached. */
        let offline = true;
        for (const door of doors()) {
          try {
            return await ask<T>(door, system, prompt, o);
          } catch (err) {
            last = err;
            if (!(err instanceof Unreachable)) offline = false;
            const down = door === codex && !(err instanceof NotJson);
            if (down && now() >= backupUntil) {
              backupUntil = now() + BACKUP_MS;
              log.warn({ err, until: new Date(backupUntil).toISOString() }, 'Codex can’t answer: NVIDIA takes the small jobs');
            }
          }
        }
        if (offline) throw new ModelsOffline(`No model could be reached. ${(last as Error).message}`, { cause: last });
        throw last;
      }, o.later === true);
    },
  };
}

function keyFor(env: { ADMIN_TOKEN?: string }): string | null {
  if (!env.ADMIN_TOKEN) return process.env.NVIDIA_NIM_API_KEY ?? null;
  return nvidiaKey(env.ADMIN_TOKEN);
}
