import type { FeedbackOften, FeedbackPicks, FeedbackWhat, FeedbackWhere } from '@breader/shared/feedback';

/*
 * What a reader sends, a feature or a bug, and its quick picks: which go with which, in the order
 * the dialog shows them. Their words are PICK_WORDS (shared/src/feedback.ts).
 */

export type Kind = 'feature' | 'bug';

export const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'feature', label: 'Request feature', hint: 'What should Breader do?' },
  { kind: 'bug', label: 'Report bug', hint: 'What went wrong?' },
];

/** What's picked. A bug's What and a feature's are kept apart, so changing the kind loses neither. */
export interface Picked {
  where?: FeedbackWhere;
  wrong?: FeedbackWhat;
  wish?: FeedbackWhat;
  often?: FeedbackOften;
}
export type PickKey = keyof Picked;
export type PickValue = FeedbackWhere | FeedbackWhat | FeedbackOften;

export interface Pick {
  key: PickKey;
  label: string;
  of: PickValue[];
}

const WHERE: Pick = { key: 'where', label: 'Where', of: ['library', 'reading', 'listening', 'manga', 'browse', 'shared', 'settings'] };

export const PICKS: Record<Kind, Pick[]> = {
  bug: [
    WHERE,
    { key: 'wrong', label: 'What', of: ['looks', 'nothing', 'slow', 'crashed', 'words', 'voice'] },
    { key: 'often', label: 'How often', of: ['once', 'sometimes', 'always'] },
  ],
  feature: [
    WHERE,
    { key: 'wish', label: 'What', of: ['new', 'change', 'easier'] },
  ],
};

/** With `value` picked, or taken off again where it was the one picked. */
export function withPick(picked: Picked, key: PickKey, value: PickValue): Picked {
  if (picked[key] === value) return { ...picked, [key]: undefined };
  return { ...picked, [key]: value };
}

/** Only the picks its kind has, as they're sent. */
export function picksToSend(kind: Kind, picked: Picked): FeedbackPicks {
  const picks: FeedbackPicks = {};
  if (picked.where) picks.where = picked.where;
  if (kind === 'feature') {
    if (picked.wish) picks.what = picked.wish;
    return picks;
  }
  if (picked.wrong) picks.what = picked.wrong;
  if (picked.often) picks.often = picked.often;
  return picks;
}
