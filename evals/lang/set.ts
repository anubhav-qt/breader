import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTidier } from '../shared/tidier.ts';
import { askLang } from '../../server/src/jobs/langs.ts';
import type { Graded } from '../shared/report.ts';
import type { Case, EvalSet } from '../shared/run.ts';
import file from './cases.json' with { type: 'json' };

/*
 * Which language a book is in, asked as the server asks it (server/src/jobs/langs.ts): a wrong one
 * reads the whole book aloud in the wrong language's voices.
 */

export interface LangCase extends Case {
  passages: string[];
  /** The right code, or several where any of them is. */
  lang: string | string[];
}

const rightOnes = (c: LangCase) => [c.lang].flat();

export function gradeLang(c: LangCase, said: string | null): Graded {
  if (said === null) return { pass: false, fails: ['the answer named no language'], mistake: 'no language' };
  if (rightOnes(c).includes(said)) return { pass: true, fails: [] };
  return { pass: false, fails: [`said ${said}, not ${rightOnes(c).join(' or ')}`], mistake: 'wrong language' };
}

/** A code that's wrong for the case. */
function wrongFor(c: LangCase): string {
  if (rightOnes(c).includes('en')) return 'fr';
  return 'en';
}

export const langSet: EvalSet<LangCase, string | null> = {
  name: 'lang',
  folder: dirname(fileURLToPath(import.meta.url)),
  cases: file.cases,
  maxCalls: 300,
  open(fetcher, pretending) {
    const tidier = openTidier('books', fetcher, pretending);
    return async (c) => {
      const { lang, by } = await askLang(tidier, c.passages);
      return { answer: lang, model: by };
    };
  },
  grade: gradeLang,
  pretend(c, right) {
    if (right) return JSON.stringify({ lang: rightOnes(c)[0] });
    return JSON.stringify({ lang: wrongFor(c) });
  },
};
