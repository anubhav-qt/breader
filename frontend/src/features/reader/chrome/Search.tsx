import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type RefObject } from 'react';
import type { LoadedBook } from '../../../books/types';
import type { Elements } from '../../../lib/elements';
import { chapterName, type Chapter } from '../chapters';
import { find, type Block, type Found } from '../search';
import { CROSS, SEARCH } from './icons';
import { DotIcon } from './parts';

/** The last words looked for, so the drop opens on them again, to go from match to match. */
let last: { book: LoadedBook | null; q: string } = { book: null, q: '' };

/** What looking through the book needs: its chapters, its words read once they're asked for, and where a match leads. */
export interface BookSearch {
  chapters: Chapter[];
  read: (onRead?: (done: number, of: number) => void) => Promise<Block[]>;
  onGo: (f: Found) => void;
}

/** A search shorter than this finds half the book. */
const LEAST = 2;

/** How far the reading has got, then how many places were found; nothing till there's enough to look for. */
function statusOf(blocks: Block[] | null, reading: number, result: ReturnType<typeof find> | null): string {
  if (!blocks) return `Reading the book… ${Math.round(reading * 100)}%`;
  if (!result) return '';
  const n = result.found.length;
  if (n === 0) return 'No match';
  if (result.more) return `First ${n}`;
  if (n === 1) return '1 place';
  return `${n} places`;
}

/** The words looked for and every place that says them, by chapter. The book is read once it's `on`. */
function useFinder(book: LoadedBook, { chapters, read }: BookSearch, on: boolean) {
  const [q, setQ] = useState(() => (last.book === book ? last.q : ''));
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [reading, setReading] = useState(0);

  useEffect(() => {
    if (!on) return;
    let here = true;
    void read((done, of) => { if (here) setReading(done / of); }).then((b) => { if (here) setBlocks(b); });
    return () => { here = false; };
  }, [read, on]);
  useEffect(() => { last = { book, q }; }, [book, q]);

  const wanted = useDeferredValue(q.trim());
  const long = wanted.length >= LEAST;
  const result = useMemo(() => (blocks && long ? find(blocks, wanted) : null), [blocks, long, wanted]);
  const groups = useMemo(() => {
    const chapterOf = (section: number) => chapters.reduce((at, c, i) => (c.section <= section ? i : at), 0);
    const out: Array<{ ch: number; items: Found[] }> = [];
    for (const f of result?.found ?? []) {
      const ch = chapterOf(f.s.section);
      if (out[out.length - 1]?.ch === ch) out[out.length - 1].items.push(f);
      else out.push({ ch, items: [f] });
    }
    return out;
  }, [result, chapters]);

  return { q, setQ, wanted, long, groups, status: statusOf(blocks, reading, result), first: result?.found[0] };
}

type Finder = ReturnType<typeof useFinder>;

/** The words' field: Enter goes to the first place that says them. */
function Field({ finder, onGo, field, ...rest }: { finder: Finder; onGo: BookSearch['onGo']; field: RefObject<HTMLInputElement | null> } & ComponentProps<'input'>) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !finder.first) return;
    e.preventDefault();
    onGo(finder.first);
  };
  return (
    <input
      {...rest}
      ref={field}
      className="vs-input"
      type="search"
      value={finder.q}
      onChange={(e) => finder.setQ(e.target.value)}
      onKeyDown={onKeyDown}
      enterKeyHint="search"
      autoComplete="off"
      spellCheck={false}
      aria-label="Words to find"
    />
  );
}

function Places({ finder, chapters, onGo }: { finder: Finder; chapters: Chapter[]; onGo: BookSearch['onGo'] }) {
  return (
    <div className="p-list fd-list">
      {finder.groups.map((g) => (
        <div key={`${g.ch}.${g.items[0].s.section}.${g.items[0].s.block}.${g.items[0].s.start}`} className="fd-group">
          {chapters.length > 1 && <div className="fd-ch">{chapterName(chapters, g.ch)}</div>}
          {g.items.map((f) => (
            <button key={`${f.s.section}.${f.s.block}.${f.s.start}`} type="button" className="p-item fd-item" onClick={() => onGo(f)}>
              <span className="fd-snip" translate="no"><span>{f.before}</span><b>{f.s.text}</b><span>{f.after}</span></span>
              <span className="p-item-s">{`${Math.round(f.f * 100)}%`}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** The magnifier's drop: words remembered, and every place in the book that says them, by chapter. */
export function SearchPanel({ book, search }: { book: LoadedBook; search: BookSearch }) {
  const finder = useFinder(book, search, true);
  const field = useRef<HTMLInputElement>(null);
  // A mouse types straight away; a touch screen's keyboard waits for a tap in the field, unless
  // there's nothing in it yet.
  useEffect(() => {
    if (!matchMedia('(hover: none)').matches || !finder.q) field.current?.focus();
    else field.current?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="pnl pp fd">
      <div className="pp-head">
        <div className="pnl-h">Search</div>
        <Field finder={finder} field={field} onGo={search.onGo} placeholder="Words you remember" />
        <p className="p-note fd-status" role="status">{finder.status}</p>
      </div>
      <Places finder={finder} chapters={search.chapters} onGo={search.onGo} />
    </div>
  );
}

/**
 * Contents on a small screen, with the search in it: the chapters (`children`), and in their place what
 * the words typed find. Words kept from last time wait in the field till it's tapped, so it always opens
 * on the chapters.
 */
export function ContentsSearch({ book, search, children }: { book: LoadedBook; search: BookSearch; children: Elements }) {
  const [asked, setAsked] = useState(false);
  const finder = useFinder(book, search, asked);
  const field = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const tapped = useRef(false);
  const finding = asked && finder.long;

  // What's found is read from its start, however far down the chapters were.
  useLayoutEffect(() => {
    if (finding) top.current?.parentElement?.scrollTo(0, 0);
  }, [finding, finder.wanted]);

  // The first tap picks last time's words whole, so typing takes their place. Not as the focus comes:
  // Safari puts the cursor in after that, and they'd be picked no more. Words typed since it opened are never picked.
  const keepCursor = () => { tapped.current = true; };
  const onClick = () => {
    if (tapped.current) return;
    keepCursor();
    field.current?.select();
  };
  const clear = () => {
    keepCursor();
    finder.setQ('');
    field.current?.focus();
  };

  return (
    <div ref={top} className="pnl pp fd">
      <div className="pp-head">
        <div className="pnl-h">Contents</div>
        <div className="fd-box">
          <DotIcon rows={SEARCH} />
          <Field finder={finder} field={field} onGo={search.onGo} onFocus={() => setAsked(true)} onClick={onClick} onInput={keepCursor} placeholder="Search the book" />
          {finder.q && <button type="button" className="fd-clear" onClick={clear} aria-label="Clear"><DotIcon rows={CROSS} /></button>}
        </div>
        <p className="p-note fd-status" role="status">{finding ? finder.status : ''}</p>
      </div>
      {finding ? <Places finder={finder} chapters={search.chapters} onGo={search.onGo} /> : children}
    </div>
  );
}
