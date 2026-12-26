import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Loc, ViewHandle } from './FlowView';
import { italicsIn } from './dom';
import { lookAt, lookFor, stopLook } from './look';
import { unlockMusic } from './music';
import { IN_WORD, JOINS, wordStarts } from '../../lib/words';
import { checkDevice, useAble } from './able';
import type { Lang } from '@breader/shared/voices';
import { ENGINE, type VoiceInfo } from './voice/catalog';
import { browserVoiceFor, sayInBrowser, unlockBrowserVoice } from './voice/browser';
import { langByHand, sameSpeaks, speaksNow, waitToBeTold, type Speaks } from './voice/lang';
import type { BookRecord } from '../../books/types';
import { useOnceQuiet } from './onceQuiet';
import { askFirst, onServer, pairFor, rateOf, readsOnServer, useVoicePrefs, voiceFor, voicePrefs } from './voice/prefs';
import type { SleepWatch } from './sleep';
import { readingsWithin, type Reading } from '../../books/furigana';
import { respell, type Swap } from './voice/sayas';
import { useSpeech } from './voice/server';
import { castColors, castNow, castSig, castVoices, COLOR_ORDER, useCast } from './voice/cast';
import type { BookColor } from '../../data/colors';
import { failed, hold, letGoKeys, missingAll, play, prepare, release, retry, setLoudness, showWaiting, synth, unlock, type Clip, type Playing } from './voice/speaker';
import { inTwo, type Marks, type Two } from './voice/two';

/*
 * Reading aloud with voices that run on this device (voice/), or on Breader's own computer for the
 * accounts it's open to (voice/server.ts): from the top of the page on screen,
 * a sentence at a time, with sound made up to a minute ahead. The sentence being read is lit in
 * the book's colour, and pages and chapters turn as the voice reaches them. Turn the page or jump
 * to a chapter while it reads, and it carries on from there.
 *
 * The voice keeps its own place in the book. It reads on in another tab or with the phone locked,
 * lighting nothing while the page can't be seen, and the page catches up to it when it's back.
 *
 * Each view (FlowView, PdfView) says what its text is and keeps the sentence being read on screen
 * (ViewHandle.listen); this file does the speaking.
 *
 * A book reads in its own language's voices (voice/lang.ts, ADR 0006). Until the server has told
 * its language, play waits for it, shown as loading. A language with no voices reads only in the
 * browser's own voice, once the reader chose that (voice/browser.ts).
 */

/** The book's language, as the reader hears it. */
export interface Language {
  /** The book, to tell its language by, or to wait for it (voice/lang.ts). */
  book: Pick<BookRecord, 'id' | 'source' | 'lang' | 'fileId'>;
  /** Read in the browser's own voice: a language with no voices here, as the reader chose. */
  browser: boolean;
  /** Play was pressed on a book in a language with no voices here, not chosen for the browser's voice: from where it was to start. */
  onOther: (code: string, from?: Sentence | 'top') => void;
  /** Play was pressed on a book whose language can't be told: the reader is asked it, and where it was to start. */
  onAsk: (from?: Sentence | 'top') => void;
}

const NO_LANGUAGE: Language = { book: { id: '', source: 'sample' }, browser: false, onOther: () => {}, onAsk: () => {} };

/** A stretch of a chapter's block (a PDF: of the page's text) to say in one go. */
export interface Sentence {
  section: number;
  block: number;
  start: number;
  end: number;
  text: string;
  /** Its block's words with a reading over them (books/furigana.ts), where they stand in the block. */
  readings?: Reading[];
  /** 2 voices: hers or his (voice/two.ts). */
  g?: Two;
  /** Character voices: who it's by, their key, or -1 for nobody with a voice of their own (voice/two.ts). */
  who?: number;
  /**
   * A picture, the chapter's how-manyth, with nothing to say: Immersive stops on it (look.ts).
   * `block` is the one it's in or follows, and `start` and `end` are 0.
   */
  pic?: number;
}

