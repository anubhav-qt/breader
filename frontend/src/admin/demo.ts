import type { AiAccount } from '@breader/shared/accounts';
import type { FeedbackItem, FeedbackPicture } from '@breader/shared/feedback';
import { TRIAL_STEPS, type ExtensionAdminRow, type ExtensionState, type LanguageAskRow, type TrialResult } from '@breader/shared/extensions';
import type { TrackerAskRow } from '@breader/shared/trackers';
import { modelName } from './format';
import type { Infra } from '@breader/shared/infra';
import type { CallNow, MarkerHealth, MarkerStop, Trouble } from '@breader/shared/health';
import { STEPS, type Admin, type Job, type Marker, type MarkerSettings, type ModelLine, type Models, type PartState, type ReaderLine, type Snapshot, type Stage, type StagePick, type Status, type Task, type Waiting, type Working } from './types';

/*
 * A pretend server, in the page (admin/?demo): the marker working through its books, step by step and
 * part by part, pushed to the page as it goes, the way the real one will push it (a stream from
 * the server, not a look every few seconds). Every button does what it says, here.
 *
 * Scenes: all well, trouble (a failing backup, a book that keeps failing, Gemini out, an account
 * signed out), and quiet (nothing left to do).
 */

export type Scene = 'well' | 'trouble' | 'quiet';

/** How often the pretend marker moves on. */
const TICK_MS = 900;

const at = (secondsFromNow: number) => new Date(Date.now() + secondsFromNow * 1000).toISOString();

interface Book {
  id: string;
  title: string;
  parts: number;
}

const BOOKS: Book[] = [
  { id: 'b01', title: 'Mushoku Tensei: Jobless Reincarnation Vol. 9', parts: 31 },
  { id: 'b02', title: 'Mushoku Tensei: Jobless Reincarnation Vol. 10', parts: 28 },
  { id: 'b03', title: 'Mushoku Tensei: Jobless Reincarnation Vol. 11', parts: 33 },
  { id: 'b04', title: 'The Irregular at Magic High School Vol. 4', parts: 26 },
  { id: 'b05', title: 'The Irregular at Magic High School Vol. 5', parts: 24 },
  { id: 'b06', title: 'The Empty Box and Zeroth Maria Vol. 7', parts: 18 },
  { id: 'b07', title: 'The Apothecary Diaries Vol. 3', parts: 22 },
  { id: 'b08', title: 'Pride and Prejudice', parts: 61 },
  { id: 'b09', title: 'Alice’s Adventures in Wonderland', parts: 12 },
  { id: 'b10', title: 'The Time Machine', parts: 16 },
  { id: 'b11', title: 'Spice and Wolf Vol. 2', parts: 20 },
];
const book = (id: string) => BOOKS.find((b) => b.id === id)!;
/** A volume waiting for the one before it in its series, by id. */
const AFTER: Record<string, string> = { b03: 'b02' };

/** NVIDIA's models as a day of checks might find them: answered of 7, seconds to start, tokens a second. */
const NIM: Array<[string, number, number, number]> = [
  ['nvidia/nemotron-3.5-super-vl-120b-a12b', 7, 1.2, 120],
  ['nvidia/nemotron-3-ultra-550b-a55b', 7, 2.3, 48],
  ['z-ai/glm-5.3', 6, 1.8, 91],
  ['z-ai/glm-5.3-flash', 7, 0.6, 184],
  ['deepseek-ai/deepseek-v4.1-flash', 5, 9.4, 70],
  ['minimaxai/minimax-m3.1-flash', 7, 1.1, 132],
  ['stepfun-ai/step-5-preview', 3, 22, 40],
  ['nvidia/nemotron-3-super-120b-a12b', 7, 0.9, 150],
  ['openai/gpt-oss-20b', 7, 0.4, 260],
  ['moonshotai/kimi-k3', 0, 0, 0],
  ['nvidia/nv-embedqa-mistral-7b-v2', 0, 0, 0],
];

function modelsFor(): Models {
  const day = 86_400;
  const models: ModelLine[] = NIM.map(([id, ok, firstS, tps], i) => {
    const line: ModelLine = { id, seenAt: at(-30 * day), checks: [] };
    if (id.includes('embed')) return { ...line, noChat: true };
    if (id === 'moonshotai/kimi-k3') {
      line.checks = [{ at: at(-3 * 3600), ok: false, kind: 'gone', why: 'HTTP 410 The model has reached its end of life' }];
      return line;
    }
    if (id === 'stepfun-ai/step-5-preview') line.seenAt = at(-2 * day);
    for (let d = 0; d < 7; d++) {
      const up = d >= 7 - ok;
      const wobble = 1 + ((i + d) % 3) * 0.12;
      line.checks.push(up ? { at: at(-d * day - 3600 - i * 20), ok: true, firstS: Math.round(firstS * wobble * 10) / 10, tps: Math.round(tps / wobble) } : { at: at(-d * day - 3600), ok: false, kind: 'busy', why: 'HTTP 503 overloaded' });
    }
    return line;
  });
  return { firstListAt: at(-40 * day), listedAt: at(-3600), sweptAt: at(-3000), checking: null, models };
}

