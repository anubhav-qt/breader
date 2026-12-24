import { useRef, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AI_PHASES, type AiPhase } from '@breader/shared/steps';
import { springs } from '../../lib/springs';
import { CHECK } from '../reader/chrome/icons';
import { DotIcon, Typed } from '../reader/chrome/parts';
import { AI_WHY } from '../../books/ai';
import { colorVars } from '../../data/colors';
import { useRound, type AiDesign } from '../design/round';
import { FEATURE, FEATURE_ICON } from './glyphs';
import { FEATURES, OFF, useMeterLife, type AiFeature, type AiProgress } from './progress';
import { OFFER, phaseState, sentence, stageText, STATE_WORD, STEPS, stepNow, stepText } from './words';
import { Spark } from './Spark';
import './ai.css';

export { Spark };

/*
 * The AI's progress for one book, drawn the way each design of this round draws it (design/round.ts):
 *
 *   A Unlocks    what it unlocks as four tiles, each saying whether it's ready
 *   B Dot meter  one row of square dots across its four passes, like the book's progress; once all
 *                read, a wave across it says so, once, and at the next move of the pointer it goes.
 *                Under it, the major steps, as the admin page draws them, till they're all done
 *   C Glyph      a spark that beats while it reads and lights in the book's colour when done
 *   D Steps      its passes as a list of steps, ticked off as they finish
 *   E Note       a sentence or two, typed in, saying where it is and what comes next
 */

/** A: what it unlocks, one tile each, with where each one is. */
export function Tiles({ p, compact = false }: { p: AiProgress; compact?: boolean }) {
  return (
    <ul className={`ai-tiles${compact ? ' is-compact' : ''}`}>
      {FEATURES.map((f) => {
        const state = p.stage === 'off' ? 'off' : p.features[f];
        let word = 'Unlocks';
        if (state !== 'off') word = STATE_WORD[state];
        return (
          <li key={f} className={`ai-tile is-${state}`}>
            <span className="ai-tile-i"><DotIcon rows={FEATURE_ICON[f]} /></span>
            <span className="ai-tile-t">
              <b>{FEATURE[f].name}</b>
              {!compact && <span className="ai-tile-a">{FEATURE[f].about}</span>}
            </span>
            <span className="ai-tile-s">{state === 'ready' && <DotIcon rows={CHECK} />}<span>{word}</span></span>
          </li>
        );
      })}
    </ul>
  );
}

/** How many dots each pass gets in the meter, by how long it takes. */
const METER: Record<AiPhase, number> = { cast: 3, marks: 12, music: 6, notes: 7 };
const METER_NAMES: Record<AiPhase, string> = { cast: 'Cast', marks: 'Voices', music: 'Music', notes: 'Notes' };

/**
 * B: one row of dots over its four passes, each lit as far as it's got, the dot it's on blinking. Two
 * passes can be going at once. A book all read has a wave run across it, until the pointer moves; then it goes for good (useMeterLife).
 */
