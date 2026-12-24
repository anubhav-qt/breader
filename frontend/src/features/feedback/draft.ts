import { useSyncExternalStore } from 'react';
import type { FeedbackWhere } from '@breader/shared/feedback';
import { smallPicture } from './pictures';
import type { Kind, Picked } from './picks';

/*
 * What a reader is writing to us, kept in memory until it's sent, so closing the dialog by mistake
 * loses nothing. One screenshot at a time: a new one takes the old one's place. Pictures added
 * from the device or pasted are kept beside it.
 */

export interface Picture {
  id: number;
  blob: Blob;
  /** Where the page shows it from, let go of as it's taken off. */
  url: string;
}

export interface Draft {
  kind: Kind;
  body: string;
  shot: Picture | null;
  pictures: Picture[];
  picks: Picked;
}

export interface DraftState {
  draft: Draft;
  /** Pictures being made small, not in the draft yet. */
  coming: number;
  sending: boolean;
  error: string | null;
}

const emptyDraft = (kind: Kind): Draft => ({ kind, body: '', shot: null, pictures: [], picks: {} });

let state: DraftState = { draft: emptyDraft('feature'), coming: 0, sending: false, error: null };
let lastId = 0;
const listeners = new Set<() => void>();

export const readDraft = () => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useDraft = () => useSyncExternalStore(subscribe, readDraft);

export function setState(patch: Partial<DraftState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

/** A change by the reader: what last went wrong is said no more. */
export function changeDraft(patch: Partial<Draft>) {
  setState({ draft: { ...state.draft, ...patch }, error: null });
}

function madePicture(blob: Blob): Picture {
  lastId += 1;
  return { id: lastId, blob, url: URL.createObjectURL(blob) };
}

const letGo = (picture: Picture | null) => {
  if (picture) URL.revokeObjectURL(picture.url);
};

/** The screenshot, and every picture beside it, in the order they show and go. */
export function allPictures(draft: Draft): Picture[] {
  if (draft.shot) return [draft.shot, ...draft.pictures];
  return draft.pictures;
}

/** A bug with this screenshot, in the last one's place, or with none where the page couldn't be taken. */
export function startBug(where: FeedbackWhere, shot: Blob | null) {
  letGo(state.draft.shot);
  let made: Picture | null = null;
  if (shot) made = madePicture(shot);
  changeDraft({ kind: 'bug', shot: made, picks: { ...state.draft.picks, where } });
}

/** Pictures from the device, one after the other, each made small first. One that can't be shown says so. None join what's on its way. */
export async function addPictures(files: File[]) {
  if (state.sending) return;
  setState({ coming: state.coming + files.length, error: null });
  for (const file of files) {
    try {
      const small = await smallPicture(file);
      setState({ draft: { ...state.draft, pictures: [...state.draft.pictures, madePicture(small)] } });
    } catch {
      setState({ error: notShown(file) });
    } finally {
      setState({ coming: state.coming - 1 });
    }
  }
}

function notShown(file: File): string {
  if (file.type.startsWith('image/')) return `Can’t open “${file.name}”.`;
  return `“${file.name}” isn’t a picture.`;
}

export function removePicture(id: number) {
  const { shot, pictures } = state.draft;
  if (shot?.id === id) {
    letGo(shot);
    changeDraft({ shot: null });
    return;
  }
  letGo(pictures.find((p) => p.id === id) ?? null);
  changeDraft({ pictures: pictures.filter((p) => p.id !== id) });
}

/**
 * This one was sent: a new one starts empty, of the same kind. Only a screenshot taken since is
 * kept, with where it was taken.
 */
export function startAfresh(sent: Draft) {
  const { kind, shot, picks } = state.draft;
  const fresh = emptyDraft(kind);
  if (state.draft !== sent) {
    fresh.shot = shot;
    fresh.picks = { where: picks.where };
  }
  allPictures(sent).filter((picture) => picture !== fresh.shot).forEach(letGo);
  changeDraft(fresh);
}
