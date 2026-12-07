import { z } from 'zod';

/*
 * What the admin page changes, kept in one row of admin_state (server/src/lib/admin.ts) and read
 * by whoever it's for: the AI marker's settings (ai/tools/marker.ts), the worker's jobs switched
 * off (server/src/worker.ts), and the marker's queue: books kept back by hand, books asked to go
 * next, and each reader's first book when the page picks it for them. Each is read afresh every few seconds, so a change takes hold without a restart.
 */

export const MARKER_TASKS = ['marks', 'music', 'notes'] as const;
export type MarkerTask = (typeof MARKER_TASKS)[number];

/** An NVIDIA model by its id there: "moonshotai/kimi-k2.6". */
const NIM_ID = /^[\w.-]+\/[\w.:-]+$/;

/**
 * Which reset of the first and second models a saved pair is from. A pair saved before the latest
 * (Super VL first, Ultra second, 2026-11-28) is dropped, so the defaults take over until the page
 * picks again.
 */
const MODELS_ROUND = 2;

/** Models NVIDIA has retired (they answer 410 Gone), and the one that takes each one's place. */
const RETIRED: Record<string, string> = { 'moonshotai/kimi-k2.6': 'nvidia/nemotron-3.5-super-vl-120b-a12b' };

/** A saved first and second, with any model NVIDIA retired swapped for its stand-in. */
function unretired(m: Partial<MarkerSettings>) {
  if (m.first && RETIRED[m.first]) m.first = RETIRED[m.first];
  if (m.second && RETIRED[m.second]) m.second = RETIRED[m.second];
  if (m.first && m.first === m.second) m.second = MARKER_DEFAULTS.second;
  if (m.first && m.first === m.second) m.second = MARKER_DEFAULTS.first;
}

/**
 * An NVIDIA model's name in CLIProxyAPI, which serves NVIDIA's models beside Codex's
 * (server/src/jobs/cliproxy.ts), so the harness can work with them: no slash, as it goes in a path.
 */
export const nimAlias = (id: string) => `nim-${id.replace(/\//g, '--')}`;

/*
 * The pipeline's stages that ask a model, each task's in order. Research is one stage for all
 * three: a book is researched once. Research and gathering the soundtrack work with tools (the
 * harness, ai/tools/harness.ts); the rest read the book and answer (the balancer).
 */
export const STAGES = {
  marks: ['research', 'marks.cast', 'marks.mark', 'marks.check', 'marks.redo', 'marks.settle', 'marks.voices'],
  music: ['research', 'music.gather', 'music.plan', 'music.score', 'music.check'],
  notes: ['research', 'notes.roster', 'notes.write', 'notes.check', 'notes.review'],
} as const;
export type Stage = (typeof STAGES)[MarkerTask][number];
export const ALL_STAGES: Stage[] = [...new Set(Object.values(STAGES).flat())];
/** Stages done with tools: NVIDIA's models with the harness's tools, Codex as the backup. */
export const HARNESS_STAGES: readonly Stage[] = ['research', 'music.gather'];
/**
 * Stages Codex leads, NVIDIA's models behind it when Codex can't answer: the owner's choice, on
 * 2026-11-26 for the soundtrack, as Codex gathered fuller ones, and on 2026-11-30 for research, as
 * NVIDIA's research calls hung for hours. Casting the voices is NVIDIA's
 * first, Codex only after wrong answers (LEADS, ai/tools/casting.ts). A stage's pick still goes
 * ahead of it.
 */
export const CODEX_STAGES: readonly Stage[] = ['research', 'music.gather'];

/**
 * Who does a stage: one of NVIDIA's models, ahead of the usual order. No model is the usual order:
 * NVIDIA's first and second models (the marker's settings), then Codex as the backup
 * (ai/tools/backup.ts). Picks of Gemini from before are dropped as the state is read.
 */
export interface StagePick {
  provider: 'nim';
  model?: string;
}

/** The longest a failed book waits before it's tried again, in minutes, as the page offers them. */
export const RETRY_CAPS = [15, 60, 360] as const;
/** Books at once, for each task. */
export const AT_ONCE_MAX = 8;

