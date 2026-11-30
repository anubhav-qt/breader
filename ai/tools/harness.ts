import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Static, TSchema } from 'typebox';
import { runAgentLoopContinue, type AgentLoopConfig, type AgentMessage, type AgentTool, type StreamFn } from '../pi/pi-agent/src/index.ts';
import { estimateContextTokens, estimateMessageTokens, streamSimple, toToolDeclaration, Type, type AssistantMessage, type Message, type Model, type UserMessage } from '../pi/pi-ai/src/index.ts';
import { log } from './balancer.ts';
import { giveNvidia, nvidiaFree, takeNvidia } from './places.ts';
import { answered, cool as coolModel, coolingLeft, coolingOf, jitter, limitedNow, roundOf } from './cooling.ts';
import { callOut, current, inFlight, passOver, signalOf, stopIfStopped, took, trace, waitFor, whatOf, whilePaused, type Flight } from './jobs.ts';
import { WORK } from './lib.ts';
import { CODEX_STAGES, nimAlias } from '../../shared/src/admin.ts';
import { checkBackup, onBackup, startBackup } from './backup.ts';
import { LADDER } from './kimi.ts';
import { accountOf, accountsOpenAt, codexModels, noHarness, proxy, THINKING } from './proxy.ts';
import { NIM_PROVIDER, nimModel, nimStream } from './nimtools.ts';
import { pickFor, stageOf } from './stages.ts';

/*
 * The harness: NVIDIA's first and second models (the admin page's, kimi.ts), with Codex as the
 * backup (backup.ts, proxy.ts), working through a task with tools, on pi's agent loop (ai/pi,
 * forked from github.com/earendil-works/pi, as breader_writer does). The balancer (balancer.ts)
 * does the big reading; the harness does what needs looking around for, searching the web and
 * YouTube and deciding as it goes.
 *
 * Each series' job, its research or its soundtrack, is done in one chat that's kept for good, the
 * way breader_writer's Procreator plays a scene and Seelie (pde) keeps a chat:
 * - Every turn is saved to chats/<name>.jsonl in the work folder as soon as it ends, and what the
 *   tools find is saved by the tools as they go (each track, each section). A run that stops, for
 *   an error, an outage or a restart, loses nothing: the next run of the job opens the same chat
 *   and carries on from its last turn. A job asked again later (the next volume, a soundtrack a
 *   month old) is asked in the same chat too.
 * - No cap on calls or time: the chat goes on until the task's own check agrees it's finished.
 * - Every call sends the chat as it stands. It only grows at the end, so the model's cache covers all
 *   but the newest turn.
 * - Our own compaction, as Procreator's: past 400k tokens, the model first saves with its tools
 *   whatever it hasn't, then writes the work so far, and the chat goes on from a fresh brief, that
 *   summary and the latest turns word for word, cut only between turns. Everything before stays
 *   in the file.
 * - Every tool call gets a result, and a tool that fails says what to do instead (Anthropic,
 *   "Writing effective tools for agents"). Every call is logged to the NIM calls' log: timings
 *   and tokens, never text.
 * - Failures are waited out the way the NIM balancer's are, in the same cooldowns (cooling.ts, AWS's
 *   "Exponential backoff and jitter"): a failing model cools down, the wait doubling with each
 *   failure in a row up to a cap (15 minutes for too many requests), with random jitter, and the
 *   next model takes the calls while the first cools for long, or at once on too many requests.
 *   NVIDIA's first model is tried again, then its second; once both are cooling, Codex takes the
 *   calls for 10 minutes (backup.ts). A Codex limit hit cools every Codex model, since they share
 *   it, until the account fills again. With the network down, it keeps looking until it's back.
 *   What waiting can't fix (every model refusing) ends the run, and the next run picks the chat
 *   up again.
 */

