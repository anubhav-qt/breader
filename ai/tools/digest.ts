import { existsSync, readFileSync } from 'node:fs';
import type { Answer, Balancer, Sized } from './balancer.ts';
import { bookText, digestFile, digestPieces, digestText, webFile, type DigestPiece } from './kimi.ts';
import { writeJson, type Book } from './lib.ts';
import { took } from './jobs.ts';
import type { Msg } from './nim.ts';

/*
 * A book's digest: notes on it for the steps about the whole book (the cast pass, music's plan,
 * the Revisit entries and their review) once the book is too long for a model to read whole. The
 * model reads the book in order, as many parts at a time as fit (balancer.ts cuts each call to
 * fit), each call with the notes so far, so names stay the same all through. Each call's notes are
 * kept as they come in (digest.json, kimi.ts), so a stopped run carries on from the next part. A
 * book that fits never gets one. Nothing it prints has the book's text in it.
 */

const SYSTEM = `You read a novel for the Breader e-reader, which reads books aloud and adds notes, music and voices. The book is too long for the next steps to read whole, so they read your notes in its place: who everyone is and how they sound, the traps in who speaks, what happens and where, and the mood of each scene. You get part of the book at a time, with the notes on everything before it. Accuracy matters more than speed: a wrong name or gender in your notes is heard all through the book.`;

const TASK = `Write the notes on these parts only, under these headings, in markdown, under 8,000 words. No commentary, no code fences. Give every paragraph exactly as the text shows it in brackets (section:paragraph). Spell every name as the book does, and as the notes so far do.
## Narration: who tells it and through whose eyes, and where that changes.
## People: everyone who speaks or is named: every name, nickname and title the book uses for them; their gender and the paragraph that shows it, with the word that shows it; who they are; how they speak; where they first appear.
## Traps and reveals: hidden or changing genders, disguises, lookalikes and twins, shared names, unnamed speakers, letters and diaries, speakers who aren't human, identities the book reveals, each at its paragraph.
## Places and terms: each one named, where it's first named, and what it is.
## What happens: each part in a line or two, with its paragraphs; the big moments at their paragraph; the mood of each scene.`;

/** The parts left to read that the next call takes: as many as `keep`'s share of the book, one at least. */
export function nextParts(book: Book, left: number[], keep: number): number[] {
  let words = 0;
  for (const p of book.parts) words += p.words;
  const budget = words * keep;
  const taken: number[] = [];
  let used = 0;
  for (const n of left) {
    const size = book.parts[n - 1].words;
    if (taken.length && used + size > budget) break;
    taken.push(n);
    used += size;
  }
  return taken;
}

function prompt(book: Book, parts: number[], before: DigestPiece[]): Msg[] {
  const last = book.parts.length;
  const out = [`# ${book.title}: parts ${parts[0]} to ${parts[parts.length - 1]} of ${last}\n\n${bookText(book, parts)}`];
  if (existsSync(webFile(book))) out.push(`# Research from the web\n\n${readFileSync(webFile(book), 'utf8').trim()}`);
  let earlier = '(none: this is the start of the book)';
  if (before.length) earlier = before.map((p) => `## Parts ${p.from} to ${p.to}\n\n${p.notes}`).join('\n\n');
  out.push(`# The notes so far\n\n${earlier}`, `# Your task\n\n${TASK}`);
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: out.join('\n\n') }];
}

async function make(book: Book, lb: Balancer) {
  const parts = book.parts.filter((p) => p.words > 0).map((p) => p.n);
  const pieces = digestPieces(book);
  for (;;) {
    let done = 0;
    if (pieces.length) done = pieces[pieces.length - 1].to;
    const left = parts.filter((n) => n > done);
    if (!left.length) return;
    const last = parts[parts.length - 1];
    const t0 = Date.now();
    console.log(`${book.title}: digest from part ${left[0]} of ${last} started`);
    // The parts of the try that was answered: each try is cut to fit its model.
    let sent: number[] = [];
    let answer: Answer;
    try {
      answer = await lb.chat((keep) => {
        sent = nextParts(book, left, keep);
        console.log(`${book.title}: digest asks for parts ${sent[0]} to ${sent[sent.length - 1]} of ${last}`);
        return prompt(book, sent, pieces);
      }, { book: book.key, digest: left[0] });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      console.log(`${book.title}: digest from part ${left[0]} failed after ${took(Date.now() - t0)}: ${why}`);
      throw e;
    }
    const { reply, rung } = answer;
    const notes = reply.text.trim();
    if (!notes) throw new Error(`${book.title}: ${rung.name} wrote no notes on parts ${sent[0]} to ${sent[sent.length - 1]}`);
    pieces.push({ from: sent[0], to: sent[sent.length - 1], notes, by: rung.name });
    writeJson(digestFile(book), pieces);
    console.log(`${book.title}: digest of parts ${sent[0]} to ${sent[sent.length - 1]} of ${last} by ${rung.name}, in ${took(Date.now() - t0)}`);
  }
}

/** Digests being made, by book: two steps that need one at once wait for the same one. */
const making = new Map<string, Promise<void>>();

/** Makes the book's digest, carrying on from where a stopped one left off. Done already, it does nothing. */
export function makeDigest(book: Book, lb: Balancer): Promise<void> {
  if (digestText(book) !== null) return Promise.resolve();
  let p = making.get(book.key);
  if (!p) {
    p = make(book, lb).finally(() => making.delete(book.key));
    making.set(book.key, p);
  }
  return p;
}

/**
 * A call about the whole book: as it is while the book fits the model, after its digest once it
 * doesn't. The balancer waits for the digest (`ready`) without holding a model's place.
 */
export function wholeBook(book: Book, lb: Balancer, sized: Sized): Sized {
  const whole: Sized = async (keep, fits) => {
    if (!fits) await makeDigest(book, lb);
    return sized(keep, fits);
  };
  whole.ready = () => makeDigest(book, lb);
  return whole;
}
