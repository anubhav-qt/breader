import { MARKER_TASKS, type MarkerTask } from './admin.ts';
import type { AiWork } from './ai.ts';

/*
 * The steps the AI marker takes a book through (ai/tools/marker.ts, stepKey), and how far a book
 * has got, for the admin page and for the reader who let an AI read along.
 */

/** A book's four passes, in order, as a reader sees them. The marks are two: who's in it, then who speaks. */
export const AI_PHASES = ['cast', 'marks', 'music', 'notes'] as const;
export type AiPhase = (typeof AI_PHASES)[number];

/** One step of a task, as the marker goes through it. */
export interface Step {
  key: string;
  name: string;
  /** The pass it's in, for a reader. */
  phase: AiPhase;
  /** How much of the whole book it is, out of 100, roughly by how long it takes. */
  share: number;
  /** Done part by part: its parts show as dots. */
  parts?: boolean;
  /** Shown to readers. A step that isn't counts with the one before it that is. */
  major?: boolean;
}

/** Every step of each task, in order (ai/tools/mark.ts, music.ts and notes.ts). */
export const STEPS: Record<MarkerTask, Step[]> = {
  marks: [
    { key: 'fetch', name: 'Fetching the book', phase: 'cast', share: 1 },
    { key: 'research', name: 'Researching it on the web', phase: 'cast', share: 5, major: true },
    { key: 'cast', name: 'Reading the cast from the book', phase: 'cast', share: 6, major: true },
    { key: 'mark', name: 'Marking who speaks, part by part', phase: 'marks', share: 32, parts: true, major: true },
    { key: 'check', name: 'Checking the marks', phase: 'marks', share: 3 },
    { key: 'redo', name: 'Marking again what the backup model did', phase: 'marks', share: 2, parts: true },
    { key: 'settle', name: 'Settling unsure lines', phase: 'marks', share: 3 },
    { key: 'voices', name: 'Casting the voices', phase: 'marks', share: 2, major: true },
    { key: 'save', name: 'Saving', phase: 'marks', share: 1 },
  ],
  music: [
    { key: 'fetch', name: 'Fetching the book', phase: 'music', share: 1 },
    { key: 'research', name: 'Researching it on the web', phase: 'music', share: 2 },
    { key: 'gather', name: 'Gathering the soundtrack', phase: 'music', share: 5, major: true },
    { key: 'plan', name: 'Planning the score', phase: 'music', share: 2 },
    { key: 'score', name: 'Scoring, part by part', phase: 'music', share: 7, parts: true, major: true },
    { key: 'check', name: 'Checking the score', phase: 'music', share: 1 },
    { key: 'store', name: 'Keeping its tracks', phase: 'music', share: 1 },
    { key: 'save', name: 'Saving', phase: 'music', share: 1 },
  ],
  notes: [
    { key: 'fetch', name: 'Fetching the book', phase: 'notes', share: 1 },
    { key: 'research', name: 'Researching it on the web', phase: 'notes', share: 1 },
    { key: 'roster', name: 'Listing who’s who', phase: 'notes', share: 3, major: true },
    { key: 'write', name: 'Writing notes, part by part', phase: 'notes', share: 14, parts: true, major: true },
    { key: 'check', name: 'Checking the notes', phase: 'notes', share: 2 },
    { key: 'review', name: 'Reading them over', phase: 'notes', share: 3, major: true },
    { key: 'save', name: 'Saving', phase: 'notes', share: 1 },
  ],
};

/** A step a reader sees: done, being done (and how many of its parts are), or still to do. */
export interface ShownStep {
  /** Its task and key, one of a kind. */
  id: string;
  name: string;
  phase: AiPhase;
  state: 'done' | 'now' | 'wait';
  parts?: number;
  of?: number;
}

export interface BookProgress {
  /** Of the whole book, 0 to 100: 100 only once everything is done. */
  percent: number;
  /** How much of each pass is done, 0 to 1. */
  phases: Record<AiPhase, number>;
  /** The major steps of all three tasks, in order. */
  steps: ShownStep[];
}

/** How much of the step a book is on is done, 0 to 1: only one done part by part says. */
function partOf(work: AiWork): number {
  if (work.of <= 0) return 0;
  return Math.min(1, work.parts / work.of);
}

/** Where the marker is in a task's steps: -1, before them all, on one not listed here (a newer marker's). */
function placeIn(steps: Step[], work: AiWork): number {
  return steps.findIndex((s) => s.key === work.step);
}

/** How much of one step is done, 0 to 1. */
function doneOf(steps: Step[], i: number, finished: boolean, work: AiWork | undefined): number {
  if (finished) return 1;
  if (!work) return 0;
  const at = placeIn(steps, work);
  if (i < at) return 1;
  if (i === at) return partOf(work);
  return 0;
}

/** The major step a reader sees as going on: the one the marker is on, or the last one before it. */
function majorNow(steps: Step[], work: AiWork): number {
  const at = placeIn(steps, work);
  let shown = steps.findIndex((s) => s.major);
  steps.forEach((s, i) => {
    if (s.major && i <= at) shown = i;
  });
  return shown;
}

function shownSteps(task: MarkerTask, finished: boolean, work: AiWork | undefined, skipped: string[]): ShownStep[] {
  const steps = STEPS[task].filter((s) => !skipped.includes(s.key));
  let now = -1;
  if (work && !finished) now = majorNow(steps, work);
  const out: ShownStep[] = [];
  steps.forEach((s, i) => {
    if (!s.major) return;
    const step: ShownStep = { id: `${task}.${s.key}`, name: s.name, phase: s.phase, state: 'wait' };
    if (finished || i < now) step.state = 'done';
    if (i === now) {
      step.state = 'now';
      if (work && work.step === s.key && work.of > 0) {
        step.parts = work.parts;
        step.of = work.of;
      }
    }
    out.push(step);
  });
  return out;
}

/**
 * How far a book has got: from the tasks already done, and what the marker is doing to it now. A
 * task that's done stays done, though the marker may be doing it again: the reader has it already.
 */
export function bookProgress(done: Record<MarkerTask, boolean>, now: AiWork[]): BookProgress {
  const got: Record<AiPhase, number> = { cast: 0, marks: 0, music: 0, notes: 0 };
  const whole: Record<AiPhase, number> = { cast: 0, marks: 0, music: 0, notes: 0 };
  const shown: ShownStep[] = [];
  // What one task skips, all do: a finished one no longer says.
  const skipped = now.flatMap((w) => w.skipped);
  for (const task of MARKER_TASKS) {
    const work = now.find((w) => w.task === task);
    const steps = STEPS[task];
    steps.forEach((s, i) => {
      whole[s.phase] += s.share;
      got[s.phase] += s.share * doneOf(steps, i, done[task], work);
    });
    shown.push(...shownSteps(task, done[task], work, skipped));
  }
  const phases = { ...got };
  let sum = 0;
  for (const phase of AI_PHASES) {
    phases[phase] = got[phase] / whole[phase];
    sum += got[phase];
  }
  let percent = Math.floor(sum);
  if (MARKER_TASKS.every((t) => done[t])) percent = 100;
  else percent = Math.min(99, percent);
  return { percent, phases, steps: shown };
}
