import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import type { FeedbackWhere } from '@breader/shared/feedback';
import type { BookRecord, LoadedBook, Position, ReadMark, ReadState, TocItem } from '../../books/types';
import { markTracker, opensAtMark, screenWords, seriesLayout, withChaptersRead, type MarkPlace } from '../../books/mark';
import { remoteOf } from '../../books/remote';
import { setColoured, useColourCopy, useColoured } from '../manga/coloured';
import { Tint } from './colour/tint';
import { Toast, type ToastMessage } from '../../components/Toast';
import { useCopyDown } from './useCopyDown';
import { whereInBook } from '../feedback/where';
import { paintBars } from '../../lib/bars';
import { usePageTitle } from '../../lib/pageTitle';
import { behindMark, chapterTitles, isAway, leave, markOrder, readingOrder, resume, type Visit } from './chapterBack';
import { chapterAt, chapterName, chaptersOf } from './chapters';
import { ChapterBack } from './chrome/ChapterBack';
import { AskLanguage } from './chrome/AskLanguage';
import { OtherLanguage } from './chrome/OtherLanguage';
import { readsInBrowser, setPickedLang, setReadsInBrowser, textLang } from './voice/lang';
import { InstrumentChrome } from './chrome/Instrument';
import type { ChromeProps, PanelName } from './chrome/types';
import { FlowView, type Loc, type Start, type ViewHandle } from './FlowView';
import { useBarAsk, useWake } from './focus';
import { useFullscreen, useFullscreenReading } from './fullscreen';
import { loadRevisit, useAiStatus, useVoiceMarks } from './ai';
import { useAiProgress } from '../ai/progress';
import { useRound } from '../design/round';
import { keepLooking, looking, stopLook } from './look';
import { isPageKey, isSpace, partWay, playerKey, sentenceOn, turnOf, wordsOn, type Part, type PlayerKey } from './keys';
import { isKeyFor } from '../keys/bindings';
import { canNarrate, useNarration, type Paragraph, type Sentence } from './narration';
import { MangaView } from './MangaView';
import { unlockMusic, useMusic } from './music';
import { overlaps, usePacing, type Spot } from './pacing';
import { PdfView } from './PdfView';
import { castInSeries } from './voice/cast';
import { useServerSeat } from './serverPanels';
import { checkDevice } from './able';
import { refreshSpeech } from './voice/server';
import { mayReadOnServer, setCanLight, setVoicePrefs, spokenWpm, stepPace, stepRate, useVoicePrefs, voicePrefs } from './voice/prefs';
import { useLoadState } from './voice/speaker';
import { SIZE_MAX, SIZE_MIN, TWO_COLORS, mangaLookOf, onlyScrolling, pagesShown, panelled, scrollOnly, useNarrow, useReaderSettings, withMangaLook, type Layout, type MangaLayout, type ThemeName } from './settings';
import { pageAt } from '../../books/pdf/places';
import { flash, readBook, type Found } from './search';
import { useSleepWatch } from './sleep';
import { stillThere } from './sections';
import { keepStop, stopIn, type Stop } from './stops';
import { useReadingClock } from './useReadingClock';
import { tintInkOf, tintOf } from '../../data/colors';
import './reader.css';
import './instrument.css';

interface Props {
  record: BookRecord;
  /** The reader's own name for the book, if they renamed it. */
  title?: string;
  /** The book's palette colour (data/colors.ts). */
  color: string;
  book: LoadedBook;
  initial?: ReadState;
  /** The place as kept now: a pull moves it when the book was read on further on another device. */
  latest?: ReadState;
  /** On its way back into the library; the page no longer responds. */
  closing?: boolean;
  /** Still under the book's opening (Reveal): its toasts wait till it's in sight. */
  covered?: boolean;
  onBack: () => void;
  onSave: (read: ReadState) => void;
  /** Seconds spent reading, counted while the book is on screen and being read. */
  onReadTime?: (seconds: number) => void;
  onRemove?: () => void;
  /** Takes a picture of the page, for a bug found here (features/feedback). */
  onScreenshot: (where: FeedbackWhere) => void;
  /** The reader lets an AI read the book along with them: Revisit and 2 voices, once it has. */
  ai?: boolean;
  /** Flips that, from where 2 voices asks for it. */
  onAi?: (on: boolean) => void;
  /** A manga opened a few chapters at a time, with the chapters after them added as they're neared. */
  onBook?: (book: LoadedBook) => void;
  /** The series the library has it in (gallery/series.ts seriesKey), whose books share their character voices. */
  series?: string;
}

/** A touch, from React or from the page itself. */
type TouchLike = Pick<globalThis.TouchEvent, 'timeStamp'> & Record<'touches' | 'changedTouches', ArrayLike<{ clientX: number; clientY: number }>>;

const noTime = () => {};

const samePos = (a: Position, b: Position | undefined) => !!b && a.section === b.section && a.block === b.block && a.offset === b.offset;

const MEDIA_KEYS: Record<string, 'play' | 'pause' | 'toggle'> = { MediaPlayPause: 'toggle', MediaPlay: 'play', MediaPause: 'pause', MediaStop: 'pause' };

