import { useEffect, useState } from 'react';
import type { MarkerTask } from '@breader/shared/admin';
import type { AiStatus } from '@breader/shared/ai';
import { bookProgress, type BookProgress } from '@breader/shared/steps';
import { hasKey } from '../../data/sync';
import { api } from '../../lib/api';

/*
 * Asking the server what the AI has made of a book, and what it's doing to it now (GET
 * /books/:id/ai): often while it's being worked on, now and then while it waits its turn, and no
 * more once all of it is ready. Only while the tab shows, at once when it's back, and never a
 * second ask before the first is answered.
 */

const WORKING_MS = 5_000;
const WAITING_MS = 20_000;
/**
 * A step back shows once it's been said this many times in a row, about 10 seconds. As the marker
 * finishes a task, a server a few seconds behind says it's neither being done nor ready.
 */
const BACK_ASKS = 3;

/** What the server said of a book the first time it was asked, and the last. */
export interface Asked {
  first: AiStatus;
  last: AiStatus;
  /** The first came only after an ask that failed: the book was open a while without it. */
  late: boolean;
}

/** The tasks the AI is done with for a book: one it made something in, or is said to have finished. */
export function doneIn(s: AiStatus): Record<MarkerTask, boolean> {
  const done = s.done ?? [];
  return {
    marks: s.voices || done.includes('marks'),
    music: s.music || done.includes('music'),
    notes: s.revisit || done.includes('notes'),
  };
}

/** All the AI makes of a book is made. */
export function allReady(s: AiStatus): boolean {
  const done = doneIn(s);
  return done.marks && done.music && done.notes;
}

/** How far a book has got, by what the server said of it. */
export function progressIn(s: AiStatus): BookProgress {
  return bookProgress(doneIn(s), s.now ?? []);
}

/** A book's answers, or null before the first. The same object until the server says something new. */
export function useAsked(id: string, on: boolean): Asked | null {
  const [got, setGot] = useState<{ id: string; asked: Asked } | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let asking = false;
    let timer = 0;
    let asks = 0;
    let asked: Asked | null = null;
    /** How many answers in a row were behind the one shown. */
    let behind = 0;

    const hear = (s: AiStatus) => {
      if (asked && progressIn(s).percent < progressIn(asked.last).percent) behind++;
      else behind = 0;
      if (behind > 0 && behind < BACK_ASKS) return;
      behind = 0;
      if (asked && JSON.stringify(asked.last) === JSON.stringify(s)) return;
      asked = { first: asked?.first ?? s, last: s, late: asked?.late ?? asks > 1 };
      setGot({ id, asked });
    };
    const again = () => {
      let wait = WAITING_MS;
      if (behind > 0 || asked?.last.now?.length) wait = WORKING_MS;
      timer = window.setTimeout(ask, wait);
    };
    const ask = async () => {
      window.clearTimeout(timer);
      // Hidden, it waits for the tab to come back, which asks.
      if (asking || document.hidden) return;
      if (asked && allReady(asked.last)) return;
      asking = true;
      asks++;
      // A reader's key may be made only as the switch goes on: with none yet, it looks again later.
      if (hasKey()) {
        try {
          const s = await api.get<AiStatus>(`/v1/books/${encodeURIComponent(id)}/ai`);
          if (alive) hear(s);
        } catch { /* offline: what's known stands, and it's asked again */ }
      }
      asking = false;
      if (alive) again();
    };

    void ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [id, on]);

  if (!on || got?.id !== id) return null;
  return got.asked;
}
