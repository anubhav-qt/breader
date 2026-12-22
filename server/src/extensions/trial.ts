import { TRIAL_STEP_MS, type TrialResult, type TrialStep, type TrialStepResult } from '@breader/shared';
import { cleanText } from '../lib/cleanText.ts';
import type { ExtensionsClient, ExtensionSource } from './client.ts';

/*
 * A trial of one extension, on the test Suwayomi (SUWAYOMI_TRIAL_URL), which has little memory:
 * one that needs too much makes it fail or stop answering, and fails its trial. Each step must be
 * done within TRIAL_STEP_MS: install it, read its popular list, search by the first title there
 * (its first few words: many sites find nothing for a long title typed whole, searchWords),
 * fetch that series' chapters, the last chapter's pages, and its first 3 pictures. The extension
 * is removed again after, so the test Suwayomi stays small. The daily check is the same trial.
 */

/** How many of a chapter's pictures a trial fetches. */
const PICTURES = 3;

/** How many of a title's words a trial searches by. */
const SEARCH_WORDS = 3;

/** A bracketed part with none inside it: a group's or artist's name, a tag. Sites rarely search them. */
const BRACKETED = /[\[(【][^\[(【\])】]*[\])】]/g;

/** A title without its bracketed parts, the innermost first, so "[A (B)] C" is "C". */
function outsideBrackets(title: string): string {
  let left = title;
  let before = '';
  while (left !== before) {
    before = left;
    left = left.replace(BRACKETED, ' ');
  }
  return left;
}

/** What a trial searches for a title by: its first few words outside brackets. */
export function searchWords(title: string): string {
  let words = outsideBrackets(title).split(/\s+/).filter((w) => w !== '');
  if (words.length === 0) {
    // A title all in brackets: its own first words, then.
    words = title.split(/\s+/).filter((w) => w !== '');
  }
  return words.slice(0, SEARCH_WORDS).join(' ');
}

/** Says a step took too long. */
class TooLong extends Error {}

/** Runs one step, timed, within ms. */
async function timed<T>(ms: number, work: () => Promise<T>): Promise<{ value: T | null; took: number; said?: string }> {
  const began = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new TooLong(`It took over ${Math.round(ms / 1000)} s.`)), ms);
  });
  try {
    const value = await Promise.race([work(), late]);
    return { value, took: Date.now() - began };
  } catch (err) {
    let said = 'It failed.';
    if (err instanceof Error) said = cleanText(err.message.slice(0, 300));
    return { value: null, took: Date.now() - began, said };
  } finally {
    clearTimeout(timer);
  }
}

/** The source a trial reads: an English one when it has one, else its first. */
export function sourceToTry(sources: ExtensionSource[]): ExtensionSource | null {
  const english = sources.find((s) => s.lang.toLowerCase() === 'en');
  if (english) return english;
  return sources[0] ?? null;
}

/** Tries an extension and removes it again. stepMs: how long each step may take (tests go faster). */
export async function runTrial(client: ExtensionsClient, pkg: string, stepMs = TRIAL_STEP_MS): Promise<TrialResult> {
  const steps: TrialStepResult[] = [];
  const at = new Date().toISOString();

  /** Runs a step and keeps its result; null when it failed, which ends the trial. */
  async function step<T>(name: TrialStep, work: () => Promise<T>): Promise<T | null> {
    const r = await timed(stepMs, work);
    const result: TrialStepResult = { step: name, ms: r.took, ok: r.said === undefined };
    if (r.said !== undefined) result.said = r.said;
    steps.push(result);
    if (r.said !== undefined) return null;
    return r.value;
  }

  /** Reads the extension's source as a reader would. */
  async function tryReading(source: ExtensionSource) {
    const popular = await step('list', async () => {
      const listed = await client.listOf(source.id, 'POPULAR');
      if (listed.length === 0) throw new Error('Its popular list was empty.');
      return listed;
    });
    if (!popular) return;
    const series = await step('search', async () => {
      const words = searchWords(popular[0].title);
      const found = await client.listOf(source.id, 'SEARCH', words);
      if (found.length === 0) throw new Error(`A search for “${words.slice(0, 80)}” found nothing.`);
      return found[0].id;
    });
    if (series === null) return;
    const chapter = await step('chapters', async () => {
      const chapters = await client.chapters(series);
      if (chapters.length === 0) throw new Error('The series had no chapters.');
      return chapters[chapters.length - 1];
    });
    if (chapter === null) return;
    const paths = await step('pages', async () => {
      const pages = await client.pages(chapter);
      if (pages.length === 0) throw new Error('The chapter had no pages.');
      return pages;
    });
    if (!paths) return;
    await step('pictures', async () => {
      for (const path of paths.slice(0, PICTURES)) await client.picture(path);
    });
  }

  const installed = await step('install', async () => {
    await client.install(pkg);
    const source = sourceToTry(await client.sourcesOf(pkg));
    if (!source) throw new Error('It gave no source.');
    return source;
  });
  try {
    if (installed) await tryReading(installed);
  } finally {
    // Removed whatever happened, so the next trial starts from a small Suwayomi. A removal that
    // fails doesn't change this trial's result.
    await client.uninstall(pkg).catch(() => {});
  }
  // A failed step ends the trial, so the last step says how it went.
  const last = steps[steps.length - 1];
  let ok = false;
  if (last.step === 'pictures' && last.ok) ok = true;
  return { at, ok, steps };
}
