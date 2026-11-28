import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { BookRecord } from '../../books/types';
import { saveFile } from '../../books/exportManga';
import { Modal } from '../../components/Modal';
import { Choice, Step } from '../../components/Steps';
import { DotIcon } from '../reader/chrome/parts';
import { BACK, ON, PAUSE, PLAY } from '../reader/chrome/icons';
import { voiceByKey } from '../reader/voice/catalog';
import { audiobookVoice, handheld } from '../reader/voice/prefs';
import { LANG_CHOICES, OTHER, pickedLang, setPickedLang, speaksNow } from '../reader/voice/lang';
import { measure, setMode, useSpeed, type Mode } from './speed';
import {
  AskLanguage, chaptersMade, exportMp3, lengthOf, listenable, MAKER, megabytes, minutes, pause, remove, sizeOf, start,
  timeToMake, useAudiobook, useStage, type Engine, type Made,
} from './audiobooks';
import { ENGINES } from './made';
import { useAudiobookKeys } from './keys';
import * as player from './player';
import type { Elements } from '../../lib/elements';

/*
 * A book's audiobook dialog, opened from its card's button (Audiobook.tsx). Not made yet, it shows
 * the voice it's made in and asks how fast to make it on this device; while it's made, how far it's got, and once
 * its first chapter is made, it plays what's made while the rest is.
 */

const NAME: Record<Engine, string> = { phonon: 'Phonon', piper: 'Piper', kokoro: 'Kokoro' };

type Book = BookRecord;

/** Removes it in one click; it's red as a warning from the start. */
function RemoveButton({ id, engine }: { id: string; engine: Engine }) {
  const [going, setGoing] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-danger"
      disabled={going}
      onClick={() => {
        setGoing(true);
        const p = player.now();
        if (p.id === id && p.engine === engine) { player.close(); player.setHeard(null); }
        void remove(id, engine).finally(() => setGoing(false));
      }}
    >
      {going ? 'Removing…' : 'Remove'}
    </button>
  );
}

/* The dialog */

type View = { kind: 'make'; engine?: Engine } | { kind: 'progress'; engine: Engine } | { kind: 'player'; engine: Engine };

export function AudiobookDialog({ book, listen: listenIn, onClose }: { book: Book; listen?: Engine; onClose: () => void }) {
  const ab = useAudiobook(book.id);
  // Picked once, as it opens: it never moves on by itself while it's open.
  const [asked, setView] = useState<View | null>(() => (listenIn ? { kind: 'player', engine: listenIn } : null));

  // Those that can be listened to, made ones first; and those still on their first chapter.
  const hear = ENGINES.filter((e) => listenable(ab?.[e])).sort((a, b) => Number(ab![b]!.state === 'ready') - Number(ab![a]!.state === 'ready'));
  const busy = ENGINES.filter((e) => ab?.[e] && !listenable(ab[e]));
  const listen = (): View => (hear.length ? { kind: 'player', engine: hear[0] } : busy.length ? { kind: 'progress', engine: busy[0] } : { kind: 'make' });
  const [first] = useState(listen);
  let view: View = asked ?? first;
  // Removed: what's left.
  if (view.kind !== 'make' && !ab?.[view.engine]) view = listen();
  if (view.kind === 'player' && !listenable(ab?.[view.engine])) view = { kind: 'progress', engine: view.engine };
  const back = hear.length ? () => setView({ kind: 'player', engine: hear[0] }) : undefined;
  const carryOn = (engine: Engine) => () => setView({ kind: 'make', engine });
  const toOther = (engine: Engine) => setView(ab?.[engine] ? { kind: 'progress', engine } : { kind: 'make', engine });

  return (
    <Modal title="Audiobook" onClose={onClose} width={520} className="ab is-centered">
      <p className="ab-book"><span>{book.title}</span>{book.author ? <span>{` · ${book.author}`}</span> : null}</p>
      {view.kind === 'make' && (
        <MakeView book={book} fixed={view.engine} ab={ab} onStarted={(engine) => setView({ kind: 'progress', engine })} onBack={back} />
      )}
      {view.kind === 'progress' && (
        <div className="ab-progress">
          <p className="ab-now"><b>{NAME[view.engine]}</b><span>{` · ${voiceByKey(ab![view.engine]!.voice)?.name ?? 'its voice'}`}</span></p>
          <Making
            book={book}
            engine={view.engine}
            m={ab![view.engine]!}
            first
            onCarryOn={carryOn(view.engine)}
            lead={listenable(ab![view.engine]) && <button type="button" className="btn btn-primary is-wide" onClick={() => setView({ kind: 'player', engine: (view as { engine: Engine }).engine })}>{ab![view.engine]!.state === 'ready' ? 'Listen' : 'Play what’s made'}</button>}
          >
            {!listenable(ab![view.engine]) && back && <button type="button" className="btn btn-ghost" onClick={back}>Back</button>}
            <AddMaker engine={view.engine} ab={ab!} onOther={toOther} />
          </Making>
        </div>
      )}
      {view.kind === 'player' && (
        <PlayerView
          book={book}
          engine={view.engine}
          ab={ab!}
          hear={hear}
          onEngine={(engine) => setView({ kind: 'player', engine })}
          onOther={toOther}
          onCarryOn={carryOn(view.engine)}
        />
      )}
    </Modal>
  );
}