export interface MarkerSettings {
  paused: boolean;
  tasks: Record<MarkerTask, boolean>;
  atOnce: Record<MarkerTask, number>;
  /** The NVIDIA model that marks and writes first, by its id there. */
  first: string;
  /** The one that steps in while the first is down. */
  second: string;
  /** Web research before marks, music and notes, on NVIDIA with Codex as the backup. */
  research: boolean;
  /** A failed book waits 2 minutes, doubling each time, up to this many. */
  retryCapMinutes: number;
  /** Which reset of `first` and `second` they're from (MODELS_ROUND). */
  modelsRound: number;
}

export const MARKER_DEFAULTS: MarkerSettings = {
  paused: false,
  tasks: { marks: true, music: true, notes: true },
  atOnce: { marks: 4, music: 2, notes: 2 },
  first: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  second: 'nvidia/nemotron-3-ultra-550b-a55b',
  research: true,
  retryCapMinutes: 60,
  modelsRound: MODELS_ROUND,
};

export interface AdminState {
  marker: MarkerSettings;
  /** The worker's jobs switched off, by name. */
  jobsOff: string[];
  /** Books kept back from a task, by queueKey. */
  held: string[];
  /** Books asked to go next in their task, by queueKey, the latest asked first. */
  next: string[];
  /**
   * Each reader's first book as the page picked it, by library id: a file's SHA-256. It goes over
   * the reader's own pick (ai_first) for as long as the reader still has it waiting.
   */
  firstFor: Record<string, string>;
  /** Who does each stage for books to come, where the page picked. */
  stages: Partial<Record<Stage, StagePick>>;
  /** Who does each stage for one book, over `stages`, by its file's SHA-256. */
  stagesFor: Record<string, Partial<Record<Stage, StagePick>>>;
  /** Whether shared manga catalog JSON uses wildcard CORS and `public` Cache-Control. */
  catalogCache: boolean;
}

export const ADMIN_DEFAULTS: AdminState = { marker: MARKER_DEFAULTS, jobsOff: [], held: [], next: [], firstFor: {}, stages: {}, stagesFor: {}, catalogCache: false };

/** Books with stages of their own, at most: the oldest go first. */
export const STAGES_FOR_KEPT = 500;

/** Who does a stage for a book: its own pick, the page's for books to come, or null for the usual. */
export function stagePick(s: Pick<AdminState, 'stages' | 'stagesFor'>, stage: Stage, id?: string): StagePick | null {
  return (id ? s.stagesFor[id]?.[stage] : undefined) ?? s.stages[stage] ?? null;
}

/** A book in one task's queue: its file's SHA-256 and the task. */
export const queueKey = (id: string, task: MarkerTask) => `${id}:${task}`;

const Task = z.enum(MARKER_TASKS);
const PerTask = <T extends z.ZodTypeAny>(t: T) => z.object({ marks: t, music: t, notes: t });

/** A change to the marker's settings, as the page sends it. */
export const MarkerPatch = z
  .object({
    paused: z.boolean(),
    tasks: PerTask(z.boolean()),
    atOnce: PerTask(z.number().int().min(1).max(AT_ONCE_MAX)),
    first: z.string().regex(NIM_ID),
    second: z.string().regex(NIM_ID),
    research: z.boolean(),
    retryCapMinutes: z.number().int().min(1).max(24 * 60),
  })
  .partial()
  .strict();

const PickSchema = z
  .object({ provider: z.literal('nim'), model: z.string().max(200).regex(NIM_ID).optional() })
  .strict();

/**
 * Who does which stages, from the page: for these books (`ids`), or for books to come (no ids). A
 * stage given null goes back to the usual.
 */
export const StagesAction = z.object({
  ids: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(STAGES_FOR_KEPT).optional(),
  picks: z.partialRecord(z.enum(ALL_STAGES as [Stage, ...Stage[]]), PickSchema.nullable()),
});
export type StagesAction = z.infer<typeof StagesAction>;