/** How long the first model may be cooling, and after how many failures in a row, before another model takes the calls. */
const WAIT_FOR_FIRST_S = 120;
const STRIKES_TO_FALL = 2;
/** First cooldown and cap, in seconds, for each kind of failure that waits. */
const COOL = { rate: [60, 900], busy: [30, 600] } as const;
/** How long a call waits, about, before looking again for a place at NVIDIA (places.ts). */
const FULL_LOOK_MS = 5_000;
/** The longest wait before looking again. */
const LOOK_AGAIN_MS = 60_000;
/** A chat is compacted past this many tokens, or sooner on a model whose window can't take that and an answer. */
export const COMPACT_AT = 400_000;
/** After a compaction, the latest turns kept word for word take up to this share of it. */
const KEEP_SHARE = 0.2;

const CHATS = join(WORK, 'chats');

const round = (n: number) => Math.round(n * 10) / 10;

export interface Task {
  /** The chat it's done in, one for each series and job: chats/<chat>.jsonl. */
  chat: string;
  /** What's asked of the chat this time, such as the volume to research. Asked again once it's finished. */
  ask: string;
  /** Who the model is and what it's for. */
  system: string;
  /** What to do, with everything it starts from as things stand. Built again after a compaction. */
  brief: () => string;
  tools: AgentTool<any>[];
  /** Why it isn't finished yet, or null when it is. Asked when the model calls finish. */
  unfinished: () => string | null;
  /** For the call log. */
  label: Record<string, unknown>;
  /** Filled with each model that answered in this run, for the work's "by". */
  answeredBy?: Set<string>;
}

/** What the harness thinks with: the models in order, and how to reach them. Tests make their own. */
export interface Brain {
  models: Array<Model<'google-generative-ai'>>;
  apiKey: string;
  stream: StreamFn;
  /** When an account has room again, or null when that can't be told. */
  opensAt: () => Promise<number | null>;
}

/** NVIDIA's first and second models, as the admin page has them, asked straight with the NVIDIA key. */
export function nvidiaModels(): Array<Model<'google-generative-ai'>> {
  const ids = [...new Set(LADDER.map((r) => r.model))];
  return ids.map((id) => nimModel(id));
}

export async function brain(): Promise<Brain> {
  const why = noHarness();
  if (why) throw new Error(`The harness can’t run: ${why}.`);
  const nvidia = nvidiaModels();
  const p = proxy();
  if (!p) return { models: nvidia, apiKey: '', stream: streamFor, opensAt: async () => null };
  // No Codex account, or the proxy not answering: NVIDIA works alone.
  const codex = await codexModels(p);
  return {
    models: [...nvidia, ...codex],
    apiKey: p.apiKey,
    stream: streamFor,
    opensAt: () => accountsOpenAt(p),
  };
}

/** Codex thinks at medium, as the owner asked; NVIDIA at THINKING. */
const CODEX_THINKING = 'medium';
/**
 * The budget the proxy reads as medium: pi sends Codex, a model it doesn't know as Gemini 3, a
 * thinking budget, and CLIProxyAPI turns 1,025 to 8,192 into Codex's "medium".
 */
const CODEX_BUDGETS = { medium: 8192 };

/** A stream that gives a Codex model Codex's thinking, and passes the rest as they are. */
export function withCodexThinking(stream: StreamFn): StreamFn {
  return (model, context, options) => {
    if (model.provider !== 'codex') return stream(model, context, options);
    return stream(model, context, { ...options, reasoning: CODEX_THINKING, thinkingBudgets: CODEX_BUDGETS });
  };
}

/** A stream that asks NVIDIA straight for an NVIDIA model (nimtools.ts), and passes the rest as they are. */
export function withNim(stream: StreamFn): StreamFn {
  return (model, context, options) => {
    if (model.provider !== NIM_PROVIDER) return stream(model, context, options);
    return nimStream(model as Model<'google-generative-ai'>, context, options);
  };
}

/** pi's stream, with Codex's thinking for a Codex model, and NVIDIA's models asked straight. */
const streamFor = withNim(withCodexThinking(streamSimple));

