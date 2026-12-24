import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AnimatePresence, motion, useIsPresent, type HTMLMotionProps } from 'motion/react';
import { minutesFor } from '../../../lib/format';
import { springs } from '../../../lib/springs';
import { chapterAtFraction, chapterName, pad2, type Chapter } from '../chapters';
import { paceLevel } from '../pacing';
import { SHORTCUTS, namesOf, useBindings, type Shortcut } from '../../keys/bindings';
import { AppearancePanel, ContentsList, ContentsPanel } from '../Panels';
import { pagesShown, pdfShownAs, useSmallScreen } from '../settings';
import { PACE, setVoicePrefs, stepPace, useVoicePrefs } from '../voice/prefs';
import { useCast } from '../voice/cast';
import { level } from '../voice/speaker';
import { AiHeadButton, AiPanel, Spark } from '../../ai/AiStatus';
import { useNowReady } from '../../ai/progress';
import { hintText, readyText } from '../../ai/words';
import { useRound } from '../../design/round';
import type { Paragraph, Sentence } from '../narration';
import type { Found } from '../search';
import type { Asleep } from '../sleep';
import { CAMERA, CHECK, CROSS, GROW, MINUS, PLAY, PLUS, SEARCH, SHRINK, SWATCHES } from './icons';
import { SpeakerChip } from './Cast';
import { useGiveFocusBack, useTakeFocus } from './dropFocus';
import { ChapterLabel, CloseDots, Digits, DotIcon, Typed } from './parts';
import { Notes } from './Notes';
import { madeBy } from '../../../books/remote';
import { RevisitMenu, RevisitWindow, type Scope } from './Revisit';
import { SayAs } from './SayAs';
import { ContentsSearch, SearchPanel, type BookSearch } from './Search';
import { PlayBar } from './PlayBar';
import { HeadTips } from './Tip';
import { VoiceSheet } from './VoiceSheet';
import type { ChromeProps, PanelName } from './types';

// Closed, the clip's two edges meet, so nothing of the drop shows: not even its outline, which sits
// in the band the open clip leaves above it for the shadow.
const DROP_CLOSED = 'inset(-12% -24% 112% -24%)';
const DROP_OPEN = 'inset(-12% -24% -40% -24%)';
// Revisit's drop comes up from the bottom line.
const UP_CLOSED = 'inset(112% -24% -12% -24%)';
const UP_OPEN = 'inset(-40% -24% -12% -24%)';

// What a screen reader calls each drop.
const DROP_NAMES: Record<PanelName, string> = {
  toc: 'Contents',
  look: 'Appearance',
  voice: 'Voices and modes',
  paras: 'Pick a paragraph',
  sleep: 'Did you sleep?',
  find: 'Search the book',
  revisit: 'Revisit',
  recap: 'Revisit',
  keys: 'Keys',
  ai: 'AI reading along',
};

/** A PDF's words can't light up, so its voices have no modes. */
function dropName(panel: PanelName, canLight: boolean): string {
  if (panel === 'voice' && !canLight) return 'Voices';
  return DROP_NAMES[panel];
}

/**
 * The reader's controls. Doto leads: the page's margins are readouts. The line above the text names the
 * chapter and turns into controls under the pointer; the line below is a dot-matrix of the whole
 * book. Pages change with a hard wipe.
 */
