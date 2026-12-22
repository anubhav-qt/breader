import { useMemo, useState } from 'react';
import { Piece } from '../../components/Boundary';
import { IconChevron, IconDownload, IconPaste, IconPlus, IconSearch } from '../../components/icons';
import { ImportProgress } from '../lists/ImportProgress';
import { lazyPiece } from '../../lib/lazyPiece';
import type { DemoId } from './Demo';
import { BOOKS, MANGA, type Card } from './cards';
import './guide.css';

const Demo = lazyPiece(() => import('./Demo').then((m) => ({ default: m.Demo })));

/*
 * An empty library, saying what it's for and how to fill it: the one thing to do first, big, a
 * second way beside it, and in a few words what Breader does with what's put in, with the guide
 * for the rest. Books and manga show what Breader does first, then how to start. Someone who has
 * emptied their library sees it too; it asks nothing of them.
 * Each card shows how it's done (Demo.tsx), with the button that starts it.
 */

type Act = { label: string; run: () => void } | null;

const hasMouse = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** The cards; a tap on one shows how it's done, with `actOf` its button. */
function Cards({ list, actOf }: { list: Card[]; actOf: (id: DemoId) => Act }) {
  const [open, setOpen] = useState<DemoId | null>(null);
  const act = open ? actOf(open) : null;
  return (
    <>
      <ul className="wl-cards">
        {list.map((c) => (
          <li key={c.id}>
            <button type="button" className="wl-card" onClick={() => setOpen(c.id)}>
              <span>{c.line}</span>
              <em className="wl-how">See how</em>
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Piece onFail={() => setOpen(null)}>
          <Demo
            id={open}
            act={act && { label: act.label, run: () => { setOpen(null); act.run(); } }}
            onClose={() => setOpen(null)}
          />
        </Piece>
      )}
    </>
  );
}

function GuideLink({ label, onGuide }: { label: string; onGuide: () => void }) {
  return (
    <button type="button" className="wl-guide" onClick={onGuide}>
      <span>{label}</span>
      <IconChevron />
    </button>
  );
}

const OPEN_PUBLIC = 'Open Public';

/** The button under a books card's demo. */
function booksAct(id: DemoId, run: { onAdd: () => void; onPaste: () => void; onPublic: () => void }): Act {
  if (id === 'public') return { label: OPEN_PUBLIC, run: run.onPublic };
  if (id === 'listen') return { label: 'Paste text to try it', run: run.onPaste };
  return { label: 'Add a book', run: run.onAdd };
}

/** The button under a manga card's demo. */
function mangaAct(id: DemoId, run: { onBrowse: (() => void) | null; onAdd: () => void; onPublic: () => void }): Act {
  if (id === 'public') return { label: OPEN_PUBLIC, run: run.onPublic };
  if (run.onBrowse) return { label: 'Find manga', run: run.onBrowse };
  return { label: 'Add CBZ files', run: run.onAdd };
}

/** Your own books, none yet. */
export function WelcomeBooks({ onAdd, onPaste, onPublic, onGuide }: { onAdd: () => void; onPaste: () => void; onPublic: () => void; onGuide: () => void }) {
  const mouse = useMemo(hasMouse, []);
  return (
    <div className="wl">
      <Cards list={BOOKS} actOf={(id) => booksAct(id, { onAdd, onPaste, onPublic })} />
      <GuideLink label="Everything Breader does" onGuide={onGuide} />
      <h1 className="wl-h">Start with a book</h1>
      <div className="wl-acts">
        <button type="button" className="btn btn-primary wl-main" onClick={onAdd}><IconPlus /><span> Add a book</span></button>
        <button type="button" className="btn btn-quiet wl-second" onClick={onPaste}><IconPaste /><span> Paste text</span></button>
      </div>
      {mouse && <span className="wl-note">or drop files anywhere here</span>}
    </div>
  );
}

/** Your own manga, none yet. `onBrowse` is null where Breader's computer has nowhere to find manga. */
export function WelcomeManga({ onBrowse, onList, onAdd, onPublic, onGuide }: { onBrowse: (() => void) | null; onList: (() => void) | null; onAdd: () => void; onPublic: () => void; onGuide: () => void }) {
  return (
    <div className="wl">
      <Cards list={MANGA} actOf={(id) => mangaAct(id, { onBrowse, onAdd, onPublic })} />
      <GuideLink label="Everything Breader does" onGuide={onGuide} />
      <h1 className="wl-h">Start with a manga</h1>
      <div className="wl-acts">
        {onBrowse && <button type="button" className="btn btn-primary wl-main" onClick={onBrowse}><IconSearch /><span> Find manga</span></button>}
        {onList && <button type="button" className="btn btn-quiet wl-second" onClick={onList}><IconDownload /><span> Import list</span></button>}
        <button type="button" className={`btn ${onBrowse ? 'btn-quiet wl-second' : 'btn-primary wl-main'}`} onClick={onAdd}><IconPlus /><span> Add CBZ files</span></button>
      </div>
      <ImportProgress />
      {!onBrowse && <span className="wl-note">Breader’s computer can’t look for manga right now.</span>}
    </div>
  );
}

/** Your shared books, none yet: what sharing is, and the two ways in. */
export function WelcomeShared({ manga, onShare, onOpen, onGuide }: { manga: boolean; onShare: () => void; onOpen: () => void; onGuide: () => void }) {
  return (
    <div className="wl">
      <h1 className="wl-h">Share with people you trust</h1>
      <p className="wl-p">
        {`${manga ? 'Manga' : 'Books'} you share show here. Anyone with your key can read them and keep a copy.`}
      </p>
      <div className="wl-acts">
        <button type="button" className="btn btn-primary wl-main" onClick={onShare}><IconPlus /><span>{` ${manga ? 'Share a manga' : 'Share a book'}`}</span></button>
        <button type="button" className="btn btn-quiet wl-second" onClick={onOpen}>Open someone’s library</button>
      </div>
      <GuideLink label="More about sharing" onGuide={onGuide} />
    </div>
  );
}