/** The steps a book goes through this time, without the ones it skips. */
const stepsOf = (w: Working) => STEPS[w.task].filter((s) => !w.skipped.includes(s.key));

function startWorking(id: string, task: Task, settings: MarkerSettings): Working {
  const skipped: string[] = [];
  if (!settings.research) skipped.push('research');
  const first = STEPS[task][0];
  return {
    id,
    title: book(id).title,
    task,
    step: first.key,
    skipped,
    since: at(0),
    stepSince: at(0),
    parts: [],
    model: null,
    account: null,
    calls: 0,
    log: [{ at: at(0), text: `Started: ${first.name.toLowerCase()}` }],
  };
}

/** A book partway through, for a scene to start with. */
function partway(id: string, task: Task, step: string, done: number, settings: MarkerSettings, minutes: number): Working {
  const w = startWorking(id, task, settings);
  w.since = at(-minutes * 60);
  w.stepSince = at(-minutes * 20);
  w.step = step;
  const s = STEPS[task].find((x) => x.key === step)!;
  if (s.parts) {
    const parts: PartState[] = [];
    for (let i = 0; i < book(id).parts; i++) {
      if (i < done) {
        if (i % 7 === 3 && task === 'marks') parts.push('backup');
        else parts.push('done');
      } else if (i === done) parts.push('now');
      else parts.push('wait');
    }
    w.parts = parts;
  }
  w.log = [
    { at: at(-30), text: `Part ${done} done by Nemotron 3.5 Super VL` },
    { at: at(-75), text: `Part ${done - 1} done by Nemotron 3.5 Super VL` },
    { at: at(-minutes * 20), text: `Started: ${s.name.toLowerCase()}` },
    { at: at(-minutes * 60), text: 'Started: fetching the book' },
  ];
  return w;
}

const SETTINGS: MarkerSettings = {
  paused: false,
  tasks: { marks: true, music: true, notes: true },
  atOnce: { marks: 4, music: 2, notes: 2 },
  first: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  second: 'nvidia/nemotron-3-ultra-550b-a55b',
  research: true,
  retryCapMinutes: 60,
};

function job(name: string, okAgo: number | null, error?: { why: string; ago: number }): Job {
  return {
    name,
    last_ok_at: okAgo === null ? null : at(-okAgo),
    last_error: error ? error.why : null,
    last_error_at: error ? at(-error.ago) : null,
    running: false,
    off: false,
  };
}

function statusFor(scene: Scene): Status {
  const backup = scene === 'trouble'
    ? job('backup', 26 * 3600, { why: 'R2 refused the upload: 403 Forbidden (the backups token may have expired)', ago: 2 * 3600 })
    : job('backup', 2 * 3600);
  return {
    server: { role: 'laptop', release: '8a6465d', uptimeSeconds: 3 * 86400 + 4 * 3600, sentry: true },
    request: { ip: '49.36.112.18', from: 'cf-connecting-ip', headers: { 'cf-connecting-ip': '49.36.112.18', 'x-forwarded-for': '49.36.112.18' } },
    supabase: { bytes: 61 * 1024 ** 2, freeBytes: 500 * 1024 ** 2, timeline: '2026-09-27T01:08:00Z' },
    feed: { rows: 1840, unread: scene === 'trouble' ? 37 : 0, oldest_unread: scene === 'trouble' ? 840 : null, ack: scene === 'trouble' ? 900 : 12 },
    copy: { lag: scene === 'trouble' ? 214 : 6, loaded_at: at(-5 * 86400) },
    libraries: { total: 14, key_only: 9, active_week: 5, expiring: 1, retired: 2 },
    books: { books: 342, removed: 6 },
    files: {
      byStatus: [
        { status: 'ready', files: 1203, bytes: 2.4 * 1024 ** 3, unused: 3 },
        { status: 'home', files: 100, bytes: 5 * 1024 ** 3, unused: 0 },
        { status: 'pending', files: 2, bytes: 18 * 1024 ** 2, unused: 0 },
      ],
      freeBytes: 10 * 1024 ** 3,
    },
    jobs: [
      backup,
      job('restore-drill', 5 * 86400),
      job('clean-up', 7 * 3600),
      job('storage-check', 40 * 60),
      job('comics-home', 25 * 60),
      job('extensions', 9 * 3600),
      job('manga-prefetch', 20 * 60),
      job('manga-update', 18 * 60),
      job('manga-walk', 2 * 60),
      job('manga-keep', 10 * 60),
      job('manga-adult', 30 * 60),
      job('ai-fill', 30 * 60),
      job('ai-covers', 30 * 60),
      job('ai-langs', 30 * 60),
      job('ai-adult', 30 * 60),
      job('ai-marker', 10),
      job('yt-dlp', 30 * 3600),
    ],
  };
}

