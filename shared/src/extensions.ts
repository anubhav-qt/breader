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

/**
 * Sources taken away from everyone: each by its package, and by its id as its series name it
 * (sw:<id>:<address>). Home's worker takes it off (server extensions/keeper.ts), what's kept from
 * before names it no more, and a series read from it goes on from its next copy.
 */
export const GONE_SOURCES = [
  // Atsumaru: its site has blocked home's internet address since 2026-12-12.
  { pkg: 'eu.kanade.tachiyomi.extension.en.atsumaru', id: '2327480808438768017' },
] as const;

/** Whether a series is on a source taken away, by its id. */
export function isGone(seriesId: string): boolean {
  return GONE_SOURCES.some((s) => seriesId.startsWith(`sw:${s.id}:`));
}

/** A remote series' url (its copies, one after another, a | between) without those on a source taken away; as it is when no other is left. */
export function withoutGoneCopies(url: string): string {
  const left = url.split('|').filter((copy) => !isGone(copy));
  if (left.length === 0) return url;
  return left.join('|');
}

/**
 * MangaDex, asked through its own API, not an extension: one of Breader's Default Sources all the
 * same, turned off and on by this name.
 */
export const MANGADEX_SOURCE = 'mangadex';
export const MANGADEX_CARD: ExtensionCard = { pkg: MANGADEX_SOURCE, name: 'MangaDex', lang: 'all', adult: false };

/**
 * What GET /v1/extensions answers: Breader's Default Sources and those this library turned off,
 * what the reader may add, what they have, and what they asked for.
 */
export interface ExtensionsAnswer {
  /** Breader's Default Sources: MangaDex, then the core A to Z. On unless in off. */
  core: ExtensionCard[];
  /** Of the core, those this library turned off. */
  off: string[];
  approved: ExtensionCard[];
  /** Package names this library added. */
  mine: string[];
  /** What this library asked for, still waiting. */
  asked: ExtensionCard[];
  /** Languages this library asked for by name, still waiting. */
  askedLangs: string[];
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

/** A source a reader may pick: an extension, or MangaDex. */
export const SourcePkg = z.union([z.literal(MANGADEX_SOURCE), ExtensionPkg]);

/** A reader adds or drops one: their own, or one of Breader's Default Sources. */
export const ExtensionPick = z.object({ pkg: SourcePkg });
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

/** The longest off= list: every default but one may be off, so no count, only an address's room. */
export const MOST_OFF_LENGTH = 8000;

/** Breader's Default Sources a library turned off, as manga's routes take them: off=mangadex,pkg1. */
export const SourceOffList = z
  .string()
  .max(MOST_OFF_LENGTH)
  .transform((v) => [...new Set(v.split(','))])
  .refine((pkgs) => pkgs.every((p) => p === MANGADEX_SOURCE || EXTENSION_PKG.test(p)), 'Not sources');

/** The most characters in a language's name a reader asks for. */
export const MOST_LANGUAGE_NAME = 60;

/** A language asked for by name (Request a Language): its spaces made one, so the same name typed twice is one ask. */
export const LanguageAsk = z.object({
  name: z.string().transform((s) => s.trim().replace(/\s+/g, ' ')).pipe(z.string().min(1).max(MOST_LANGUAGE_NAME)),
});

/** The key an asked language is kept by: the same name in any case is one ask. */
export const languageAskKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** A language readers asked for, as the admin page shows it. */
export interface LanguageAskRow {
  /** Its name, as the first library to ask typed it. */
  name: string;
  key: string;
  libraries: number;
  first: string;
  last: string;
}

export interface LanguageAsksAnswer {
  rows: LanguageAskRow[];
}

/** The owner marks some done: each is cleared for every library that asked. */
export const LanguageAsksDone = z.object({ keys: z.array(z.string().min(1).max(MOST_LANGUAGE_NAME)).min(1).max(500) });
