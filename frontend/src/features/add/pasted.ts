/*
 * What the reader pastes or writes in Add a book is kept until the book is in, so closing the
 * window by mistake loses nothing (as feedback's draft is, features/feedback/send.ts).
 */
export interface Pasted { title: string; text: string }

const NOTHING: Pasted = { title: '', text: '' };
let draft = NOTHING;

export const readPasted = () => draft;
export const keepPasted = (next: Pasted) => { draft = next; };
export const forgetPasted = () => { draft = NOTHING; };