export function Meter({ p, book, labels = true }: { p: AiProgress; book?: string; labels?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const life = useMeterLife(book, p.stage, ref);
  const dots: string[] = [];
  for (const phase of AI_PHASES) {
    const lit = Math.floor(p.phases[phase] * METER[phase]);
    const making = phaseState(p, phase) === 'making';
    for (let i = 0; i < METER[phase]; i++) {
      let cls = '';
      if (i < lit) cls = 'is-read';
      else if (i === lit && making) cls = 'is-now';
      if (i === 0 && phase !== 'cast') cls += ' is-split';
      dots.push(cls);
    }
  }
  // Each name under its pass's dots, and never narrower than itself.
  const columns = AI_PHASES.map((ph) => `minmax(max-content, ${METER[ph]}fr)`).join(' ');
  return (
    <AnimatePresence initial={false}>
      {life !== 'gone' && (
        <motion.div
          key="meter"
          ref={ref}
          className={`ai-meter is-${p.stage}${life === 'wave' ? ' is-wave' : ''}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={p.percent}
          aria-label="How far the AI has read"
          exit={{ opacity: 0, height: 0 }}
          transition={springs.snappy}
        >
          <span className="ai-meter-dots" aria-hidden="true">
            {dots.map((cls, k) => <i key={k} className={cls} style={{ '--i': k } as CSSProperties} />)}
          </span>
          {labels && (
            <span className="ai-meter-names" style={{ gridTemplateColumns: columns } as CSSProperties} aria-hidden="true">
              {AI_PHASES.map((ph) => <span key={ph} className={`is-${phaseState(p, ph)}`}>{METER_NAMES[ph]}</span>)}
            </span>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** B, under the meter: the major steps, as the admin page draws them (admin/Marker.tsx). All done, they go. */
export function MajorSteps({ p }: { p: AiProgress }) {
  return (
    <AnimatePresence initial={false}>
      {p.stage !== 'done' && (
        <motion.ol key="steps" className="ai-major" exit={{ opacity: 0, height: 0 }} transition={springs.snappy}>
          {p.steps.map((s) => {
            let current: 'step' | undefined;
            if (s.state === 'now') current = 'step';
            return (
              <li key={s.id} className={`is-${s.state}`} aria-current={current}>
                <i aria-hidden="true" />
                <b>{s.name}</b>
                {s.of !== undefined && <span>{`${s.parts}/${s.of}`}</span>}
                {s.state === 'done' && <span className="sr-only">Done</span>}
              </li>
            );
          })}
        </motion.ol>
      )}
    </AnimatePresence>
  );
}

/** D: the passes as steps, each with what it unlocks; the one it's on says how far. */
export function Steps({ p }: { p: AiProgress }) {
  const step = stepNow(p);
  return (
    <ol className="ai-steps">
      {STEPS.map((s, i) => {
        const state = phaseState(p, s.phase);
        let mark = <span className="ai-step-n">{i + 1}</span>;
        if (state === 'ready') mark = <span className="ai-step-n"><DotIcon rows={CHECK} /></span>;
        return (
          <li key={s.phase} className={`ai-step is-${state}`}>
            {mark}
            <span className="ai-step-t">
              <b>{s.name}</b>
              {step?.phase === s.phase && <span className="ai-step-now">{stepText(step)}</span>}
              {s.unlocks.length > 0 && (
                <span className="ai-step-u">
                  {s.unlocks.map((f) => (
                    <span key={f} className={`ai-chip is-${p.stage === 'off' ? 'off' : p.features[f]}`}>
                      <DotIcon rows={FEATURE_ICON[f]} />
                      <span>{FEATURE[f].name}</span>
                    </span>
                  ))}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** E: a sentence or two, typed in afresh whenever it changes. */
export function Note({ p }: { p: AiProgress }) {
  return <p className="ai-note"><Typed text={sentence(p)} /></p>;
}

/** Where it is, in a word or two, with the spark: the line above the bigger designs. */
export function StageLine({ p }: { p: AiProgress }) {
  return (
    <span className={`ai-stage is-${p.stage}`}>
      <Spark p={p} />
      <span>{stageText(p)}</span>
    </span>
  );
}

/**
 * The whole status, as the design picked draws it. `compact`: the reader's sheet, with less room.
 * `book`: whose it is, for the meter to go once it has said it's done.
 */
export function Status({ p, design, book, compact = false }: { p: AiProgress; design: AiDesign; book?: string; compact?: boolean }) {
  if (design === 'A') {
    return (
      <div className="ai-status">
        {p.stage !== 'off' && <StageLine p={p} />}
        <Tiles p={p} compact={compact} />
      </div>
    );
  }
  if (design === 'B') {
    return (
      <div className="ai-status">
        <StageLine p={p} />
        <Meter p={p} book={book} />
        <MajorSteps p={p} />
      </div>
    );
  }
  if (design === 'C') {
    return (
      <div className="ai-status">
        <StageLine p={p} />
        <ul className="ai-list">
          {FEATURES.map((f) => <FeatureRow key={f} f={f} p={p} />)}
        </ul>
      </div>
    );
  }
  if (design === 'D') {
    return (
      <div className="ai-status">
        <StageLine p={p} />
        <Steps p={p} />
      </div>
    );
  }
  return (
    <div className="ai-status">
      <Note p={p} />
    </div>
  );
}

function FeatureRow({ f, p }: { f: AiFeature; p: AiProgress }) {
  const state = p.stage === 'off' ? 'off' : p.features[f];
  let word = 'Off';
  if (state !== 'off') word = STATE_WORD[state];
  return (
    <li className={`ai-row is-${state}`}>
      <DotIcon rows={FEATURE_ICON[f]} />
      <span>{FEATURE[f].name}</span>
      <em>{word}</em>
    </li>
  );
}

/**
 * The AI switch where a book is added or edited, with what it unlocks drawn by the design picked,
 * and once on, how far it's got. `locked`: on for good, as an edited book's is once said yes to.
 */
export function AiSwitch({ id, label, why, on, locked = false, p, book, style, compact = false, onChange }: {
  id: string;
  /** The book's id, once it's in the library. */
  book?: string;
  /** The reader's sheet, with less room. */
  compact?: boolean;
  style?: CSSProperties;
  label: string;
  /** A small line under it all: what saying yes means, before it's said. */
  why?: string;
  on: boolean;
  locked?: boolean;
  /** A book already in the library: its progress, asked again while this shows. Adding one has none. */
  p?: AiProgress;
  onChange: (on: boolean) => void;
}) {
  const { ai } = useRound();
  const shown = p ?? OFF;
  const offer = !on || !p;
  return (
    <div className={`ai ai-switch is-${ai}${on ? ' is-on' : ''}`} style={style}>
      <div className="ai-head">
        {ai === 'C' && <Spark p={on ? shown : { ...shown, stage: 'off' }} className="is-big" />}
        <span className="ai-label" id={`${id}-l`}>{label}</span>
        <button type="button" className="switch" role="switch" aria-checked={on} aria-labelledby={`${id}-l`} aria-describedby={why ? `${id}-why` : undefined} disabled={locked} onClick={() => onChange(!on)} />
      </div>
      {offer ? <Offer design={ai} compact={compact} /> : <Status p={shown} design={ai} book={book} compact={compact} />}
      {why && <p className="ai-why" id={`${id}-why`}>{why}</p>}
    </div>
  );
}

/** A book in the library: its switch, on for good once said yes to, and its progress, which the caller follows. */
export function BookAiSwitch({ bookId, color, on, label, why, progress, onTurnOn }: {
  bookId: string;
  color: string;
  on: boolean;
  label: string;
  why?: string;
  progress: AiProgress;
  onTurnOn: () => void;
}) {
  return <AiSwitch id="ep-ai" label={label} why={why} on={on} locked={on} p={progress} book={bookId} style={colorVars(color)} onChange={onTurnOn} />;
}

/** What it unlocks, before it's on: the same parts each design shows once it is, all still to come. */
function Offer({ design, compact = false }: { design: AiDesign; compact?: boolean }) {
  if (design === 'A') return <Tiles p={OFF} compact={compact} />;
  if (design === 'B') return <div className="ai-status"><Meter p={OFF} /></div>;
  if (design === 'C') return <p className="ai-offer">2 voices · Characters · Music · Revisit</p>;
  if (design === 'D') return <Steps p={OFF} />;
  return <p className="ai-note">{OFFER}</p>;
}

/** At the top of the voice sheet: what an AI reading along gives this book, and how far it's got. */
export function SheetAi({ p, book, onAi }: { p: AiProgress; book: string; onAi?: (on: boolean) => void }) {
  const on = p.stage !== 'off';
  if (!on && !onAi) return null;
  let why: string | undefined = AI_WHY;
  if (on) why = undefined;
  return (
    <div className="ai-sheet">
      <AiSwitch
        id="vs-ai"
        label="AI reading along"
        why={why}
        on={on}
        locked={on}
        p={on ? p : undefined}
        book={book}
        compact
        onChange={(v) => onAi?.(v)}
      />
    </div>
  );
}