export function InstrumentChrome({ book, bookId, title, loc, chapters, current, settings, update, manga, panel, openPanel, canRemove, onBack, onRemove, onGo, onPick, body, narration, immersion, focus, note, search, sleep, revisit, two, music, letAi, aiProgress, transport, onScreenshot }: ChromeProps) {
  const [head, setHead] = useState(false);
  const [foot, setFoot] = useState(false);
  const headRef = useRef<HTMLDivElement>(null);
  const progress = loc?.progress ?? 0;
  // A series from MangaDex credits the group that made each chapter, up top, as it's read.
  const credit = book.kind === 'manga' ? book.remote?.chapters.filter((c) => c.pages > 0)[current] : undefined;
  const pdf = book.kind === 'flow' ? book.pdf : undefined;
  const pdfLook = settings.pdfOwn?.[bookId];
  const pages = pagesShown(book, pdfLook);
  let label = title || book.title;
  if (chapters.length > 1) label = chapterName(chapters, current);
  if (credit) label = credit.groups.length ? `${credit.label} · ${madeBy(credit)}` : credit.label;
  const toggle = (k: PanelName) => openPanel(panel === k ? null : k);
  useGiveFocusBack(!!panel);

  // Play, the voices and Immersive are on the play row over the bottom line (PlayBar.tsx).
  const round = useRound();
  const playRow = !!narration || !!immersion;
  const castReady = aiProgress.features.cast === 'ready';

  // Listening, the dot for where you are becomes a level meter: up to seven dots tall, like a Doto
  // letter, with its neighbours a step behind. Without a voice, it beats at each word lit.
  const footRef = useRef<HTMLDivElement>(null);
  const listening = !!narration?.listening;
  const meter = listening ? 'voice' : immersion?.running ? 'pace' : null;
  useEffect(() => {
    const el = footRef.current;
    if (!meter || !el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const source = meter === 'voice' ? level : paceLevel;
    let raf = 0;
    let lv = 0;
    let step = -1;
    const tick = () => {
      // Up at once, down gently, so it doesn't flicker between words.
      const now = source();
      lv = now > lv ? now : lv * 0.88 + now * 0.12;
      const s = lv < 0.1 ? 0 : lv < 0.3 ? 1 : lv < 0.55 ? 2 : 3;
      if (s !== step) { step = s; el.dataset.lv = String(s); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); delete el.dataset.lv; };
  }, [meter]);

  // Immersive without a voice asks its pace on the bottom line, until one is kept; then it's in the
  // voice sheet, and the line says so for a moment.
  const { paceKept } = useVoicePrefs();
  const setting = !!immersion?.running && !paceKept;
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (!kept) return;
    const t = window.setTimeout(() => setKept(false), 2600);
    return () => window.clearTimeout(t);
  }, [kept]);
  const keep = () => { setVoicePrefs({ paceKept: true }); setKept(true); };
  const choosing = !!immersion?.choosing;
  // Revisit, when the book has notes and anything's been read: past the first screen of it.
  const [scope, setScope] = useState<Scope>('chapter');
  const canRevisit = !!revisit && !!loc && (loc.section > 0 || loc.block > 0);
  const smallScreen = useSmallScreen();
  // Drops opened from the bottom come up from it: Revisit, and with the play row, the voices and the paragraphs.
  let up = panel === 'revisit';
  if (playRow && (panel === 'voice' || panel === 'paras')) up = true;
  // Immersive's questions take the play row: how fast, where to begin, and that the pace was kept.
  let ask: ReactNode = null;
  if (setting) {
    ask = <PaceSetter onKeep={keep} />;
  } else if (immersion && choosing) {
    // Begin, pressed: from the top of the page (or where it paused), or a paragraph by its number.
    ask = (
      <div className="i3-start" role="group" aria-label="Where to begin">
        <button type="button" className="i3-begin" onClick={immersion.begun ? immersion.carryOn : immersion.fromTop}>
          <DotIcon rows={PLAY} />
          <span>{immersion.begun ? 'Continue' : 'From the top'}</span>
        </button>
        <button type="button" className={`i3-para${panel === 'paras' ? ' is-open' : ''}`} onClick={() => toggle('paras')} aria-label="Pick a paragraph" aria-expanded={panel === 'paras'} aria-haspopup="dialog">
          <span>{`¶ ${immersion.nowAt ? pad2(immersion.nowAt) : '--'}`}</span>
          <span className="i3-caret" aria-hidden="true">▾</span>
        </button>
        <button type="button" className="i3-pace-b" onClick={immersion.cancel} aria-label="Not now">
          <DotIcon rows={CROSS} />
        </button>
      </div>
    );
  } else if (kept) {
    ask = <span className="i3-say" role="status"><Typed text="Pace kept." /></span>;
  }

  // What the AI has just made, said for a moment; and in the note design, where it is, on opening and as it moves on.
  const news = useNowReady(bookId, aiProgress);
  const [aiSaid, setAiSaid] = useState<string | null>(null);
  const stageKey = `${aiProgress.stage}.${aiProgress.phase ?? ''}`;
  useEffect(() => {
    if (round.ai !== 'E' || aiProgress.stage === 'off') return;
    setAiSaid(hintText(aiProgress));
    const t = window.setTimeout(() => setAiSaid(null), 5000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round.ai, stageKey]);
  let aiHint: string | null = null;
  if (news.length) aiHint = readyText(news);
  else if (aiSaid) aiHint = aiSaid;
  const { on: castOn } = useCast();

  const finds = search && { chapters, read: search.read, onGo: (f: Found) => { openPanel(null); search.go(f); } };

  return (
    <>
      <div ref={headRef} className={`i3-head${head || panel ? ' is-on' : ''}`} onPointerEnter={() => setHead(true)} onPointerLeave={() => setHead(false)}>
        <button type="button" className="i3-side" onClick={onBack} aria-label="Back to library" data-tip="Library"><span>‹</span><span className="i3-back-word"> Library</span></button>
        <button type="button" className={`i3-mid${panel === 'toc' ? ' is-open' : ''}`} onClick={() => toggle('toc')} aria-label={`Contents. ${label}`} aria-expanded={panel === 'toc'} data-tip="Contents">
          <Typed text={label} />
          <span className="i3-caret" aria-hidden="true">▾</span>
        </button>
        <div className="i3-ends">
          <AiHeadButton p={aiProgress} book={bookId} open={panel === 'ai'} onClick={() => toggle('ai')} />
          {search && !smallScreen && (
            <button type="button" className={`i3-side i3-icon${panel === 'find' ? ' is-open' : ''}`} onClick={() => toggle('find')} aria-label="Search the book" aria-expanded={panel === 'find'} aria-haspopup="dialog" data-tip="Search">
              <DotIcon rows={SEARCH} />
            </button>
          )}
          {manga?.coloured && (
            <button type="button" className={`i3-side i3-icon i3-coloured${manga.coloured.on ? ' is-open' : ''}`} onClick={manga.coloured.toggle} aria-label="Coloured" aria-pressed={manga.coloured.on} data-tip="Coloured">
              <DotIcon rows={SWATCHES} />
            </button>
          )}
          <button type="button" className={`i3-side i3-aa${panel === 'look' ? ' is-open' : ''}`} onClick={() => toggle('look')} aria-label="Appearance" aria-expanded={panel === 'look'} data-tip="Appearance">Aa</button>
          <button type="button" className="i3-side i3-icon" onClick={onScreenshot} aria-label="Report bug" data-tip="Report bug">
            <DotIcon rows={CAMERA} />
          </button>
          <button type="button" className={`i3-side i3-icon${focus.on ? ' is-open' : ''}`} onClick={focus.toggle} aria-label="Full screen" aria-pressed={focus.on} data-tip={focus.on ? 'Leave full screen' : 'Full screen'}>
            <DotIcon rows={focus.on ? SHRINK : GROW} />
          </button>
        </div>
      </div>

      <div ref={footRef} className={`i3-foot${foot ? ' is-on' : ''}`} onPointerEnter={() => setFoot(true)} onPointerLeave={() => setFoot(false)}>
        <span className="i3-left">
          <span className="i3-read"><Digits value={Math.floor(progress * 100)} width={3} /><small>%</small></span>
          {canRevisit && (
            <button type="button" className={`i3-rv${panel === 'revisit' || panel === 'recap' ? ' is-open' : ''}`} onClick={() => toggle('revisit')} aria-expanded={panel === 'revisit'} aria-haspopup="dialog">
              <span>Revisit</span><span className="i3-caret" aria-hidden="true">▴</span>
            </button>
          )}
        </span>
        <Dots chapters={chapters} progress={progress} onPick={onPick} />
        <span className="i3-read is-right">
          {loc && <><Digits value={minutesFor(loc.sectionWordsLeft)} width={2} /><small>min</small></>}
        </span>
      </div>

      {playRow && (
        <PlayBar
          book={book}
          narration={narration}
          immersion={immersion}
          transport={transport}
          panel={panel}
          body={body}
          music={music}
          letAi={letAi}
          design={round.play}
          toggle={toggle}
          ask={ask}
          speaker={round.cast === 'D' && castOn ? <SpeakerChip book={bookId} playing={!!narration?.playing} /> : null}
        />
      )}

      <Notes>
        {note && !focus.ask ? (
          <div className="i3-hint" role="status">{note}</div>
        ) : aiHint && !panel && !focus.ask && (
          <div className="i3-hint is-ai" role="status"><Spark p={aiProgress} /><Typed text={aiHint} /></div>
        )}

        {/* The voice bar left on its own asks, for a moment, whether to go too (focus.ts). */}
        <AnimatePresence>
          {focus.ask && !panel && (
            <Drop
              key="bar-ask"
              className="i3-hint is-ask"
              role="group"
              aria-label="Hide the voice bar"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={springs.snappy}
              onPointerEnter={() => focus.ask?.hold(true)}
              onPointerLeave={() => focus.ask?.hold(false)}
            >
              <Typed text="Hide this bar too?" />
              <button type="button" className="i3-begin" onClick={focus.ask.hide}>Hide</button>
              {focus.ask.always && <button type="button" className="i3-para" onClick={focus.ask.hideAlways}>Always hide</button>}
              <CloseDots onClick={focus.ask.close} />
            </Drop>
          )}
        </AnimatePresence>
      </Notes>

      {/* Clear, so nothing to fade: it goes with the tap that closes the drop, never left over the page. */}
      {panel && <div className={`i3-scrim${panel === 'recap' ? ' is-dim' : ''}`} onClick={() => openPanel(null)} />}
      <AnimatePresence>
        {panel && panel !== 'recap' && (
          <FocusDrop
            key={panel}
            className={`i3-drop is-${panel}${up ? ' is-up' : ''}`}
            data-panel
            role="dialog"
            aria-label={dropName(panel, book.kind === 'flow')}
            initial={{ clipPath: up ? UP_CLOSED : DROP_CLOSED, y: up ? 6 : -6 }}
            animate={{ clipPath: up ? UP_OPEN : DROP_OPEN, y: 0 }}
            exit={{ clipPath: up ? UP_CLOSED : DROP_CLOSED, y: up ? 6 : -6 }}
            transition={springs.snappy}
          >
            {/* The drop keeps its close button in place; what's in it scrolls. */}
            <div className="i3-drop-in">
              {panel === 'toc' ? (
                <Contents book={book} title={title} loc={loc} canRemove={canRemove} onGo={(it) => { openPanel(null); onGo(it); }} onRemove={onRemove} search={finds} smallScreen={smallScreen} />
              ) : panel === 'voice' && (narration || immersion) ? (
                <VoiceSheet playing={!!narration?.playing} onStart={narration?.read} onStop={narration?.stop} canLight={book.kind === 'flow'} two={two} music={music} onAi={letAi} ai={aiProgress} bookId={bookId} castReady={castReady} lang={narration?.voicesIn ?? null} byHand={narration?.byHand ?? null} onLanguage={narration?.changeLang} />
              ) : panel === 'sleep' && sleep ? (
                <SleepPanel asked={sleep.asked} chapters={chapters} playing={!!narration?.playing} onBack={sleep.back} onAwake={sleep.awake} />
              ) : panel === 'find' && finds ? (
                <SearchPanel book={book} search={finds} />
              ) : panel === 'revisit' && revisit ? (
                <RevisitMenu current={current} onPick={(v) => { setScope(v); openPanel('recap'); }} />
              ) : panel === 'ai' ? (
                <AiPanel p={aiProgress} book={bookId} />
              ) : panel === 'keys' ? (
                <KeysPanel canLight={book.kind === 'flow'} />
              ) : panel === 'paras' && immersion ? (
                <ParagraphsPanel list={immersion.paragraphs} now={immersion.nowAt} onPick={(p) => { openPanel(null); immersion.pick(p); }} />
              ) : (
                <AppearancePanel settings={settings} kind={pages ? 'pdf' : book.kind} update={update} two={two === 'ready'} manga={manga ?? undefined} pdfId={bookId} pdfAs={pdf && pdfShownAs(pdf, pdfLook)} canLight={book.kind === 'flow'} leftward={book.kind === 'flow' && book.dir === 'rtl'} />
              )}
            </div>
            <CloseDots onClick={() => openPanel(null)} />
          </FocusDrop>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {panel === 'recap' && revisit && (
          <FocusDrop
            key="recap"
            className="rv"
            data-panel
            role="dialog"
            aria-label={DROP_NAMES.recap}
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={springs.snappy}
          >
            <RevisitWindow chapters={chapters} current={current} scope={scope} load={revisit.load} />
            <CloseDots onClick={() => openPanel(null)} />
          </FocusDrop>
        )}
      </AnimatePresence>

      {narration && <SayAs narration={narration} body={body} />}
      <HeadTips bar={headRef} area={body} />
    </>
  );
}

/** A drop on its way out takes no taps, so one that never quite leaves can't sit over the page. */
function Drop(props: HTMLMotionProps<'div'>) {
  const present = useIsPresent();
  return <motion.div {...props} style={present ? props.style : { ...props.style, pointerEvents: 'none' }} />;
}

/** A drop that takes the focus as it opens (dropFocus.ts). */
function FocusDrop(props: HTMLMotionProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
  useTakeFocus(ref);
  return <Drop ref={ref} tabIndex={-1} {...props} />;
}

interface DropContentsProps extends ComponentProps<typeof ContentsList> {
  /** Null for a book of pictures, which has no words to find. */
  search: BookSearch | null;
  smallScreen: boolean;
}

/** Contents, with the search in it if it's on a small screen, or was since it opened: turning the phone keeps the words typed. */
function Contents({ search, smallScreen, ...list }: DropContentsProps) {
  const [wasSmall, setWasSmall] = useState(smallScreen);
  if (smallScreen && !wasSmall) setWasSmall(true);
  if (search && (smallScreen || wasSmall)) {
    return <ContentsSearch book={list.book} search={search}><ContentsList {...list} /></ContentsSearch>;
  }
  return <ContentsPanel {...list} />;
}

/** Did you sleep? The last touch and the checkpoints since, each a place to go back to (sleep.ts). */
function SleepPanel({ asked, chapters, playing, onBack, onAwake }: { asked: Asleep; chapters: Chapter[]; playing: boolean; onBack: (s: Sentence) => void; onAwake: () => void }) {
  const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const chapterOf = (s: Sentence) => chapterName(chapters, chapters.reduce((at, c, i) => (c.section <= s.section ? i : at), 0));
  const rows = [
    ...(asked.touched ? [{ at: asked.touch, s: asked.touched, note: 'Last touch' }] : []),
    ...asked.points.map((p) => ({ ...p, note: '' })),
    ...(asked.stopped ? [{ ...asked.stopped, note: 'Faded out' }] : []),
  ];
  return (
    <div className="pnl">
      <div className="pnl-h">Did you sleep?</div>
      <div className="p-list">
        {rows.map((r, i) => (
          <button key={`${r.at}.${i}`} type="button" className={`p-item sl-item${r.note === 'Last touch' ? ' is-now' : ''}`} onClick={() => onBack(r.s)}>
            <span className="sl-when">
              <b>{clock(r.at)}</b>
              <span className="sl-ch">{chapterOf(r.s)}</span>
              {r.note && <em>{r.note}</em>}
            </span>
            <span className="p-item-t">{r.s.pic !== undefined ? 'A picture' : r.s.text.trim()}</span>
          </button>
        ))}
      </div>
      <div className="vs-foot">
        <button type="button" className="vs-go" onClick={onAwake}>
          {!playing && asked.stopped && <DotIcon rows={PLAY} />}
          <span>Awake, carry on</span>
        </button>
      </div>
    </div>
  );
}

/** A book's keys, as the reader has them (Settings, Keyboard shortcuts). */
const BOOK_GROUPS = new Set(['pages', 'play', 'book']);

export function KeysPanel({ canLight }: { canLight: boolean }) {
  const bindings = useBindings();
  const works = (s: Shortcut) => BOOK_GROUPS.has(s.group) && (canLight || s.id !== 'light');
  const rows = SHORTCUTS.filter(works).map((s) => ({ s, keys: namesOf(bindings, s.id) }));
  return (
    <div className="pnl">
      <div className="pnl-h">Keys</div>
      <dl className="ky-list">
        {rows.filter((r) => r.keys.length > 0).map(({ s, keys }) => (
          <div key={s.id} className="ky-row">
            <dt>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt>
            <dd>{s.name}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Where the light begins: a paragraph's number, typed (Enter or Go), or picked from the chapter's
 * list, which opens on the first paragraph on screen.
 */
function ParagraphsPanel({ list, now, onPick }: { list: Paragraph[]; now?: number; onPick: (p: Paragraph) => void }) {
  const [typed, setTyped] = useState('');
  const hit = typed ? list.find((p) => p.n === Number(typed)) : undefined;
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  // A mouse types straight away; a touch screen's keyboard waits for a tap in the field.
  useEffect(() => { if (!matchMedia('(hover: none)').matches) input.current?.focus(); }, []);
  // The typed one, or the first on screen, in the middle of the list under the field. By hand, not
  // scrollIntoView, which would move the page behind too.
  const head = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = rows.current?.querySelector<HTMLElement>(`[data-n="${hit?.n ?? now}"]`);
    const box = row?.closest<HTMLElement>('.i3-drop-in');
    if (!row || !box) return;
    const top = head.current?.offsetHeight ?? 0;
    box.scrollTop = row.offsetTop - top - (box.clientHeight - top) / 2 + row.offsetHeight / 2;
  }, [hit, now]);
  const go = () => { if (hit) onPick(hit); };
  return (
    <div className="pnl pp">
      <div className="pp-head" ref={head}>
        <div className="pnl-h">Begin from</div>
        <div className="sa-say">
          <input
            ref={input}
            className="vs-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value.replace(/\D/g, '').slice(0, 4))}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }}
            inputMode="numeric"
            pattern="[0-9]*"
            enterKeyHint="go"
            placeholder={now ? pad2(now) : ''}
            autoComplete="off"
            aria-label="Paragraph number"
          />
          <button type="button" className="sa-hear" onClick={go} disabled={!hit}>
            <DotIcon rows={PLAY} />
            <span>Go</span>
          </button>
        </div>
      </div>
      <div className="p-list pp-list" ref={rows}>
        {list.map((p) => (
          <button key={p.n} type="button" data-n={p.n} className={`p-item pp-item${p.n === now ? ' is-now' : ''}${p.n === hit?.n ? ' is-hit' : ''}`} onClick={() => onPick(p)}>
            <span className="pp-n">{pad2(p.n)}</span>
            <span className="p-item-t">{p.s.text.trim()}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Immersive's pace, asked on the bottom line the first time the light moves on its own. */
function PaceSetter({ onKeep }: { onKeep: () => void }) {
  const { pace } = useVoicePrefs();
  return (
    <div className="i3-pace" role="group" aria-label="Pace">
      <button type="button" className="i3-pace-b" onClick={() => stepPace(-1)} disabled={pace <= PACE.min} aria-label="Slower">
        <DotIcon rows={MINUS} />
      </button>
      <span className="i3-read"><Digits value={pace} width={3} /><small>wpm</small></span>
      <button type="button" className="i3-pace-b" onClick={() => stepPace(1)} disabled={pace >= PACE.max} aria-label="Faster">
        <DotIcon rows={PLUS} />
      </button>
      <button type="button" className="i3-pace-keep" onClick={onKeep}>
        <DotIcon rows={CHECK} />
        <span>Keep</span>
      </button>
    </div>
  );
}

const PITCH = 8;
const SPLIT = 5;

/** The whole book as a row of square dots: lit in the book's colour as you read, grouped by chapter. */
function Dots({ chapters, progress, onPick }: { chapters: Chapter[]; progress: number; onPick: (f: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<{ k: number; x: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // The row always fits the width it's given (the column can shrink below it), so it follows the
  // bar when it narrows: switching to scroll, leaving a two-page spread, a smaller window.
  // Chapter gaps only when they leave room for a dozen dots.
  const splits = chapters.length - 1;
  const grouped = chapters.length >= 3 && chapters.length <= 40 && w - splits * SPLIT >= 12 * PITCH;
  const n = Math.max(1, Math.min(120, Math.floor((w - (grouped ? splits * SPLIT : 0)) / PITCH)));
  const dots = Array.from({ length: n }, (_, i) => {
    const f0 = i / n;
    const f1 = (i + 1) / n;
    return { f: (f0 + f1) / 2, ch: chapterAtFraction(chapters, (f0 + f1) / 2), state: f1 <= progress ? 'read' : f0 <= progress ? 'now' : 'next' };
  });
  const hoverCh = hover ? dots[hover.k]?.ch : null;

  return (
    <div
      ref={ref}
      className="i3-dots"
      role="group"
      aria-label="Progress through the book"
      onPointerLeave={() => setHover(null)}
      onClick={() => { if (hover && dots[hover.k]) onPick(dots[hover.k].f); }}
    >
      {w > 0 && dots.map((d, k) => (
        <span
          key={k}
          className={`i3-dot is-${d.state}${grouped && k > 0 && dots[k - 1].ch !== d.ch ? ' is-split' : ''}${hoverCh === d.ch ? ' is-hover' : ''}`}
          onPointerEnter={(e) => setHover({ k, x: e.currentTarget.offsetLeft })}
        />
      ))}
      {hover && dots[hover.k] && (
        <div className="i3-tip" style={{ left: Math.max(110, Math.min(w - 110, hover.x)) }}>
          <ChapterLabel chapters={chapters} i={dots[hover.k].ch} f={dots[hover.k].f} />
        </div>
      )}
    </div>
  );
}