/** The servers and stores: all well; or the ThinkPad away, Azure awake, GCP near its limit, a copy behind. */
function infraFor(scene: Scene): Infra {
  const release = '670cd304c31fdc45016f18f8246a1b136df884f4';
  const r2 = { bytes: 3.1 * 1024 ** 3, limitBytes: 9 * 1024 ** 3, writes: 212_400, writeLimit: 900_000 };
  if (scene === 'trouble') {
    return {
      at: at(0),
      servers: {
        home: { state: 'down', release, heardAt: at(-14 * 60) },
        gcp: { state: 'busy', release, heardAt: at(-20), startedAt: at(-2 * 86400), egress: { usedMb: 742, limitMb: 800 } },
        azure: { state: 'up', release, heardAt: at(-15), startedAt: at(-4 * 60) },
      },
      copies: [
        { name: 'laptop', where: 'home', behind: 14 * 60 },
        { name: 'breader@[2600:1900::5]/breader', where: 'gcp', behind: 214 },
      ],
      r2,
      watcher: { lastAsked: at(-40), missed: 14 },
      modal: { up: true, done: 6 },
    };
  }
  return {
    at: at(0),
    servers: {
      home: {
        state: 'up',
        release,
        heardAt: at(-12),
        startedAt: at(-3 * 86400),
        engine: { up: 1, workers: 4, busy: scene === 'quiet' ? 0 : 2, waiting: scene === 'quiet' ? 0 : 3 },
      },
      gcp: { state: 'up', release, heardAt: at(-18), startedAt: at(-2 * 86400), egress: { usedMb: 10.5, limitMb: 800 } },
      azure: { state: 'asleep', release, heardAt: at(-3 * 86400) },
    },
    copies: [
      { name: 'laptop', where: 'home', behind: 0 },
      { name: 'breader@[2600:1900::5]/breader', where: 'gcp', behind: 9 },
    ],
    r2,
    watcher: { lastAsked: at(-35), missed: 0 },
    modal: { up: false, done: 0 },
  };
}

function markerFor(scene: Scene): Marker | null {
  const settings = structuredClone(SETTINGS);
  if (scene === 'quiet') {
    return { at: at(0), books: 41, finished: 41, working: [], queue: [], settings };
  }
  const working = [
    partway('b01', 'marks', 'mark', 14, settings, 22),
    partway('b04', 'marks', 'mark', 5, settings, 9),
    partway('b06', 'notes', 'write', 11, settings, 31),
  ];
  const queue: Waiting[] = [
    { id: 'b02', title: book('b02').title, task: 'marks' },
    { id: 'b03', title: book('b03').title, task: 'marks', waitsFor: 'Vol. 10 first: the series goes in order' },
    { id: 'b08', title: book('b08').title, task: 'music' },
    { id: 'b09', title: book('b09').title, task: 'music' },
    { id: 'b10', title: book('b10').title, task: 'notes', first: ['ana@example.com'] },
    { id: 'b07', title: book('b07').title, task: 'notes' },
    { id: 'b11', title: book('b11').title, task: 'notes' },
  ];
  const line = (id: string) => ({ id, title: book(id).title });
  const readers: ReaderLine[] = [
    { id: 'lib-ana', name: 'ana@example.com', books: [line('b10'), line('b02'), line('b03')], first: 'b10', by: 'reader', page: null, picked: 'b10' },
    { id: 'lib-kai', name: 'kai@example.com', books: [line('b07'), line('b11')], first: null, by: null, page: null, picked: null },
  ];
  const marker: Marker = { at: at(0), books: 41, finished: 33, working, queue, readers, settings, stages: {}, stagesFor: {}, models: modelsFor() };
  if (scene === 'trouble') {
    queue[4].failed = { times: 3, next: at(95), why: 'Nemotron 3.5 Super VL’s answer for part 9 didn’t parse: it stopped halfway through a line.' };
    marker.limitedUntil = at(2 * 3600 + 14 * 60);
  }
  return marker;
}

/** When each demo call was stopped and asked again, by its key. */
const askedAgain = new Map<string, number>();

