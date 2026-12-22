import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nvidiaKey } from '../shared/key.ts';
import type { Case, EvalSet } from '../shared/run.ts';
import file from './cases.json' with { type: 'json' };
import { gradeLines, type Heard } from './grade.ts';
import { markPassage, type Passage } from './mark.ts';
import { pretendMarks } from './pretend.ts';

/*
 * Who says what, marked as the marker marks a book (ai/tools/mark.ts): a wrong one is a line read
 * aloud in someone else's voice.
 */

export type SpeakerCase = Case & Passage;

const MISSING = 'NVIDIA_NIM_API_KEY isn’t set, so no model can be asked. Set it, or try the run with --pretend right.';

export const speakerSet: EvalSet<SpeakerCase, Heard[]> = {
  name: 'speakers',
  folder: dirname(fileURLToPath(import.meta.url)),
  cases: file.cases,
  // A call to mark each passage, and for some one to fix it and two to settle it.
  maxCalls: 400,
  open(fetcher, pretending) {
    if (pretending) process.env.NVIDIA_NIM_API_KEY ||= 'pretend';
    // Checked here: the marker would go on to look for a key in its own files.
    nvidiaKey(MISSING);
    // The marker asks through the global fetch.
    globalThis.fetch = fetcher;
    return async (c) => {
      const { heard, by } = await markPassage(c);
      return { answer: heard, model: by };
    };
  },
  grade: (c, heard) => gradeLines(c.lines, heard),
  pretend: pretendMarks,
};
