import { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { springs } from '../lib/springs';
import type { CallNow, MarkerHealth, MarkerProcess, MarkerStop } from '@breader/shared/health';
import { ago, modelName, span, toneOf, until } from './format';
import { callAge, callLine, callsOut } from './health';
import { ModelsDialog, StagesDialog } from './Models';
import { Dots, Label, PartDots, Percent, Seg, Stepper, Switch } from './parts';
import { pickable, statsLine, statsOf } from './stats';
import { STEPS, stepsFor, TASK_NAMES, type Admin, type Marker, type MarkerSettings, type Models, type ReaderLine, type Task, type Waiting, type Working } from './types';

/*
 * The AI marker: how far through the library it is, each book it's on, step by step, with what
 * each step does, who's doing it and what it just did; then the queue, to reorder, keep back or try
 * again. Its settings open at the top, and from there NVIDIA's models; who does each stage opens
 * from the top for every book, or from a book for that one.
 */

/** What's open over the card: NVIDIA's models, or the stages, for every book or one. */
type Dialog = { kind: 'models' } | { kind: 'stages'; book?: { id: string; title: string } } | null;

const keyOf = (x: { id: string; task: Task }) => `${x.id}:${x.task}`;

/** How far a book is through its task, out of 100: its steps done, and the parts of the one it's on. */
function percentOf(w: Working) {
  const steps = stepsFor(w).filter((s) => !w.skipped.includes(s.key));
  const at = steps.findIndex((s) => s.key === w.step);
  let part = 0;
  if (w.parts.length) {
    const done = w.parts.filter((p) => p === 'done' || p === 'backup').length;
    part = done / w.parts.length;
  }
  return Math.floor((100 * (at + part)) / steps.length);
}

/** A last stop older than this isn't shown. */
const STOP_SHOWN_MS = 24 * 3600 * 1000;

export function MarkerCard({ m, health, admin }: { m: Marker; health?: MarkerHealth; admin: Admin }) {
  const [open, setOpen] = useState<string | null>(() => (m.working[0] ? keyOf(m.working[0]) : null));
  const [setting, setSetting] = useState(false);
  const [filter, setFilter] = useState<'all' | Task>('all');
  const [dialog, setDialog] = useState<Dialog>(null);
  const body = useRef<HTMLDivElement>(null);
  const paused = m.settings.paused;
  const stagesOf = (id: string, title: string) => () => setDialog({ kind: 'stages', book: { id, title } });
  const now = Date.now();
  const calls = callsOut(health, now);
  let stop: MarkerStop | null = null;
  if (health?.stop && now - Date.parse(health.stop.at) < STOP_SHOWN_MS) stop = health.stop;

  // Settings open at the top of the list, so they're seen wherever it was scrolled to.
  const flipSettings = () => {
    if (!setting) body.current?.scrollTo({ top: 0 });
    setSetting(!setting);
  };

  // One dot a book, while there's room for them; past that, a meter out of a hundred.
  let library = <Dots on={m.finished} of={m.books} label="Books done" />;
  if (m.books > 80) library = <Percent value={(100 * m.finished) / m.books} label="Books done" />;

  const counts: Record<'all' | Task, number> = { all: m.queue.length, marks: 0, music: 0, notes: 0 };
  for (const q of m.queue) counts[q.task]++;
  let shown = m.queue;
  if (filter !== 'all') shown = m.queue.filter((q) => q.task === filter);

  return (
    <section className="adm-card adm-marker adm-fill" aria-labelledby="adm-marker-h">
      <div className="adm-card-h">
        <div className="adm-card-t">
          <h2 id="adm-marker-h" className="adm-big">{`${m.finished} of ${m.books} books done`}</h2>
          <p className="adm-sub">{`${m.working.length} working · ${m.queue.length} waiting`}</p>
        </div>
        <div className="adm-card-acts">
          <span className={`adm-run${paused ? ' is-paused' : ''}`}>
            <span>{paused ? 'Paused' : 'Running'}</span>
            <Switch on={!paused} label="The marker runs" onChange={(on) => admin.settings({ paused: !on })} />
          </span>
          <button type="button" className="btn btn-quiet adm-small" aria-haspopup="dialog" onClick={() => setDialog({ kind: 'stages' })}>
            Stages
          </button>
          <button type="button" className={`btn btn-quiet adm-small${setting ? ' is-on' : ''}`} aria-expanded={setting} onClick={flipSettings}>
            Settings
          </button>
        </div>
      </div>
      {library}
      <div ref={body} className="adm-scroll adm-marker-b">
        <AnimatePresence initial={false}>
          {setting && (
            <motion.div key="settings" className="adm-fold" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
              <Settings s={m.settings} models={m.models ?? null} onChange={admin.settings} onModels={() => setDialog({ kind: 'models' })} />
            </motion.div>
          )}
        </AnimatePresence>

        <Label side={<span className="adm-count">{m.working.length}</span>}>Working on</Label>
        {!m.working.length && <p className="adm-none">Nothing.</p>}
        <div className="adm-books">
          {m.working.map((w) => (
            <WorkingBook
              key={keyOf(w)}
              w={w}
              paused={paused || !m.settings.tasks[w.task]}
              open={open === keyOf(w)}
              onOpen={() => setOpen(open === keyOf(w) ? null : keyOf(w))}
              onStages={stagesOf(w.id, w.title)}
              own={!!m.stagesFor?.[w.id]}
              calls={calls.filter((c) => c.id === w.id)}
              admin={admin}
            />
          ))}
        </div>

        {stop && <LastStop stop={stop} process={health?.process ?? null} />}

        {m.readers && m.readers.length > 0 && <FirstBooks readers={m.readers} admin={admin} />}

        <Label side={<span className="adm-count">{m.queue.length}</span>}>Waiting</Label>
        {m.queue.length > 0 && (
          <p className="adm-dim">
            A series goes in order, each volume through its notes before the next starts. A volume picked to go first goes before the rest of its series. A volume that fails keeps its place and holds the rest back: Keep back lets the next one go.
          </p>
        )}
        {m.queue.length > 0 && (
          <Seg
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { v: 'all', label: `All ${counts.all}` },
              { v: 'marks', label: `Marks ${counts.marks}` },
              { v: 'music', label: `Music ${counts.music}` },
              { v: 'notes', label: `Notes ${counts.notes}` },
            ]}
          />
        )}
        {!shown.length && <p className="adm-none">Nothing.</p>}
        <ol className="adm-queue">
          {shown.map((q) => (
            <QueueRow key={keyOf(q)} q={q} first={m.queue.find((x) => x.task === q.task) === q} off={!m.settings.tasks[q.task]} own={!!m.stagesFor?.[q.id]} onStages={stagesOf(q.id, q.title)} admin={admin} />
          ))}
        </ol>
      </div>
      <AnimatePresence>
        {dialog?.kind === 'models' && <ModelsDialog key="models" m={m} admin={admin} onClose={() => setDialog(null)} />}
        {dialog?.kind === 'stages' && <StagesDialog key={dialog.book?.id ?? 'all'} m={m} admin={admin} book={dialog.book} onClose={() => setDialog(null)} />}
      </AnimatePresence>
    </section>
  );
}

