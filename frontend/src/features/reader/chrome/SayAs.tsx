import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { SAY_AS } from '@breader/shared/limits';
import type { Lang } from '@breader/shared/voices';
import { springs } from '../../../lib/springs';
import { readLocal, writeLocal } from '../../../lib/store';
import { blockOf, caretAt, offsetIn, rangeOf } from '../dom';
import { rateOf, voiceFor, voicePrefs } from '../voice/prefs';
import { normal, ownWay, saidAtFirst, sayAsFor, setSayAs } from '../voice/sayas';
import { play, synth, unlock, type Playing } from '../voice/speaker';
import { endingAt, runAt, wordWithin } from '../voice/tapped';
import { PLAY, STOP } from './icons';
import { CloseDots, DotIcon } from './parts';
import { REST_MS, TIP_MS, TipBox, type Tip } from './Tip';

/*
 * Saying a word the reader's way. Tap a word while a voice reads, or select a few: it pauses, and
 * a small card by them asks how they should sound. Preview says the new spelling in the voice that
 * was reading; Save keeps it (voice/sayas.ts). Either way the voice carries on from its sentence.
 *
 * So it's found: over a word the pointer becomes a hand, and resting on one says what a click does.
 * A touch screen is told as the voice starts, its first few times.
 */

interface Props {
  narration: { playing: boolean; hush: () => void; resume: () => void; voiceLang: () => Lang };
  /** The reader's positioned area, which the card is placed in. */
  body: RefObject<HTMLDivElement | null>;
}

interface Picked {
  text: string;
  /** The selection's centre and edges, in the reader's area. */
  x: number;
  top: number;
  bottom: number;
  /** Selected with a mouse: the field takes the keyboard straight away. */
  mouse: boolean;
  /** A tapped word, lit while the card asks about it (a selection shows itself). */
  word?: Range;
}

/** What's around the words: a letter or digit starts them, and one or a mark on one (Hindi's vowels) ends them. */
const ENDS = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu;

/** The ending of a name, with its hyphen ("-san"), if that's all a range has: picked with its hyphen or not. */
function endingIn(range: Range): string | null {
  const block = blockOf(range.commonAncestorContainer);
  if (!block) return null;
  const raw = range.toString();
  const letters = raw.replace(ENDS, '');
  const start = offsetIn(block, range.startContainer, range.startOffset) + raw.indexOf(letters);
  const text = block.textContent ?? '';
  const ending = endingAt(text, start);
  if (!ending || start !== ending[0] + 1 || start + letters.length !== ending[1]) return null;
  return text.slice(...ending);
}

/** Some of the book's text to ask about, if it's a word or a few within one paragraph. */
function asking(range: Range, area: HTMLElement, mouse: boolean): Picked | null {
  const node = range.commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el?.closest('.fv-flow')) return null;
  const raw = range.toString().trim();
  if (/\n/.test(raw)) return null;
  const text = endingIn(range) ?? raw.replace(ENDS, '').replace(/\s+/g, ' ');
  if (!text || text.length > SAY_AS.textChars || !/\p{L}/u.test(text)) return null;
  const box = range.getBoundingClientRect();
  const a = area.getBoundingClientRect();
  return { text, x: box.left + box.width / 2 - a.left, top: box.top - a.top, bottom: box.bottom - a.top, mouse };
}

/** The selection, if it's something to ask about. */
function picked(area: HTMLElement, mouse: boolean): Picked | null {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  return asking(sel.getRangeAt(0), area, mouse);
}

/** How far beside a word still counts as on it, in px. */
const NEAR = 3;

/** Whether a point is on a range of text, or within `near` of it. */
function isOn(range: Range | null, x: number, y: number, near: number): boolean {
  if (!range) return false;
  return Array.from(range.getClientRects()).some((q) => x >= q.left - near && x <= q.right + near && y >= q.top - near && y <= q.bottom + near);
}

/** The word at a point on the page, if the point is on it. */
function wordAt(x: number, y: number): Range | null {
  const hit = caretAt(x, y);
  const node = hit?.node;
  const block = node && blockOf(node);
  if (!block || !(node instanceof Text)) return null;
  // The caret stands before the letter tapped, or after it when its far half was.
  let at = hit.offset;
  const from = offsetIn(block, node, 0);
  if (at > 0 && isOn(rangeOf(block, from + at - 1, from + at), x, y, 0)) at--;
  // An ending is looked for in the whole block: a name in italics is another node.
  const ending = endingAt(block.textContent ?? '', from + at);
  const endingRange = ending && rangeOf(block, ...ending);
  if (isOn(endingRange, x, y, NEAR)) return endingRange;
  const run = runAt(node.data, at);
  // The caret finds the nearest letter even from the blank end of a line: only the word itself counts.
  if (!run || !isOn(rangeOf(block, from + run[0], from + run[1]), x, y, NEAR)) return null;
  const [start, end] = wordWithin(node.data, run, at);
  return rangeOf(block, from + start, from + end);
}