/** The marker's heartbeat, process and last stop: a call out for each book it's on, and a stop two hours ago. */
function healthFor(scene: Scene, marker: Marker | null): MarkerHealth {
  const call = (w: Working, i: number): CallNow => {
    const key = `77.${i + 1}`;
    const c: CallNow = { key, id: w.id, book: w.title, task: w.task, step: w.step, model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', account: 'NVIDIA', what: `part ${i + 4}`, since: at(-200 - 40 * i), firstAt: at(-150), lastAt: at(-2), chars: 2400 + 700 * i, think: 9100, counted: true };
    const again = askedAgain.get(key);
    if (again !== undefined) {
      c.since = new Date(again).toISOString();
      c.firstAt = null;
      c.lastAt = null;
      c.chars = 0;
      c.think = 0;
      return c;
    }
    if (scene === 'trouble' && i === 0) {
      c.what = 'research';
      c.since = at(-25 * 60);
      c.firstAt = null;
      c.lastAt = null;
      c.chars = 0;
      c.think = 0;
    }
    return c;
  };
  const calls = (marker?.working ?? []).map(call);
  const troubles: Trouble[] = [];
  if (scene === 'trouble') troubles.push({ where: 'reading the admin page', message: 'Connection terminated due to connection timeout', since: at(-300), at: at(-2), times: 4 });
  const up = at(-2 * 3600 + 30);
  const stopAt = at(-2 * 3600);
  const first = marker?.working[0];
  let stop: MarkerStop | null = null;
  if (first) stop = {
    at: stopAt,
    why: 'SIGTERM',
    pid: 41,
    up: at(-30 * 3600),
    books: [{ id: first.id, title: first.title, task: first.task, step: first.step, stepSince: at(-2 * 3600 - 600), log: [{ at: at(-2 * 3600 - 20), text: 'digest asks for parts 1 to 40 of 778' }, { at: at(-2 * 3600 - 600), text: 'marks step cast started' }] }],
    calls: [{ ...call(first, 0), since: at(-2 * 3600 - 20), firstAt: null, lastAt: null, chars: 0, think: 0, what: 'digest from part 1' }],
  };
  return {
    beat: { at: at(0), pid: 77, up, lagMs: 12, liveAt: at(0), troubles, calls },
    process: { at: at(-5), running: true, pid: 77, since: up, starts: 2, stopping: { at: stopAt, why: 'the worker stopped' }, exit: { at: stopAt, code: 143, signal: null } },
    stop,
  };
}

function accountsFor(scene: Scene): AiAccount[] {
  const first: AiAccount = {
    id: 'antigravity-first.json',
    kind: 'antigravity',
    name: 'first.reader@gmail.com',
    problem: null,
    priority: 0,
    usage: [
      { label: '5 hours', usedPercent: 38, resetsAt: at(2 * 3600 + 40 * 60) },
      { label: 'Week', usedPercent: 61, resetsAt: at(3 * 86400) },
    ],
  };
  const second: AiAccount = {
    id: 'antigravity-second.json',
    kind: 'antigravity',
    name: 'second.reader@gmail.com',
    problem: null,
    priority: 0,
    usage: [
      { label: '5 hours', usedPercent: 4, resetsAt: at(4 * 3600) },
      { label: 'Week', usedPercent: 22, resetsAt: at(5 * 86400) },
    ],
  };
  const claude: AiAccount = {
    id: 'claude-team.json',
    kind: 'claude',
    name: 'studio@anchor.example',
    problem: null,
    priority: 0,
    usage: [
      { label: '5 hours', usedPercent: 12, resetsAt: at(3 * 3600) },
      { label: 'Week', usedPercent: 47, resetsAt: at(2 * 86400) },
    ],
  };
  if (scene === 'trouble') {
    first.usage = [
      { label: '5 hours', usedPercent: 100, resetsAt: at(2 * 3600 + 14 * 60) },
      { label: 'Week', usedPercent: 88, resetsAt: at(3 * 86400) },
    ];
    second.problem = 'Signed out: Google asked it to sign in again. Remove it and connect it again.';
    second.usage = null;
  }
  return [first, second, claude];
}

/** A page of a book, drawn here: the last line cut in half. */
function drawnPage({ w, h }: FeedbackPicture): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ink = canvas.getContext('2d')!;
  ink.fillStyle = '#000';
  ink.fillRect(0, 0, w, h);
  ink.fillStyle = '#fff';
  const edge = Math.round(w * 0.12);
  for (let y = 60; y < h; y += 34) ink.fillRect(edge, y, w - 2 * edge, 12);
  return new Promise((done, fail) => {
    canvas.toBlob((blob) => {
      if (blob) done(blob);
      else fail(new Error('No picture.'));
    });
  });
}