/** The step being worked on, in one line: how long, the model, the account, the calls in flight. */
function nowLine(w: Working, paused: boolean): string {
  const parts: string[] = [];
  if (paused) {
    parts.push('Paused');
  } else {
    parts.push(span((Date.now() - new Date(w.stepSince).getTime()) / 1000));
  }
  if (w.model) {
    parts.push(modelName(w.model));
  }
  if (w.account) {
    parts.push(w.account);
  }
  if (w.calls > 0 && !paused) {
    parts.push(`${w.calls} in flight`);
  }
  return parts.join(' · ');
}

/** A book being worked on: one line, and opened, every step of its task. */
function WorkingBook({ w, paused, open, onOpen, onStages, own, calls, admin }: { w: Working; paused: boolean; open: boolean; onOpen: () => void; onStages: () => void; own: boolean; calls: CallNow[]; admin: Admin }) {
  const all = stepsFor(w);
  const steps = all.filter((s) => !w.skipped.includes(s.key));
  const at = Math.max(0, steps.findIndex((s) => s.key === w.step));
  const step = steps[at];
  const tone = toneOf(w.title);
  const percent = percentOf(w);
  let where = step.name;
  if (w.parts.length) {
    const done = w.parts.filter((p) => p === 'done' || p === 'backup').length;
    where += ` · ${done}/${w.parts.length}`;
  }

  return (
    <article className={`adm-work${open ? ' is-open' : ''}${paused ? ' is-paused' : ''}`}>
      <button type="button" className="adm-work-h" aria-expanded={open} onClick={onOpen}>
        <span className="adm-work-t">
          <b>{w.title}</b>
          <span>{`${TASK_NAMES[w.task]} · ${where}`}</span>
          <Percent value={percent} tone={tone} label={`${w.title}: ${percent}%`} />
        </span>
        <span className="adm-pct">{`${percent}%`}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="more" className="adm-fold" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={springs.snappy}>
            <div className="adm-work-b">
              <ol className="adm-steps">
                {all.map((s) => {
                  const skipped = w.skipped.includes(s.key);
                  const i = steps.findIndex((x) => x.key === s.key);
                  let state = 'next';
                  if (skipped) state = 'skip';
                  else if (i < at) state = 'done';
                  else if (i === at) state = 'now';
                  return (
                    <li key={s.key} className={`is-${state}`} title={s.about}>
                      <i aria-hidden="true" />
                      <div>
                        <b>{s.name}</b>
                        {state === 'skip' && <span className="adm-dim"> · skipped</span>}
                        {state === 'now' && (
                          <div className="adm-now">
                            <p className="adm-meta">
                              {nowLine(w, paused)}
                            </p>
                            {w.parts.length > 0 && (
                              <>
                                <PartDots parts={w.parts} tone={tone} />
                                <p className="adm-key">
                                  <span><i className="is-done" /><span>done</span></span>
                                  <span><i className="is-now" /><span>now</span></span>
                                  {w.task === 'marks' && <span><i className="is-backup" /><span>backup model</span></span>}
                                  <span><i className="is-wait" /><span>to do</span></span>
                                </p>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
              {calls.length > 0 && <Calls calls={calls} onStop={admin.stopCall} />}
              <div className="adm-log">
                <Label side={<span className="adm-dim">{ago(w.since)}</span>}>Log</Label>
                <ol>
                  {w.log.slice(0, 8).map((l, i) => (
                    <li key={`${l.at}.${i}`} className={l.bad ? 'is-bad' : undefined}>
                      <time>{ago(l.at)}</time>
                      <span>{l.text}</span>
                    </li>
                  ))}
                </ol>
              </div>
              <div className="adm-acts">
                <button type="button" className={`btn btn-quiet adm-small${own ? ' is-on' : ''}`} aria-haspopup="dialog" title={own ? 'It has stages of its own' : undefined} onClick={onStages}>Stages</button>
                <button type="button" className="btn btn-quiet adm-small" onClick={() => admin.redoStep(w.id, w.task)}>Redo step</button>
                <button type="button" className="btn btn-ghost adm-small" onClick={() => admin.stop(w.id, w.task)}>Stop</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </article>
  );
}

/** How long a call says Stopping. One still out then, as when the ask failed, can be stopped again. */
const STOPPING_MS = 30_000;

/**
 * Calls out: how long each has been out, its model, what for, and what came back. Each has Stop
 * when `onStop` is given.
 */
function Calls({ calls, at, onStop }: { calls: CallNow[]; at?: string; onStop?: (key: string) => void }) {
  const [stopping, setStopping] = useState<string[]>([]);
  // The same, known at once: a second click may come before the button is drawn as off.
  const asked = useRef(new Set<string>());
  let now = Date.now();
  if (at) now = Date.parse(at);
  const stop = (key: string) => {
    if (!onStop) return;
    if (asked.current.has(key)) return;
    asked.current.add(key);
    setStopping([...asked.current]);
    window.setTimeout(() => {
      asked.current.delete(key);
      setStopping([...asked.current]);
    }, STOPPING_MS);
    onStop(key);
  };
  return (
    <div className="adm-log">
      <Label>Calls</Label>
      <ol>
        {calls.map((c, i) => {
          const waits = stopping.includes(c.key);
          return (
            <li key={c.key ?? `${c.model}.${c.what}.${i}`} className={onStop ? 'adm-call' : undefined}>
              <time>{callAge(c, now)}</time>
              <span>{callLine(c)}</span>
              {onStop && c.key && (
                <button type="button" className="btn btn-ghost adm-small" disabled={waits} onClick={() => stop(c.key)}>
                  <span>{waits ? 'Stopping' : 'Stop call'}</span>
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** What the marker was doing when it last stopped: why, and each book's step, calls and log. */
function LastStop({ stop, process }: { stop: MarkerStop; process: MarkerProcess | null }) {
  let why = stop.why;
  const stopping = process?.stopping;
  if (stopping && Math.abs(Date.parse(stopping.at) - Date.parse(stop.at)) < 60_000) why = `${why} · ${stopping.why}`;
  const loose = stop.calls.filter((c) => c.id === null);
  return (
    <div className="adm-stop">
      <Label side={<span className="adm-dim">{ago(stop.at)}</span>}>Last stop</Label>
      <p className="adm-sub">{why}</p>
      {stop.books.map((b) => {
        const step = STEPS_BY_KEY.get(`${b.task}.${b.step}`) ?? b.step;
        return (
          <div key={`${b.id}.${b.task}`} className="adm-stop-book">
            <p className="adm-stop-title">{`${b.title} · ${TASK_NAMES[b.task as Task] ?? b.task} · ${step}`}</p>
            {stop.calls.some((c) => c.id === b.id) && <Calls calls={stop.calls.filter((c) => c.id === b.id)} at={stop.at} />}
            <div className="adm-log">
              <Label>Log</Label>
              <ol>
                {b.log.slice(0, 8).map((l, i) => (
                  <li key={`${l.at}.${i}`} className={l.bad ? 'is-bad' : undefined}>
                    <time>{ago(l.at)}</time>
                    <span>{l.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        );
      })}
      {loose.length > 0 && <Calls calls={loose} at={stop.at} />}
    </div>
  );
}

/** Each task's step names, by "task.key". */
const STEPS_BY_KEY = new Map(Object.entries(STEPS).flatMap(([task, steps]) => steps.map((st) => [`${task}.${st.key}`, st.name] as const)));

/** A waiting book, with why it's waiting and what can be done about it. */
function QueueRow({ q, first, off, own, onStages, admin }: { q: Waiting; first: boolean; off: boolean; own: boolean; onStages: () => void; admin: Admin }) {
  let why: string | null = null;
  if (q.held) why = 'Kept back';
  else if (off) why = 'Switched off';
  else if (q.waitsFor) why = `Waits for ${q.waitsFor}`;
  return (
    <li className={`adm-q${q.held ? ' is-held' : ''}`}>
      <div className="adm-q-t">
        <b>{q.title}</b>
        <span className="adm-chips">
          <span className="adm-chip">{TASK_NAMES[q.task]}</span>
          {q.first && <span className="adm-chip is-first" title={`The first book of ${q.first.join(', ')}`}>First</span>}
          {own && <span className="adm-chip">Own stages</span>}
        </span>
        {why && <p className="adm-dim">{why}</p>}
        {q.failed && (
          <p className="adm-bad adm-one" title={q.failed.why}>
            {`Failed ×${q.failed.times} · again ${until(q.failed.next)} · ${q.failed.why}`}
          </p>
        )}
      </div>
      <div className="adm-q-acts">
        {q.failed && <button type="button" className="btn btn-primary adm-small" onClick={() => admin.retry(q.id, q.task)}>Try now</button>}
        {!first && !q.failed && <button type="button" className="btn btn-quiet adm-small" onClick={() => admin.next(q.id, q.task)}>Do next</button>}
        <button type="button" className="btn btn-ghost adm-small" aria-haspopup="dialog" onClick={onStages}>Stages</button>
        <button type="button" className="btn btn-ghost adm-small" onClick={() => admin.hold(q.id, q.task, !q.held)}>
          {q.held ? 'Let go' : 'Keep back'}
        </button>
      </div>
    </li>
  );
}

/** Why a reader's first book is the one it is. */
function whyFirst(r: ReaderLine): string {
  const title = (id: string | null) => r.books.find((b) => b.id === id)?.title ?? '';
  let why = 'Nothing picked, so their books go in turn';
  if (r.by === 'page') why = 'Picked here';
  else if (r.by === 'reader') why = 'Their own pick';
  else if (r.by === 'only') why = 'Their only book that can go now';
  if (r.first && (r.by === 'page' || r.by === 'reader')) why += `: ${title(r.first)}`;
  return why;
}

/**
 * Readers with more than one book waiting, and which of theirs goes first: their own pick, or one
 * picked here over it. Every reader's first book goes before every book that isn't one.
 */
function FirstBooks({ readers, admin }: { readers: ReaderLine[]; admin: Admin }) {
  return (
    <>
      <Label side={<span className="adm-count">{readers.length}</span>}>First books</Label>
      <ul className="adm-firsts">
        {readers.map((r) => {
          const theirs = r.books.find((b) => b.id === r.picked);
          let left = 'Left to them: nothing picked';
          if (theirs) left = `Left to them: ${theirs.title}`;
          return (
            <li key={r.id}>
              <div>
                <b>{r.name}</b>
                <span className="adm-dim">{whyFirst(r)}</span>
              </div>
              <select className="adm-pick" aria-label={`${r.name}: first book`} value={r.page ?? ''} onChange={(e) => admin.first(r.id, e.target.value || null)}>
                <option value="">{left}</option>
                {r.books.map((b) => (
                  <option key={b.id} value={b.id}>{b.title}</option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const RETRY_CAPS = [15, 60, 360];

/** A pick of NVIDIA model: the ones that chat and answered, with how they did, and the one picked whatever it is. */
function ModelPick({ label, value, models, onChange }: { label: string; value: string; models: Models | null; onChange: (id: string) => void }) {
  const lines = (models?.models ?? []).filter((x) => pickable(x) && (!x.checks.length || x.checks.some((c) => c.ok) || x.id === value));
  const known = lines.some((x) => x.id === value);
  return (
    <select className="adm-pick" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {!known && <option value={value}>{modelName(value)}</option>}
      {lines.map((x) => (
        <option key={x.id} value={x.id}>{`${modelName(x.id)} · ${statsLine(statsOf(x))}`}</option>
      ))}
    </select>
  );
}

/** How the marker works, to change from here. */
function Settings({ s, models, onChange, onModels }: { s: MarkerSettings; models: Models | null; onChange: (patch: Partial<MarkerSettings>) => void; onModels: () => void }) {
  const tasks: Task[] = ['marks', 'music', 'notes'];
  // Picking the other one swaps them, so the two are never the same.
  const pickFirst = (id: string) => onChange(id === s.second ? { first: id, second: s.first } : { first: id });
  const pickSecond = (id: string) => onChange(id === s.first ? { first: s.second, second: id } : { second: id });
  return (
    <div className="adm-set">
      <div className="adm-set-row is-head">
        <span />
        <span className="adm-dim">On</span>
        <span className="adm-dim">At once</span>
      </div>
      {tasks.map((t) => (
        <div key={t} className="adm-set-row">
          <span>{TASK_NAMES[t]}</span>
          <Switch on={s.tasks[t]} label={`${TASK_NAMES[t]} on`} onChange={(on) => onChange({ tasks: { ...s.tasks, [t]: on } })} />
          <Stepper value={s.atOnce[t]} min={1} max={8} label={`${TASK_NAMES[t]}: books at once`} onChange={(n) => onChange({ atOnce: { ...s.atOnce, [t]: n } })} />
        </div>
      ))}
      <div className="adm-set-line">
        <div>
          <b>First model</b>
          <span className="adm-dim">Marks and writes, on NVIDIA</span>
        </div>
        <ModelPick label="First model" value={s.first} models={models} onChange={pickFirst} />
      </div>
      <div className="adm-set-line">
        <div>
          <b>Second model</b>
          <span className="adm-dim">Steps in while the first is down</span>
        </div>
        <ModelPick label="Second model" value={s.second} models={models} onChange={pickSecond} />
      </div>
      <div className="adm-set-line">
        <div>
          <b>NVIDIA’s models</b>
          <span className="adm-dim">{models?.sweptAt ? `Each checked ${ago(models.sweptAt)}, once a day` : 'Checked once a day'}</span>
        </div>
        <button type="button" className="btn btn-quiet adm-small" aria-haspopup="dialog" onClick={onModels}>Compare</button>
      </div>
      <div className="adm-set-line">
        <b>Web research</b>
        <Switch on={s.research} label="Research on the web first" onChange={(on) => onChange({ research: on })} />
      </div>
      <div className="adm-set-line">
        <b>Longest retry wait</b>
        <Seg
          label="Longest wait"
          value={String(s.retryCapMinutes)}
          onChange={(v) => onChange({ retryCapMinutes: Number(v) })}
          options={RETRY_CAPS.map((n) => ({ v: String(n), label: span(n * 60) }))}
        />
      </div>
    </div>
  );
}