type Highlights = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;

/** Times a touch screen is told, and for how long. */
const TOLD = 'breader.sayas-told.v1';
const TELL = 3;
const TELL_MS = 4000;

/** Lights the word being asked about, or nothing. */
function mark(word: Range | undefined) {
  if (!highlights) return;
  if (!word) { highlights.delete('say-as'); return; }
  const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
  highlights.set('say-as', new H(word));
}

export function SayAs({ narration, body }: Props) {
  const [open, setOpen] = useState<Picked | null>(null);
  const { playing } = narration;
  const actions = useRef(narration);
  actions.current = narration;

  // While a voice reads, a tap on a word, or a selection that settles (the mouse let go, or
  // handles left alone on a touch screen), pauses it and asks.
  useEffect(() => {
    const area = body.current;
    if (!playing || !area) return;
    let timer = 0;
    let down = false;
    let mouse = false;
    const ask = (p: Picked) => {
      window.clearTimeout(timer);
      actions.current.hush();
      setOpen(p);
    };
    const check = () => {
      const p = !down ? picked(area, mouse) : null;
      if (p) ask(p);
    };
    const later = (ms: number) => { window.clearTimeout(timer); timer = window.setTimeout(check, ms); };
    const onChange = () => later(600);
    const onDown = (e: PointerEvent) => { mouse = e.pointerType === 'mouse'; down = mouse; };
    const onUp = (e: PointerEvent) => { if (e.pointerType === 'mouse') { down = false; later(80); } };
    // After the reader's own capture (a swipe's click never gets here), before its tap that wakes
    // the controls, which this one takes.
    const onTap = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const t = e.target as Element;
      if (!t.closest('.fv-flow') || t.closest('a, button, input, select, textarea')) return;
      // Letting go of a selection clicks too: that's the selection's to ask about.
      if (document.getSelection()?.isCollapsed === false) return;
      const word = wordAt(e.clientX, e.clientY);
      const p = word && asking(word, area, mouse);
      if (!p) return;
      e.preventDefault();
      ask({ ...p, word });
    };
    document.addEventListener('selectionchange', onChange);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    area.addEventListener('click', onTap);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onChange);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      area.removeEventListener('click', onTap);
    };
  }, [playing, body]);

  useEffect(() => {
    mark(open?.word);
    return () => mark(undefined);
  }, [open]);

  // The hand over words, and the tip: after resting on one, or for touch, as the voice starts.
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    const area = body.current;
    if (!playing || !area) return;
    let rest = 0;
    let gone = 0;
    let n = 0;
    /** The word the pointer is on, and whether its tip has been shown. */
    let on: { node: Node; at: number; told: boolean } | null = null;
    const hide = () => { window.clearTimeout(rest); window.clearTimeout(gone); setTip(null); };
    const show = (t: Omit<Tip, 'id'>, ms: number) => {
      setTip({ ...t, id: ++n });
      window.clearTimeout(gone);
      gone = window.setTimeout(() => setTip(null), ms);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const t = e.target as Element;
      const word = t.closest('.fv-flow') && !t.closest('a, button') ? wordAt(e.clientX, e.clientY) : null;
      area.classList.toggle('is-word', !!word);
      if (!word) { on = null; hide(); return; }
      if (on?.node === word.startContainer && on.at === word.startOffset) {
        // Resting again on a word already told about: once is enough.
        if (on.told) return;
      } else {
        on = { node: word.startContainer, at: word.startOffset, told: false };
        hide();
      }
      window.clearTimeout(rest);
      const a = area.getBoundingClientRect();
      const x = e.clientX - a.left;
      const y = e.clientY - a.top;
      const here = on;
      rest = window.setTimeout(() => { here.told = true; show({ x, y, touch: false, text: 'Click to change how it sounds' }, TIP_MS); }, REST_MS);
    };
    const onLeave = () => { on = null; area.classList.remove('is-word'); hide(); };
    area.addEventListener('pointermove', onMove);
    area.addEventListener('pointerleave', onLeave);
    area.addEventListener('pointerdown', hide);
    // A PDF's own pages are pictures: their words can't be tapped for it.
    const words = area.querySelector('.fv-flow');
    if (words && matchMedia('(hover: none)').matches) {
      const told = readLocal<number>(TOLD, 0);
      if (told < TELL) {
        writeLocal(TOLD, told + 1);
        show({ x: 0, y: 0, touch: true, text: 'Tap a word to change how it sounds' }, TELL_MS);
      }
    }
    return () => {
      area.removeEventListener('pointermove', onMove);
      area.removeEventListener('pointerleave', onLeave);
      area.removeEventListener('pointerdown', hide);
      onLeave();
    };
  }, [playing, body]);

  // Play pressed while it asks: the question goes.
  useEffect(() => { if (playing) setOpen(null); }, [playing]);

  const done = (say: string | null) => {
    if (open && say !== null) setSayAs(open.text, say, saidAtFirst(open.text, narration.voiceLang()));
    setOpen(null);
    document.getSelection()?.removeAllRanges();
    actions.current.resume();
  };

  return (
    <>
      {open && <div className="i3-scrim" onClick={() => done(null)} />}
      <AnimatePresence>
        {open && <Card key={`${open.text}@${open.top}`} at={open} area={body} lang={narration.voiceLang()} onDone={done} />}
        {tip && !open && <TipBox key={tip.id} tip={tip} area={body} />}
      </AnimatePresence>
    </>
  );
}

