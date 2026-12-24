import type { FeedbackWhere } from '@breader/shared/feedback';
import type { LoadedBook } from '../../books/types';
import type { Route } from '../../lib/route';

/* Where a bug's Where starts, from where its screenshot was taken. */

/** In the library, or on a series' page. */
export function whereIn(route: Route): FeedbackWhere {
  if (route.name === 'series') return 'browse';
  if (route.name === 'read') return 'reading';
  if (route.tab === 'browse') return 'browse';
  if (route.tab === 'shelf') return 'shared';
  if (route.tab === 'public') return 'shared';
  return 'library';
}

/** In an open book; `aloud`: a voice is reading it. */
export function whereInBook(kind: LoadedBook['kind'], aloud: boolean): FeedbackWhere {
  if (kind === 'manga') return 'manga';
  if (aloud) return 'listening';
  return 'reading';
}
