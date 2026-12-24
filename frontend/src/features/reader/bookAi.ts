import { useEffect, useMemo, useRef, useState } from 'react';
import type { AiStatus, AiVoicesResponse } from '@breader/shared/ai';
import { hasKey } from '../../data/sync';
import { useAsked } from '../ai/asks';
import { NOTHING_YET, useProgressOf, type AiProgress } from '../ai/progress';
import { forgetBook, keepStatus, keptStatus, loadTill, loadVoiceMarks } from './ai';
import { marksOf, type Marks } from './voice/two';

/*
 * The open book's AI, followed while it's open: how far it's got, and what of it can be used, as
 * soon as it's ready. What it made is fetched and kept in ai.ts.
 */

/** What an AI has made of the open book, and how far it's got, both from the same asks (ai/asks.ts). */
export interface BookAi {
  status: AiStatus;
  progress: AiProgress;
  /** Something of it was made since the book opened. */
  since: boolean;
}

/** The open book's AI: what's kept here at once, then what the server says, asked again while it's open. */
export function useBookAi(bookId: string, on: boolean): BookAi {
  const asked = useAsked(bookId, on);
  const before = useMemo(() => {
    if (!on || !hasKey()) return NOTHING_YET;
    return keptStatus(bookId) ?? NOTHING_YET;
  }, [bookId, on]);
  const status = asked?.last ?? before;
  const progress = useProgressOf(bookId, on, status, asked !== null);
  useEffect(() => {
    if (!on) forgetBook(bookId);
    else if (asked) keepStatus(bookId, asked.last);
  }, [bookId, on, asked]);
  let opened = asked?.first.made;
  // It opened offline: what it had then is what was kept here.
  if (asked?.late) opened = before.made;
  return { status, progress, since: asked !== null && asked.last.made !== opened };
}

/**
 * The open book's 2 voices marks, once it has them. The music and the notes come after them, and make
 * the book's answer new: marks that are still the same stay the same object, so nothing is cut again.
 */
export function useVoiceMarks(bookId: string, { status, since }: BookAi): Marks | null {
  const [marks, setMarks] = useState<Marks | null>(null);
  const have = useRef('');
  useEffect(() => {
    const take = (r: AiVoicesResponse | null, late: boolean) => {
      const same = JSON.stringify([bookId, { ...r, made: '' }]);
      if (same === have.current) return;
      have.current = same;
      if (r?.spans.length) setMarks({ ...marksOf(r), since: since || late });
      else setMarks(null);
    };
    const { made } = status;
    if (!status.voices || !made) {
      take(null, false);
      return;
    }
    return loadTill(made, () => loadVoiceMarks(bookId, made), take);
    // Whether they came since is asked only as they come.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, status.voices, status.made]);
  return marks;
}
