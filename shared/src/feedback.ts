import { z } from 'zod';

/*
 * A reader asking for a feature or reporting a bug, from the app (features/feedback) to the admin
 * page: words, pictures or both, and a few quick picks, all optional but one of the first two. No
 * book, file or key goes with it, but for what a picture shows.
 */

/** 'feedback' is what an app from before bug reports sends. */
export const FEEDBACK_KINDS = ['feature', 'bug', 'feedback'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_WHERE = ['library', 'reading', 'listening', 'manga', 'browse', 'shared', 'settings'] as const;
export type FeedbackWhere = (typeof FEEDBACK_WHERE)[number];
export const FEEDBACK_WHAT = ['looks', 'nothing', 'slow', 'crashed', 'words', 'voice', 'new', 'change', 'easier'] as const;
export type FeedbackWhat = (typeof FEEDBACK_WHAT)[number];
export const FEEDBACK_OFTEN = ['once', 'sometimes', 'always'] as const;
export type FeedbackOften = (typeof FEEDBACK_OFTEN)[number];

/** What a reader picked instead of writing it: any of them, or none. */
export const FeedbackPicks = z.strictObject({
  where: z.enum(FEEDBACK_WHERE).optional(),
  what: z.enum(FEEDBACK_WHAT).optional(),
  often: z.enum(FEEDBACK_OFTEN).optional(),
});
export type FeedbackPicks = z.infer<typeof FeedbackPicks>;

/** Each pick in words, for the app's menus and the admin page. */
export const PICK_WORDS: Record<FeedbackWhere | FeedbackWhat | FeedbackOften, string> = {
  library: 'Library',
  reading: 'Reading',
  listening: 'Listening',
  manga: 'Manga',
  browse: 'Browse',
  shared: 'Shared',
  settings: 'Settings',
  looks: 'Looks wrong',
  nothing: 'Does nothing',
  slow: 'Slow',
  crashed: 'Crashed',
  words: 'Wrong words',
  voice: 'Voice or music',
  new: 'Something new',
  change: 'Change something',
  easier: 'Make it easier',
  once: 'Once',
  sometimes: 'Sometimes',
  always: 'Every time',
};

export const FEEDBACK_CHARS = 2000;
/** The most the admin page lists, the newest. */
export const FEEDBACK_LIMIT = 300;

/** The longest side a picture is sent and kept at: enough to read a laptop's whole screen. */
export const PICTURE_SIDE = 2000;
/** The most one ask may weigh, pictures and all. The app makes its pictures small, so dozens fit. */
export const FEEDBACK_BYTES = 20 * 1024 * 1024;

/**
 * A random id a browser keeps for the feedback it sends, so a reader with no library still hears
 * back. It names no one and opens nothing.
 */
export const FeedbackSender = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'Not a valid sender');

export const SendFeedback = z
  .strictObject({
    kind: z.enum(FEEDBACK_KINDS),
    /** May be empty when there's a picture. */
    body: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(FEEDBACK_CHARS, `At most ${FEEDBACK_CHARS} characters.`)),
    picks: FeedbackPicks.optional(),
    /** Each picture's bytes in base64: a PNG, JPEG or WebP. */
    pictures: z.array(z.base64().min(1)).optional(),
    release: z.string().max(64).optional(),
    sender: FeedbackSender.optional(),
  })
  .refine((f) => f.body.length > 0 || (f.pictures?.length ?? 0) > 0, { path: ['body'], message: 'Write a few words first.' });
export type SendFeedback = z.infer<typeof SendFeedback>;

/** Asking what to be told: the session's library's feedback, and the sender's. */
export const AskFeedbackReplies = z.strictObject({ sender: FeedbackSender.optional() });
export type AskFeedbackReplies = z.infer<typeof AskFeedbackReplies>;

/** The most a Done reply says: one short line. */
export const FEEDBACK_REPLY_CHARS = 160;

export interface FeedbackPicture {
  w: number;
  h: number;
}

export interface FeedbackItem {
  id: number;
  at: number;
  kind: FeedbackKind;
  /** Empty when only pictures were sent. */
  body: string;
  picks: FeedbackPicks;
  /** Each picture's size in pixels, in order: GET /admin/feedback/:id/pictures/:n, from 0. */
  pictures: FeedbackPicture[];
  /** The library it was sent from, if the reader had one open. */
  library: string | null;
  release: string | null;
  /** Being worked on: the reader is told once, the next time they open Breader. */
  working: boolean;
  done: boolean;
  /** What the reader is told it became, once, when it's done. */
  reply: string | null;
  /** Whether the reader has been told yet: that it's being worked on, and that it's done. */
  toldWorking: boolean;
  toldDone: boolean;
}

export const FeedbackWorking = z.strictObject({ working: z.boolean() });

export const FeedbackDone = z.strictObject({
  done: z.boolean(),
  reply: z
    .string()
    .transform((s) => s.trim().replace(/\s+/g, ' '))
    .pipe(z.string().max(FEEDBACK_REPLY_CHARS, `At most ${FEEDBACK_REPLY_CHARS} characters.`))
    .optional(),
});
export type FeedbackDone = z.infer<typeof FeedbackDone>;

/** What a reader is told about what they sent: being worked on, or done and what it became. */
export type FeedbackReply = { id: number; kind: 'working' } | { id: number; kind: 'done'; reply: string };

export interface FeedbackRepliesAnswer {
  replies: FeedbackReply[];
}