export interface Listen {
  /** The chapter on screen (a PDF: the page). */
  at: () => number;
  /** Its sentences from the top of the page on screen to its end. */
  from: () => Promise<Sentence[]>;
  /**
   * Keeps a sentence on screen as it's read, `at` characters in: lights it (up to `at` as said),
   * and turns the page (or scrolls) when the voice reaches the next one. `centre` keeps a scrolled
   * page's sentence near the middle of the screen. False when the reader has gone somewhere else.
   */
  show: (s: Sentence, at: number, centre?: boolean) => boolean;
  /** Whether that spot is on the page on screen. */
  onScreen: (s: Sentence, at: number) => boolean;
  clear: () => void;
  /** All of a chapter's sentences (a PDF: a page's), without showing it; null past the end. `notes`: a PDF's footnotes too, which aren't read aloud. */
  section: (i: number, notes?: boolean) => Promise<Sentence[] | null>;
  /** Takes the page to that spot: the voice read on while the page was out of sight. */
  reach: (s: Sentence, at: number) => void;
  /** The sentence at a point on screen, for Immersive's tap to begin there (pacing.ts). */
  pick?: (x: number, y: number) => Sentence | null;
  /** The chapter's paragraphs, numbered from 1 as the page shows them while choosing where to begin. */
  paragraphs?: () => Paragraph[];
  /** A sentence's words on the page, when its chapter is the one on screen: to point at them. */
  range?: (s: Sentence) => Range | null;
  /** Points at a sentence where the words are drawn, with no range to light (PdfView.tsx). */
  flash?: (s: Sentence) => void;
  /** A chapter's fingerprint (shared printOf), to tell it's the text 2 voices' marks were made from. */
  print?: (i: number) => Promise<string | null>;
  /**
   * Once a picture stop is drawn and on screen: whether it's big enough to stop at, and not a
   * flourish between scenes.
   */
  picture?: (s: Sentence) => Promise<boolean>;
}

/** A paragraph by its number in the chapter, and its first sentence. */
export interface Paragraph {
  n: number;
  s: Sentence;
}

export const canNarrate = typeof window !== 'undefined' && typeof Audio !== 'undefined' && typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';

/* Sentences */

export { sentencesIn } from './sentences';

/*
 * The lit sentence, drawn with the CSS Custom Highlight API so the book's markup isn't touched: the
 * sentence, and the part of it already said (Immersive colours them apart).
 */

const HIGHLIGHT = 'narrate';
const SAID = 'narrate-said';
/** 2 voices lights her lines and his in their own colours: `narrate-her`, `narrate-said-his`… */
const TONES = { F: '-her', M: '-his' } as const;
/** Character voices light the people with a colour of their own in it: `narrate-ochre`, `narrate-said-ochre`… */
const OWN = COLOR_ORDER.map((c) => `-${c}`);
let tone = '';
/**
 * The colour of the sentence lit next: whose voice it's in, hers or his, or null for one voice. Or
 * the speaker's own `color` (voice/cast.ts castColors), when they have one.
 */
export const setTone = (g: Two | null, color: BookColor | null = null) => {
  if (color) tone = `-${color}`;
  else if (g) tone = TONES[g];
  else tone = '';
};
/** That colour, for words drawn on a PDF's page. */
export const toneColor = () => {
  if (tone === TONES.F) return 'var(--her-mark)';
  if (tone === TONES.M) return 'var(--his-mark)';
  if (tone) return `var(--bc${tone})`;
  return 'var(--book-mark)';
};
type Highlights = { get: (name: string) => { clear: () => void } | undefined; set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;

/*
 * Safari before 2026 (WebKit bug 306396) doesn't draw the words again when a highlight is taken out
 * of CSS.highlights, so every sentence read stays lit. Emptying the highlight first does draw them.
 */
function unlight(name: string) {
  const h = highlights?.get(name);
  if (!h) return;
  h.clear();
  highlights?.delete(name);
}

/*
 * Chrome cuts a letter straight down where the colour changes beside it, so an italic one loses its
 * lean. A shadow isn't cut, and one with no blur is the letter itself, whole (instrument.css). It lies
 * under every italic word of the block, as it would cut a letter too if it ended beside one.
 */
const LEAN = 'narrate-lean';

/** Lights a sentence of a block, and the part of it already said. */
export function light(block: HTMLElement | null, range: Range | null = null, said: Range | null = null) {
  if (!highlights) return;
  unlight(LEAN);
  for (const sfx of ['', ...Object.values(TONES), ...OWN]) {
    unlight(HIGHLIGHT + sfx);
    unlight(SAID + sfx);
  }
  if (!block || !range) return;
  const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => { priority: number } }).Highlight;
  highlights.set(HIGHLIGHT + tone, new H(range));
  const lean = new H(...italicsIn(block));
  // Over both, to take the colour of whichever is under it.
  lean.priority = 2;
  highlights.set(LEAN, lean);
  if (!said) return;
  const h = new H(said);
  h.priority = 1;
  highlights.set(SAID + tone, h);
}

/* Timing */

/**
 * How long a letter takes to say beside a Latin one: a Japanese kana is a sound of its own, a
 * Chinese character about two, a Korean letter a whole syllable.
 */
function letterTime(c: string): number {
  if (/\p{Script=Han}/u.test(c)) return 3.5;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(c)) return 2;
  if (/\p{Script=Hangul}/u.test(c)) return 2.5;
  return 1;
}

