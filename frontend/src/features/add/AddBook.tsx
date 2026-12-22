import { useEffect, useRef, useState, type DragEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Modal } from '../../components/Modal';
import { IconPaste, IconUpload } from '../../components/icons';
import { ACCEPT, coverOf, detectFormat, parseSource, titleFromName } from '../../books/load';
import { isEmptyFile } from '../../books/empty';
import { refusedWhy } from '../../books/refused';
import type { BookRecord, Format, LoadedBook } from '../../books/types';
import { colorVars } from '../../data/colors';
import { recordFromBook } from '../../books/record';
import { cutText } from '../../lib/cutText';
import { springs } from '../../lib/springs';
import { AI_LABEL, AI_WHY } from '../../books/ai';
import { AiSwitch } from '../ai/AiStatus';
import { detectSeries, spellSeries, type FoundSeries, type SeriesName } from '../gallery/series';
import { SeriesField, type SeriesValue } from '../gallery/SeriesField';
import { GenreField } from '../gallery/GenreField';
import { BulkAdd } from './BulkAdd';
import type { Where } from './AddWhere';
import { forgetPasted, keepPasted, readPasted, type Pasted } from './pasted';
import { WhoReads } from './WhoReads';
import './add.css';
import { Ring } from '../../components/Ring';
import { oneAtATime } from '../../lib/oneAtATime';

type Step =
  | { kind: 'choose' }
  | { kind: 'paste' }
  | { kind: 'reading'; name: string }
  /** Several files at once (BulkAdd.tsx). */
  | { kind: 'bulk'; files: File[] }
  | { kind: 'decide'; book: LoadedBook; data: Blob | string; format: Format; name: string; size: number; color: string; found: FoundSeries | null }
  | { kind: 'error'; message: string };

interface Props {
  initialFile?: File | null;
  initialMode?: 'file' | 'paste';
  /** Added from the Manga shelf: it asks for manga, with no text to paste. */
  manga?: boolean;
  hasKey: boolean;
  /** The colour a book will get, from the library's pool, leaving out any `taken` already. */
  nextColor: (taken?: string[]) => string;
  /** Start on "Shared with your key" when adding from the reader's own shared library. */
  defaultShared?: boolean;
  /** Every series in either library, offered as a series name is typed. */
  knownSeries: SeriesName[];
  /** The genres to start from: its series', its author's, or what its file says (gallery/fill.ts). */
  genreFor: (book: { author: string; series?: string; subjects?: string[] }) => string;
  onClose: () => void;
  /** `ai`: the reader let an AI read along with them (books/ai.ts). */
  onAdded: (rec: BookRecord, data: Blob | string, cover?: Blob, opts?: { ai: boolean; tokens?: string[] }) => Promise<void>;
  /** Asks where it goes when the reader has shared libraries to add to; null when they cancel. */
  whereTo: () => Promise<Where | null>;
  /** Makes the library's first key; null when another tab made it first. */
  makeKey: () => Promise<string | null>;
}

