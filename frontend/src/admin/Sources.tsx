import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { TRIAL_STEPS, type ExtensionAdminRow, type ExtensionState, type TrialStepResult } from '@breader/shared/extensions';
import { IconCheck, IconDash } from '../components/icons';
import { Ring } from '../components/Ring';
import { springs } from '../lib/springs';
import { ago } from './format';
import { Label, Seg } from './parts';
import { askFactsOf, countOf, factsOf, isAskShow, shownAsks, shownRows, tickedOf, type AskedName, type AskShow, type Show, type TickState } from './sourcesView';
import type { Admin, SourceAct } from './types';

/*
 * Readers' own sources (docs/extensions-plan.md): what readers asked for and how its trial went,
 * waiting for the owner's pick; what's approved, off or refused; or the whole store. Tick some,
 * then try, approve or refuse them at once. Trackers and Languages: the ones readers asked for by
 * name (Connect Trackers, Sources' Request a Language), ticked and marked Done.
 */

const SHOWS: Array<{ v: Show; label: string }> = [
  { v: 'pick', label: 'To pick' },
  { v: 'approved', label: 'Approved' },
  { v: 'off', label: 'Off' },
  { v: 'refused', label: 'Refused' },
  { v: 'store', label: 'All of the store' },
  { v: 'trackers', label: 'Trackers' },
  { v: 'languages', label: 'Languages' },
];

const STATE_WORDS: Record<ExtensionState, string> = {
  new: 'Not tried',
  queued: 'Trying',
  passed: 'Passed',
  failed: 'Failed',
  approved: 'Approved',
  refused: 'Refused',
  off: 'Off',
};

const STEP_WORDS: Record<string, string> = {
  install: 'Install',
  list: 'List',
  search: 'Search',
  chapters: 'Chapters',
  pages: 'Pages',
  pictures: 'Pictures',
};

const NONE: ReadonlySet<string> = new Set();

const ACTS: Array<{ act: SourceAct; label: string; className: string }> = [
  { act: 'trial', label: 'Try', className: 'btn btn-quiet adm-small' },
  { act: 'approve', label: 'Approve', className: 'btn btn-primary adm-small' },
  { act: 'refuse', label: 'Refuse', className: 'btn btn-danger adm-small' },
];