export function demoAdmin(scene: Scene): Admin {
  const now = Date.now();
  const sources = demoSources(scene);
  const feedback: FeedbackItem[] = scene === 'quiet' ? [] : [
    { id: 5, at: now - 60_000, kind: 'bug', body: '', picks: { where: 'manga' }, pictures: [{ w: 390, h: 844 }], library: null, release: '3e48c27abc', working: false, done: false, reply: null, toldWorking: false, toldDone: false },
    { id: 4, at: now - 2 * 60_000, kind: 'bug', body: 'The last line of the page is cut in half.', picks: { where: 'reading', what: 'looks', often: 'always' }, pictures: [{ w: 1280, h: 800 }, { w: 390, h: 844 }], library: 'b7f2c9d1-1111-4a2b-9c3d-000000000001', release: '3e48c27abc', working: false, done: false, reply: null, toldWorking: false, toldDone: false },
    { id: 3, at: now - 4 * 60_000, kind: 'feature', body: 'Could manga remember the zoom per series?', picks: { where: 'manga', what: 'new' }, pictures: [], library: 'b7f2c9d1-1111-4a2b-9c3d-000000000001', release: '3e48c27abc', working: true, done: false, reply: null, toldWorking: false, toldDone: false },
    { id: 2, at: now - 3 * 3_600_000, kind: 'feedback', body: 'The voices are lovely. The pause button is a bit small on my phone.', picks: {}, pictures: [], library: null, release: '3e48c27abc', working: false, done: false, reply: null, toldWorking: false, toldDone: false },
    { id: 1, at: now - 2 * 86_400_000, kind: 'feature', body: 'Dark covers for night reading.', picks: {}, pictures: [], library: 'a1c3e5f7-2222-4b3c-8d4e-000000000002', release: null, working: true, done: true, reply: 'Covers dim at night now, in dark mode.', toldWorking: true, toldDone: true },
  ];
  const status = statusFor(scene);
  let asks = demoAsks(scene);
  status.trackerAsks = asks.length;
  let langAsks = demoLangAsks(scene);
  status.languageAsks = langAsks.length;
  const marker = markerFor(scene);
  let accounts = accountsFor(scene);
  /** Ticks left in each working book's step that doesn't go part by part, by book and task. */
  const left = new Map<string, number>();
  /** Ticks left on each job run by hand. */
  const runs = new Map<string, number>();
  const watchers = new Set<(s: Snapshot) => void>();
  let timer = 0;

  const infra = infraFor(scene);
  const snapshot = (): Snapshot => structuredClone({ status, marker, health: healthFor(scene, marker), accounts, infra });
  const push = () => {
    const s = snapshot();
    watchers.forEach((on) => on(s));
  };
  const keyOf = (id: string, task: Task) => `${id}:${task}`;

  const say = (w: Working, text: string, bad = false) => {
    w.log = [{ at: at(0), text, bad }, ...w.log].slice(0, 40);
  };

  /** Who does a step: the first model on NVIDIA, for the web too. */
  const crewFor = (w: Working) => {
    const m = marker!;
    if (w.step === 'gather') {
      // Codex leads the soundtrack (CODEX_STAGES).
      w.model = modelName('gpt-6.1-terra');
      w.account = 'Codex';
      return;
    }
    const thinking = ['research', 'cast', 'mark', 'check', 'redo', 'settle', 'plan', 'score', 'roster', 'write', 'review'];
    if (thinking.includes(w.step)) {
      w.model = modelName(m.settings.first);
      w.account = 'NVIDIA';
      return;
    }
    w.model = null;
    w.account = null;
  };

  /** Into a step: its parts laid out, or a few ticks to take. */
  const enter = (w: Working, key: string) => {
    w.step = key;
    w.stepSince = at(0);
    const s = STEPS[w.task].find((x) => x.key === key)!;
    if (key === 'redo') {
      const again = w.parts.filter((p) => p === 'backup').length;
      if (!again) {
        next(w);
        return;
      }
      w.parts = w.parts.map((p) => (p === 'backup' ? 'wait' : 'done'));
      say(w, `Started: marking again the ${again} parts Nemotron did`);
    } else if (s.parts) {
      w.parts = Array.from({ length: book(w.id).parts }, () => 'wait' as PartState);
      say(w, `Started: ${s.name.toLowerCase()}`);
    } else {
      w.parts = [];
      left.set(keyOf(w.id, w.task), 3 + Math.floor(Math.random() * 4));
      say(w, `Started: ${s.name.toLowerCase()}`);
    }
    crewFor(w);
  };

  /** On to the next step, or done with the book. */
  const next = (w: Working) => {
    const steps = stepsOf(w);
    const i = steps.findIndex((s) => s.key === w.step);
    const after = steps[i + 1];
    if (after) {
      enter(w, after.key);
      return;
    }
    const m = marker!;
    m.working = m.working.filter((x) => x !== w);
    if (w.task === 'notes' && m.finished < m.books) m.finished++;
    for (const q of m.queue) {
      if (AFTER[q.id] === w.id && q.task === w.task) delete q.waitsFor;
    }
  };

  /** A step done part by part: the part being done finishes, and the next one starts. */
  const onPart = (w: Working) => {
    const now = w.parts.indexOf('now');
    if (now >= 0) {
      let done: PartState = 'done';
      let by = w.model ?? 'the model';
      // While the first is busy, Nemotron 3 Ultra takes the odd part, to be marked again later.
      if (w.step === 'mark' && Math.random() < 0.12) {
        done = 'backup';
        by = 'Nemotron 3 Ultra, as Nemotron 3.5 Super VL was busy';
      }
      w.parts[now] = done;
      say(w, `Part ${now + 1} done by ${by}`);
    }
    const waiting = w.parts.indexOf('wait');
    if (waiting < 0) {
      next(w);
      return;
    }
    w.parts[waiting] = 'now';
    w.calls = 1 + Math.floor(Math.random() * 6);
  };

  /** Starts books from the queue while each task has room, as the settings allow. */
  const fill = () => {
    const m = marker!;
    for (const task of ['marks', 'music', 'notes'] as Task[]) {
      if (!m.settings.tasks[task]) continue;
      let busy = m.working.filter((w) => w.task === task).length;
      for (const q of [...m.queue]) {
        if (busy >= m.settings.atOnce[task]) break;
        if (q.task !== task || q.held || q.waitsFor) continue;
        if (q.failed && new Date(q.failed.next).getTime() > Date.now()) continue;
        m.queue = m.queue.filter((x) => x !== q);
        const w = startWorking(q.id, q.task, m.settings);
        m.working.push(w);
        enter(w, w.step);
        busy++;
      }
    }
  };

  const tick = () => {
    status.server.uptimeSeconds += TICK_MS / 1000;
    for (const [name, n] of runs) {
      const j = status.jobs.find((x) => x.name === name)!;
      if (n > 1) {
        runs.set(name, n - 1);
        continue;
      }
      runs.delete(name);
      j.running = false;
      j.last_ok_at = at(0);
    }
    const m = marker;
    if (m) {
      m.at = at(0);
      status.jobs.find((j) => j.name === 'ai-marker')!.last_ok_at = at(0);
      if (!m.settings.paused) {
        for (const w of [...m.working]) {
          if (!m.settings.tasks[w.task]) continue;
          const s = STEPS[w.task].find((x) => x.key === w.step)!;
          if (s.parts || w.step === 'redo') {
            // About one part every other tick, so a book takes a minute or two to watch.
            if (Math.random() < 0.55) onPart(w);
            continue;
          }
          const k = keyOf(w.id, w.task);
          const n = (left.get(k) ?? 1) - 1;
          left.set(k, n);
          if (n <= 0) next(w);
        }
        fill();
      }
    }
    // The first Antigravity account fills a little as it's used.
    const first = accounts.find((a) => a.kind === 'antigravity');
    const used = first?.usage?.[0];
    if (used && used.usedPercent < 100) used.usedPercent = Math.min(100, used.usedPercent + 0.15);
    push();
  };

  /** A working book or a waiting one, by book and task. */
  const working = (id: string, task: Task) => marker?.working.find((w) => w.id === id && w.task === task);
  const waiting = (id: string, task: Task) => marker?.queue.find((q) => q.id === id && q.task === task);
  const toFront = (q: Waiting) => {
    const m = marker!;
    m.queue = [q, ...m.queue.filter((x) => x !== q)];
  };

  return {
    watch(on, link) {
      watchers.add(on);
      on(snapshot());
      link?.('live');
      if (!timer) timer = window.setInterval(tick, TICK_MS);
      return () => {
        watchers.delete(on);
        if (!watchers.size) {
          window.clearInterval(timer);
          timer = 0;
        }
      };
    },
    settings(patch) {
      if (!marker) return;
      marker.settings = { ...marker.settings, ...patch };
      push();
    },
    stages(picks, ids) {
      if (!marker) return;
      const put = (into: Partial<Record<Stage, StagePick>>) => {
        const out = { ...into };
        for (const [k, v] of Object.entries(picks) as Array<[Stage, StagePick | null]>) {
          if (v) out[k] = v;
          else delete out[k];
        }
        return out;
      };
      if (!ids) marker.stages = put(marker.stages ?? {});
      else {
        const all = { ...marker.stagesFor };
        for (const id of ids) {
          const mine = put(all[id] ?? {});
          if (Object.keys(mine).length) all[id] = mine;
          else delete all[id];
        }
        marker.stagesFor = all;
      }
      push();
    },
    checkModels(id) {
      const ms = marker?.models;
      if (!ms) return;
      const line = ms.models.find((x) => x.id === (id ?? 'nvidia/nemotron-3.5-super-vl-120b-a12b'));
      if (!line) return;
      ms.checking = line.id;
      push();
      window.setTimeout(() => {
        ms.checking = null;
        if (!line.goneAt) line.checks = [{ at: at(0), ok: true, firstS: 1.2, tps: 120 }, ...line.checks].slice(0, 7);
        if (!id) ms.sweptAt = at(0);
        push();
      }, 1500);
    },
    next(id, task) {
      const q = waiting(id, task);
      if (!q) return;
      toFront(q);
      push();
    },
    hold(id, task, held) {
      const q = waiting(id, task);
      if (!q) return;
      q.held = held;
      push();
    },
    retry(id, task) {
      const q = waiting(id, task);
      if (!q) return;
      delete q.failed;
      toFront(q);
      push();
    },
    stop(id, task) {
      const w = working(id, task);
      if (!w || !marker) return;
      marker.working = marker.working.filter((x) => x !== w);
      marker.queue = [{ id: w.id, title: w.title, task: w.task, held: true }, ...marker.queue];
      push();
    },
    first(library, id) {
      const r = marker?.readers?.find((x) => x.id === library);
      if (!r || !marker) return;
      const was = r.first;
      r.page = id;
      r.first = id ?? r.picked;
      r.by = id ? 'page' : r.picked ? 'reader' : null;
      for (const q of marker.queue) {
        const others = (q.first ?? []).filter((n) => n !== r.name);
        if (q.id === r.first) others.push(r.name);
        if (others.length) q.first = others;
        else delete q.first;
      }
      if (r.first && r.first !== was) {
        for (const q of marker.queue.filter((x) => x.id === r.first)) toFront(q);
      }
      push();
    },
    stopCall(key) {
      const i = Number(key.split('.')[1]) - 1;
      const w = marker?.working[i];
      if (!w) return;
      askedAgain.set(key, Date.now());
      say(w, 'call stopped from the admin page, asked again');
      push();
    },
    redoStep(id, task) {
      const w = working(id, task);
      if (!w) return;
      const s = STEPS[task].find((x) => x.key === w.step)!;
      say(w, `${s.name}: started again, from here`);
      enter(w, w.step);
      push();
    },
    runJob(name) {
      const j = status.jobs.find((x) => x.name === name);
      if (!j || j.running) return;
      j.running = true;
      runs.set(name, 4);
      push();
    },
    jobOn(name, on) {
      const j = status.jobs.find((x) => x.name === name);
      if (!j) return;
      j.off = !on;
      push();
    },
    useFirst(id) {
      const a = accounts.find((x) => x.id === id);
      if (!a) return;
      accounts = [a, ...accounts.filter((x) => x !== a)];
      push();
    },
    async removeAccount(id) {
      accounts = accounts.filter((a) => a.id !== id);
      push();
    },
    async startSignIn(kind) {
      return { url: `https://example.com/sign-in/${kind}`, state: `demo-${kind}-${Date.now()}` };
    },
    async finishSignIn(state, address) {
      if (!address.startsWith('http://localhost')) {
        throw new Error('That isn’t the address the sign-in ended on. It starts with http://localhost.');
      }
      await new Promise((r) => window.setTimeout(r, 1200));
      const kind = state.split('-')[1];
      accounts = [...accounts, {
        id: `${kind}-new-${Date.now()}.json`,
        kind,
        name: 'new.reader@gmail.com',
        problem: null,
        priority: 0,
        usage: [
          { label: '5 hours', usedPercent: 0, resetsAt: null },
          { label: 'Week', usedPercent: 0, resetsAt: null },
        ],
      }];
      if (marker && kind === 'codex') delete marker.limitedUntil;
      push();
    },
    async uploadMusic(text) {
      let music: { sha256?: string; score?: { cues?: unknown[]; tracks?: unknown[] }; soundtrack?: { tracks?: unknown[] } };
      try {
        music = JSON.parse(text);
      } catch {
        throw new Error('That file isn’t JSON.');
      }
      if (!music.sha256 || !music.score) throw new Error('That isn’t a book’s music: it has no sha256 or no score.');
      const cues = music.score.cues?.length ?? 0;
      const tracks = music.score.tracks?.length ?? 0;
      const soundtrack = music.soundtrack?.tracks?.length ?? 0;
      return `${cues} cues playing ${tracks} tracks, from a soundtrack of ${soundtrack}. The marker takes it within a minute or two.`;
    },
    async feedback() {
      return feedback.map((f) => ({ ...f }));
    },
    async feedbackPicture(id, n) {
      const size = feedback.find((x) => x.id === id)?.pictures[n];
      if (!size) throw new Error('No such picture.');
      await sleep(400);
      return drawnPage(size);
    },
    async feedbackDone(id, done, reply) {
      const f = feedback.find((x) => x.id === id);
      if (!f) throw new Error('No such feedback.');
      f.done = done;
      const line = reply?.trim();
      if (done && line) f.reply = line;
    },
    async feedbackWorking(id, working) {
      const f = feedback.find((x) => x.id === id);
      if (!f) throw new Error('No such feedback.');
      f.working = working;
    },
    async sources(all) {
      await sleep(250);
      const shown = sources.filter((r) => all || r.state !== 'new' || r.asks.length > 0);
      return shown.map((r) => ({ ...r }));
    },
    async sourcesAct(pkgs, act) {
      await sleep(250);
      let changed = 0;
      for (const r of sources) {
        if (!pkgs.includes(r.pkg)) continue;
        if (act === 'trial') {
          if (!TRIABLE.includes(r.state)) continue;
          r.state = 'queued';
          // The trial runs a little later, as on the test Suwayomi.
          window.setTimeout(() => {
            r.trial = trialOf(r.name.length % 3 !== 0, Date.now());
            r.state = r.trial.ok ? 'passed' : 'failed';
          }, 4000);
        }
        if (act === 'approve') {
          r.state = 'approved';
          r.fails = 0;
        }
        if (act === 'refuse') r.state = 'refused';
        changed += 1;
      }
      return changed;
    },
    async trackerAsks() {
      await sleep(250);
      return asks.map((r) => ({ ...r }));
    },
    async trackerAsksDone(keys) {
      await sleep(250);
      const gone = asks.filter((r) => keys.includes(r.key));
      asks = asks.filter((r) => !keys.includes(r.key));
      status.trackerAsks = asks.length;
      push();
      return gone.reduce((sum, r) => sum + r.libraries, 0);
    },
    async languageAsks() {
      await sleep(250);
      return langAsks.map((r) => ({ ...r }));
    },
    async languageAsksDone(keys) {
      await sleep(250);
      const gone = langAsks.filter((r) => keys.includes(r.key));
      langAsks = langAsks.filter((r) => !keys.includes(r.key));
      status.languageAsks = langAsks.length;
      push();
      return gone.reduce((sum, r) => sum + r.libraries, 0);
    },
  };
}