const MB = 1024 * 1024;
const sizeText = (b: number) => (b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function AddBook({ initialFile, initialMode, manga = false, hasKey, nextColor, defaultShared = false, knownSeries, genreFor, onClose, onAdded, whereTo, makeKey }: Props) {
  const [step, setStep] = useState<Step>(initialMode === 'paste' ? { kind: 'paste' } : { kind: 'choose' });
  const [shared, setShared] = useState(defaultShared);
  const [inSeries, setInSeries] = useState(false);
  const [readAlong, setReadAlong] = useState(false);
  const [series, setSeries] = useState<SeriesValue>({ name: '', num: '' });
  /** Genre ids joined by commas, '' for none: the genres every reader of a shared copy starts with. */
  const [genre, setGenre] = useState('');
  const [dragging, setDragging] = useState(false);
  const [pasted, setPasted] = useState<Pasted>(readPasted);
  const paste = (next: Pasted) => {
    setPasted(next);
    keepPasted(next);
  };
  const fileInput = useRef<HTMLInputElement>(null);

  /** On to choosing who can read it, with the series and genres found for the book already filled in. */
  const decide = (book: LoadedBook, data: Blob | string, format: Format, name: string, size: number, fileName?: string) => {
    const found = detectSeries(book.title, fileName, book.kind !== 'pdf' ? book.series : undefined, knownSeries);
    setInSeries(!!found);
    setSeries({ name: found?.name ?? '', num: found?.index !== undefined ? String(found.index) : '' });
    setGenre(genreFor({ author: book.author, series: found?.name, subjects: book.kind !== 'pdf' ? book.subjects : undefined }));
    setStep({ kind: 'decide', book, data, format, name, size, color: nextColor(), found });
  };

  const read = async (file: File) => {
    const format = detectFormat(file);
    if (!format) {
      setStep({ kind: 'error', message: `Breader can’t open “${file.name}”. Choose an EPUB, PDF, TXT, Markdown or CBZ file.` });
      return;
    }
    if (await isEmptyFile(file, format)) {
      setStep({ kind: 'error', message: `“${file.name}” is empty.` });
      return;
    }
    setStep({ kind: 'reading', name: file.name });
    try {
      const book = await parseSource(file, format, titleFromName(file.name));
      decide(book, file, format, file.name, file.size, file.name);
    } catch (e) {
      console.error(e);
      const why = refusedWhy(e);
      let message = `Breader couldn’t read “${file.name}”. It may be damaged or copy-protected.`;
      if (why) message = `“${file.name}” ${why}.`;
      setStep({ kind: 'error', message });
    }
  };

  useEffect(() => {
    if (initialFile) void read(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readPaste = async () => {
    const text = pasted.text.trim();
    if (!text) return;
    const title = pasted.title.trim() || cutText(text.split('\n')[0].replace(/^#+\s*/, ''), 80);
    let book: LoadedBook;
    try {
      book = await parseSource(text, 'Text', title);
    } catch (e) {
      setStep({ kind: 'error', message: `This text ${refusedWhy(e) ?? 'couldn’t be read'}.` });
      return;
    }
    if (pasted.title.trim()) book.title = pasted.title.trim();
    decide(book, text, 'Text', 'Pasted text', new Blob([text]).size);
  };

  /** One file goes on as ever; several get a row each. */
  const pick = (files: File[]) => {
    if (files.length > 1) setStep({ kind: 'bulk', files });
    else if (files[0]) void read(files[0]);
  };

  /*
   * Books need a key to reach the server, shared ones to reach anyone given it. The first is made
   * quietly: Settings shows it, and the library's tip asks a logged-out reader to log in.
   */
  const afterAdding = async (close: boolean) => {
    if (!hasKey) await makeKey();
    if (close) onClose();
  };

  const add = async () => {
    if (step.kind !== 'decide') return;
    const where = await whereTo();
    if (!where) return;
    const { book, data, format, color } = step;
    const rec = recordFromBook(book, format, shared, color);
    // Standalone unless it's in a series, whatever its file says.
    const name = inSeries ? spellSeries(series.name.trim(), knownSeries) : '';
    const n = Number(series.num.trim().replace(',', '.'));
    delete rec.series;
    delete rec.seriesIndex;
    if (name) {
      rec.series = name;
      if (series.num.trim() && Number.isFinite(n) && n >= 0 && n <= 10_000) rec.seriesIndex = n;
    }
    if (genre) rec.genre = genre;
    const cover = await coverOf(book);
    book.cleanup?.();
    await onAdded(rec, data, cover, { ai: readAlong && format !== 'CBZ', tokens: where.tokens });
    if (format === 'Text') forgetPasted();
    await afterAdding(true);
  };

  // A double click adds it once (oneAtATime); the button waits while it goes in.
  const [adding, setAdding] = useState(false);
  const latestAdd = useRef(add);
  latestAdd.current = add;
  const addOnce = useRef(oneAtATime(async () => {
    setAdding(true);
    try {
      await latestAdd.current();
    } finally {
      setAdding(false);
    }
  })).current;

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    pick(Array.from(e.dataTransfer.files));
  };

  let title = 'Add a book';
  if (manga) title = 'Add manga';
  else if (step.kind === 'bulk') title = 'Add books';

  return (
    <Modal title={title} onClose={onClose} width={step.kind === 'bulk' ? 600 : 480}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={step.kind}
          initial={{ opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16, transition: { duration: 0.12 } }}
          transition={springs.snappy}
          className="add"
        >
          {step.kind === 'choose' && (
            <>
              <div
                className={`add-drop${dragging ? ' is-over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <IconUpload />
                <b>{manga ? 'Drop manga here' : 'Drop books here'}</b>
                <span>{manga ? 'CBZ files, a volume or a chapter each, one or several' : 'EPUB, PDF, TXT, Markdown or CBZ, one or several'}</span>
                <button type="button" className="btn btn-primary" onClick={() => fileInput.current?.click()}>Choose files</button>
                <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => pick(Array.from(e.target.files ?? []))} />
              </div>
              {!manga && (
                <>
                  <div className="add-or">or</div>
                  <button type="button" className="add-row" onClick={() => setStep({ kind: 'paste' })}>
                    <IconPaste /><span> Paste text</span>
                  </button>
                </>
              )}
            </>
          )}

          {step.kind === 'paste' && (
            <>
              <label className="add-label" htmlFor="paste-title">Title</label>
              <input id="paste-title" className="add-input" placeholder="Taken from the first line if empty" value={pasted.title} onChange={(e) => paste({ ...pasted, title: e.target.value })} />
              <label className="add-label" htmlFor="paste-text">Text</label>
              <textarea id="paste-text" className="add-text" autoFocus value={pasted.text} onChange={(e) => paste({ ...pasted, text: e.target.value })} />
              <div className="add-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setStep({ kind: 'choose' })}>Back</button>
                <button type="button" className="btn btn-primary" disabled={!pasted.text.trim()} onClick={() => void readPaste()}>Continue</button>
              </div>
            </>
          )}

          {step.kind === 'reading' && (
            <div className="add-busy">
              <Ring size={16} />
              <span>{`Reading ${step.name}…`}</span>
            </div>
          )}

          {step.kind === 'decide' && (
            <>
              <div className="add-file">
                <span className="add-fic" style={colorVars(step.color)} />
                <div>
                  <b>{step.book.title}</b>
                  <span>{[step.book.author, step.format === 'Text' ? 'Pasted text' : step.format, sizeText(step.size)].filter(Boolean).join(' · ')}</span>
                </div>
              </div>
              <WhoReads shared={shared} onChange={setShared} />
              <label className="add-label" htmlFor="add-genre">Genres</label>
              <GenreField id="add-genre" value={genre} className="add-input" onPick={setGenre} />
              <div className="add-switch">
                <span className="add-label" id="add-series">Part of a series</span>
                <button type="button" className="switch" role="switch" aria-checked={inSeries} aria-labelledby="add-series" onClick={() => setInSeries(!inSeries)} />
              </div>
              <AnimatePresence initial={false}>
                {inSeries && (
                  <motion.div
                    key="series"
                    className="add-series"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={springs.snappy}
                  >
                    <SeriesField id="add-series-name" value={series} known={knownSeries} inputClass="add-input" onChange={setSeries} autoFocus={!series.name} />
                    {step.found && series.name.trim() === step.found.name && (
                      <span className="add-found">{step.found.from === 'file' ? 'Found in the book’s details' : 'Guessed from its title'}</span>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
              {/* A manga's pages are pictures: nothing for an AI to read along with. */}
              {step.format !== 'CBZ' && (
                <AiSwitch id="add-ai" label={AI_LABEL} why={AI_WHY} on={readAlong} onChange={setReadAlong} />
              )}
              <div className="add-actions">
                <button type="button" className="btn btn-ghost" disabled={adding} onClick={() => setStep({ kind: 'choose' })}>Choose another</button>
                <button type="button" className="btn btn-primary" disabled={adding} onClick={() => void addOnce.run()}>{step.format === 'CBZ' ? 'Add manga' : 'Add book'}</button>
              </div>
            </>
          )}

          {step.kind === 'bulk' && (
            <BulkAdd
              files={step.files}
              defaultShared={defaultShared}
              knownSeries={knownSeries}
              nextColor={nextColor}
              genreFor={genreFor}
              onAdded={onAdded}
              whereTo={whereTo}
              onBack={() => setStep({ kind: 'choose' })}
              onDone={(count, failed) => { if (count) void afterAdding(!failed); }}
            />
          )}

          {step.kind === 'error' && (
            <>
              <p className="add-error">{step.message}</p>
              <div className="add-actions">
                <button type="button" className="btn btn-primary" onClick={() => setStep({ kind: 'choose' })}>Choose another file</button>
              </div>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </Modal>
  );
}