const GAP = 10;
const EDGE = 12;

function Card({ at, area, lang, onDone }: { at: Picked; area: RefObject<HTMLDivElement | null>; lang: Lang; onDone: (say: string | null) => void }) {
  const [say, setSay] = useState(() => sayAsFor(at.text) ?? saidAtFirst(at.text, lang));
  const [hearing, setHearing] = useState<'making' | 'playing' | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // On its way out, it takes no taps (Instrument's drops do the same).
  const present = useIsPresent();
  /** The preview being made or said; a new one (or none) bumps gen. */
  const sound = useRef<{ gen: number; player: Playing | null }>({ gen: 0, player: null });

  // Under the selection, or over it when there's no room below; never past the reader's edges.
  useLayoutEffect(() => {
    const el = ref.current;
    const a = area.current;
    if (!el || !a) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const above = at.bottom + GAP + h > a.clientHeight - EDGE && at.top - GAP - h >= EDGE;
    setPos({
      left: Math.max(EDGE, Math.min(a.clientWidth - w - EDGE, at.x - w / 2)),
      top: above ? at.top - GAP - h : Math.min(at.bottom + GAP, a.clientHeight - h - EDGE),
      above,
    });
  }, [at, area]);

  // Once placed (a hidden field can't take the focus). A touch screen's keyboard waits for a tap in it.
  const placed = !!pos;
  useEffect(() => { if (placed && at.mouse) input.current?.select(); }, [placed, at.mouse]);
  useEffect(() => {
    const s = sound.current;
    return () => { s.gen++; s.player?.stop(); };
  }, []);

  const hush = () => {
    const s = sound.current;
    s.gen++;
    s.player?.stop();
    s.player = null;
    setHearing(null);
  };

  const preview = async () => {
    if (hearing) { hush(); return; }
    let words = say.trim();
    // Another way than its first is the reader's own, never taken for a name.
    if (normal(words) !== normal(saidAtFirst(at.text, lang))) words = ownWay(words, lang);
    if (!words) return;
    // Sound can only start in the tap itself.
    unlock();
    const s = sound.current;
    const g = ++s.gen;
    setHearing('making');
    try {
      const p = voicePrefs();
      const clip = await synth(voiceFor(lang), words);
      if (g !== s.gen) return;
      const now = play(clip, 1, rateOf(p, lang));
      s.player = now;
      setHearing('playing');
      await now.done;
    } catch (e) {
      console.warn('The preview couldn’t be said:', e);
    }
    if (g === s.gen) { s.player = null; setHearing(null); }
  };

  const save = () => { hush(); onDone(say); };
  const cancel = () => { hush(); onDone(null); };

  // Escape, wherever the focus is, closes the card rather than the book (Reader goes back to the
  // library on it).
  const esc = useRef(cancel);
  esc.current = cancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      esc.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <motion.div
      ref={ref}
      className="sa"
      data-panel
      role="dialog"
      aria-label={`How to say ${at.text}`}
      style={pos ? { left: pos.left, top: pos.top, pointerEvents: present ? undefined : 'none' } : { visibility: 'hidden' }}
      initial={{ opacity: 0, y: pos?.above ? 6 : -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: pos?.above ? 6 : -6 }}
      transition={springs.snappy}
    >
      <CloseDots onClick={cancel} />
      <p className="sa-q">Say it as</p>
      <p className="sa-word">{at.text}</p>
      <div className="sa-say">
        <input
          ref={input}
          className="vs-input"
          value={say}
          maxLength={SAY_AS.sayChars}
          onChange={(e) => { setSay(e.target.value); if (hearing) hush(); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-label="Say it as"
        />
        <button type="button" className={`sa-hear${hearing ? ` is-${hearing}` : ''}`} onClick={() => void preview()} disabled={!say.trim()} aria-pressed={!!hearing}>
          <DotIcon rows={hearing === 'playing' ? STOP : PLAY} />
          <span>Preview</span>
        </button>
      </div>
      <div className="sa-go">
        <button type="button" className="vs-go is-quiet" onClick={cancel}>Cancel</button>
        <button type="button" className="vs-go" onClick={save}>Save</button>
      </div>
    </motion.div>
  );
}