/** Languages readers asked for by name, asked most first. */
function demoLangAsks(scene: Scene): LanguageAskRow[] {
  if (scene === 'quiet') return [];
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  return [
    { key: 'french', name: 'French', libraries: 3, first: ago(6 * 24), last: ago(5) },
    { key: 'tagalog', name: 'Tagalog', libraries: 1, first: ago(30), last: ago(30) },
  ];
}

/** Trackers readers asked for, asked most first. */
function demoAsks(scene: Scene): TrackerAskRow[] {
  if (scene === 'quiet') return [];
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  return [
    { key: 'kitsu', name: 'Kitsu', libraries: 4, first: ago(9 * 24), last: ago(3) },
    { key: 'mangaupdates', name: 'MangaUpdates', libraries: 2, first: ago(5 * 24), last: ago(26) },
    { key: 'anime-planet', name: 'Anime-Planet', libraries: 1, first: ago(2), last: ago(2) },
  ];
}

const sleep = (ms: number) => new Promise((done) => window.setTimeout(done, ms));

/** What the server tries again (server/src/extensions/admin.ts, TRIABLE). */
const TRIABLE: ExtensionState[] = ['new', 'passed', 'failed', 'refused', 'off'];

/** A pretend trial: every step, or up to the one that failed. */
function trialOf(ok: boolean, at: number): TrialResult {
  const steps = [];
  for (const [i, step] of TRIAL_STEPS.entries()) {
    if (!ok && i === 3) {
      steps.push({ step, ms: 30_000, ok: false, said: 'Took over 30 s' });
      break;
    }
    steps.push({ step, ms: 600 + ((i * 731) % 2400), ok: true });
  }
  return { at: new Date(at).toISOString(), ok, steps };
}