/**
 * The brain in the order for the task's stage: the NVIDIA model the admin page picked first
 * (stages.ts), asked straight with the NVIDIA key, the usual models behind it. With no pick, a
 * stage Codex leads (CODEX_STAGES) has Codex first and NVIDIA behind; any other, NVIDIA first.
 */
export function routed(b: Brain, label: Record<string, unknown>): Brain {
  const stage = stageOf(label);
  const pick = pickFor(stage);
  if (pick && pick.model) {
    const id = nimAlias(pick.model);
    let head = b.models.find((m) => m.id === id);
    if (!head) head = nimModel(pick.model);
    return { ...b, models: [head, ...b.models.filter((m) => m.id !== id)] };
  }
  if (stage && CODEX_STAGES.includes(stage)) return { ...b, models: codexFirst(b.models) };
  return b;
}

/** The models with Codex's first, in their order, and the rest behind them. */
export function codexFirst<M extends { id: string }>(models: M[]): M[] {
  const codex = models.filter((m) => accountOf(m.id) === 'Codex');
  const rest = models.filter((m) => accountOf(m.id) !== 'Codex');
  return [...codex, ...rest];
}

/** A tool whose answer is text. An error it throws goes back to the model, so its message should say what to do instead. */
export function tool<T extends TSchema>(name: string, description: string, parameters: T, run: (args: Static<T>) => Promise<string> | string): AgentTool<T> {
  return {
    name,
    label: name,
    description,
    parameters,
    execute: async (_id, args) => {
      const text = await run(args);
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}

export type Failure = 'signIn' | 'rate' | 'busy' | 'bad';

function statusIn(message: string): number | null {
  const patterns = [/^(\d{3})\b/, /"code":\s*(\d{3})/, /status(?: code)?:?\s*(\d{3})/i];
  for (const pattern of patterns) {
    const m = message.match(pattern);
    if (m) return Number(m[1]);
  }
  return null;
}

/** What kind of failure a failed call's message tells of. */
export function failureOf(message: string): Failure {
  if (/Server requested \d+s retry delay/.test(message)) return 'rate';
  if (/RESOURCE_EXHAUSTED|quota/i.test(message)) return 'rate';
  const status = statusIn(message);
  if (status === 401 || status === 403) return 'signIn';
  if (status === 429) return 'rate';
  if (status === null || status === 408 || status >= 500) return 'busy';
  return 'bad';
}

/**
 * A model hit a limit or found the server busy: it cools, longer with each failure in a row. A call
 * asked in an earlier `round` (roundOf) than the model's last failure doesn't count again.
 */
export function cool(id: string, kind: 'rate' | 'busy', round?: number) {
  const [base, cap] = COOL[kind];
  coolModel(id, { base, cap, limited: kind === 'rate' }, round);
}

/**
 * A Codex limit is the account's: every Codex model cools, until `until` when the account says,
 * else as a rate failure does. Never longer than a rate failure's cap: it's asked again then.
 */
export function coolCodex(models: Array<{ id: string }>, until: number | null) {
  const [base, cap] = COOL.rate;
  for (const m of models) {
    if (accountOf(m.id) !== 'Codex') continue;
    let waitS: number | undefined;
    if (until !== null) waitS = Math.max(1, (until - Date.now()) / 1000);
    coolModel(m.id, { base, cap, limited: true, waitS });
  }
}

/** The models in the order to try them now: Codex first while it has the calls (backup.ts). */
export function inTurn<M extends { id: string }>(models: M[], now: number): M[] {
  if (!onBackup(now)) return models;
  return codexFirst(models);
}

/**
 * The model to call now, or how long to wait before looking again. The first is worth waiting for
 * a while; after that, any model that isn't cooling takes the call. `skip`: models that
 * turned this run's requests away, and why.
 */
export function pick<M extends { id: string }>(models: M[], skip: Map<string, string>, now: number): M | number {
  const usable = models.filter((m) => !skip.has(m.id));
  if (!usable.length) throw new Error(`Every model turned the request away: ${[...skip.values()].join('; ')}`);
  const first = usable[0];
  const left = coolingLeft(first.id, now);
  if (!left) return first;
  if (worthWaiting(first.id, left, now)) return Math.min(left, LOOK_AGAIN_MS);
  let wait = left;
  for (const m of usable.slice(1)) {
    const cooling = coolingLeft(m.id, now);
    if (!cooling) return m;
    wait = Math.min(wait, cooling);
  }
  return Math.min(wait, LOOK_AGAIN_MS);
}

/**
 * Whether the first model, cooling for `left` ms, is worth waiting for: not when it said too many
 * requests (the next takes the call at once), nor for long, nor after failing again and again.
 */
function worthWaiting(id: string, left: number, now: number): boolean {
  if (limitedNow(id, now)) return false;
  if (left > WAIT_FOR_FIRST_S * 1000) return false;
  return coolingOf(id).strikes < STRIKES_TO_FALL;
}

/** Whether every NVIDIA model is cooling: down, not just turning one request away. */
export function nvidiaDown(models: Array<{ id: string }>, now: number): boolean {
  const nvidia = models.filter((m) => accountOf(m.id) === 'NVIDIA');
  return nvidia.every((m) => coolingLeft(m.id, now) > 0);
}

/**
 * The model to call, waiting while every one is cooling. Codex taking a call while NVIDIA is down
 * opens its window (backup.ts); taking one NVIDIA turned away doesn't. An NVIDIA model comes with
 * one of NVIDIA's places held (places.ts), taken in the same tick it was seen free: the caller gives
 * it back with giveNvidia as the call ends.
 */
export async function choose<M extends { id: string }>(models: M[], skip: Map<string, string>): Promise<M> {
  for (;;) {
    const now = Date.now();
    checkBackup(now);
    const picked = pick(inTurn(models, now), skip, now);
    if (typeof picked !== 'number' && accountOf(picked.id) === 'NVIDIA') {
      // NVIDIA full isn't NVIDIA down: the call waits for a place, never going to Codex for it.
      if (!nvidiaFree()) {
        await waitFor(jitter(FULL_LOOK_MS));
        continue;
      }
      takeNvidia();
      return picked;
    }
    if (typeof picked !== 'number') {
      if (nvidiaDown(models, now)) startBackup(now);
      return picked;
    }
    await waitFor(jitter(picked));
  }
}

let limitedUntil = 0;

/** While every Codex account is out of its limits, until when, for the marker's live view; else 0. */
export function waitingForLimits(): number {
  if (limitedUntil <= Date.now()) return 0;
  return limitedUntil;
}

/** Codex hit a limit: its models cool until the first account fills again, when that can be told. */
async function codexLimited(b: Brain) {
  let at: number | null = null;
  try {
    at = await b.opensAt();
  } catch {
    at = null;
  }
  if (at !== null && at <= Date.now()) at = null;
  if (at !== null) {
    // A minute or so past the reset, so the account is surely open again.
    at += jitter(60_000);
    limitedUntil = at;
    console.log(`    Every Codex account is out until ${new Date(at).toISOString()}.`);
  }
  coolCodex(b.models, at);
}

function systemFor(task: Task): string {
  return `${task.system}

# How you work

You work through tools, and their results are the ground truth: look before you decide, and check what you've done with the tools that show it. Think before each call. When a tool says something went wrong, it says what to do instead: do that, rather than the same call again. Take as many calls as the work needs. When everything is done, call finish; if anything is still open, finish says what. This chat is kept and goes on from one job to the next: when a new one is asked, it's the one to do.`;
}

function reminder(task: Task): string {
  const why = task.unfinished();
  if (why) return `You stopped, but the task isn’t finished: ${why} Carry on with the tools, and call finish when it is.`;
  return 'Everything looks done: call finish with a line on what you did.';
}

const COMPACT = `This chat is getting long, so it's about to be cut short: everything before your latest turns will leave it. First save with your tools anything you've found that isn't saved yet. Then answer with the work so far, for yourself to carry on from: what's done and saved, what you were in the middle of, what's left, and what you've learned that the tools don't show, such as searches that found nothing and uploads to pass over. Plain lines, and nothing else.`;

/** A line of a chat's file. */
type Entry =
  /** A job asked of the chat, from the next segment or message on. */
  | { kind: 'ask'; ask: string }
  /** A part of the chat opens: its head, then the chat's messages from number `from` on. */
  | { kind: 'segment'; at: number; head: string; from: number }
  | { kind: 'message'; n: number; message: AgentMessage }
  /** A compaction at work: kept for the record, never sent again. */
  | { kind: 'fold'; message: AgentMessage }
  | { kind: 'finished'; ask: string; summary: string };

/** A message in the chat, with its number. */
export interface Numbered {
  n: number;
  message: AgentMessage;
}

/** A chat as its file keeps it: the segment it's in, its messages, and the job it's on. */
class Chat {
  private readonly file: string;
  private segment: { at: number; head: string; from: number } | null = null;
  private readonly messages: Numbered[] = [];
  /** The job it's on, or null when it has none open. */
  open: string | null = null;

  constructor(name: string) {
    this.file = join(CHATS, `${name}.jsonl`);
    if (!existsSync(this.file)) return;
    const text = readFileSync(this.file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let entry: Entry;
      try {
        entry = JSON.parse(line) as Entry;
      } catch {
        // A line cut short by a stop mid-write.
        continue;
      }
      this.take(entry);
    }
    // What comes next starts on a line of its own, after a line cut short.
    if (text && !text.endsWith('\n')) appendFileSync(this.file, '\n');
  }

  private take(entry: Entry) {
    if (entry.kind === 'ask') this.open = entry.ask;
    if (entry.kind === 'segment') this.segment = { at: entry.at, head: entry.head, from: entry.from };
    if (entry.kind === 'message') this.messages.push({ n: entry.n, message: entry.message });
    if (entry.kind === 'finished') this.open = null;
  }

  private write(entries: Entry[]) {
    mkdirSync(CHATS, { recursive: true });
    appendFileSync(this.file, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
    for (const e of entries) this.take(e);
  }

  private next(): number {
    const last = this.messages[this.messages.length - 1];
    if (!last) return 1;
    return last.n + 1;
  }

  isNew(): boolean {
    return this.segment === null;
  }

  /** How many messages it has kept, in all its segments. */
  size(): number {
    return this.messages.length;
  }

  /** The chat's first job, with its brief as the head. */
  start(ask: string, brief: string) {
    this.write([{ kind: 'ask', ask }, { kind: 'segment', at: Date.now(), head: brief, from: this.next() }]);
  }

  /** Another job, asked at the end of the chat. */
  ask(ask: string, brief: string) {
    const message: UserMessage = { role: 'user', content: brief, timestamp: Date.now() };
    this.write([{ kind: 'ask', ask }, { kind: 'message', n: this.next(), message }]);
  }

  add(messages: AgentMessage[]) {
    const entries: Entry[] = [];
    let n = this.next();
    for (const message of messages) {
      entries.push({ kind: 'message', n, message });
      n++;
    }
    this.write(entries);
  }

  fold(messages: AgentMessage[]) {
    this.write(messages.map((message) => ({ kind: 'fold', message })));
  }

  /** A new segment: a fresh head, then the messages from number `from` on. */
  cut(from: number, head: string) {
    this.write([{ kind: 'segment', at: Date.now(), head, from }]);
  }

  finish(ask: string, summary: string) {
    this.write([{ kind: 'finished', ask, summary }]);
  }

  /** The segment's head, as the model is sent it. Its time is the segment's, so token counts from before it aren't trusted. */
  head(): UserMessage {
    if (!this.segment) throw new Error('The chat hasn’t started.');
    return { role: 'user', content: this.segment.head, timestamp: this.segment.at };
  }

  /** The messages sent after the head. */
  sent(): Numbered[] {
    if (!this.segment) return [];
    const from = this.segment.from;
    return this.messages.filter((m) => m.n >= from);
  }
}

/** Who did a run's work, for its file: "gpt-6.1-terra on Codex", models joined by "and". */
export function byLine(models: Iterable<string>): string {
  const names = [...models].map((id) => `${id} on ${accountOf(id)}`);
  if (!names.length) return 'no model';
  return names.join(' and ');
}

/** Where a model's chats are compacted. */
export function compactAt(model: { contextWindow: number; maxTokens: number }): number {
  let room = model.contextWindow - model.maxTokens;
  if (room < model.contextWindow / 2) {
    // A model that can answer with most of its window gets half of it for the chat.
    room = Math.floor(model.contextWindow / 2);
  }
  return Math.min(COMPACT_AT, room);
}

function tokensIn(sent: Numbered[], from: number, to: number): number {
  let tokens = 0;
  for (let i = from; i < to; i++) tokens += estimateMessageTokens(sent[i].message as Message);
  return tokens;
}

/**
 * Where a compaction cuts: the number of the first message kept word for word, or null when
 * there's no turn before the latest to fold. A cut falls only before one of the model's answers,
 * so an answer and its tool results stay together. The newest turns are kept while they fit in
 * `keep` tokens, the latest always, and the oldest always folds.
 */
export function keptFrom(sent: Numbered[], keep: number): number | null {
  const starts: number[] = [];
  for (let i = 0; i < sent.length; i++) {
    if (sent[i].message.role === 'assistant') starts.push(i);
  }
  if (starts.length < 2) return null;
  let first = starts.length - 1;
  let tokens = tokensIn(sent, starts[first], sent.length);
  while (first > 1) {
    const older = tokensIn(sent, starts[first - 1], starts[first]);
    if (tokens + older > keep) break;
    tokens += older;
    first--;
  }
  return sent[starts[first]].n;
}

function logCall(label: Record<string, unknown>, m: AssistantMessage, startedAt: number) {
  const entry: Record<string, unknown> = {
    at: new Date(startedAt).toISOString(),
    ...label,
    model: m.model,
    ok: m.stopReason !== 'error',
    secs: round((Date.now() - startedAt) / 1000),
  };
  if (m.stopReason === 'error') {
    entry.why = (m.errorMessage ?? '').slice(0, 200);
  } else {
    entry.promptTokens = m.usage.input;
    entry.cachedTokens = m.usage.cacheRead;
    entry.outTokens = m.usage.output;
    entry.thinkTokens = m.usage.reasoning;
    entry.toolCalls = m.content.filter((c) => c.type === 'toolCall').length;
  }
  log(entry);
}

function answerIn(messages: AgentMessage[]): AssistantMessage | null {
  for (const m of messages) {
    if (m.role === 'assistant') return m;
  }
  return null;
}

function textOf(m: AssistantMessage): string {
  const parts: string[] = [];
  for (const c of m.content) {
    if (c.type === 'text') parts.push(c.text);
  }
  return parts.join('\n').trim();
}

function asksTools(m: AssistantMessage): boolean {
  return m.content.some((c) => c.type === 'toolCall');
}

const noEvents = () => {};

/**
 * Runs the task in its chat until it's finished, carrying on from wherever the chat stopped.
 * Returns finish's summary; throws only for what waiting can't fix, with the chat kept.
 */
export async function runAgent(task: Task, given?: Brain): Promise<string> {
  let b = given;
  if (!b) b = await brain();
  const using = routed(b, task.label);

  // Set by finish: an object, since the loop's callbacks read it as it changes.
  const outcome: { summary: string | null } = { summary: null };
  const finish = tool(
    'finish',
    'Ends the task, once everything it asks for is done. If anything is still open, the result says what, and you carry on.',
    Type.Object({ summary: Type.String({ description: 'A line or two on what you did.' }) }),
    (args) => {
      const why = task.unfinished();
      if (why) throw new Error(`Not finished yet: ${why}`);
      outcome.summary = args.summary;
      return 'Finished.';
    },
  );
  const tools = [...task.tools, finish];
  const system: AgentMessage = { role: 'system', content: systemFor(task), toolsAdded: tools.map(toToolDeclaration), timestamp: 0 };

  const chat = new Chat(task.chat);
  if (chat.isNew()) {
    chat.start(task.ask, task.brief());
  } else if (chat.open !== task.ask) {
    chat.ask(task.ask, task.brief());
  } else {
    console.log(`    ${task.chat}: carrying on its chat, ${chat.size()} messages in`);
  }

  const skip = new Map<string, string>();
  // The models the admin page stopped this call on: another is asked first, till it's answered.
  const stoppedOn = new Map<string, string>();
  let startedAt = 0;
  // The call out holds one of NVIDIA's places (places.ts), given back as it ends.
  let holding = false;
  // The model's round as the call out was asked (cooling.ts).
  let round = 0;
  // The call out, counted as the marker's book's while it is (jobs.ts).
  let flight: Flight | null = null;
  // The stream of the call out, read inside its flight so what comes back is counted, and
  // aborted when the admin page stops the call.
  const stream: StreamFn = (model, context, options) => {
    const f = flight;
    if (!f) return using.stream(model, context, options);
    const signal = signalOf(f, options?.signal);
    return inFlight(f, () => using.stream(model, context, { ...options, signal }));
  };
  let what = whatOf(task.label);
  if (!what) what = task.chat;
  const title = current()?.title;
  let named = 'call to';
  if (title) named = `${title}: call to`;
  const config: AgentLoopConfig = {
    model: using.models[0],
    reasoning: THINKING,
    apiKey: using.apiKey,
    // One quick try again for a blip; anything longer is this file's backoff.
    maxRetries: 1,
    toolExecution: 'sequential',
    convertToLlm: (all) => all,
    prepareRequest: async () => {
      await whilePaused();
      const ids = using.models.map((m) => m.id);
      const model = await choose(using.models, passOver(ids, skip, stoppedOn));
      if (holding) giveNvidia();
      holding = accountOf(model.id) === 'NVIDIA';
      startedAt = Date.now();
      round = roundOf(model.id);
      flight?.end();
      // Codex goes through pi's own stream, which isn't counted.
      flight = callOut(model.id, accountOf(model.id), null, what, model.provider === NIM_PROVIDER);
      trace(`${named} ${model.id} (${what}): asked`);
      return { model };
    },
    // One turn at a time: the run keeps it, and looks at the chat's size, before the next.
    finishTurn: (turn) => {
      const m = turn.message;
      logCall(task.label, m, startedAt);
      const secs = took(Date.now() - startedAt);
      if (m.stopReason === 'error') trace(`${named} ${m.model} (${what}): failed in ${secs}: ${m.errorMessage ?? 'no reason given'}`);
      else trace(`${named} ${m.model} (${what}): ${m.stopReason} in ${secs}`);
      if (m.stopReason !== 'error' && m.stopReason !== 'aborted') {
        answered(m.model, round);
        task.answeredBy?.add(m.model);
      }
      return { action: 'end' };
    },
  };

  /** What a failed call calls for: a wait, another model, or the end of the run when waiting can't fix it. */
  async function afterFailure(m: AssistantMessage) {
    const why = m.errorMessage ?? 'no reason given';
    const kind = failureOf(why);
    const codex = accountOf(m.model) === 'Codex';
    if (kind === 'signIn' && codex) {
      // The backup's sign-in is the account's: every Codex model is out for this run.
      console.log(`    Codex turned the sign-in away (${why.slice(0, 120)}): connect it again from the admin page.`);
      for (const other of using.models) {
        if (accountOf(other.id) === 'Codex') skip.set(other.id, `${other.id}: Codex turned the sign-in away`);
      }
      return;
    }
    if (kind === 'signIn' || kind === 'bad') {
      skip.set(m.model, `${m.model}: ${why.slice(0, 200)}`);
      return;
    }
    if (kind === 'rate' && codex) {
      await codexLimited(using);
      return;
    }
    cool(m.model, kind, round);
  }

  /** One call, and the tool calls in its answer run: the answer and their results. A failed call is waited out and made again. */
  async function turn(messages: AgentMessage[]): Promise<AgentMessage[]> {
    for (;;) {
      let fresh: AgentMessage[];
      let stopped: string | null = null;
      try {
        fresh = await runAgentLoopContinue({ messages: [...messages], tools }, config, noEvents, current()?.controller.signal, stream);
      } finally {
        if (flight) stopped = flight.stopped;
        flight?.end();
        flight = null;
        if (holding) giveNvidia();
        holding = false;
      }
      const answer = answerIn(fresh);
      if (answer && answer.stopReason === 'error') {
        await afterFailure(answer);
        continue;
      }
      if (answer && answer.stopReason === 'aborted' && stopped && !current()?.controller.signal.aborted) {
        // Stopped from the admin page: its model cools, and the call is made again.
        console.log(`    ${answer.model}: ${stopped}`);
        cool(answer.model, 'busy', round);
        stoppedOn.set(answer.model, stopped);
        continue;
      }
      if (answer && answer.stopReason === 'aborted') {
        stopIfStopped();
        throw new Error('The run was stopped.');
      }
      stoppedOn.clear();
      return fresh;
    }
  }

  /**
   * Compacts the chat: the model saves what isn't saved, then writes the work so far, and a new
   * segment starts with a fresh brief, that summary and the latest turns. False when there's
   * nothing older than the latest turn to fold.
   */
  async function compact(messages: AgentMessage[], tokens: number): Promise<boolean> {
    const from = keptFrom(chat.sent(), Math.floor(compactAt(using.models[0]) * KEEP_SHARE));
    if (from === null) return false;
    const ask: UserMessage = { role: 'user', content: COMPACT, timestamp: Date.now() };
    const folding = [...messages, ask];
    chat.fold([ask]);
    let summary = '';
    for (;;) {
      const fresh = await turn(folding);
      chat.fold(fresh);
      folding.push(...fresh);
      if (outcome.summary !== null) return true;
      const answer = answerIn(fresh);
      if (answer && !asksTools(answer)) {
        summary = textOf(answer);
        break;
      }
    }
    // What the tools saved is in the brief, so a fold with no summary still loses nothing that matters.
    let head = task.brief();
    if (summary) head = `${head}\n\n# The work so far\n\n${summary}`;
    chat.cut(from, head);
    console.log(`    ${task.chat}: compacted at about ${Math.round(tokens / 1000)}k tokens`);
    return true;
  }

  for (;;) {
    const sent = chat.sent().map((m) => m.message);
    const messages = [system, chat.head(), ...sent];
    const tokens = estimateContextTokens(messages as Message[]).tokens;
    if (tokens > compactAt(using.models[0])) {
      const folded = await compact(messages, tokens);
      if (outcome.summary !== null) break;
      if (folded) continue;
    }
    const last = messages[messages.length - 1];
    if (last.role === 'assistant') {
      // It stopped without finishing.
      chat.add([{ role: 'user', content: reminder(task), timestamp: Date.now() }]);
      continue;
    }
    chat.add(await turn(messages));
    if (outcome.summary !== null) break;
  }
  let summary = '';
  if (outcome.summary !== null) summary = outcome.summary;
  chat.finish(task.ask, summary);
  return summary;
}