/** How long any other mark takes: a space is quicker than a letter, and commas and full stops are pauses. */
function markTime(c: string): number {
  if (/\s/.test(c)) return 0.6;
  if (/[,;:、，；：،؛]/.test(c)) return 4;
  if (/[.!?…。！？｡।॥؟۔]/.test(c)) return 6;
  if (/[–—]/.test(c)) return 3;
  return 0.3;
}

/**
 * Where each word ends in a sentence, and how far through its sound the voice starts it. The
 * engines don't say, so it's guessed from the letters and marks (letterTime, markTime). Words the
 * reader respelled take as long as their new spelling. Japanese, with no spaces, is cut into words
 * by the browser (lib/words.ts).
 */
export function wordMarks(text: string, swaps: Swap[] = []) {
  const marks: Array<{ at: number; f: number }> = [];
  const starts = wordStarts(text);
  let total = 0;
  let open: { start: number; f: number } | null = null;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? ' ';
    const word = IN_WORD.test(c) || (!!open && JOINS.test(c) && IN_WORD.test(text[i + 1] ?? ''));
    if (open && (!word || starts.has(i))) { marks.push({ at: i, f: open.f }); open = null; }
    if (word && !open) open = { start: i, f: total };
    const sw = swaps.find((w) => w.start <= i && i < w.end);
    const k = sw ? sw.len / (sw.end - sw.start) : 1;
    total += k * (word ? letterTime(c) : markTime(c));
  }
  for (const m of marks) m.f /= total || 1;
  return marks;
}

export { wordsIn } from '../../lib/words';

const pause = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** About a minute of reading: sound is made this far ahead, as a locked phone may make none. */
const AHEAD = 900;

/** Immersive keeps a scrolled page's sentence near the middle of the screen. */
const centred = () => voicePrefs().mode === 'immersive';

/** 2 voices' pair in a language, hers first. */
const both = (lang: Lang) => {
  const p = pairFor(lang);
  return [p.F, p.M];
};

/** A sentence as a voice of this language says it: the reader's own words for some of it, and its book's readings. */
export const saidFor = (s: Sentence, lang: Lang) => respell(s.text, lang, readingsWithin(s.readings ?? [], s.start, s.end)).said;

const keyOf = (s: Sentence) => `${s.section}.${s.block}.${s.start}`;
const holds = (r: Sentence) => (s: Sentence) => s.section === r.section && (r.pic !== undefined ? s.pic === r.pic : s.block === r.block && s.start <= r.start && r.start < s.end);

/**
 * Reads the book on screen aloud. `loc` is the reader's place, so a page turned or a chapter picked
 * by hand while it reads moves the voice there too. `openSheet` shows the voice sheet: for a
 * download to agree to, or something gone wrong. `about` names the book for the lock screen.
 * `sleep` watches for a reader who fell asleep to it (sleep.ts). `here` is where a press from
 * outside the page carries on from (Immersive's light). `latestMarks` is the book's 2 voices marks, when
 * it has them (voice/two.ts), and `book` its id, for its character voices (voice/cast.ts).
 * `language` is the language it reads in.
 */