export function Reader({ record, title, color, book, initial, latest, closing = false, covered = false, onBack, onSave, onReadTime = noTime, onRemove, onScreenshot, ai = false, onAi, onBook, series }: Props) {
  const [chosen, change] = useReaderSettings();
  /** Its words run right to left, so it only scrolls. */
  const leftward = book.kind === 'flow' && book.dir === 'rtl';
  const [settings, update] = useMemo(() => {
    if (leftward) return onlyScrolling(chosen, change);
    return [chosen, change] as const;
  }, [leftward, chosen, change]);
  // A PDF is read as text or shown as its pages, by the same places either way.
  const pages = pagesShown(book, settings.pdfOwn?.[record.id]);
  const pdfText = useMemo(() => (book.kind === 'flow' && book.pdf ? { ...book, pdf: book.pdf } : undefined), [book]);
  // Each manga scrolls until a layout is picked for it, and keeps the one picked, for narrow screens
  // apart from wide ones. Only manga from Japan is read a panel at a time, and a manhwa or manhua is
  // only scrolled.
  const narrow = useNarrow();
  const panels = book.kind === 'manga' && panelled(book);
  const strip = book.kind === 'manga' && scrollOnly(book);
  const mangaLook = mangaLookOf(settings, record.id, narrow, panels, strip);
  // Coloured: the series' colour copy, where it has one, and its pages matched to these as they're read.
  let readFrom: string | undefined;
  if (book.kind === 'manga') readFrom = record.url;
  const colourCopy = useColourCopy(readFrom);
  const coloured = useColoured(colourCopy);
  const colourUrl = colourCopy?.url;
  const tint = useMemo(() => {
    if (!colourUrl) return null;
    return new Tint(colourUrl);
  }, [colourUrl]);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [lastPanel, setLastPanel] = useState<PanelName>('toc');
  const [loc, setLoc] = useState<Loc | null>(null);
  const [pageW, setPageW] = useState(0);
  const view = useRef<ViewHandle>(null);
  const body = useRef<HTMLDivElement>(null);
  const chapters = useMemo(() => chaptersOf(book), [book]);
  const current = chapterAt(chapters, loc);

  const openPanel = useCallback((p: PanelName | null) => {
    setPanel(p);
    if (p) setLastPanel(p);
  }, []);

  // Did you sleep? Checkpoints while the voice reads untouched, asked about on the way back (sleep.ts).
  const saying = useRef<() => Sentence | null>(() => null);
  const slept = useSleepWatch(record.id, !closing, () => saying.current());
  // A headset's press carries on from Immersive's light, which comes later.
  const lightAt = useRef<() => Sentence | undefined>(() => undefined);
  // What an AI made of the book, if the reader let one read along: Revisit's notes, 2 voices' marks (ai.ts).
  // A PDF with no words to read has none to light up: it reads in Normal (voice/prefs.ts).
  useLayoutEffect(() => {
    if (!closing) setCanLight(book.kind === 'flow');
  }, [closing, book.kind]);
  const aiStatus = useAiStatus(record.id, ai);
  const loadNotes = useCallback(() => loadRevisit(record.id), [record.id]);
  const marks = useVoiceMarks(record.id, aiStatus);
  // A voice picked for someone here reads them in the series' other books too (voice/cast.ts).
  useEffect(() => castInSeries(record.id, series ?? null), [record.id, series]);
  // How far the AI has got, asked again while the book's open; pretend, during the design round.
  const aiProgress = useAiProgress(record.id, ai);
  const round = useRound();
  usePageTitle(title || book.title);
  // Play on a book in a language with no voices here: the card that says so, and where to start once the browser's voice is chosen.
  const [other, setOther] = useState<{ code: string; from?: Sentence | 'top' } | null>(null);
  // Play on a book whose language can't be told: the card that asks it, and where to start once it's given.
  // `change`: the reader asked to change the language they gave, from the voice sheet.
  const [askingLang, setAskingLang] = useState<{ from?: Sentence | 'top'; change?: boolean } | null>(null);
  const language = {
    book: record,
    browser: readsInBrowser(record.id),
    onOther: (code: string, from?: Sentence | 'top') => setOther({ code, from }),
    onAsk: (from?: Sentence | 'top') => setAskingLang({ from }),
  };
  const narration = useNarration(view, !closing, loc, () => openPanel('voice'), { title: title || book.title, author: book.author }, slept.watch, () => lightAt.current(), marks, record.id, language);
  const readInBrowser = () => {
    const from = other?.from;
    setOther(null);
    setReadsInBrowser(record.id, true);
    narration.startInBrowser(from);
  };
  const pickLanguage = (code: string) => {
    const asked = askingLang;
    setAskingLang(null);
    setPickedLang(record.id, code);
    if (asked?.change) {
      narration.changeLang();
      return;
    }
    narration.startAsPicked(asked?.from);
  };
  // From the card that says a language isn't supported: the one the reader gave can be changed, and then it reads.
  const changeFromOther = () => {
    const from = other?.from;
    setOther(null);
    setAskingLang({ from });
  };
  saying.current = narration.current;
  const { asked, done: sleptDone } = slept;
  useEffect(() => { if (asked) openPanel('sleep'); }, [asked, openPanel]);
  // Closed, it's been answered.
  const wasAsking = useRef(false);
  useEffect(() => {
    if (wasAsking.current && panel !== 'sleep') sleptDone();
    wasAsking.current = panel === 'sleep';
  }, [panel, sleptDone]);
  // Immersive: the page dims, and its words light up from a tap at the reader's pace, until play
  // adds a voice (pacing.ts). Only where there are words to light, not on a PDF's drawn pages.
  const voice = useVoicePrefs();
  const immersive = voice.mode === 'immersive' && book.kind === 'flow';
  /** A manga's pages are pictures: nothing to read aloud or search. */
  const pictures = book.kind === 'manga';
  const pacing = usePacing(view, immersive && !closing, loc);
  // Background music while the voice reads or the light moves, on a book that has it (music.ts).
  useMusic(view, record.id, aiStatus, !closing, narration, pacing);
  // What this device can do itself, checked while the book loads (able.ts); and, on a phone or where
  // this device can't keep up, whether the server reads for this account.
  useEffect(() => {
    void checkDevice().then(() => { if (canNarrate && !pictures && mayReadOnServer()) void refreshSpeech(); });
  }, [pictures]);
  // A seat at the server's panel model in the Panels layout of a manga from Japan, where this device
  // can't find panels itself (serverPanels.ts).
  useServerSeat(panels && mangaLook.layout === 'panels' && !closing);
  const { busy: speaking, media } = narration;
  const { busy: lighting } = pacing;
  const busy = useCallback(() => speaking() || lighting(), [speaking, lighting]);
  useReadingClock(!closing, onReadTime, busy);
  useFullscreenReading(!closing);
  // Full screen: the page to itself, the controls asleep until they're wanted (fullscreen.ts).
  const [focus, toggleFocus] = useFullscreen();
  const { awake, still, wake, sleep } = useWake(!closing);
  // Opening full screen shows where the controls are before they go.
  useEffect(() => { if (focus) wake(1800); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // An Immersive voice or the light gets the page to itself: the controls step away, as in focus
  // mode, until it stops.
  const load = useLoadState();
  const listening = canNarrate && narration.playing && voice.mode === 'immersive' && load.key === null;
  const hush = focus || listening || pacing.running;
  useEffect(() => { if (listening || pacing.running) wake(1800); }, [listening, pacing.running, wake]);
  // The voice bar stays as the rest sleeps, and asks whether to go too; not over the pace's own question.
  const bar = useBarAsk(listening || pacing.running, !awake && !panel && !(pacing.running && !voice.paceKept));

  // A voice takes over from the light, and leaves it lit where it stopped.
  const voiced = useRef(false);
  useEffect(() => {
    if (narration.playing) pacing.release();
    else if (voiced.current && immersive) {
      const s = narration.where();
      if (s) pacing.hold(s);
    }
    voiced.current = narration.playing;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narration.playing]);
  /** In Immersive, a voice starts where the light is. */
  const fromLight = () => (immersive ? pacing.current()?.s : undefined);
  lightAt.current = fromLight;

  /*
   * Where Immersive begins. Begin numbers the paragraphs, and the reader picks: the top of the page,
   * a paragraph by its number, or a tap on one. After the first start, every pause offers the same
   * again, with Continue in place of the top. It starts with a voice reading, and the music on,
   * each time it's switched on: Read, in its card, is the light at the reader's own pace.
   */
  const [asking, setAsking] = useState(false);
  const [begun, setBegun] = useState(false);
  const [byVoice, setByVoice] = useState(canNarrate);
  const going = pacing.running || narration.playing;
  /** The voice waiting on a word's card (SayAs): not a pause that asks where to carry on. */
  const hushed = useRef(false);
  const wasGoing = useRef(false);
  useEffect(() => {
    if (immersive) setVoicePrefs({ music: true });
  }, [immersive]);
  useEffect(() => {
    if (!immersive) {
      setAsking(false);
      setBegun(false);
      setByVoice(canNarrate);
    } else if (going) {
      hushed.current = false;
      setBegun(true);
      setAsking(false);
      if (narration.playing) setByVoice(true);
    } else if (wasGoing.current && !hushed.current) setAsking(true);
    wasGoing.current = going;
  }, [immersive, going, narration.playing]);
  const choosing = immersive && asking && !going;
  const paragraphs = useMemo(() => (choosing ? view.current?.listen.paragraphs?.() ?? [] : []), [choosing, loc?.section]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The first paragraph that starts on screen: the picker starts there. */
  const nowAt = loc ? (paragraphs.find((p) => p.s.block > loc.block || (p.s.block === loc.block && loc.offset === 0)) ?? paragraphs[paragraphs.length - 1])?.n : undefined;
  /** Lights from a sentence, taking the page to it first when it's off screen (a paragraph picked by number). */
  const lightFrom = (s: Sentence, at = 0) => {
    const l = view.current?.listen;
    if (!l) return;
    // The music can only start in the tap.
    unlockMusic();
    setAsking(false);
    if (l.onScreen(s, at)) { pacing.begin(s, at); return; }
    l.reach(s, at);
    void shown(s).then(() => pacing.begin(s, at));
  };
  /** Once the page has got to a sentence it was sent to, or a second on. */
  const shown = async (s: Sentence) => {
    for (let waited = 0; !view.current?.listen.onScreen(s, 0) && waited < 1000; waited += 50) await new Promise((r) => window.setTimeout(r, 50));
  };
  /**
   * The voice from a sentence or the top of the page. A download still to agree to opens the voice
   * sheet first, and its Read aloud starts from here.
   */
  const agreed = useRef(false);
  const waitingVoice = useRef<Sentence | 'top' | null>(null);
  const voiceFrom = (from: Sentence | 'top') => {
    setAsking(false);
    void narration.readFrom(from, agreed.current).then((started) => { waitingVoice.current = started ? null : from; });
  };
  useEffect(() => { if (panel !== 'voice') waitingVoice.current = null; }, [panel]);
  const beginAt = (s: Sentence, at = 0) => (byVoice ? voiceFrom(s) : lightFrom(s, at));
  /** From the top of the page on screen. */
  const fromTop = () => {
    if (byVoice) { voiceFrom('top'); return; }
    unlockMusic();
    void view.current?.listen.from().then((list) => { if (list[0]) lightFrom(list[0]); });
  };
  /*
   * Where the light or the voice stopped last time in this book, on this device (stops.ts): the
   * first Begin after opening it carries on from there, when it's on the page the book opened at.
   * Noted every second while either goes, and kept when they stop or the book closes.
   */
  const [stoppedBefore] = useState(() => {
    const stop = stopIn(record.id);
    return stop && stillThere(book, stop.s) ? stop : null;
  });
  const stopped = useRef(stoppedBefore);
  /** The book was read before: Begin offers Continue, not the top. */
  const resumable = begun || !!stoppedBefore || (initial?.progress ?? record.progress) > 0;
  const spot = useRef<Stop | null>(null);
  useEffect(() => {
    if (!going) return;
    const note = () => {
      const h = pacing.current();
      const s = h?.s ?? (narration.busy() ? narration.current() : undefined);
      if (s && s.pic === undefined) spot.current = { s, at: h?.s === s ? h.at : 0 };
    };
    note();
    const t = window.setInterval(note, 1000);
    return () => {
      window.clearInterval(t);
      note();
      if (!spot.current) return;
      stopped.current = spot.current;
      keepStop(record.id, spot.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [going]);
  /** Last time's stop, if it's on the page on screen. */
  const lastStop = () => {
    const st = stopped.current;
    return st && view.current?.listen.onScreen(st.s, st.at) ? st : null;
  };
  /** From where it paused: the light's place, which a paused voice leaves lit too. The first time, where it stopped last time. */
  const carryOn = () => {
    const h = pacing.current() ?? (begun ? null : lastStop());
    if (byVoice) voiceFrom(h?.s ?? narration.where() ?? 'top');
    else if (h) lightFrom(h.s, h.at);
    else fromTop();
  };
  /** A match found in the book: the page goes to it, and it's lit for a moment. */
  const goFound = (f: Found) => {
    const l = view.current?.listen;
    if (!l) return;
    if (!l.onScreen(f.s, 0)) l.reach(f.s, 0);
    void shown(f.s).then(() => {
      const there = view.current?.listen;
      if (there?.flash) there.flash(f.s);
      else flash(there?.range?.(f.s) ?? null, body.current);
    });
  };
  const readAll = useCallback((onRead?: (done: number, of: number) => void) => readBook(book, view.current!.listen, onRead), [book]);
  /** The voice to a sentence: reading on from there if it's reading, or waiting there, lit, for play. */
  const voiceTo = (s: Sentence) => {
    const reading = narration.playing;
    narration.jump(s);
    if (!reading) void shown(s).then(() => (immersive ? pacing.hold(s) : view.current?.listen.show(s, 0)));
  };
  /** Back to a checkpoint. */
  const backTo = (s: Sentence) => {
    openPanel(null);
    voiceTo(s);
  };
  /** A tap on the page: on what's lit, it carries on; elsewhere it starts at the start of the paragraph tapped. */
  const tapped = (s: Sentence) => {
    const h = pacing.lit ? pacing.current() : null;
    if (h && overlaps(h.s, s)) carryOn();
    else beginAt(view.current?.listen.paragraphs?.().find((p) => p.s.block === s.block)?.s ?? s);
  };
  /** The light stops at a tap anywhere: it moves on too quickly to aim at. Controls hidden in full screen come back. */
  const pauseLight = () => {
    pacing.pause();
    if (focus) wake(3500);
  };
  /** Enter stops the light, carries on where it paused, or starts at the top of the page. False when it's not Enter's to take. */
  const onEnter = useRef<() => boolean>(() => false);
  onEnter.current = () => {
    if (looking() && !closing) { stopLook(); return true; }
    if (!immersive || narration.playing || closing) return false;
    if (pacing.running) pauseLight();
    else if (resumable) carryOn();
    else fromTop();
    return true;
  };
  /** Play, up top. In Immersive it picks the voice and asks where from, with anything open put away. */
  const onPlay = () => {
    if (!immersive) { narration.toggle(); return; }
    if (narration.playing) { narration.stop(); return; }
    openPanel(null);
    setByVoice(true);
    if (pacing.running) pacing.pause();
    setAsking(true);
  };
  /**
   * The voice sheet's Read aloud. In Immersive: Begin, on the bottom line, as for the light. Or
   * straight on, when the sheet opened to ask for a download, or to say the voice failed.
   */
  const onRead = () => {
    if (!immersive) { narration.start(); return; }
    const from = waitingVoice.current;
    waitingVoice.current = null;
    agreed.current = true;
    openPanel(null);
    setByVoice(true);
    if (from) narration.start(from);
    else if (load.error) narration.start(fromLight());
    else setAsking(false);
  };
  /** Headset and keyboard play and pause: never asks, just pauses or carries on. */
  const mediaKey = useRef<(what: 'play' | 'pause' | 'toggle') => void>(() => {});
  mediaKey.current = (what) => {
    if (immersive && !byVoice) {
      if (pacing.running) { if (what !== 'play') pauseLight(); }
      else if (what !== 'pause') carryOn();
      return;
    }
    if (canNarrate && !pictures) media(what);
  };

  /*
   * A video player's keys (keys.ts). In Immersive, and in Normal once the voice has read this
   * time, Space plays and pauses and the arrows go back and on, even paused; the page turns with
   * Page Up and Page Down, and taps. Before that, they turn the page as ever.
   */
  const [heard, setHeard] = useState(false);
  useEffect(() => { if (narration.playing) setHeard(true); }, [narration.playing]);
  const keysOn = immersive || heard;
  /** What a key just did, said for a moment above the bottom line. */
  const [note, setNote] = useState<{ text: string; at: number } | null>(null);
  const say = (text: string) => setNote({ text, at: performance.now() });
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 1200);
    return () => window.clearTimeout(t);
  }, [note]);
  /** The keys move the voice while it reads, or when it's what carries on: Normal's, or Immersive's once play picked it. */
  const voiceKeys = narration.playing || !immersive || byVoice;
  /** Where the keys move from: the light, or the voice, or the top of the page when neither has been anywhere. */
  const keyFrom = async (): Promise<Spot | null> => {
    let from: Spot | null = null;
    if (immersive && !narration.playing) from = pacing.current() ?? lastStop();
    if (!from) from = narration.place();
    if (from) return from;
    const list = (await view.current?.listen.from()) ?? [];
    if (!list[0]) return null;
    return { s: list[0], at: 0 };
  };
  /** The light or the voice to a place: going on from there if it's going, or waiting there, lit. */
  const keyTo = (to: Spot) => {
    if (voiceKeys) { voiceTo(to.s); return; }
    if (pacing.running) { lightFrom(to.s, to.at); return; }
    const l = view.current?.listen;
    if (!l) return;
    if (!l.onScreen(to.s, to.at)) l.reach(to.s, to.at);
    void shown(to.s).then(() => pacing.hold(to.s, to.at));
  };
  /** Seconds back or on: words at the pace it reads. A voice starts at a sentence's start, so on is at least the next one. */
  const seek = async (seconds: number) => {
    const l = view.current?.listen;
    const from = await keyFrom();
    if (!l || !from) return;
    const p = voicePrefs();
    let wpm = p.pace;
    if (voiceKeys) wpm = spokenWpm(p, narration.voiceLang());
    let to = await wordsOn(l, from, Math.round((seconds * wpm) / 60));
    if (to && voiceKeys && seconds > 0 && overlaps(to.s, from.s)) to = await sentenceOn(l, to, 1);
    if (to) keyTo(to);
  };
  /** A chapter's sections (a PDF's pages), with about how many words each has. */
  const partsOf = (i: number) => {
    const parts: Part[] = [];
    const from = i === 0 ? 0 : chapters[i].section;
    let to = chapters[i + 1]?.section;
    if (book.kind === 'flow') {
      to ??= book.sections.length;
      for (let k = from; k < to; k++) parts.push({ section: k, words: book.sections[k].words });
    } else if (book.kind === 'pdf') {
      to ??= book.pages;
      for (let k = from; k < to; k++) parts.push({ section: k, words: 1 });
    }
    return parts;
  };
  const playerKeyRef = useRef<(k: PlayerKey) => void>(() => {});
  playerKeyRef.current = (k) => {
    const l = view.current?.listen;
    if (k.do === 'toggle') {
      mediaKey.current('toggle');
    } else if (k.do === 'seek') {
      void seek(k.seconds);
    } else if (k.do === 'step' && l) {
      void keyFrom().then(async (from) => {
        if (!from) return;
        const to = await sentenceOn(l, from, k.dir);
        if (to) keyTo(to);
      });
    } else if (k.do === 'chapter' && l) {
      void keyFrom().then(async (from) => {
        const i = chapterAt(chapters, from?.s ?? loc);
        const to = await partWay(l, partsOf(i), k.at);
        if (to) keyTo(to);
      });
    } else if (k.do === 'volume') {
      const volume = Math.round(Math.max(0, Math.min(1, voicePrefs().volume + k.by)) * 100) / 100;
      setVoicePrefs({ volume, muted: false });
      say(`Volume ${Math.round(volume * 100)}%`);
    } else if (k.do === 'mute') {
      const muted = !voicePrefs().muted;
      setVoicePrefs({ muted });
      if (muted) say('Muted');
      else say(`Volume ${Math.round(voicePrefs().volume * 100)}%`);
    } else if (k.do === 'speed') {
      if (immersive) {
        stepPace(k.dir);
        say(`${voicePrefs().pace} words a minute`);
      } else {
        stepRate(k.dir);
        say(`${voicePrefs().rate}×`);
      }
    } else if (k.do === 'full') {
      toggleFocus();
    } else if (k.do === 'size') {
      const size = Math.max(SIZE_MIN, Math.min(SIZE_MAX, settings[settings.style].size + k.dir));
      update((s) => ({ ...s, [s.style]: { ...s[s.style], size } }));
      say(`Text size ${size}`);
    } else if (k.do === 'find') {
      openPanel('find');
    } else if (k.do === 'keys') {
      openPanel(panel === 'keys' ? null : 'keys');
    }
  };
  /** Whether a key is this book's to take now: the page keys only once there's a voice or a light to move. */
  const keyWanted = useRef<(k: PlayerKey, e: KeyboardEvent) => boolean>(() => false);
  keyWanted.current = (k, e) => {
    const narrates = canNarrate && !pictures;
    if (isPageKey(e) && !keysOn) return false;
    if (k.do === 'full') return true;
    if (k.do === 'size') return book.kind === 'flow' && !pages;
    if (k.do === 'find' || k.do === 'keys') return !pictures;
    if (k.do === 'toggle' || k.do === 'mute' || k.do === 'speed') return narrates;
    return narrates && keysOn;
  };

  const [start] = useState<Start>(() => {
    if (initial?.pos) return { kind: 'pos', pos: initial.pos };
    const p = initial?.progress ?? record.progress;
    return { kind: 'fraction', value: p >= 1 ? 0 : p, line: initial?.line || record.line };
  });

  // Words read: each page turned or scrolled forward counts; jumps through the contents don't.
  const wordsRead = useRef(initial?.wordsRead ?? 0);
  const lastAt = useRef<number | null>(null);
  // The mark: how far the reader has really read, wherever the book is open (mark.ts). A place saved
  // before there were marks is taken as one.
  const bookNow = useRef(book);
  bookNow.current = book;
  const [marker] = useState(() =>
    markTracker(initial?.mark ?? (initial ? { pos: initial.pos ?? { section: 0, block: 0, offset: 0 }, progress: initial.progress, line: initial.line } : undefined), book.words, seriesLayout(() => bookNow.current)),
  );
  /** Opened well past the mark: the way back to it, offered until taken, closed, or not needed. */
  const [away, setAway] = useState<ReadMark | null>(null);
  /** Reading on into a chapter well behind the mark: the two chapters, to ask which to keep. */
  const [behind, setBehind] = useState<{ here: number; mark: number } | null>(null);
  // Which chapter is being read, and whether the reader's been asked since they last jumped. A series
  // opened a few chapters at a time opens again at the next chapter, so what was left carries over.
  const [visit] = useState<Visit>(() => resume(record.id));
  const jumped = useRef(false);
  const leaving = useRef(closing);
  leaving.current = closing;
  useEffect(() => {
    const id = record.id;
    return () => leave(id, leaving.current ? null : visit);
  }, [record.id, visit]);
  const here = useRef<Loc | null>(null);
  /** Where the reader is, for opening the series again there from another copy (useCopyDown). */
  const herePos = useRef<Position | null>(null);
  // When the place last saved was read. Opening at the place kept isn't reading there anew, so it
  // keeps its time until the reader moves on, and can't overrule a place read later on another
  // device that's still on its way here. A chapter picked to open at is read there now.
  const savedAt = useRef(latest?.lastOpened ?? 0);
  const picked = useRef(!!initial?.pos && !samePos(initial.pos, latest?.pos));
  // Opening at the mark, the first place found is the mark (opensAtMark).
  const atMark = useRef(opensAtMark(initial));
  /** The sentence lit, or where the light or the voice stopped, when it's on the page on screen. */
  const spotHere = (): Spot | null => {
    const at = pacing.current() ?? narration.place();
    return at && view.current?.listen.onScreen(at.s, at.at) ? at : null;
  };
  // A PDF turned from text to its pages, or back, opens there where the reader is: at what's lit, else at the page's top.
  const startNow = useMemo<Start>(() => {
    if (!herePos.current) return start;
    const lit = spotHere();
    if (!lit) return { kind: 'pos', pos: herePos.current };
    return { kind: 'pos', pos: { section: lit.s.section, block: lit.s.block, offset: lit.s.start + lit.at } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!pages]);
  // What was lit where it paused is lit there too, when it's on the page it opened at.
  useEffect(() => {
    if (narration.playing || pacing.running) return;
    const stay = pacing.current() ?? narration.place();
    if (!stay) return;
    void shown(stay.s).then(() => {
      if (spotHere()) view.current?.listen.show(stay.s, stay.at);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!pages]);
  /** Reading on from one chapter into the next, behind the mark, and not yet asked about since a jump: the chapters to ask about. */
  const askedAt = useCallback((l: Loc, mark: ReadMark) => {
    const v = visit;
    if (jumped.current) v.asked = false;
    jumped.current = false;
    const from = v.chapter;
    const to = readingOrder(book, chapters, l.section);
    v.chapter = to;
    const at = markOrder(book, chapters, mark.pos);
    if (v.asked || !behindMark(from, to, at)) return null;
    v.asked = true;
    return { here: to!, mark: at! };
  }, [book, chapters, visit]);
  const onLocation = useCallback((l: Loc) => {
    setLoc(l);
    here.current = l;
    const first = lastAt.current === null;
    const moved = first ? 0 : (l.progress - lastAt.current!) * book.words;
    lastAt.current = l.progress;
    if (moved > 0 && moved <= 1500) wordsRead.current += Math.round(moved);
    const pos = { section: l.section, block: l.block, offset: l.offset };
    const stayed = !first && samePos(pos, herePos.current ?? undefined);
    herePos.current = pos;
    const place = { ...withChaptersRead({ pos, progress: l.progress, line: l.line }, book), screen: l.screen };
    let before = marker.get();
    let mark: ReadMark;
    if (first && atMark.current) {
      mark = marker.open(place);
      before = mark;
    } else {
      mark = marker.step(place, Date.now(), first && picked.current);
    }
    atMark.current = false;
    let lastOpened = Date.now();
    if (first && savedAt.current && !picked.current) lastOpened = savedAt.current;
    // The page set again around the same words, as its font comes, isn't reading on either.
    if (stayed) lastOpened = savedAt.current;
    picked.current = false;
    savedAt.current = lastOpened;
    onSave({ pos, progress: l.progress, line: l.line, lastOpened, words: book.words, wordsRead: wordsRead.current, mark });
    const screen = screenWords(l.screen);
    const ahead = marker.ahead(l.progress);
    const asks = askedAt(l, mark);
    if (asks) {
      setAway(null);
      setBehind(asks);
    } else if (first && before && ahead > Math.max(500, screen * 2)) setAway(before);
    else if (ahead <= screen) setAway(null);
  }, [onSave, book, marker, askedAt]);
  // Read on further on another device while the book was open here: it goes there too, unless
  // it's being read aloud or lit up here. Words read and the mark only go forward either way.
  useEffect(() => {
    if (!latest || latest.lastOpened <= savedAt.current) return;
    savedAt.current = latest.lastOpened;
    wordsRead.current = Math.max(wordsRead.current, latest.wordsRead ?? 0);
    marker.follow(latest.mark);
    if (narration.playing || pacing.running || !latest.pos) return;
    const p = latest.pos;
    // Where it lands is where it opens again, not pages read.
    lastAt.current = null;
    jumped.current = true;
    view.current?.listen.reach({ section: p.section, block: p.block, start: p.offset, end: p.offset, text: '' }, 0);
  }, [latest, marker, narration.playing, pacing.running]);
  const goBack = useCallback(() => {
    jumped.current = true;
    if (away) view.current?.listen.reach({ section: away.pos.section, block: away.pos.block, start: away.pos.offset, end: away.pos.offset, text: '' }, 0);
    setAway(null);
  }, [away]);
  /** Moves the mark to this page, the way `move` says, and saves it. */
  const markHere = useCallback((move: (p: MarkPlace) => ReadMark) => {
    const l = here.current;
    if (!l) return;
    const pos = { section: l.section, block: l.block, offset: l.offset };
    const mark = move(withChaptersRead({ pos, progress: l.progress, line: l.line }, book));
    savedAt.current = Date.now();
    onSave({ pos, progress: l.progress, line: l.line, lastOpened: savedAt.current, words: book.words, wordsRead: wordsRead.current, mark });
  }, [onSave, book]);
  /** Read up to here after all: the mark comes to this page. */
  const stayHere = useCallback(() => {
    markHere(marker.set);
    setAway(null);
  }, [marker, markHere]);
  /** Keep reading from here: a new reading, so the mark going back holds on every device. */
  const keepHere = useCallback(() => {
    markHere(marker.restart);
    setBehind(null);
  }, [marker, markHere]);
  /** Back to the mark: where it is among the pages open, or by opening the series again there. */
  const backToMark = useCallback(() => {
    const m = marker.get();
    const at = behind;
    setBehind(null);
    if (!m || !at) return;
    jumped.current = true;
    if (isAway(book, at.mark)) {
      window.dispatchEvent(new CustomEvent('breader:reopen', { detail: { pos: m.pos } }));
      return;
    }
    view.current?.listen.reach({ section: m.pos.section, block: m.pos.block, start: m.pos.offset, end: m.pos.offset, text: '' }, 0);
  }, [marker, behind, book]);
  const names = (i: number) => chapterName(chapterTitles(book, chapters), i);
  const [copyToast, copyToastDone] = useCopyDown(book, record, herePos);
  const awayToast = useMemo<ToastMessage | null>(() => {
    if (!away) return null;
    // A series from a catalogue keeps its places by chapter: its pages can move between openings.
    const i = chapterAt(chapters, { section: book.kind === 'manga' && book.locate ? book.locate(away.pos) : away.pos.section });
    let where = 'further back';
    if (chapters.length > 1) where = `in ${chapterName(chapters, i)}`;
    else if (pdfText) where = `on page ${pageAt(pdfText.pdf.places, away.pos) + 1}`;
    else if (book.kind !== 'flow') where = `on page ${away.pos.section + 1}`;
    return {
      id: 1,
      text: `You were reading ${where} before you jumped here.`,
      stay: true,
      action: { label: 'Go back', run: goBack },
      also: { label: 'Stay here', run: stayHere },
    };
  }, [away, chapters, book, pdfText, goBack, stayHere]);

  /* A quick, mostly sideways swipe turns the page in the paged layouts. */
  let layout: Layout | MangaLayout = settings[settings.style].layout;
  if (pages) layout = settings.pdfLayout;
  if (book.kind === 'manga') layout = mangaLook.layout;
  const paged = layout !== 'scroll';
  /** A manga's pages turning right to left: swipes and arrows go on the other way. */
  const rtl = book.kind === 'manga' && paged && mangaLook.dir === 'rtl';
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  const swipedAt = useRef(-Infinity);
  const onTouchStart = (e: TouchLike) => {
    const t = e.touches[0];
    swipe.current = paged && e.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: e.timeStamp } : null;
  };
  const onTouchEnd = (e: TouchLike) => {
    const s = swipe.current;
    swipe.current = null;
    // A zoomed-in PDF is being moved around, not turned.
    if (!s || closing || e.touches.length || (window.visualViewport?.scale ?? 1) > 1.01) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.4 || e.timeStamp - s.t > 800) return;
    if (window.getSelection()?.toString()) return;
    swipedAt.current = e.timeStamp;
    view.current?.turn((dx < 0) !== rtl ? 1 : -1);
  };
  // While a turn's transition plays, the page under a finger is the document itself, not the stage:
  // a swipe begun then would be lost, and pages flicked through quickly wouldn't all turn.
  const swipes = useRef({ start: onTouchStart, end: onTouchEnd });
  swipes.current = { start: onTouchStart, end: onTouchEnd };
  useEffect(() => {
    const start = (e: globalThis.TouchEvent) => {
      if (e.target === document.documentElement) swipes.current.start(e);
    };
    const end = (e: globalThis.TouchEvent) => {
      if (e.target === document.documentElement) swipes.current.end(e);
    };
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchend', end, { passive: true });
    return () => {
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchend', end);
    };
  }, []);
  // Scrolled, a hand moving the page stops the light as a tap does, so it neither starts over from the
  // top of the screen nor pulls the page back to where it was: the page is the reader's, until
  // Continue or a tap on a sentence.
  const onHandScroll = () => { if (pacing.running && !paged && !closing) pauseLight(); };
  // The tap zones under a swipe mustn't turn the page a second time.
  const onClickCapture = (e: MouseEvent) => {
    if (e.timeStamp - swipedAt.current < 500) { e.stopPropagation(); e.preventDefault(); }
  };
  // In Immersive without a voice, a tap anywhere stops the light, and a tap on a sentence starts it
  // there. Otherwise touch screens, which have no mouse to wake the controls, wake them with a tap
  // mid-page in full screen (or while it reads), and hide them again. On a picture the voice or the
  // light waits at, a tap goes on, and a press keeps it there until it's let go (look.ts).
  const touched = useRef(false);
  const pressed = useRef<number | null>(null);
  const held = useRef(false);
  const onPointerDown = (e: PointerEvent) => {
    touched.current = e.pointerType === 'touch';
    held.current = false;
    if (!looking() || (e.target as HTMLElement).closest('a, button, input, select, textarea')) return;
    const down = e.timeStamp;
    pressed.current = down;
    keepLooking(true);
    const up = (u: Event) => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (pressed.current !== down) return;
      pressed.current = null;
      held.current = u.timeStamp - down > 400;
      keepLooking(false);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  /** A tap on a manga's page, or a click off its panels (MangaView.tsx): as a tap mid-page. */
  const tapPage = () => {
    if (closing || !hush || !touched.current) return;
    if (awake) sleep();
    else wake(3500);
  };
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || closing) return;
    if ((e.target as HTMLElement).closest('a, button, input, select, textarea')) return;
    if (window.getSelection()?.toString()) return;
    if (looking()) { if (!held.current) stopLook(); return; }
    if (pacing.running) { pauseLight(); return; }
    const s = immersive && !narration.playing ? view.current?.listen.pick?.(e.clientX, e.clientY) : null;
    if (s) { tapped(s); return; }
    if (!hush || !touched.current) return;
    if (awake) sleep();
    else wake(3500);
  };

  useEffect(() => {
    if (closing) return;
    // A button clicked keeps the focus, and the browser rings it at the next key: a page turned by
    // key lets go of it first. One reached with Tab keeps its ring.
    let clicked: Element | null = null;
    const onDown = (e: Event) => { clicked = (e.target as Element).closest?.('button') ?? null; };
    const letGo = () => {
      const a = document.activeElement;
      if (a instanceof HTMLElement && a === clicked) a.blur();
    };
    const onKey = (e: KeyboardEvent) => {
      // A keyboard's media keys, where the browser passes them on: play and pause the voice.
      const key = MEDIA_KEYS[e.key];
      if (key) { mediaKey.current(key); e.preventDefault(); return; }
      // A dialog over the book has the keys.
      if (document.querySelector('.modal-root')) return;
      if (e.key === 'Escape') { if (behind) return; if (panel) openPanel(null); else if (choosing) setAsking(false); else onBack(); return; }
      // The browser's own find sees only the chapter on screen: this one reads the whole book.
      // Its keys with Cmd, Ctrl or Alt work from anywhere in the book, as no one types them.
      const held = e.metaKey || e.ctrlKey || e.altKey;
      if (held && isKeyFor(e, 'find')) { e.preventDefault(); openPanel('find'); return; }
      const target = e.target as HTMLElement;
      if (target.closest('[data-panel], .rpanel, input, textarea, [role="dialog"]')) return;
      if (isKeyFor(e, 'light') && !target.closest('a, button') && onEnter.current()) { e.preventDefault(); return; }
      const k = playerKey(e);
      if (k && keyWanted.current(k, e)) {
        letGo();
        e.preventDefault();
        // Held down, only the ones that go by steps repeat.
        const steps = k.do === 'seek' || k.do === 'step' || k.do === 'volume' || k.do === 'speed' || k.do === 'size';
        if (!e.repeat || steps) playerKeyRef.current(k);
        return;
      }
      // A scrolled book leaves Space to the browser, which scrolls it.
      if (layout === 'scroll' && isSpace(e)) return;
      const turn = turnOf(e, rtl, 'nextPage', 'prevPage');
      if (turn) {
        letGo();
        view.current?.turn(turn);
        e.preventDefault();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [panel, choosing, layout, rtl, onBack, openPanel, closing, behind]);

  // The phone's status bar takes the page's colour while the book is open.
  const theme: ThemeName = settings.theme;
  useEffect(() => {
    const bg = body.current && getComputedStyle(body.current).getPropertyValue('--r-bg').trim();
    if (!bg || closing) return;
    return paintBars(bg);
  }, [theme, closing]);

  const onGo = useCallback((item: TocItem) => {
    jumped.current = true;
    view.current?.goTo(item.section, item.anchor);
  }, []);
  const onPick = useCallback((f: number) => {
    jumped.current = true;
    if (chapters.length < 3) { view.current?.goToFraction(f); return; }
    let at = 0;
    chapters.forEach((c, i) => { if (c.start <= f) at = i; });
    const c = chapters[at];
    view.current?.goTo(c.section, c.anchor);
  }, [chapters]);

  const style = book.kind === 'flow' && !pages ? settings.style : 'modern';

  // 2 voices and the music as the server has them; during the design round, as the pretend AI does.
  let twoState: ChromeProps['two'] = 'off';
  let musicState: ChromeProps['music'] = 'off';
  if (ai) {
    twoState = 'soon';
    musicState = 'soon';
  }
  if (marks) twoState = 'ready';
  if (aiStatus.music) musicState = 'ready';
  if (round.fake !== 'live' && ai) {
    if (aiProgress.features.two === 'ready') twoState = 'ready';
    if (aiProgress.features.music === 'ready') musicState = 'ready';
  }
  // The play row over the bottom line, wherever there's a voice or a light to play (design round).
  const hasPlay = (canNarrate && !pictures) || immersive;
  const chromeProps: ChromeProps = {
    book, bookId: record.id, title, loc, chapters, current, settings, update,
    manga: book.kind === 'manga' ? {
      look: mangaLook,
      pick: (patch) => update((s) => withMangaLook(s, record.id, patch, narrow)),
      widen: (width) => update((s) => ({ ...s, mangaWidth: width })),
      pair: (pages) => update((s) => ({ ...s, mangaPages: pages })),
      saver: remoteOf(record.url)?.kind === 'mangadex',
      panels,
      strip,
      coloured: colourCopy ? { on: coloured, toggle: () => setColoured(colourCopy, !coloured) } : null,
    } : null,
    panel, lastPanel, openPanel, pageW, canRemove: !!onRemove, onBack, onRemove: () => onRemove?.(),
    onGo, onPick, body, closing,
    narration: canNarrate && !pictures ? {
      playing: narration.playing,
      listening,
      toggle: onPlay,
      read: onRead,
      stop: narration.stop,
      hush: () => { hushed.current = true; narration.stop(); },
      resume: () => narration.start(fromLight()),
      voiceLang: narration.voiceLang,
      voicesIn: narration.voicesIn,
      byHand: narration.byHand,
      changeLang: () => setAskingLang({ change: true }),
    } : null,
    immersion: immersive ? {
      running: pacing.running,
      waiting: !going && !asking,
      choosing,
      begun: resumable,
      voice: byVoice,
      by: (v: boolean) => {
        if (narration.playing) narration.stop();
        if (pacing.running) pauseLight();
        setByVoice(v);
      },
      choose: () => setAsking(true),
      pause: pauseLight,
      cancel: () => setAsking(false),
      fromTop,
      carryOn,
      paragraphs,
      nowAt,
      pick: (p: Paragraph) => beginAt(p.s),
    } : null,
    focus: { on: focus, toggle: toggleFocus, ask: bar.ask },
    onScreenshot: () => {
      openPanel(null);
      onScreenshot(whereInBook(book.kind, narration.playing));
    },
    note: note?.text ?? null,
    search: pictures ? null : { read: readAll, go: goFound },
    sleep: asked ? {
      asked,
      back: backTo,
      // Awake: the voice carries on, from where it stopped if it faded out.
      awake: () => { openPanel(null); if (asked.stopped && !narration.playing && canNarrate) narration.start(); },
    } : null,
    revisit: aiStatus.revisit ? { load: loadNotes } : null,
    two: twoState,
    music: musicState,
    letAi: onAi,
    aiProgress,
    transport: {
      skip: (seconds) => playerKeyRef.current({ do: 'seek', seconds }),
      step: (dir) => playerKeyRef.current({ do: 'step', dir }),
    },
  };
  const tones = settings.twoColors ?? TWO_COLORS;
  const headShown = !hush || awake || !!panel;
  const langNow = () => textLang(record, book.kind === 'flow' ? book.lang : undefined);
  const vars: Record<string, string> = {
    '--book': tintOf(color),
    '--book-ink': tintInkOf(color),
    '--her-mark': `var(--bc-${tones.F})`,
    '--his-mark': `var(--bc-${tones.M})`,
    '--pw': `${pageW}px`,
  };

  return (
    <div className={`rd t-${settings.theme} st-${style}${hush ? ' is-focus' : ''}${narration.playing ? ' is-aloud' : ''}${listening ? ' is-listening' : ''}${immersive ? ' is-immersed' : ''}${pacing.running ? ' is-pacing' : ''}${bar.hidden ? ' is-barless' : ''}${awake || panel ? ' is-awake' : ''}${still && !panel ? ' is-still' : ''}${hasPlay ? ` has-play play-${round.play}` : ''}`} style={vars as CSSProperties}>
      <div className="rd-body" ref={body}>
        <main className="rd-stage" onTouchStart={onTouchStart} onTouchMove={onHandScroll} onTouchEnd={onTouchEnd} onWheel={onHandScroll} onClickCapture={onClickCapture} onPointerDown={onPointerDown} onClick={onClick} onContextMenu={(e) => { if (looking()) e.preventDefault(); }}>
          <h1 className="sr-only">{title || book.title}</h1>
          {pages ? (
            <PdfView ref={view} book={pages} text={pdfText} lang={langNow} layout={settings.pdfLayout} trim={settings.pdfMargins !== 'full'} look={settings.pdfOwn?.[record.id]} start={startNow} turnStyle="wipe" onLocation={onLocation} onWidth={setPageW} numbered={choosing} head={headShown} />
          ) : book.kind === 'flow' ? (
            <FlowView ref={view} book={book} lang={langNow} style={settings.style} s={settings[settings.style]} start={startNow} turnStyle="wipe" onLocation={onLocation} onWidth={setPageW} numbered={choosing} head={headShown} />
          ) : book.kind === 'manga' ? (
            <MangaView ref={view} book={book} layout={mangaLook.layout} dir={mangaLook.dir} width={mangaLook.width} pages={mangaLook.pages} start={start} onLocation={onLocation} onWidth={setPageW} onTap={tapPage} onGrow={onBook} tint={coloured ? tint : null} />
          ) : null}
        </main>
        <div className="rd-chrome">
          <InstrumentChrome {...chromeProps} />
        </div>
      </div>
      <Toast className="rd-toast" toast={closing || behind || covered ? null : (awayToast ?? copyToast)} onDone={awayToast ? () => setAway(null) : copyToastDone} />
      <AnimatePresence>
        {behind && !closing && <ChapterBack here={names(behind.here)} mark={names(behind.mark)} onKeep={keepHere} onBack={backToMark} onClose={() => setBehind(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {other && !closing && <OtherLanguage key="other" code={other.code} onRead={readInBrowser} onChange={narration.byHand ? changeFromOther : undefined} onClose={() => setOther(null)} />}
        {askingLang && !closing && <AskLanguage key="ask" onPick={pickLanguage} onClose={() => setAskingLang(null)} />}
      </AnimatePresence>
    </div>
  );
}
