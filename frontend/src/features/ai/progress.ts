import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import { MARKER_TASKS, type MarkerTask } from '@breader/shared/admin';
import type { AiStatus, AiWork } from '@breader/shared/ai';
import { STEPS, type BookProgress } from '@breader/shared/steps';
import { readLocal, writeLocal } from '../../lib/store';
import { useRound, type Fake } from '../design/round';
import { allReady, progressIn, useAsked } from './asks';

/*
 * How far the AI has got with one book, for the reader who turned its switch on: waiting in line,
 * being read (its steps, how far), or done, and what each of its features can do yet. Worked out
 * (shared/src/steps.ts) from what the server says, asked again every little while wherever it shows
 * (asks.ts), so a reader sees it move.
 *
 * Design round: the marker never runs on a dev stack, so `fake` (design/round.ts) pretends what the
 * server says, and the rest is the same.
 */

export type AiFeature = 'two' | 'cast' | 'music' | 'revisit';
/** Not started, being made now, ready to use. */
export type FeatureState = 'waiting' | 'making' | 'ready';

/** Where a book is, with how far, its passes and its major steps. */
export interface AiProgress extends BookProgress {
  stage: 'off' | 'queued' | 'working' | 'done';
  /** False until the server has answered: the first look is what was kept, or made up. */
  known?: boolean;
  features: Record<AiFeature, FeatureState>;
}

/** The order the features come in, as the marker makes them. */
export const FEATURES: AiFeature[] = ['two', 'cast', 'music', 'revisit'];

/** What a book has before the AI has made anything of it. */
export const NOTHING_YET: AiStatus = { made: null, revisit: false, voices: false, music: false };

/** What the server says, as the reader sees it. An older server never says what's being done: it's in line till it's done. */
export function progressOf(s: AiStatus): AiProgress {
  const made: Record<MarkerTask, boolean> = { marks: s.voices, music: s.music, notes: s.revisit };
  const now = s.now ?? [];
  const featureOf = (task: MarkerTask): FeatureState => {
    if (made[task]) return 'ready';
    if (now.some((w) => w.task === task)) return 'making';
    return 'waiting';
  };
  let stage: AiProgress['stage'] = 'queued';
  if (now.length > 0) stage = 'working';
  if (allReady(s)) stage = 'done';
  const voices = featureOf('marks');
  return {
    stage,
    ...progressIn(s),
    features: { two: voices, cast: voices, music: featureOf('music'), revisit: featureOf('notes') },
  };
}

/** A book whose switch is off. */
export const OFF: AiProgress = { ...progressOf(NOTHING_YET), stage: 'off' };
const DONE = progressOf({ made: null, revisit: true, voices: true, music: true });

/*
 * The fake book being read moves on by itself, so the asking again can be seen: through every step
 * of all three tasks in about four minutes, then round again. Each book starts somewhere of its own.
 */
const LAP_MS = 4 * 60_000;
const FAKE_PARTS = 24;
const FAKE_EVERY_MS = 3_000;

function seed(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

/** What the server would say of the fake book being read, so far into its lap. */
function fakeWorking(id: string, now: number): AiStatus {
  let left = (((now + seed(id)) % LAP_MS) / LAP_MS) * 100;
  const done: MarkerTask[] = [];
  let work: AiWork | undefined;
  for (const task of MARKER_TASKS) {
    for (const step of STEPS[task]) {
      if (!work && left < step.share) {
        work = { task, step: step.key, skipped: [], parts: 0, of: 0 };
        if (step.parts) {
          work.parts = Math.floor((left / step.share) * FAKE_PARTS);
          work.of = FAKE_PARTS;
        }
      }
      left -= step.share;
    }
    if (!work) done.push(task);
  }
  const status: AiStatus = { made: null, voices: done.includes('marks'), music: done.includes('music'), revisit: done.includes('notes') };
  if (work) status.now = [work];
  return status;
}

/** A pretend book's progress, for the design round. */
export function fakeProgress(id: string, on: boolean, fake: Fake, now = Date.now()): AiProgress {
  if (!on || fake === 'off') return OFF;
  if (fake === 'ready') return DONE;
  if (fake === 'queued') return progressOf(NOTHING_YET);
  return progressOf(fakeWorking(id, now));
}

/** The time, looked at again every little while, for the fake book to move on. Still while nothing's pretend. */
function useFakeClock(moving: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!moving) return;
    const t = window.setInterval(() => setNow(Date.now()), FAKE_EVERY_MS);
    return () => window.clearInterval(t);
  }, [moving]);
  return now;
}

/** A book's progress from what's known of it: the same object until that changes. `known`: the server has answered. */
export function useProgressOf(id: string, on: boolean, status: AiStatus, known: boolean): AiProgress {
  const { fake } = useRound();
  const now = useFakeClock(on && fake !== 'live');
  return useMemo(() => {
    if (fake !== 'live') return fakeProgress(id, on, fake, now);
    if (!on) return OFF;
    return { ...progressOf(status), known };
  }, [fake, id, on, now, status, known]);
}

