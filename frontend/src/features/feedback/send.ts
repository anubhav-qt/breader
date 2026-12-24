import { FEEDBACK_CHARS, type SendFeedback } from '@breader/shared/feedback';
import { ApiError, api } from '../../lib/api';
import { allPictures, readDraft, setState, startAfresh, type Draft, type DraftState } from './draft';
import { picksToSend } from './picks';
import { bytesOf } from './pictures';
import { feedbackSender } from './sender';

/* A reader's request or bug report, sent to the admin page (server routes/feedback.ts). */

/** How long an ask with pictures has: they take a while on a slow line. */
export const PICTURES_MS = 120_000;

/** Whether it can be sent: some words or a picture, not too many words, and every picture in. */
export function canSend({ draft, coming, sending }: DraftState): boolean {
  if (sending || coming > 0) return false;
  const length = draft.body.trim().length;
  if (length > FEEDBACK_CHARS) return false;
  return length > 0 || allPictures(draft).length > 0;
}

async function toSend(draft: Draft): Promise<SendFeedback> {
  const sent: SendFeedback = { kind: draft.kind, body: draft.body.trim() };
  const picks = picksToSend(draft.kind, draft.picks);
  if (Object.keys(picks).length > 0) sent.picks = picks;
  const pictures = allPictures(draft);
  if (pictures.length > 0) sent.pictures = await Promise.all(pictures.map((p) => bytesOf(p.blob)));
  const release = import.meta.env.VITE_RELEASE;
  if (release) sent.release = release.slice(0, 64);
  const sender = feedbackSender();
  if (sender) sent.sender = sender;
  return sent;
}

/**
 * Sends the draft and starts a new one, and says whether the dialog is done with: not when it failed,
 * nor when a screenshot was taken on the way, which is a new bug's.
 */
export async function sendDraft(): Promise<boolean> {
  if (!canSend(readDraft())) return false;
  const { draft } = readDraft();
  setState({ sending: true, error: null });
  try {
    const sent = await toSend(draft);
    let timeout: number | undefined;
    if (sent.pictures) timeout = PICTURES_MS;
    await api.post('/v1/feedback', sent, timeout);
  } catch (e) {
    setState({ sending: false, error: sendError(e) });
    return false;
  }
  const changed = readDraft().draft !== draft;
  setState({ sending: false });
  startAfresh(draft);
  return !changed;
}

/** What to say when it didn't send. It isn't kept to send later, so never that it will be. */
function sendError(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Can’t reach Breader. Try again in a minute.';
}
