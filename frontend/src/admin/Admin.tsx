import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Logo } from '../components/Logo';
import { SelfDestructButton } from '../components/SelfDestructButton';
import { springs } from '../lib/springs';
import { demoAdmin, type Scene } from './demo';
import { liveAdmin, savedToken, saveToken } from './live';
import { MarkerCard } from './Marker';
import { ago, mb, span, useClock } from './format';
import { Label, Percent, Seg } from './parts';
import { Accounts, Music, Workers } from './Side';
import { FeedbackCard } from './Feedback';
import { InfraPane } from './Infra';
import { SourcesCard } from './Sources';
import type { Show } from './sourcesView';
import { useLists } from './lists';
import { markSaid, marksOf, markText, type Mark, type Pane } from './marks';
import type { Admin, Link, Snapshot } from './types';
import '../components/header.css';
import '../components/preview-bar.css';
import './admin.css';
import type { Elements } from '../lib/elements';

/*
 * The admin page, in Breader's own pieces and black, laid out as one big panel under a top bar: the
 * top bar picks the part (the AI marker; health; the accounts and the music upload; readers'
 * feedback; the infra map; readers' own sources), each with a small mark when it has something to
 * look at (marks.ts). Only the part scrolls, never the page.
 * Everything arrives as it happens, pushed by the server (live.ts), behind the admin token.
 *
 * With ?demo it runs on demoAdmin (demo.ts) instead, with a preview bar to switch scenes.
 */
const SCENES: Array<{ v: Scene; label: string }> = [
  { v: 'well', label: 'All well' },
  { v: 'trouble', label: 'Trouble' },
  { v: 'quiet', label: 'Nothing to do' },
];

function readParam<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const v = new URLSearchParams(location.search).get(name);
  const found = allowed.find((a) => a === v);
  if (found) return found;
  return fallback;
}

function writeParam(name: string, value: string, fallback: string) {
  const url = new URL(location.href);
  if (value === fallback) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  history.replaceState(null, '', url);
}

const DEMO = new URLSearchParams(location.search).has('demo');

// The admin page is black, whatever the reader's theme.
document.documentElement.dataset.theme = 'dark';

export function AdminPage() {
  if (DEMO) return <DemoPage />;
  return <LivePage />;
}

/** The real thing: the admin token, then the board on the server's stream. */
function LivePage() {
  const [token, setToken] = useState<string | null>(savedToken);
  const [said, setSaid] = useState<string | null>(null);
  const admin = useMemo(() => {
    if (!token) return null;
    return liveAdmin(token);
  }, [token]);
  if (!admin) {
    const open = (t: string) => {
      saveToken(t);
      setSaid(null);
      setToken(t);
    };
    return <Gate said={said} onToken={open} />;
  }
  const denied = () => {
    saveToken(null);
    setToken(null);
    setSaid('That isn’t the admin token.');
  };
  return <Board admin={admin} onDenied={denied} />;
}

function Gate({ said, onToken }: { said: string | null; onToken: (token: string) => void }) {
  const [value, setValue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onToken(value.trim());
  };
  return (
    <div className="adm">
      <Header link={null} />
      <main className="adm-shell">
        <form className="adm-gate" onSubmit={submit}>
          <div className="adm-paste">
            <input type="password" autoComplete="current-password" placeholder="Admin token" aria-label="Admin token" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
            <button type="submit" className="btn btn-primary adm-small" disabled={!value.trim()}>Open</button>
          </div>
          {said && <p className="adm-bad">{said}</p>}
        </form>
      </main>
    </div>
  );
}

interface PartPick {
  value: Pane;
  onChange: (v: Pane) => void;
  marks: Record<Pane, Mark | null>;
}

function Header({ link, part }: { link: Link | null; part?: PartPick }) {
  return (
    <header className="hdr adm-hdr">
      <div className="hdr-start">
        <Logo />
        <span className="adm-title">Admin</span>
        {part && <span className="adm-sep" aria-hidden="true" />}
        {part && <Seg value={part.value} onChange={part.onChange} label="Part" options={partOptions(part.marks)} />}
      </div>
      {link && (
        <div className="hdr-actions">
          <span className={`adm-live${link === 'live' ? ' is-on' : ''}`}>
            <i aria-hidden="true" />
            <span>{link === 'live' ? 'Live' : 'Connecting'}</span>
          </span>
        </div>
      )}
    </header>
  );
}