/** The store as the admin page sees it: a few asked for and tried, the rest never touched. */
function demoSources(scene: Scene): ExtensionAdminRow[] {
  const now = Date.now();
  const row = (pkg: string, name: string, lang: string, state: ExtensionState, more: Partial<ExtensionAdminRow> = {}): ExtensionAdminRow => ({
    pkg: `eu.kanade.tachiyomi.extension.${lang.replace('-', '').toLowerCase()}.${pkg}`,
    name, lang, adult: false, state, trial: null, fails: 0, libraries: 0, installed: false, asks: [], ...more,
  });
  const asked = (note: string, hoursAgo: number) => ({ note, at: new Date(now - hoursAgo * 3_600_000).toISOString() });
  const rows: ExtensionAdminRow[] = [
    row('mangapill', 'MangaPill', 'en', 'approved', { trial: trialOf(true, now - 9 * 86_400_000), libraries: 4, installed: true }),
    row('hitomi', 'Hitomi', 'all', 'approved', { adult: true, trial: trialOf(true, now - 9 * 86_400_000), libraries: 1, installed: true }),
    row('tcbscans', 'TCB Scans', 'en', 'off', { trial: trialOf(true, now - 20 * 86_400_000), fails: 3, libraries: 2, installed: true }),
    row('leviatanscans', 'Leviatan Scans', 'es', 'refused', { trial: trialOf(false, now - 6 * 86_400_000) }),
  ];
  if (scene !== 'quiet') {
    rows.push(
      row('webtoons', 'Webtoons.com', 'en', 'passed', { trial: trialOf(true, now - 2 * 3_600_000), asks: [asked('Most of what I read is on Webtoons.', 3)] }),
      row('comicskingdom', 'ComicsKingdom', 'en', 'failed', { trial: trialOf(false, now - 20 * 3_600_000), asks: [asked('For the old newspaper strips.', 26), asked('', 5)] }),
      row('mangakatana', 'MangaKatana', 'en', 'new', { asks: [asked('Has the raws of my series a week early.', 1)] }),
    );
  }
  const store = ['Asura Scans', 'Bato.to', 'Comick', 'Flame Comics', 'Kagane', 'Manga Plus', 'MangaBuddy', 'MangaDex', 'Mangakakalot', 'MangaPark', 'Manhwa18', 'Reaper Scans', 'Tapas', 'Toonily', 'Weeb Central'];
  for (const name of store) {
    const pkg = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    rows.push(row(pkg, name, 'en', 'new', { adult: name === 'Manhwa18' }));
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}