/** The page's stages changed as `a` says. */
export function withStages(s: AdminState, a: StagesAction): AdminState {
  const put = (into: Partial<Record<Stage, StagePick>>) => {
    const out = { ...into };
    for (const [k, v] of Object.entries(a.picks) as Array<[Stage, StagePick | null]>) {
      if (v) out[k] = v;
      else delete out[k];
    }
    return out;
  };
  if (!a.ids) return { ...s, stages: put(s.stages) };
  const stagesFor = { ...s.stagesFor };
  for (const id of a.ids) {
    const mine = put(stagesFor[id] ?? {});
    delete stagesFor[id];
    if (Object.keys(mine).length) stagesFor[id] = mine;
  }
  const ids = Object.keys(stagesFor);
  for (const id of ids.slice(0, Math.max(0, ids.length - STAGES_FOR_KEPT))) delete stagesFor[id];
  return { ...s, stagesFor };
}

/** What can be done to a book in the queue, or one being worked on. */
export const QueueAction = z.object({
  action: z.enum(['next', 'hold', 'retry', 'stop', 'redo']),
  id: z.string().regex(/^[0-9a-f]{64}$/),
  task: Task,
  /** For hold: kept back, or let go. */
  held: z.boolean().optional(),
});
export type QueueAction = z.infer<typeof QueueAction>;

/** A reader's first book picked from the page, or the page's pick taken back (id null). */
export const FirstAction = z.object({
  library: z.string().min(1).max(200),
  id: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});
export type FirstAction = z.infer<typeof FirstAction>;

/** Turns shared manga catalog edge caching on or off (step 2 of rollout). */
export const CatalogCacheOn = z.object({ on: z.boolean() });

/** The row as it's kept, with anything missing or out of shape taken from the defaults. */
export function adminStateOf(raw: unknown): AdminState {
  const r = (raw ?? {}) as Partial<AdminState>;
  const m = { ...((r.marker ?? {}) as Partial<MarkerSettings>) };
  if (m.modelsRound !== MODELS_ROUND) {
    delete m.first;
    delete m.second;
  }
  delete m.modelsRound;
  unretired(m);
  const parsed = MarkerPatch.safeParse(m);
  const marker: MarkerSettings = { ...MARKER_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const firstFor: Record<string, string> = {};
  if (r.firstFor && typeof r.firstFor === 'object') {
    for (const [lib, sha] of Object.entries(r.firstFor)) if (typeof sha === 'string') firstFor[lib] = sha;
  }
  const picks = (v: unknown) => {
    const out: Partial<Record<Stage, StagePick>> = {};
    if (!v || typeof v !== 'object') return out;
    for (const [k, p] of Object.entries(v)) {
      if (ALL_STAGES.includes(k as Stage) && PickSchema.safeParse(p).success) out[k as Stage] = p as StagePick;
    }
    return out;
  };
  const stagesFor: AdminState['stagesFor'] = {};
  if (r.stagesFor && typeof r.stagesFor === 'object') {
    for (const [id, v] of Object.entries(r.stagesFor)) {
      const mine = picks(v);
      if (Object.keys(mine).length) stagesFor[id] = mine;
    }
  }
  return { marker, jobsOff: strings(r.jobsOff), held: strings(r.held), next: strings(r.next), firstFor, stages: picks(r.stages), stagesFor, catalogCache: r.catalogCache === true };
}

/**
 * A task's books in the order they go: the ones asked to go next first, the latest asked at the
 * top, then the rest as they were.
 */
export function nextFirst<T>(books: T[], keyOf: (b: T) => string, next: string[]): T[] {
  const rank = (b: T) => {
    const i = next.indexOf(keyOf(b));
    if (i < 0) return Infinity;
    return i;
  };
  return books
    .map((b, i) => ({ b, i }))
    .sort((x, y) => {
      const a = rank(x.b);
      const b = rank(y.b);
      if (a !== b) return a - b;
      return x.i - y.i;
    })
    .map((x) => x.b);
}
