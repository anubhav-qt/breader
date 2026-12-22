import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTidier } from '../shared/tidier.ts';
import { MemoryStore } from '../../server/src/lib/cache.ts';
import type { Tidier } from '../../server/src/lib/tidier.ts';
import { makeSame, type Groups } from '../../server/src/manga/same.ts';
import { namesOf, seriesOf, type MangaFound, type MangaKind } from '../../shared/src/manga.ts';
import type { Graded } from '../shared/report.ts';
import type { Case, EvalSet } from '../shared/run.ts';
import file from './cases.json' with { type: 'json' };

/*
 * Which cards of a search are one series, told as a reader's search tells it: the server's own
 * grouping (server/src/manga/same.ts), its groups kept in memory here and forgotten after each
 * run, then the cards Browse makes of them (seriesOf). Two works on one card hide one of them.
 */

export interface Listed {
  id: string;
  title: string;
  site: string;
  /** Its other names, where the site gives them. */
  names?: string[];
  people?: string[];
  kind?: MangaKind;
  /** A doujinshi or an anthology, as the site or its title says. */
  side?: boolean;
}

export interface SeriesCase extends Case {
  cards: Listed[];
  /** The cards that are one series, group by group. Any other stands alone. */
  together: string[][];
  /** Told by the code alone, whatever a model says. */
  byCode?: boolean;
  /** Wrong today. */
  open?: boolean;
}

export const allCases = file.cases as SeriesCase[];

export const JOINED = 'joined two works';
export const LEFT = 'left one series apart';

/** Longer than the tidier's own time for a call: a run waits for the answer. */
const WAIT = 5 * 60_000;

function foundOf(c: Listed): MangaFound {
  const card = { id: c.id, title: c.title, cover: null, status: null, adult: false, side: c.side ?? false, kind: c.kind ?? null };
  return { kind: 'source', source: c.site, card, ...namesOf([c.title, ...(c.names ?? [])], c.people) };
}

/** The groups, kept in memory. */
function memoryGroups(): Groups {
  const rows = new Map<string, string>();
  return {
    async get(cards) {
      return new Map([...rows].filter(([card]) => cards.includes(card)));
    },
    async put(list, into) {
      for (const [card, group] of rows) rows.set(card, into.get(group) ?? group);
      for (const r of list) rows.set(r.card, r.canon);
    },
    async names() {
      return [];
    },
  };
}

/** The series Browse shows for these cards, by their ids, asked of the model for the first time, and which model answered. */
export async function groupsOf(cards: Listed[], tidier: Tidier): Promise<{ groups: string[][]; by: string }> {
  // Grouping carries on without a model's answer, so what it said is watched here.
  let by = '';
  let failed: unknown = new Error('the model was never asked');
  const watched: Tidier = {
    async json<T>(...asked: Parameters<Tidier['json']>) {
      try {
        const told = await tidier.json<T>(...asked);
        by = told.model;
        return told;
      } catch (err) {
        failed = err;
        throw err;
      }
    },
  };
  const same = makeSame({ groups: memoryGroups(), tidier: watched, store: new MemoryStore(10) });
  const settled = await same.settle(cards.map(foundOf), WAIT);
  if (!by) throw failed;
  return { groups: seriesOf(settled).map((s) => s.map((f) => f.card.id)), by };
}

const joined = (groups: string[][], a: string, b: string) => groups.some((g) => g.includes(a) && g.includes(b));

/** Every pair of cards has to be together or apart as it should. */
export function gradeSeries(c: SeriesCase, groups: string[][]): Graded {
  const wrong: string[] = [];
  const missed: string[] = [];
  for (const [i, a] of c.cards.entries()) {
    for (const b of c.cards.slice(i + 1)) {
      const should = joined(c.together, a.id, b.id);
      const are = joined(groups, a.id, b.id);
      if (are && !should) wrong.push(`joined ${a.title} and ${b.title}`);
      if (should && !are) missed.push(`left ${a.title} and ${b.title} apart`);
    }
  }
  const fails = [...wrong, ...missed];
  if (fails.length === 0) return { pass: true, fails };
  let mistake = LEFT;
  if (wrong.length > 0) mistake = JOINED;
  return { pass: false, fails, mistake };
}

/** The model's answer that puts these cards together. */
export function answerFor(c: SeriesCase, together: string[][]): string {
  const groups = together.map((g) => g.map((id) => c.cards.findIndex((card) => card.id === id)));
  return JSON.stringify({ groups });
}

/** All of a case's cards as one series. */
export const allTogether = (c: SeriesCase) => [c.cards.map((card) => card.id)];

export const seriesSet: EvalSet<SeriesCase, string[][]> = {
  name: 'series',
  folder: dirname(fileURLToPath(import.meta.url)),
  // What the code tells by itself is checked in the tests: a model's answer changes none of it.
  cases: allCases.filter((c) => !c.byCode),
  maxCalls: 250,
  open(fetcher, pretending) {
    const tidier = openTidier('manga', fetcher, pretending);
    return async (c) => {
      const { groups, by } = await groupsOf(c.cards, tidier);
      return { answer: groups, model: by };
    };
  },
  grade: gradeSeries,
  pretend(c, right) {
    if (right) return answerFor(c, c.together);
    if (c.together.length > 0) return answerFor(c, []);
    return answerFor(c, allTogether(c));
  },
};
