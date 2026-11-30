import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Stopped, streamed } from './jobs.ts';
import { AI } from './lib.ts';
import { unseal } from './seal.ts';

/*
 * NVIDIA's free API (build.nvidia.com), OpenAI style and always streamed: its gateway drops a call
 * that has sent nothing for 300 s, and a big model can sit in a queue for minutes before its first
 * token. The key is NVIDIA_NIM_API_KEY, from the environment or ai/.env (the main checkout's, in a
 * worktree), or on the server, ai/nvidia-key.enc opened with its ADMIN_TOKEN (seal.ts). It is
 * never printed.
 */

/** NVIDIA's address; a test stack points NIM_BASE at a stand-in that answers as NVIDIA does. */
export const NIM_BASE = process.env.NIM_BASE || 'https://integrate.api.nvidia.com/v1';
const URL = `${NIM_BASE}/chat/completions`;
export const SEALED = join(AI, 'nvidia-key.enc');

export interface Key {
  key: string;
  from: string;
}

function fromEnvFiles(): Key | null {
  const files = [join(AI, '.env')];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: AI, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    files.push(join(dirname(common), 'ai/.env'));
  } catch { /* not a git checkout */ }
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*NVIDIA_NIM_API_KEY\s*=\s*(.*?)\s*$/);
      if (m?.[1]) return { key: m[1].replace(/^(["'])(.*)\1$/, '$2'), from: file };
    }
  }
  return null;
}

function fromSealed(): Key | null {
  const token = process.env.ADMIN_TOKEN;
  if (!token || !existsSync(SEALED)) return null;
  try {
    return { key: unseal(readFileSync(SEALED, 'utf8').trim(), token), from: 'ai/nvidia-key.enc' };
  } catch {
    throw new Error('ai/nvidia-key.enc doesn’t open with this ADMIN_TOKEN. Seal it again: npm --prefix ai run seal.');
  }
}

let cached: Key | null = null;

/** The key, and where it came from. Throws when there's none. */
export function nvidiaKey(): Key {
  if (cached) return cached;
  if (process.env.NVIDIA_NIM_API_KEY) {
    cached = { key: process.env.NVIDIA_NIM_API_KEY, from: 'the environment' };
    return cached;
  }
  cached = fromEnvFiles() ?? fromSealed();
  if (!cached) throw new Error('No NVIDIA_NIM_API_KEY in ai/.env or the environment, and no ai/nvidia-key.enc with an ADMIN_TOKEN to open it.');
  return cached;
}

/**
 * Why a call failed, which decides what happens next.
 * rate: 429. busy: 5xx or "overloaded". slow: 504, a timeout, a dropped stream. empty: an answer
 * with no text, which a model can keep giving one prompt (a scene it won't touch) while it answers
 * others. cut: the answer hit max_tokens. bad: 4xx, the request itself is wrong. gone: 401, 403 or
 * 404, the model isn't open to this key.
 */
export type Failure = 'rate' | 'busy' | 'slow' | 'empty' | 'cut' | 'bad' | 'gone';

export class CallError extends Error {
  /**
   * room: when a call asked for more than its prompt leaves of the model's limit, the most it can
   * ask for. tooLong: when the prompt itself is more than the model takes, how far it must shrink
   * to fit (fitOf).
   */
  constructor(public kind: Failure, message: string, public retryAfterS?: number, public room?: number, public tooLong?: TooLong) {
    super(message);
  }
}

/**
 * Kimi K3 counts the prompt and the answer together against its limit, and says so when a call
 * asks for more: "This model configuration accepts at most 1048576 combined input and output
 * tokens. However, your request has 129334 input tokens and asks for ...".
 */
const SHARED_LIMIT = /at most (\d+) combined input and output tokens\. However, your request has (\d+) input tokens/;

/**
 * NVIDIA caps max_tokens itself too, and moves the cap without a word: Kimi K3 took 1,048,576 on
 * 2026-10-10 and turned it down the next day with "Validation: Max tokens must not exceed 131072,
 * got 1048576".
 */
const CAP = /Max tokens must not exceed (\d+)/i;

/**
 * The most an error says a call may ask for: what its prompt leaves of the model's limit, or
 * NVIDIA's cap. Undefined when the error isn't about either.
 */
function roomLeft(body: string): number | undefined {
  const shared = body.match(SHARED_LIMIT);
  if (shared) return Number(shared[1]) - Number(shared[2]);
  const cap = body.match(CAP);
  if (cap) return Number(cap[1]);
  return undefined;
}

/**
 * A prompt longer than the model takes. NVIDIA says by how much: "This model's maximum context
 * length is 1000000 tokens. However, your messages resulted in 1264098 tokens". Codex through
 * CLIProxyAPI says "Your input exceeds the context window of this model", and once a text is
 * past its longest string, "string too long. Expected a string with maximum length N, but got a
 * string with length M".
 */
const CONTEXT_LIMIT = /maximum context length is (\d+) tokens\. However, your messages resulted in (\d+) tokens/;
const STRING_LIMIT = /string too long\. Expected a string with maximum length (\d+), but got a string with length (\d+)/;
/**
 * NVIDIA also turns away a body over its bytes, without saying how many it got: "Please make sure
 * your payload is below 26214400 bytes in size".
 */
const BYTES_LIMIT = /payload is below (\d+) bytes/;
/** No body over this is sent: it's cut first, as NVIDIA would have said (BYTES_LIMIT, 25 MiB). */
export const MAX_BODY = 24 * 2 ** 20;
const TOO_LONG = /exceeds the context window|string too long/i;

/** How far a prompt must shrink to fit: the model's limit over what it came to, null when unsaid. */
export interface TooLong {
  ratio: number | null;
}

/**
 * How far a refused prompt must shrink, or undefined when the refusal isn't about its length.
 * `sent`: how many bytes the call's body was.
 */
export function fitOf(body: string, sent: number): TooLong | undefined {
  for (const pattern of [CONTEXT_LIMIT, STRING_LIMIT]) {
    const m = body.match(pattern);
    if (!m) continue;
    const limit = Number(m[1]);
    const got = Number(m[2]);
    if (limit > 0 && got > limit) return { ratio: limit / got };
  }
  const bytes = body.match(BYTES_LIMIT);
  if (bytes) {
    const limit = Number(bytes[1]);
    if (limit > 0 && sent > limit) return { ratio: limit / sent };
    return { ratio: null };
  }
  if (TOO_LONG.test(body)) return { ratio: null };
  return undefined;
}

export interface Msg {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface Reply {
  text: string;
  thinkChars: number;
  promptTokens: number;
  outTokens: number;
  /** Seconds to the first token, thinking included: mostly time in NVIDIA's queue. */
  firstS: number;
  secs: number;
}

/**
 * Why an answer is no good, or null while it's fine. `whole` is false while the answer is still
 * coming in, when the last line may not be finished.
 */
export type Judge = (text: string, whole: boolean) => string | null;

/** How much more of an answer comes in, in characters, before it's judged again. */
const JUDGE_EVERY = 1000;

/** An answer without the thinking a model wrote into it, a block that hasn't ended yet too. */
const withoutThinking = (text: string) => text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '');

export interface ChatOptions {
  maxTokens: number;
  /**
   * Judges the answer as it comes in, and whole at the end. One that's no good is stopped there
   * and then, and refused (balancer.ts asks again).
   */
  judge?: Judge;
  extra?: Record<string, unknown>;
  /** Longest wait for the first token. */
  firstS?: number;
  /** Longest silence once the answer has started. */
  idleS?: number;
  /** Cuts the call off: the admin page stopped its book (jobs.ts). */
  signal?: AbortSignal;
  /** Another OpenAI-style endpoint than NVIDIA's: CLIProxyAPI, for Codex (balancer.ts). */
  endpoint?: { url: string; key: string };
  /** A check that the model answers (models.ts): an answer cut short or all thinking still counts. */
  probe?: boolean;
}

function kindOf(status: number): Failure {
  if (status === 429) return 'rate';
  if (status === 401 || status === 403 || status === 404 || status === 410) return 'gone';
  if (status === 504 || status === 408) return 'slow';
  if (status >= 500) return 'busy';
  return 'bad';
}

/**
 * A call to one of NVIDIA's models, asking for as long an answer as the model can give (kimi.ts,
 * LADDER). A call turned down for asking too much, over NVIDIA's cap or over what the prompt
 * leaves, is asked again for what the refusal allows, until it asks for no less than that.
 */
export async function chat(model: string, messages: Msg[], o: ChatOptions): Promise<Reply> {
  for (let ask = o; ;) {
    try {
      return await once(model, messages, ask);
    } catch (e) {
      if (!(e instanceof CallError)) throw e;
      const room = e.room;
      if (room === undefined || room <= 0 || room >= ask.maxTokens) throw e;
      ask = { ...ask, maxTokens: room };
    }
  }
}

async function once(model: string, messages: Msg[], o: ChatOptions): Promise<Reply> {
  const t0 = Date.now();
  const body = JSON.stringify({
    model,
    messages,
    max_tokens: o.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    ...o.extra,
  });
  const bytes = Buffer.byteLength(body);
  if (bytes > MAX_BODY) {
    throw new CallError('bad', `the call is ${bytes} bytes, over the ${MAX_BODY} sent at most`, undefined, undefined, { ratio: MAX_BODY / bytes });
  }
  const ctl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let why = '';
  const arm = (s: number, what: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => { why = what; ctl.abort(); }, s * 1000);
  };
  if (o.signal?.aborted) throw new Stopped();
  arm(o.firstS ?? 600, 'no first token');
  const cut = () => ctl.abort();
  o.signal?.addEventListener('abort', cut, { once: true });

  let text = '';
  let judgedAt = 0;
  let thinkChars = 0;
  let first = 0;
  let finish = '';
  let usage: { prompt_tokens?: number; completion_tokens?: number } = {};
  try {
    const res = await fetch(o.endpoint?.url ?? URL, {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${o.endpoint?.key ?? nvidiaKey().key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body,
    });
    if (!res.ok || !res.body) {
      const said = (await res.text().catch(() => '')).replace(/\s+/g, ' ');
      const after = Number(res.headers.get('retry-after'));
      throw new CallError(kindOf(res.status), `HTTP ${res.status} ${said.slice(0, 160)}`, after > 0 ? after : undefined, roomLeft(said), fitOf(said, bytes));
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let ev: {
          error?: unknown;
          usage?: typeof usage;
          choices?: Array<{ delta?: { content?: string; reasoning_content?: string; reasoning?: string }; finish_reason?: string }>;
        };
        try { ev = JSON.parse(data); } catch { continue; }
        if (ev.error) {
          const msg = JSON.stringify(ev.error).slice(0, 160);
          throw new CallError(/overload|unavailable|capacity/i.test(msg) ? 'busy' : /rate|too many/i.test(msg) ? 'rate' : 'slow', `stream error ${msg}`);
        }
        if (ev.usage) usage = ev.usage;
        for (const ch of ev.choices ?? []) {
          const d = ch.delta ?? {};
          const think = d.reasoning_content ?? d.reasoning ?? '';
          if (!first && (d.content || think)) first = Date.now();
          if (first) arm(o.idleS ?? 240, 'the answer stalled');
          text += d.content ?? '';
          thinkChars += think.length;
          streamed(d.content?.length ?? 0, think.length);
          if (ch.finish_reason) finish = ch.finish_reason;
        }
      }
      if (o.judge && text.length - judgedAt >= JUDGE_EVERY) {
        judgedAt = text.length;
        const wrong = o.judge(withoutThinking(text), false);
        if (wrong) {
          ctl.abort();
          throw new CallError('bad', wrong);
        }
      }
    }
  } catch (e) {
    if (o.signal?.aborted) throw new Stopped();
    if (e instanceof CallError) throw e;
    if (why) throw new CallError('slow', why);
    throw new CallError('slow', `network: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', cut);
  }

  text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (o.probe && (text || thinkChars)) finish = finish === 'length' ? 'stop' : finish;
  if (finish === 'length') throw new CallError('cut', `the answer hit max_tokens (${o.maxTokens})`);
  if (!text && !(o.probe && thinkChars)) throw new CallError('empty', `an empty answer (finish ${finish || 'none'}, ${thinkChars} characters of thinking)`);
  if (o.judge) {
    const wrong = o.judge(text, true);
    if (wrong) throw new CallError('bad', wrong);
  }
  return {
    text,
    thinkChars,
    promptTokens: usage.prompt_tokens ?? 0,
    outTokens: usage.completion_tokens ?? 0,
    firstS: first ? (first - t0) / 1000 : 0,
    secs: (Date.now() - t0) / 1000,
  };
}