function MakeView({ book, fixed, ab, onStarted, onBack }: {
  book: Book;
  /** Carrying on with this one. */
  fixed?: Engine;
  ab: Partial<Record<Engine, Made>> | undefined;
  onStarted: (e: Engine) => void;
  onBack?: () => void;
}) {
  const engine = fixed ?? MAKER;
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const stage = useStage(book.id, engine);
  const { mode } = useSpeed();
  useEffect(() => { void measure(); }, []);

  const m = ab?.[engine];
  const words = m?.words ?? book.words ?? 0;
  const left = m ? 1 - m.done / m.total : 1;
  // A new one's voice: the reader's pick in the book's language, once that's known.
  const speaks = speaksNow(book);
  // A book whose language can't be told asks it, kept on this device (voice/lang.ts).
  const [asking, setAsking] = useState(!m && speaks.kind === 'ask');
  const [picked, setPicked] = useState(() => pickedLang(book.id));
  const pickLang = (code: string) => {
    setPickedLang(book.id, code);
    setPicked(code);
    if (code === OTHER) setError('Language not supported yet by Breader.');
    else setError(null);
  };
  let voice = m ? voiceByKey(m.voice) : undefined;
  if (!m && speaks.kind === 'voices') voice = audiobookVoice(speaks.lang);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  // Its size, after the voice's name once the voice is known.
  let size = megabytes(sizeOf(words));
  if (voice) size = ` · ${size}`;
  // Off while it starts, and while asking until a language Breader reads is picked.
  let ready = !starting;
  if (asking && !picked) ready = false;
  if (asking && picked === OTHER) ready = false;
  const est = (md: Mode) => `~${minutes(timeToMake(words * left, engine, md))}`;
  const phone = handheld();

  const go = async () => {
    setStarting(true);
    setError(null);
    try {
      await start(book, engine, () => open.current);
      onStarted(engine);
    } catch (e) {
      if (e instanceof AskLanguage) setAsking(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="ab-make">
      {m ? (
        <p className="ab-now"><b>{voice?.name ?? 'Its voice'}</b><span>{` · carries on from ${Math.round((1 - left) * 100)}%`}</span></p>
      ) : (
        <p className="ab-now">{voice && <b>{voice.name}</b>}<span>{size}</span></p>
      )}
      <Step n={1} title="Speed">
        <Choice on={mode === 'max'} name="Maximum" line={`${est('max')} · uses the whole ${phone ? 'phone' : 'computer'}`} onPick={() => setMode('max')} />
        <Choice on={mode === 'min'} name="Minimal" line={`${est('min')} · leaves room for other apps`} onPick={() => setMode('min')} />
      </Step>
      {asking && (
        <Step n={2} title="Language" className="ab-langs">
          {LANG_CHOICES.map((c) => <Choice key={c.code} on={picked === c.code} name={c.name} onPick={() => pickLang(c.code)} />)}
        </Step>
      )}
      {error && <p className="ab-error" role="alert">{error}</p>}
      <div className="ab-actions">
        <button type="button" className="btn btn-primary ab-go is-wide" disabled={!ready} onClick={() => void go()}>
          {starting ? (stage ?? 'Starting…') : m ? 'Carry on' : 'Download as audiobook'}
        </button>
        {onBack && <button type="button" className="btn btn-ghost" onClick={onBack}>Back</button>}
      </div>
      <p className="ab-note">Made on this device while Breader is open, and kept in this browser until you export it; clearing site data removes it.</p>
    </div>
  );
}

/** How far it's got, with pause or carry on: alone before its first chapter is made, under the player after. */
function Making({ book, engine, m, first, onCarryOn, lead, children }: {
  book: Book;
  engine: Engine;
  m: Made;
  first?: boolean;
  onCarryOn: () => void;
  /** The main button, on a line of its own above the others. */
  lead?: Elements;
  /** More buttons, before Remove. */
  children?: Elements;
}) {
  const stage = useStage(book.id, engine);
  const p = m.done / m.total;
  const chapters = m.chapters.length;
  const made = chaptersMade(m);
  useSpeed();
  const togo = (parts: number) => `~${minutes(timeToMake((m.words * Math.max(0, parts)) / m.total, engine, m.mode))}`;
  const firstEnd = m.chapters[1]?.from ?? m.total;
  // Piper's and Kokoro's voices are gone (ADR 0005): one of theirs plays, but is never made further.
  let step: ReactNode = null;
  if (m.state === 'making') {
    step = <button type="button" className="btn btn-quiet" onClick={() => void pause(book.id, engine)}>Pause</button>;
  } else if (m.state !== 'ready' && engine === MAKER) {
    step = <button type="button" className="btn btn-primary" onClick={onCarryOn}>Carry on</button>;
  }
  let line: string;
  if (m.state === 'making') {
    if (stage) line = stage;
    else if (first && made === 0 && chapters > 1) line = `Chapter 1 in ${togo(firstEnd - m.done)}: listen then, or wait for the whole book`;
    else if (chapters > 1) line = `${made} of ${chapters} chapters made · the rest in ${togo(m.total - m.done)}`;
    else line = `${Math.round(p * 100)}% · ready in ${togo(m.total - m.done)}`;
  } else if (m.state === 'paused') {
    line = m.error ?? (chapters > 1 ? `Paused · ${made} of ${chapters} chapters made` : `Paused at ${Math.round(p * 100)}%`);
  } else if (m.state === 'ready') {
    line = 'All made';
  } else {
    line = m.error ?? 'It stopped.';
  }
  return (
    <div className="ab-making">
      <div className={`ab-meter${m.state === 'making' ? ' is-moving' : ''}`} role="progressbar" aria-label="Made" aria-valuenow={Math.round(p * 100)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${Math.max(1, p * 100)}%` }} />
      </div>
      <p className={`ab-line${m.state === 'failed' ? ' is-bad' : ''}`}>{line}</p>
      <div className="ab-actions">
        {lead}
        {step}
        {children}
        <RemoveButton id={book.id} engine={engine} />
      </div>
    </div>
  );
}

/** One made with Piper or Kokoro: making it again with Phonon, or how far that's got. */
function AddMaker({ engine, ab, onOther }: { engine: Engine; ab: Partial<Record<Engine, Made>>; onOther: (e: Engine) => void }) {
  const made = ab[MAKER];
  if (engine === MAKER || made?.state === 'ready') return null;
  let label = `Add ${NAME[MAKER]}`;
  if (made) label = `${NAME[MAKER]} ${Math.round((made.done / made.total) * 100)}%`;
  return <button type="button" className="btn btn-ghost" onClick={() => onOther(MAKER)}>{label}</button>;
}

function PlayerView({ book, engine, ab, hear, onEngine, onOther, onCarryOn }: {
  book: Book;
  engine: Engine;
  ab: Partial<Record<Engine, Made>>;
  /** The voices it can be listened to in. */
  hear: Engine[];
  onEngine: (e: Engine) => void;
  onOther: (e: Engine) => void;
  onCarryOn: () => void;
}) {
  const m = ab[engine]!;
  const p = player.usePlayer();
  const [saving, setSaving] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { player.open(book.id, engine, { title: book.title, author: book.author }); player.setHeard(book); }, [book, engine]);
  useAudiobookKeys(true);

  const mine = p.id === book.id && p.engine === engine;
  const at = mine ? p.at : m.at;
  const playing = mine && p.playing;
  const waiting = mine && p.waiting;
  const ready = m.state === 'ready';
  const chapter = [...m.chapters].reverse().find((c) => c.from <= at);
  const left = lengthOf(m.words) * (1 - at / m.total);
  const end = Math.max(1, m.total - 1);
  const otherButton = <AddMaker engine={engine} ab={ab} onOther={onOther} />;

  const save = async () => {
    setError(null);
    setSaving(0);
    try {
      saveFile(await exportMp3(book, engine, (n, of) => setSaving(n / of)));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="ab-player">
      {hear.length > 1 && (
        <div className="ab-tabs" role="tablist" aria-label="Voice">
          {hear.map((e) => (
            <button key={e} type="button" role="tab" aria-selected={e === engine} className={e === engine ? 'is-on' : ''} onClick={() => { player.close(); onEngine(e); }}>{NAME[e]}</button>
          ))}
        </div>
      )}
      <p className="ab-chapter">{chapter?.title ?? book.title}</p>
      <p className="ab-line">{waiting ? 'Waiting for the next paragraph to be made…' : `Paragraph ${at + 1} of ${m.total} · ~${minutes(left)} left · ${NAME[engine]}`}</p>
      <input
        type="range"
        className="ab-bar"
        min={0}
        max={end}
        value={at}
        aria-label="Paragraph"
        style={{ '--p': `${(at / end) * 100}%`, '--m': `${(Math.max(0, m.done - 1) / end) * 100}%` } as CSSProperties}
        onChange={(e) => void player.seek(Number(e.target.value))}
      />
      <div className="ab-transport">
        <button type="button" className="ab-skip" aria-label="Back a paragraph" disabled={at === 0} onClick={() => void player.step(-1)}><DotIcon rows={BACK} /></button>
        <button type="button" className="ab-play" disabled={waiting} onClick={() => void (playing ? player.pause() : player.play())}>
          <DotIcon rows={playing ? PAUSE : PLAY} />
          <span>{playing ? 'Pause' : waiting ? 'Waiting…' : at === 0 ? 'Start audiobook' : 'Resume'}</span>
        </button>
        <button type="button" className="ab-skip" aria-label="On a paragraph" disabled={at >= m.done - 1} onClick={() => void player.step(1)}><DotIcon rows={ON} /></button>
      </div>
      {!ready && <Making book={book} engine={engine} m={m} onCarryOn={onCarryOn}>{otherButton}</Making>}
      {error && <p className="ab-error" role="alert">{error}</p>}
      {ready && (
        <div className="ab-actions">
          <button type="button" className="btn btn-quiet" disabled={saving !== null} onClick={() => void save()}>
            {saving !== null ? `Export ${Math.round(saving * 100)}%` : 'Export MP3'}
          </button>
          {otherButton}
          <RemoveButton id={book.id} engine={engine} />
        </div>
      )}
      <p className="ab-note">
        {ready ? `${megabytes(m.bytes / 1e6)} · in this browser only. Export the MP3 to keep it for good.` : 'Export the MP3 once it’s all made.'}
      </p>
    </div>
  );
}
