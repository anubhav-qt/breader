import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTidier } from '../shared/tidier.ts';
import { askAdult } from '../../server/src/jobs/adultBooks.ts';
import type { Graded } from '../shared/report.ts';
import type { Case, EvalSet } from '../shared/run.ts';
import file from './cases.json' with { type: 'json' };

/*
 * Whether a book is 18+, asked as the server asks it (server/src/jobs/adultBooks.ts). The two ways
 * to be wrong are counted apart: a wrong "no" shows an adult book to a reader who hid them, a wrong
 * "yes" only hides one that needn't be.
 */

export interface AdultCase extends Case {
  title: string;
  author: string;
  passages: string[];
  adult: boolean;
}

export const WRONG_NO = 'wrong no (an adult book shown)';
export const WRONG_YES = 'wrong yes (a book hidden)';

export function gradeAdult(c: AdultCase, said: boolean | null): Graded {
  if (said === null) return { pass: false, fails: ['the answer said neither'], mistake: 'neither' };
  if (said === c.adult) return { pass: true, fails: [] };
  if (c.adult) return { pass: false, fails: ['said it isn’t 18+'], mistake: WRONG_NO };
  return { pass: false, fails: ['said it’s 18+'], mistake: WRONG_YES };
}

export const adultSet: EvalSet<AdultCase, boolean | null> = {
  name: 'adult',
  folder: dirname(fileURLToPath(import.meta.url)),
  cases: file.cases,
  maxCalls: 300,
  open(fetcher, pretending) {
    const tidier = openTidier('books', fetcher, pretending);
    return async (c) => {
      const { adult, by } = await askAdult(tidier, c, c.passages);
      return { answer: adult, model: by };
    };
  },
  grade: gradeAdult,
  pretend(c, right) {
    if (right) return JSON.stringify({ adult: c.adult });
    return JSON.stringify({ adult: !c.adult });
  },
};
