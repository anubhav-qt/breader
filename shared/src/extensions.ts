import { z } from 'zod';

/*
 * Readers' own manga sources (docs/extensions-plan.md). Every source is a Mihon extension in
 * Breader's Suwayomi. A few are everyone's (the core); a reader adds more from the approved list,
 * for their library alone, and asks the owner for any other. An extension is approved only after
 * a trial run on a test Suwayomi with little memory, and the owner's yes.
 */

/** A Mihon extension's package name, as the store names it: eu.kanade.tachiyomi.extension.en.asurascans. */
export const EXTENSION_PKG = /^[a-z][a-z0-9_]{0,40}(\.[a-z0-9_]{1,40}){2,9}$/;
/** The most extensions one library adds. */
export const MOST_EXTENSIONS = 30;
/** The most characters in a reader's note asking for one. */
export const MOST_ASK_NOTE = 500;

/** How long each step of a trial may take. */
export const TRIAL_STEP_MS = 30_000;
/** Daily checks failed in a row before an extension is off for everyone. */
export const FAILS_OFF = 3;

/**
 * Where an extension stands. new: in the store, never tried. queued: waiting for its trial.
 * passed or failed: its trial's result, waiting for the owner. approved: readers may add it.
 * refused: the owner said no. off: it failed FAILS_OFF daily checks in a row.
 */
export const EXTENSION_STATES = ['new', 'queued', 'passed', 'failed', 'approved', 'refused', 'off'] as const;
export type ExtensionState = (typeof EXTENSION_STATES)[number];

/** The steps of a trial, in order. */
export const TRIAL_STEPS = ['install', 'list', 'search', 'chapters', 'pages', 'pictures'] as const;
export type TrialStep = (typeof TRIAL_STEPS)[number];

export interface TrialStepResult {
  step: TrialStep;
  ms: number;
  ok: boolean;
  /** What went wrong, one line. */
  said?: string;
}

export interface TrialResult {
  /** ISO time it ran. */
  at: string;
  ok: boolean;
  steps: TrialStepResult[];
}

/** An extension as a reader sees it. */
export interface ExtensionCard {
  pkg: string;
  name: string;
  /** The store's language: en, all, ja, pt-BR. */
  lang: string;
  adult: boolean;
}

/** What GET /v1/extensions answers: what the reader may add, what they have, and what they asked for. */
export interface ExtensionsAnswer {
  approved: ExtensionCard[];
  /** Package names this library added. */
  mine: string[];
  /** What this library asked for, still waiting. */
  asked: ExtensionCard[];
}

/** What GET /v1/extensions/store answers: every other extension a reader may ask for. */
export interface ExtensionStore {
  items: ExtensionCard[];
}

/** An extension as the admin page sees it. */
export interface ExtensionAdminRow extends ExtensionCard {
  state: ExtensionState;
  trial: TrialResult | null;
  /** Daily checks failed in a row. */
  fails: number;
  /** Libraries that added it. */
  libraries: number;
  /** Installed on home's Suwayomi for readers. */
  installed: boolean;
  asks: Array<{ note: string; at: string }>;
}

export interface ExtensionsAdminAnswer {
  rows: ExtensionAdminRow[];
}

export const ExtensionPkg = z.string().max(300).regex(EXTENSION_PKG, 'Not an extension');

/** A reader adds or drops one. */
export const ExtensionPick = z.object({ pkg: ExtensionPkg });
/** A reader asks for one not approved. */
export const ExtensionAsk = z.object({ pkg: ExtensionPkg, note: z.string().trim().max(MOST_ASK_NOTE).default('') });
/** The admin page acts on some at once. */
export const ExtensionsAct = z.object({
  pkgs: z.array(ExtensionPkg).min(1).max(2000),
  act: z.enum(['trial', 'approve', 'refuse']),
});

/** A reader's extensions as manga's routes take them: ext=pkg1,pkg2. */
export const ExtensionList = z
  .string()
  .max(MOST_EXTENSIONS * 160)
  .transform((v) => [...new Set(v.split(','))])
  .refine((pkgs) => pkgs.length <= MOST_EXTENSIONS, `At most ${MOST_EXTENSIONS}`)
  .refine((pkgs) => pkgs.every((p) => EXTENSION_PKG.test(p)), 'Not extensions');