/** Everything the server pushes, kept current for as long as the page is open. */
function Board({ admin: given, onDenied, children }: { admin: Admin; onDenied?: () => void; children?: Elements }) {
  const lists = useLists(given);
  const admin = lists.admin;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [link, setLink] = useState<Link>('connecting');
  const [error, setError] = useState<{ text: string } | null>(null);
  useEffect(() => given.watch(setSnap, setLink, (text) => setError({ text })), [given]);
  useEffect(() => {
    if (link === 'denied') onDenied?.();
  }, [link, onDenied]);
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(t);
  }, [error]);
  useClock();
  const [pane, setPane] = useState<Pane>(() => readParam('part', PANE_KEYS, 'marker'));
  useEffect(() => writeParam('part', pane, 'marker'), [pane]);
  // The Sources part's list, kept while another part is open.
  const [sourcesShow, setSourcesShow] = useState<Show>('pick');
  let marks = NO_MARKS;
  if (snap) marks = marksOf({ snap, feedback: lists.feedback, sources: lists.sources, now: Date.now() });

  return (
    <div className="adm">
      <Header link={link} part={{ value: pane, onChange: setPane, marks }} />
      {error && <p className="adm-bad adm-err" role="alert">{error.text}</p>}
      {snap && (
        <main className="adm-shell">
          <div className="adm-body" data-part={pane}>
            <Part pane={pane} snap={snap} admin={admin} sources={{ show: sourcesShow, onShow: setSourcesShow }} />
          </div>
        </main>
      )}
      {children}
    </div>
  );
}

/** The part picked in the top bar, alone in the panel. */
function Part({ pane, snap, admin, sources }: { pane: Pane; snap: Snapshot; admin: Admin; sources: { show: Show; onShow: (v: Show) => void } }) {
  if (pane === 'marker') {
    if (!snap.marker) return <p className="adm-none">The AI marker isn’t running here.</p>;
    return <MarkerCard m={snap.marker} health={snap.health} admin={admin} />;
  }
  if (pane === 'health') {
    return (
      <div className="adm-two">
        <div className="adm-glance-w">
          <Glance snap={snap} />
          <SelfDestructButton />
        </div>
        <Workers jobs={snap.status.jobs} admin={admin} />
      </div>
    );
  }
  if (pane === 'accounts') {
    return (
      <div className="adm-two">
        {snap.accounts && <Accounts list={snap.accounts} admin={admin} />}
        <Music admin={admin} />
      </div>
    );
  }
  if (pane === 'feedback') return <FeedbackCard admin={admin} />;
  if (pane === 'infra') {
    if (!snap.infra) return <p className="adm-none">This server doesn’t report the infra yet.</p>;
    return <InfraPane infra={snap.infra} status={snap.status} />;
  }
  return <SourcesCard admin={admin} show={sources.show} onShow={sources.onShow} />;
}

const PANES: Array<{ v: Pane; label: string }> = [
  { v: 'marker', label: 'Marker' },
  { v: 'health', label: 'Health' },
  { v: 'accounts', label: 'Accounts' },
  { v: 'feedback', label: 'Feedback' },
  { v: 'infra', label: 'Infra' },
  { v: 'sources', label: 'Sources' },
];
const PANE_KEYS = PANES.map((p) => p.v);

const NO_MARKS: Record<Pane, Mark | null> = { marker: null, health: null, accounts: null, feedback: null, infra: null, sources: null };

/** The parts as the top bar lists them, each name with its mark, said in words to a screen reader. */
function partOptions(marks: Record<Pane, Mark | null>) {
  return PANES.map((p) => {
    const mark = marks[p.v];
    let name: string | undefined;
    if (mark) name = p.label + markSaid(p.v, mark);
    return { v: p.v, label: <PartName label={p.label} mark={mark} />, name };
  });
}

/** A part's name, and its mark raised at its top right: a number or a dot. */
function PartName({ label, mark }: { label: string; mark: Mark | null }) {
  if (!mark) return <span>{label}</span>;
  let shown = <i className="adm-mark-dot" />;
  if (mark.kind === 'count') shown = <sup className="adm-mark">{markText(mark.n)}</sup>;
  return (
    <span className="adm-part">
      <span>{label}</span>
      {shown}
    </span>
  );
}

/** The design's demo, on a pretend server. */
function DemoPage() {
  const [scene, setScene] = useState<Scene>(() => readParam('scene', ['well', 'trouble', 'quiet'] as const, 'well'));
  const [round, setRound] = useState(0);
  // A new demo for each scene, and for each reset.
  const admin = useMemo(() => demoAdmin(scene), [scene, round]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => writeParam('scene', scene, 'well'), [scene]);

  return (
    <Board admin={admin}>
      <div className="pv" role="group" aria-label="Preview controls">
        <span className="pv-tag">preview</span>
        {SCENES.map((s) => (
          <button key={s.v} type="button" aria-pressed={scene === s.v} onClick={() => setScene(s.v)}>{s.label}</button>
        ))}
        <span className="pv-sep" />
        <button type="button" onClick={() => setRound(round + 1)}>reset</button>
      </div>
    </Board>
  );
}

type Area = 'server' | 'database' | 'files' | 'sync' | 'libraries' | 'books';