export function SourcesCard({ admin, show, onShow }: { admin: Admin; show: Show; onShow: (v: Show) => void }) {
  const [worth, setWorth] = useState<ExtensionAdminRow[] | null>(null);
  const [store, setStore] = useState<ExtensionAdminRow[] | null>(null);
  const [asks, setAsks] = useState<Record<AskShow, AskedName[] | null>>({ trackers: null, languages: null });
  const [find, setFind] = useState('');
  // Ticks belong to the list they were made in, so another list starts with none in the same frame.
  const [ticks, setTicks] = useState<{ show: Show; keys: ReadonlySet<string> }>(() => ({ show, keys: NONE }));
  let ticked = NONE;
  if (ticks.show === show) ticked = ticks.keys;
  const setTicked = (keys: ReadonlySet<string>) => setTicks({ show, keys });
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Held at once, so a second click before the page redraws sends nothing.
  const acting = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (all: boolean) => {
    try {
      const rows = await admin.sources(all);
      if (all) setStore(rows);
      else setWorth(rows);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [admin]);
  const loadAsks = useCallback(async (which: AskShow) => {
    try {
      let rows: AskedName[];
      if (which === 'languages') rows = await admin.languageAsks();
      else rows = await admin.trackerAsks();
      setAsks((had) => ({ ...had, [which]: rows }));
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [admin]);

  useEffect(() => {
    void load(false);
    void loadAsks('trackers');
    void loadAsks('languages');
  }, [load, loadAsks]);
  useEffect(() => {
    if (show === 'store' && !store) void load(true);
  }, [show, store, load]);
  // Asks come in while the page is open: Trackers and Languages ask again each time they open.
  let askShow: AskShow | null = null;
  if (isAskShow(show)) askShow = show;
  useEffect(() => {
    if (askShow) void loadAsks(askShow);
  }, [askShow, loadAsks]);
  // Each list starts with nothing open.
  useEffect(() => {
    setOpen(null);
  }, [show]);
  // A trial runs on its own: while one waits, the list is asked again every few seconds.
  const trying = (worth ?? []).some((r) => r.state === 'queued');
  useEffect(() => {
    if (!trying) return;
    const t = window.setInterval(() => void load(false), 5000);
    return () => window.clearInterval(t);
  }, [trying, load]);

  const rows = useMemo(() => {
    if (isAskShow(show)) return null;
    return shownRows(show, worth, store, find);
  }, [show, worth, store, find]);
  const askRows = useMemo(() => {
    if (!askShow) return null;
    return shownAsks(asks[askShow], find);
  }, [askShow, asks, find]);
  let shownKeys: string[];
  if (askShow) shownKeys = (askRows ?? []).map((r) => r.key);
  else shownKeys = (rows ?? []).map((r) => r.pkg);

  const pick = (v: Show) => {
    setTicks({ show: v, keys: NONE });
    onShow(v);
  };
  const countFor = (v: Show): number | null => {
    if (!isAskShow(v)) return countOf(v, worth, store);
    const rowsOf = asks[v];
    if (!rowsOf) return null;
    return rowsOf.length;
  };
  const tick = (key: string) => {
    const next = new Set(ticked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTicked(next);
  };
  const tickAll = () => {
    if (shownKeys.length > 0 && shownKeys.every((k) => ticked.has(k))) {
      setTicked(new Set());
      return;
    }
    setTicked(new Set(shownKeys));
  };
  /** Runs one bulk action on what's ticked, once at a time, then clears the ticks. */
  const bulk = async (run: (keys: string[]) => Promise<void>) => {
    if (acting.current || ticked.size === 0) return;
    acting.current = true;
    setBusy(true);
    try {
      await run([...ticked]);
      setTicked(new Set());
    } catch (e) {
      setError(messageOf(e));
    }
    acting.current = false;
    setBusy(false);
  };
  const act = (what: SourceAct) => bulk(async (pkgs) => {
    await admin.sourcesAct(pkgs, what);
    await load(false);
    if (store) await load(true);
  });
  const done = () => bulk(async (keys) => {
    if (!askShow) return;
    if (askShow === 'languages') await admin.languageAsksDone(keys);
    else await admin.trackerAsksDone(keys);
    await loadAsks(askShow);
  });

  let findLabel = 'Find a source';
  if (show === 'trackers') findLabel = 'Find a tracker';
  if (show === 'languages') findLabel = 'Find a language';
  let waiting = !rows;
  if (askShow) waiting = !askRows;

  return (
    <section className="adm-card adm-src adm-fill" aria-label="Sources">
      <div className="adm-src-h">
        <Tick state={tickedOf(shownKeys, ticked)} label="Tick every one shown" disabled={shownKeys.length === 0} onClick={tickAll} />
        <Seg value={show} onChange={pick} label="Show" options={SHOWS.map((s) => ({ v: s.v, label: <SegLabel text={s.label} count={countFor(s.v)} /> }))} />
        <input
          className="adm-src-find"
          type="search"
          value={find}
          maxLength={100}
          placeholder={findLabel}
          aria-label={findLabel}
          onChange={(e) => setFind(e.target.value)}
        />
      </div>
      {error && <p className="adm-bad" role="alert">{error}</p>}
      <AnimatePresence initial={false}>
        {ticked.size > 0 && (
          <motion.div key="bulk" className="adm-fold" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <div className="adm-src-bulk">
              <span>{`${ticked.size} ticked`}</span>
              {askShow && <button type="button" className="btn btn-primary adm-small" disabled={busy} onClick={() => void done()}>Done</button>}
              {!askShow && ACTS.map((a) => (
                <button key={a.act} type="button" className={a.className} disabled={busy} onClick={() => void act(a.act)}>{a.label}</button>
              ))}
              <button type="button" className="btn btn-ghost adm-small" disabled={busy} onClick={() => setTicked(new Set())}>Clear</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {waiting && !error && <p className="adm-src-wait" aria-label="Loading"><Ring size={20} /></p>}
      {shownKeys.length > 0 && (
        <div className="adm-src-list adm-scroll" role="list">
          {(rows ?? []).map((r) => (
            <SourceRow key={r.pkg} r={r} ticked={ticked.has(r.pkg)} open={open === r.pkg} onTick={() => tick(r.pkg)} onOpen={() => setOpen(open === r.pkg ? null : r.pkg)} />
          ))}
          {(askRows ?? []).map((r) => (
            <AskRow key={r.key} r={r} ticked={ticked.has(r.key)} onTick={() => tick(r.key)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A tracker or language readers asked for: its name as first typed, how many libraries and when. */
function AskRow({ r, ticked, onTick }: { r: AskedName; ticked: boolean; onTick: () => void }) {
  let tickState: TickState = 'false';
  if (ticked) tickState = 'true';
  return (
    <div className="adm-src-row" role="listitem">
      <Tick state={tickState} label={r.name} onClick={onTick} />
      <span className="adm-src-t">
        <b>{r.name}</b>
        <span className="adm-dim">{askFactsOf(r)}</span>
      </span>
    </div>
  );
}

function SegLabel({ text, count }: { text: string; count: number | null }) {
  return (
    <span className="adm-src-seg">
      <span>{text}</span>
      {count !== null && <span className="adm-count">{String(count)}</span>}
    </span>
  );
}

/** Add to's tick box (features/add/addTo.css), on its own. */
function Tick({ state, label, disabled, onClick }: { state: TickState; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={state} aria-label={label} className="adm-tick" disabled={disabled} onClick={onClick}>
      {state === 'true' && <IconCheck />}
      {state === 'mixed' && <IconDash />}
    </button>
  );
}

function SourceRow({ r, ticked, open, onTick, onOpen }: { r: ExtensionAdminRow; ticked: boolean; open: boolean; onTick: () => void; onOpen: () => void }) {
  let tickState: TickState = 'false';
  if (ticked) tickState = 'true';
  return (
    <div className={`adm-src-row is-${r.state}`} role="listitem">
      <Tick state={tickState} label={r.name} onClick={onTick} />
      <button type="button" className="adm-src-open" aria-expanded={open} onClick={onOpen}>
        <span className="adm-src-t">
          <b>{r.name}</b>
          <span className="adm-chips">
            <span className="adm-chip">{r.lang}</span>
            {r.adult && <span className="adm-chip">18+</span>}
          </span>
          <span className="adm-dim">{factsOf(r)}</span>
        </span>
        <TrialDots r={r} />
        <span className="adm-src-state">{STATE_WORDS[r.state]}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="more" className="adm-fold adm-src-more" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <SourceMore r={r} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Its trial, a square a step: passed filled, failed red, not reached empty. */
function TrialDots({ r }: { r: ExtensionAdminRow }) {
  const steps = r.trial?.steps ?? [];
  let said = 'Not tried';
  if (r.trial && r.trial.ok) said = 'Every step worked';
  if (r.trial && !r.trial.ok) {
    const failed = steps.find((s) => !s.ok);
    if (failed) said = `Stopped at ${STEP_WORDS[failed.step].toLowerCase()}`;
  }
  return (
    <span className="adm-trial" role="img" aria-label={said}>
      {TRIAL_STEPS.map((step) => <i key={step} className={dotClassOf(steps.find((s) => s.step === step))} />)}
    </span>
  );
}

function dotClassOf(s: TrialStepResult | undefined): string | undefined {
  if (!s) return undefined;
  if (s.ok) return 'is-ok';
  return 'is-bad';
}

/** Its trial step by step, and what readers said asking for it. */
function SourceMore({ r }: { r: ExtensionAdminRow }) {
  const asks = r.asks.filter((a) => a.note.trim());
  return (
    <div className="adm-src-b">
      {r.trial && (
        <div className="adm-src-trial">
          <Label>{`Tried ${ago(r.trial.at)}`}</Label>
          <dl>
            {r.trial.steps.map((s) => (
              <div key={s.step} className={s.ok ? undefined : 'is-bad'}>
                <dt>{STEP_WORDS[s.step]}</dt>
                <dd>{`${(s.ms / 1000).toFixed(1)} s`}</dd>
                {s.said && <dd>{s.said}</dd>}
              </div>
            ))}
          </dl>
        </div>
      )}
      {asks.length > 0 && (
        <ul className="adm-src-asks">
          {asks.map((a) => (
            <li key={a.at}>
              <p>{a.note}</p>
              <span className="adm-dim">{ago(a.at)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="adm-dim adm-src-pkg">{r.pkg}</p>
    </div>
  );
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