export function useNarration(view: RefObject<ViewHandle | null>, active: boolean, loc: Loc | null, openSheet: () => void, about: { title: string; author?: string }, sleep?: RefObject<SleepWatch>, here?: () => Sentence | undefined, latestMarks: Marks | null = null, book = '', language: Language = NO_LANGUAGE) {
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // Marks that come while it reads in 2 voices are taken up at the next play (onceQuiet.ts).
  const { count, mode } = voicePrefs();
  const inPair = playing && count[mode] === 2;
  const two = useOnceQuiet(latestMarks, inPair && !!latestMarks?.since);
  const marks = useRef(two);
  marks.current = two;
  const lang = useRef(language);
  lang.current = language;
  /** What the book speaks: once told, it stays, as a render with an older record may come after. */
  const speaks = useRef<Speaks>({ kind: 'waiting' });
  const fresh = speaksNow(language.book);
  if (speaks.current.kind === 'waiting' || fresh.kind !== 'waiting') speaks.current = fresh;
  /** The language its voices speak; English while it waits, or for the browser's voice, which needs none of them. */
  const langNow = (): Lang => {
    const sp = speaks.current;
    if (sp.kind === 'voices') return sp.lang;
    return 'en';
  };
  /** Read in the browser's own voice. */
  const inBrowser = () => lang.current.browser && speaks.current.kind === 'other';
  const run = useRef(0);
  /** The sentence being said and how far in, for following the reader's own turns. */
  const spot = useRef<{ s: Sentence; at: number } | null>(null);
  /** The last sentence said, to carry on from after a pause. */
  const last = useRef<Sentence | null>(null);
  /** `last` is where to start, wherever it is: Immersive's light was there. */
  const jumped = useRef(false);
  const player = useRef<Playing | null>(null);
  /** Stops the sentence being said or waited for, so the loop looks again. */
  const cut = useRef<((why: 'moved' | 'prefs' | 'jump') => void) | null>(null);
  /**
   * The page is behind the voice: it read on while the page was hidden (another tab, a locked
   * phone), or into the next chapter. The page catches up the next time it's seen.
   */
  const behind = useRef(false);

  const listen = () => view.current?.listen;

  /** Goes quiet. A pause (`keep`) leaves the sentence it stopped in lit, to carry on from. */
  const end = useCallback((keep: boolean) => {
    run.current++;
    spot.current = null;
    player.current?.stop();
    player.current = null;
    cut.current = null;
    stopLook();
    if (!keep) view.current?.listen?.clear();
    setTone(null);
    hold(false);
    setPlaying(false);
  }, [view]);
  const stop = useCallback(() => end(false), [end]);

  /** Brings the page to the voice, and lights where it is. */
  const catchUp = async (s: Sentence, at: number) => {
    const l = listen();
    if (!l) return;
    if (!l.show(s, at, centred())) {
      l.reach(s, at);
      for (let waited = 0; listen()?.at() !== s.section && waited < 4_000; waited += 50) await pause(50);
      listen()?.show(s, at, centred());
    }
    behind.current = false;
  };

  /**
   * Waits for the book's language while the server hasn't told it, asking again every few
   * seconds, and says whether it reads in it: it may be one with no voices here.
   */
  const told = async (live: () => boolean): Promise<'now' | 'waited' | false> => {
    let waited = false;
    if (speaks.current.kind === 'waiting') {
      waited = true;
      showWaiting(true);
      const heard = await waitToBeTold(lang.current.book, live);
      showWaiting(false);
      if (!heard) return false;
      speaks.current = heard;
    }
    if (speaks.current.kind === 'ask') {
      lang.current.onAsk();
      return false;
    }
    if (speaks.current.kind === 'other' && !lang.current.browser) {
      lang.current.onOther(speaks.current.code);
      return false;
    }
    if (waited) return 'waited';
    return 'now';
  };

  const loop = async (gen: number) => {
    const live = () => run.current === gen;
    const known = await told(live);
    if (!known) {
      if (live()) stop();
      return;
    }
    // The browser's own voice, for a language with no voices here.
    let browserVoice: SpeechSynthesisVoice | null = null;
    if (inBrowser()) {
      const sp = speaks.current;
      if (sp.kind === 'other') browserVoice = await browserVoiceFor(sp.code);
      if (!live()) return;
      if (!browserVoice) {
        failed('This browser has no voice for this book’s language.');
        openSheet();
        stop();
        return;
      }
    }

    /*
     * 2 voices, when the book has marks and the reader picked it: sentences are cut where lines
     * start and end (voice/two.ts). `shape` says how the list is cut, so a change re-cuts it.
     * A chapter parsed differently from the text the marks were made from reads in one voice.
     * Character voices cut the same way, and read each piece by someone in their own voice.
     */
    let pairFailed = false;
    const shapeNow = () => {
      const p = voicePrefs();
      const m = marks.current;
      if (browserVoice) return '1';
      if (!m || pairFailed || p.count[p.mode] !== 2) return '1';
      if (castNow().on) return `cast:${p.noPov}:${m.made}`;
      return `2:${p.noPov}:${m.made}`;
    };
    let shape = shapeNow();
    const same = new Map<number, boolean>();
    const shaped = async (raw: Sentence[]) => {
      const m = marks.current;
      if (shape === '1' || !m) return raw;
      for (const sec of new Set(raw.map((s) => s.section))) {
        if (same.has(sec)) continue;
        const print = await listen()?.print?.(sec);
        same.set(sec, !!print && print === m.prints[sec]);
      }
      return inTwo(raw, m, voicePrefs().noPov, (sec) => same.get(sec) ?? false, shape.startsWith('cast'));
    };

    const fresh = async () => {
      const l = listen()!;
      const r = last.current;
      const jump = jumped.current;
      last.current = null;
      jumped.current = false;
      // Behind the voice, the page on screen isn't where to carry on from.
      const list = await shaped((r && (behind.current || jump) ? await l.section(r.section) : await l.from()) ?? []);
      const i = r ? list.findIndex(holds(r)) : -1;
      return { list, i: Math.max(0, i) };
    };

    /** The voices reading: one, or 2 voices' hers and his. */
    let voices: VoiceInfo[] = [];
    /** Where they read: on the server, or here. */
    let where = '';
    const keys = () => voices.map((v) => v.key);
    /** Character voices, by the speaker's key, as the voice sheet hands them out (voice/cast.ts). */
    let cast = new Map<number, VoiceInfo>();
    let castKeys = '';
    /** The colours of the people with most to say, by key, as the voice sheet shows them. */
    let colors = new Map<number, BookColor>();
    const voiceOf = (s: Sentence) => {
      if (s.who !== undefined && s.who >= 0) {
        const own = cast.get(s.who);
        // Theirs while it's a voice for how they sound here: past a reveal that changes that, hers or his.
        if (own && own.gender === s.g) return own;
      }
      if (voices.length > 1 && s.g === 'M') return voices[1];
      return voices[0];
    };
    /** The speaker's own colour while it's their own voice reading, or null for hers or his. */
    const colorOf = (s: Sentence) => {
      if (s.who === undefined || s.who < 0) return null;
      if (voiceOf(s) !== cast.get(s.who)) return null;
      return colors.get(s.who) ?? null;
    };
    /** How fast it plays: sound is made at the voice's own pace. */
    let rate = 1;
    /** Sound for sentences made ahead, by where they start, until they're said. */
    let clips = new Map<string, Promise<Clip>>();
    const clipOf = (s: Sentence) => {
      const k = keyOf(s);
      let c = clips.get(k);
      if (!c) {
        const v = voiceOf(s);
        c = synth(v, saidFor(s, v.lang));
        c.catch(() => {});
        clips.set(k, c);
      }
      return c;
    };

    let { list, i } = await fresh();

    /** Adds the next chapter with anything to say to the end of `target`; false at the end of the book. */
    const growing = new Map<Sentence[], Promise<boolean>>();
    const extend = (target: Sentence[]) => {
      let p = growing.get(target);
      if (!p) {
        p = (async () => {
          for (let sec = (target[target.length - 1]?.section ?? listen()?.at() ?? 0) + 1; ; sec++) {
            const more = await listen()?.section(sec);
            if (!more || !live()) return false;
            if (more.length) { target.push(...(await shaped(more))); return live(); }
          }
        })();
        growing.set(target, p);
        void p.finally(() => growing.delete(target));
      }
      return p;
    };

    /** Makes sound for what's coming, two sentences at a time, up to AHEAD characters on. */
    let making = 0;
    const ahead = () => {
      // The browser's voice makes nothing ahead: it speaks each sentence as it comes.
      if (browserVoice) return;
      let chars = 0;
      for (let j = i + 1; chars < AHEAD; j++) {
        if (j >= list.length) {
          const target = list;
          void extend(target).then((more) => { if (more && live() && target === list) ahead(); });
          return;
        }
        chars += list[j].text.length;
        if (list[j].pic !== undefined || clips.has(keyOf(list[j]))) continue;
        if (making >= 2) return;
        making++;
        const mine = clips;
        void clipOf(list[j]).catch(() => {}).finally(() => {
          making--;
          if (live() && clips === mine) ahead();
        });
      }
    };

    let failures = 0;
    let lastError = '';
    let toldPair = false;
    while (live()) {
      // A new voice or speed reads from here on.
      const p = voicePrefs();
      // 1 voice or 2, or a new pick for no point of view: cut again from the sentence it's on.
      const now = shapeNow();
      if (now !== shape) {
        shape = now;
        const s = list[i] ?? last.current;
        if (s) { last.current = s; jumped.current = true; }
        ({ list, i } = await fresh());
        clips = new Map();
        if (!live()) return;
      }
      const want = shape === '1' ? [voiceFor(langNow())] : both(langNow());
      const wantKeys = want.map((v) => v.key).join('|');
      const wantWhere = onServer() ? 'server' : 'here';
      rate = rateOf(p, langNow());
      if (!browserVoice && (wantKeys !== keys().join('|') || wantWhere !== where)) {
        clips = new Map();
        where = wantWhere;
        // The first voices were agreed to with the tap, unless it had to wait to know which.
        const asked = !voices.length && known === 'now';
        voices = [];
        const bytes = await missingAll(want);
        if (!asked && bytes > 0 && askFirst()) { openSheet(); break; }
        try {
          for (const v of want) await prepare(v);
        } catch {
          if (!live()) return;
          // Two wouldn't start (a phone short of memory, most likely): one voice, and the sheet says so.
          if (want.length > 1) { pairFailed = true; continue; }
          openSheet();
          break;
        }
        if (!live()) return;
        voices = want;
        if (pairFailed && !toldPair) {
          toldPair = true;
          failed('2 voices couldn’t start on this device just now, so this reads in one voice.');
        }
      }
      // Character voices as the sheet has them now: a pick or a reshuffle makes what's ahead again.
      let castNext = new Map<number, VoiceInfo>();
      colors = new Map();
      if (shape.startsWith('cast') && marks.current && voices.length) {
        castNext = castVoices(book, ENGINE, marks.current, langNow());
        colors = castColors(book);
      }
      const castNextKeys = [...castNext].map(([k, v]) => `${k}=${v.key}`).join(',');
      if (castNextKeys !== castKeys) {
        cast = castNext;
        castKeys = castNextKeys;
        clips = new Map();
      }
      const l = listen();
      if (!l) break;
      if (i >= list.length) {
        if (!(await extend(list))) break;
        if (!live()) return;
        continue;
      }
      const s = list[i];
      const pic = s.pic !== undefined;
      spot.current = { s, at: 0 };
      if (voices.length > 1) setTone(s.g ?? null, colorOf(s));
      else setTone(null);
      // Into the next chapter: the page follows as soon as it's seen.
      if (s.section !== l.at()) behind.current = true;
      ahead();

      let why: 'moved' | 'prefs' | 'jump' | null = null;
      const interrupted = new Promise<null>((resolve) => {
        cut.current = (w) => {
          why = w;
          player.current?.stop();
          resolve(null);
        };
      });
      let cutOff = false;
      void interrupted.then(() => { cutOff = true; });
      let clip: Clip | null = null;
      if (pic) {
        // A picture: Immersive turns to it and waits on it a moment. Normal reads on past it, and
        // so does a voice nobody can see the page of.
        if (centred() && !document.hidden) {
          await catchUp(s, 0);
          if (live() && !cutOff && (await listen()?.picture?.(s)) && live() && !cutOff) {
            const seen = lookAt(s, lookFor(p.pace));
            await Promise.race([seen.done, interrupted]);
            seen.end();
          }
        }
      } else if (!browserVoice) {
        try {
          clip = await Promise.race([clipOf(s), interrupted]);
        } catch (e) {
          console.warn('A sentence couldn’t be read aloud:', e);
          lastError = e instanceof Error ? e.message : String(e);
        }
      }
      if (!live()) return;
      let how: Awaited<Playing['done']> | null = null;
      let refusal: string | null = null;
      if (clip || (browserVoice && !pic && !cutOff)) {
        // An hour nobody touched anything: it fades out over a few sentences, and stops.
        const volume = sleep?.current.before(s) ?? 1;
        if (volume <= 0) {
          last.current = s;
          end(true);
          return;
        }
        let marks = wordMarks(s.text, respell(s.text, voiceOf(s).lang).swaps);
        let now: Playing;
        if (clip) {
          now = play(clip, volume, rate);
        } else {
          // The browser says the words as they're written: respellings are for the voices here.
          marks = wordMarks(s.text);
          now = sayInBrowser(s.text, browserVoice!, marks, volume, rate);
        }
        player.current = now;
        let shown = -2;
        let catching = false;
        let raf = 0;
        // Frames only come while the page can be seen: nothing is lit in the background, and the
        // first frame back finds the word the voice is on.
        const tick = () => {
          raf = requestAnimationFrame(tick);
          if (document.hidden) return;
          let j = Math.max(shown, -1);
          const f = now.time();
          while (j + 1 < marks.length && marks[j + 1].f <= f) j++;
          const at = j >= 0 ? marks[j].at : 0;
          spot.current = { s, at };
          if (catching) return;
          if (behind.current) {
            catching = true;
            shown = j;
            void catchUp(s, at).finally(() => { catching = false; });
            return;
          }
          if (j === shown) return;
          shown = j;
          listen()?.show(s, at, centred());
        };
        raf = requestAnimationFrame(tick);
        how = await Promise.race([now.done, interrupted]);
        refusal = now.refusal;
        cancelAnimationFrame(raf);
        if (player.current === now) player.current = null;
      }
      cut.current = null;
      if (!live()) return;
      if (why) {
        await pause(80);
        if (why === 'moved') {
          // From the top of where the reader went, not again from the sentence before.
          last.current = null;
          ({ list, i } = await fresh());
          clips = new Map();
        } else if (why === 'jump') {
          // Back to a checkpoint (sleep.ts): from there, and the page follows.
          ({ list, i } = await fresh());
          clips = new Map();
        }
        // Otherwise the voice or speed changed: say this one again with it.
        continue;
      }
      if (how === 'paused') {
        // Paused from outside (a call, headphones out, the lock screen): carry on from here.
        last.current = s;
        end(true);
        return;
      }
      if (how === 'refused') {
        // The browser wouldn't play it: say so, rather than going quiet. Play tries again from here.
        last.current = s;
        end(true);
        failed(`This browser wouldn’t play the voice (${refusal}). Tap Read aloud to try again.`);
        openSheet();
        return;
      }
      if (pic) {
        // Looked at, or passed.
      } else if (!clip && browserVoice) {
        if (how === 'ended') failures = 0;
        else if (!cutOff && ++failures >= 3) {
          failed('The browser’s voice couldn’t read this part of the book.');
          openSheet();
          break;
        }
      } else if (!clip) {
        // Breader's computer reads for this device, which can't itself: it couldn't, even asked again
        // (voice/server.ts), so reading stops here and says why, rather than skip on.
        if (where === 'server' && !cutOff) {
          failed(`${lastError || 'Breader’s computer couldn’t read this part.'} Tap Read aloud to go on from here.`);
          break;
        }
        if (++failures >= 3) {
          failed(`The voice couldn’t read this part of the book${lastError ? ` (${lastError})` : ''}.`);
          openSheet();
          break;
        }
      } else {
        failures = 0;
      }
      // Said: its sound goes, or an hour of listening keeps an hour of it, about 300 MB.
      clips.delete(keyOf(s));
      last.current = s;
      i++;
    }
    if (live()) stop();
  };

  /**
   * Starts reading: from the voice sheet's button, the lock screen, or a tap on play that needs
   * nothing first. From `from` when given (Immersive's light, or the top of the page), or else
   * where it stopped or the top of the page.
   */
  const start = (from?: Sentence | 'top') => {
    if (!canNarrate || !listen() || playingRef.current) return;
    // A language that can't be told, or with no voices here: the reader is asked first (Reader.tsx).
    if (speaks.current.kind === 'ask') {
      lang.current.onAsk(from);
      return;
    }
    if (speaks.current.kind === 'other' && !lang.current.browser) {
      lang.current.onOther(speaks.current.code, from);
      return;
    }
    if (inBrowser()) unlockBrowserVoice();
    if (from === 'top') {
      last.current = null;
      jumped.current = false;
    } else if (from) {
      last.current = from;
      jumped.current = true;
    }
    unlock();
    unlockMusic();
    retry();
    const gen = ++run.current;
    player.current?.stop();
    setPlaying(true);
    void loop(gen);
  };

  /** Pauses, to carry on from this sentence next time. It stays lit meanwhile. */
  const halt = () => {
    const s = spot.current;
    end(true);
    if (s) last.current = s.s;
  };

  /**
   * Reads from a tap: the voice sheet opens instead when there's a download to agree to first,
   * unless it was already `agreed`. True once it's reading.
   */
  const readFrom = async (from?: Sentence | 'top', agreed = false) => {
    const p = voicePrefs();
    // Sound can only start in the tap itself.
    unlock();
    unlockMusic();
    // Whether this device keeps up itself, or Breader's computer reads (able.ts): known by now, mostly.
    await checkDevice();
    // Not known yet, or not one with voices here: nothing of theirs to download yet (the loop waits, or asks).
    if (speaks.current.kind !== 'voices') {
      actions.current.start(from);
      return true;
    }
    const l = langNow();
    let want = [voiceFor(l)];
    if (marks.current && p.count[p.mode] === 2) want = both(l);
    // Character voices: those of everyone met so far too. Anyone further on downloads when they first speak.
    if (marks.current && p.count[p.mode] === 2 && castNow().on) want = [...want, ...castVoices(book, ENGINE, null, l).values()];
    const bytes = await missingAll(want);
    if (bytes > 0 && !agreed && askFirst()) { openSheet(); return false; }
    actions.current.start(from);
    return true;
  };

  /** The tap on play. */
  const toggle = (from?: Sentence) => {
    if (playing) halt();
    else void readFrom(from);
  };

  // A page turned or chapter picked by hand: carry on from the top of it. Not while the page is
  // behind the voice: that's the voice moving on, and the page follows it.
  useEffect(() => {
    const sp = spot.current;
    const l = listen();
    if (!playing || !sp || !l || behind.current || l.onScreen(sp.s, sp.at)) return;
    cut.current?.('moved');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc]);

  // Out of sight while it reads, the page falls behind. Paused out of sight, it shows where the
  // voice stopped once it's back.
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === 'hidden') {
        if (playingRef.current) behind.current = true;
        return;
      }
      const s = last.current;
      if (playingRef.current || !behind.current || !s) return;
      listen()?.reach(s, 0);
      behind.current = false;
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new voice or speed takes over mid-sentence, and so does the server's voice or this device's.
  const prefs = useVoicePrefs();
  const speech = useSpeech();
  const able = useAble();
  const server = readsOnServer(speech.allowed, able.voice);
  const picked = voiceFor(langNow()).key;
  const speed = rateOf(prefs, langNow());
  // 2 voices: on or off, the pair, and who reads with no point of view, as the loop sees them.
  const twoOn = !!two && prefs.count[prefs.mode] === 2;
  const pair = twoOn ? both(langNow()).map((v) => v.key).join('|') : '';
  // Character voices: on or off, and the book's picks and reshuffles.
  const castState = useCast();
  const castPicks = castSig(castState, book);
  useEffect(() => {
    if (playing) cut.current?.('prefs');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.mode, picked, speed, twoOn, pair, twoOn && prefs.noPov, twoOn && two?.made, server, castPicks]);
  // Louder, softer or muted: the sentence being said changes too.
  useEffect(() => { setLoudness(prefs.volume, prefs.muted); }, [prefs.volume, prefs.muted]);
  // Paused, the lit sentence goes out with a change of mode, which lights its own way.
  const modeAt = useRef(prefs.mode);
  useEffect(() => {
    if (modeAt.current !== prefs.mode && !playingRef.current) listen()?.clear();
    modeAt.current = prefs.mode;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.mode]);

  // Play and pause from outside the page: the lock screen, a headset's button, a keyboard's media
  // keys. Some browsers send a key both as a key press (Reader.tsx) and to the media session, so a
  // second one straight after the first is the same press.
  const actions = useRef({ start, halt, toggle });
  actions.current = { start, halt, toggle };
  const pressed = useRef(-Infinity);
  const hereRef = useRef(here);
  hereRef.current = here;
  const media = useCallback((what: 'play' | 'pause' | 'toggle') => {
    const now = performance.now();
    if (now - pressed.current < 400) return;
    pressed.current = now;
    sleep?.current.touched();
    if (what === 'play') actions.current.start(hereRef.current?.());
    else if (what === 'pause') actions.current.halt();
    else if (playingRef.current) actions.current.halt();
    else actions.current.toggle(hereRef.current?.());
  }, [sleep]);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms || !active) return;
    ms.setActionHandler('play', () => media('play'));
    ms.setActionHandler('pause', () => media('pause'));
    ms.setActionHandler('stop', () => media('pause'));
    return () => {
      for (const a of ['play', 'pause', 'stop'] as const) ms.setActionHandler(a, null);
      ms.metadata = null;
      ms.playbackState = 'none';
    };
  }, [active, media]);
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!ms || !active) return;
    ms.playbackState = playing ? 'playing' : 'paused';
    if (playing) ms.metadata = new MediaMetadata({ title: about.title, artist: about.author ?? '', album: 'Breader' });
  }, [active, playing, about.title, about.author]);

  // Leaving the book, the voice's engine goes too, and what it holds.
  useEffect(() => {
    const leave = () => { stop(); release(); letGoKeys(); };
    if (!active) leave();
    return leave;
  }, [active, stop]);

  const busy = useCallback(() => playingRef.current, []);
  /** Where it stopped, or null. */
  const where = useCallback(() => last.current, []);
  /** The sentence being said, or where it stopped. */
  const current = useCallback(() => spot.current?.s ?? last.current, []);
  /** Where it is in the sentence being said, or the start of where it stopped. */
  const place = useCallback(() => {
    if (spot.current) return spot.current;
    if (last.current) return { s: last.current, at: 0 };
    return null;
  }, []);

  /** Goes back to a sentence: reading on from there if it's reading, or waiting there for play. */
  const jump = useCallback((s: Sentence) => {
    last.current = s;
    jumped.current = true;
    if (playingRef.current) {
      behind.current = true;
      cut.current?.('jump');
      // Pressed again before it gets there, it goes on from here.
      spot.current = { s, at: 0 };
    } else {
      view.current?.listen.reach(s, 0);
    }
  }, [view]);

  /** Reads in the language the reader just gave for the book (voice/lang.ts), from the tap that asked. */
  const startAsPicked = useCallback((from?: Sentence | 'top') => {
    speaks.current = speaksNow(lang.current.book);
    actions.current.start(from);
  }, []);

  /**
   * Reads in the language the reader changed the book to (voice/lang.ts): reading, it carries on
   * from the sentence it was in, in the new language's voice.
   */
  const changeLang = useCallback(() => {
    const before = speaks.current;
    speaks.current = speaksNow(lang.current.book);
    if (!playingRef.current) return;
    // The same language again: it carries on as it was.
    if (sameSpeaks(before, speaks.current)) return;
    actions.current.halt();
    playingRef.current = false;
    actions.current.start();
  }, []);

  /** Reads in the browser's own voice from now on, from the tap that chose it. */
  const startInBrowser = useCallback((from?: Sentence | 'top') => {
    lang.current = { ...lang.current, browser: true };
    actions.current.start(from);
  }, []);

  // The language whose voices read it, once known and where there are some.
  let voicesIn: Lang | null = null;
  if (speaks.current.kind === 'voices') voicesIn = speaks.current.lang;

  // The language the reader gave it, where that's the one it reads in.
  const byHand = langByHand(language.book);

  return { playing, toggle, start, readFrom, stop: halt, busy, where, media, current, place, jump, startInBrowser, startAsPicked, changeLang, voiceLang: langNow, voicesIn, byHand };
}