/** The numbers, one tile each; a tap shows the rest of what's known about it. */
function Glance({ snap }: { snap: Snapshot }) {
  const [open, setOpen] = useState<Area | null>(null);
  const st = snap.status;
  const ready = st.files.byStatus.find((f) => f.status === 'ready');
  const dbShare = st.supabase ? (100 * st.supabase.bytes) / st.supabase.freeBytes : 0;
  const fileShare = ready ? (100 * ready.bytes) / st.files.freeBytes : 0;

  const tiles: Array<{ area: Area; label: string; big: string; sub: ReactNode; bad?: boolean }> = [
    { area: 'server', label: 'Server', big: st.server.role === 'laptop' ? 'ThinkPad' : 'Fallback', sub: `up ${span(st.server.uptimeSeconds)}` },
    {
      area: 'database',
      label: 'Database',
      big: st.supabase ? mb(st.supabase.bytes) : 'Down',
      sub: st.supabase ? <Percent value={dbShare} bad={dbShare > 80} label="Database, of the free plan" /> : 'not answering',
      bad: !st.supabase || dbShare > 80,
    },
    {
      area: 'files',
      label: 'Files',
      big: ready ? mb(ready.bytes) : 'None',
      sub: <Percent value={fileShare} bad={fileShare > 80} label="Files, of R2’s free 10 GB" />,
      bad: fileShare > 80,
    },
    {
      area: 'sync',
      label: 'ThinkPad copy',
      big: st.copy?.down ? 'Down' : `${span(st.copy?.lag ?? 0)}`,
      sub: 'behind',
      bad: !!st.copy?.down || (st.copy?.lag ?? 0) > 60,
    },
    { area: 'libraries', label: 'Libraries', big: String(st.libraries?.total ?? '—'), sub: `${st.libraries?.active_week ?? 0} used this week` },
    { area: 'books', label: 'Books', big: String(st.books?.books ?? '—'), sub: `${st.books?.removed ?? 0} removed` },
  ];

  return (
    <section aria-label="At a glance">
      <div className="adm-glance">
        {tiles.map((t) => (
          <button key={t.area} type="button" className={`adm-tile${open === t.area ? ' is-open' : ''}${t.bad ? ' is-bad' : ''}`} aria-expanded={open === t.area} onClick={() => setOpen(open === t.area ? null : t.area)}>
            <Label>{t.label}</Label>
            <b>{t.big}</b>
            <span className="adm-tile-s">{t.sub}</span>
          </button>
        ))}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key={open} className="adm-fold" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <dl className="adm-details">
              {detailsOf(open, snap).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/** What a file's status is called here; any other goes by its own name. */
const FILES_ARE: Record<string, string> = { ready: 'Stored', home: 'On the ThinkPad' };

/** The plumbing behind a tile, for when it's wanted. */
function detailsOf(area: Area, snap: Snapshot): Array<[string, string]> {
  const st = snap.status;
  if (area === 'server') {
    const headers = Object.entries(st.request.headers).map(([k, v]) => `${k}: ${v}`).join(', ');
    return [
      ['Answering', st.server.role === 'laptop' ? 'the ThinkPad' : 'the fallback'],
      ['Release', st.server.release],
      ['Up for', span(st.server.uptimeSeconds)],
      ['Errors to Sentry', st.server.sentry ? 'on' : 'off: SENTRY_DSN isn’t set'],
      ['Your address, as seen', `${st.request.ip}, from ${st.request.from}`],
      ['Forwarding headers', headers || 'none'],
    ];
  }
  if (area === 'database') {
    if (!st.supabase) return [['Database', 'not answering']];
    return [
      ['Size', `${mb(st.supabase.bytes)} of the free ${mb(st.supabase.freeBytes)}`],
      ['Sync timeline', st.supabase.timeline ?? '—'],
      ['Change records kept', String(st.feed?.rows ?? '—')],
    ];
  }
  if (area === 'files') {
    return st.files.byStatus.map((f) => {
      let v = `${f.files} files, ${mb(f.bytes)}`;
      if (f.unused) v += `, ${f.unused} waiting for clean-up`;
      return [FILES_ARE[f.status] ?? f.status, v];
    });
  }
  if (area === 'sync') {
    const rows: Array<[string, string]> = [];
    if (st.copy && !st.copy.down) {
      rows.push(['Behind the database by', span(st.copy.lag ?? 0)]);
      rows.push(['Last full reload', ago(st.copy.loaded_at)]);
    }
    if (st.feed) {
      rows.push(['ThinkPad last read the changes', st.feed.ack === null ? 'never' : `${span(st.feed.ack)} ago`]);
      rows.push(['Changes waiting for it', String(st.feed.unread)]);
    }
    return rows;
  }
  if (area === 'libraries') {
    const l = st.libraries;
    if (!l) return [];
    return [
      ['Libraries', `${l.total}, ${l.key_only} with a key only`],
      ['Used this week', String(l.active_week)],
      ['Expire within 30 days', String(l.expiring)],
      ['Retired', String(l.retired)],
    ];
  }
  const b = st.books;
  if (!b) return [];
  return [
    ['Books', String(b.books)],
    ['Removed', String(b.removed)],
  ];
}