/** A book's AI progress, asked again every little while for as long as it's on screen. */
export function useAiProgress(id: string, on: boolean): AiProgress {
  const { fake } = useRound();
  const asked = useAsked(id, on && fake === 'live');
  return useProgressOf(id, on, asked?.last ?? NOTHING_YET, asked !== null);
}

/**
 * A card's progress, for the spark in its corner: the pretend one, moving, or with the server asked
 * nothing (one ask a card would be a lot of asking), just done for a book whose switch is on.
 */
export function useCardProgress(id: string, on: boolean): AiProgress {
  const { fake } = useRound();
  const now = useFakeClock(on && fake !== 'live');
  if (fake !== 'live') return fakeProgress(id, on, fake, now);
  if (!on) return OFF;
  return DONE;
}

/*
 * Parts that are ready, said once per book on this device: as one becomes ready, or on the first
 * open of a book that has some already. Never again on later opens. Kept by book, the parts said.
 */
const SAID = 'breader.ai.said.v1';
let said = readLocal<Record<string, AiFeature[]>>(SAID, {});

/** The ready parts of a book not said yet. Nothing while the first look is made up. */
export function unsaid(p: AiProgress, before: AiFeature[] = []): AiFeature[] {
  if (p.known === false) return [];
  return FEATURES.filter((f) => p.features[f] === 'ready' && !before.includes(f));
}

function markSaid(book: string, features: AiFeature[]) {
  const before = said[book] ?? [];
  said = { ...said, [book]: [...before, ...features] };
  writeLocal(SAID, said);
}

/** Parts that are ready and not said before for this book, said for a few seconds: "2 voices are ready". */
export function useNowReady(book: string, p: AiProgress, ms = 6000): AiFeature[] {
  const [news, setNews] = useState<AiFeature[]>([]);
  useEffect(() => {
    const fresh = unsaid(p, said[book]);
    if (!fresh.length) return;
    markSaid(book, fresh);
    setNews(fresh);
  }, [book, p]);
  useEffect(() => {
    if (!news.length) return;
    const t = window.setTimeout(() => setNews([]), ms);
    return () => window.clearTimeout(t);
  }, [news, ms]);
  return news;
}

/*
 * A book all read has its meter say so once, in place: a small wave across the dots. At the next
 * move of the pointer (or a tap) it goes, for good, wherever it shows. The wave runs a moment first,
 * counted from when it can be seen: not while the reader's bars sleep in full screen.
 */
const RETIRED = 'breader.ai.meter-done.v1';
let retired = readLocal<Record<string, true>>(RETIRED, {});
const retiredSubs = new Set<() => void>();

function setRetired(next: Record<string, true>) {
  retired = next;
  writeLocal(RETIRED, retired);
  retiredSubs.forEach((f) => f());
}

function retire(book: string) {
  if (retired[book]) return;
  setRetired({ ...retired, [book]: true });
}

/** Development only: every book's wave and ready line again, for the design strip's "ready". */
export function forgetDone() {
  setRetired({});
  said = {};
  writeLocal(SAID, said);
}

/** How long the wave runs, seen, before a move puts the meter away. */
const WAVE_MS = 1600;
/** How far the pointer goes, in pixels, to count as a move. */
const MOVE_PX = 24;

function seen(el: Element | null): boolean {
  if (!el || document.hidden) return false;
  return el.closest('.rd.is-focus:not(.is-awake)') === null;
}

/** A book's meter: showing how far, waving that it's done, or gone. */
export function useMeterLife(book: string | undefined, stage: AiProgress['stage'], el: RefObject<Element | null>): 'show' | 'wave' | 'gone' {
  const all = useSyncExternalStore(
    (f) => {
      retiredSubs.add(f);
      return () => { retiredSubs.delete(f); };
    },
    () => retired,
  );
  const waving = stage === 'done' && !!book && !all[book];
  useEffect(() => {
    if (!waving || !book) return;
    let since = performance.now();
    let moved = 0;
    let last: { x: number; y: number } | null = null;
    const ready = () => {
      if (!seen(el.current)) {
        since = performance.now();
        return false;
      }
      return performance.now() - since >= WAVE_MS;
    };
    const onMove = (e: PointerEvent) => {
      const here = { x: e.clientX, y: e.clientY };
      const was = last;
      last = here;
      if (!ready() || !was) return;
      moved += Math.hypot(here.x - was.x, here.y - was.y);
      if (moved >= MOVE_PX) retire(book);
    };
    const onDown = () => {
      if (ready()) retire(book);
    };
    // Back from another tab, the wave runs again before a move counts.
    const onShow = () => {
      since = performance.now();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerdown', onDown);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [waving, book, el]);
  if (stage !== 'done' || !book) return 'show';
  if (all[book]) return 'gone';
  return 'wave';
}
