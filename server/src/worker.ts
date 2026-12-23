import { connectMirror, connectPrimary, JOB_MS, patient, SLOW_MS } from './db/client.ts';
import { migrationsBeside } from './db/migrations.ts';
import { loadEnv } from './env.ts';
import { backupIfDue, type Backup } from './jobs/backup.ts';
import { pruneReadFeed } from './jobs/chores.ts';
import { cleanUp } from './jobs/cleanup.ts';
import { makeComicsBack, moveComicsHome } from './jobs/comics.ts';
import { restoreDrill } from './jobs/drill.ts';
import { extensionsClient } from './extensions/client.ts';
import { copyStore, keepInstalled, tryNext } from './extensions/keeper.ts';
import { updateExtensions } from './extensions/update.ts';
import { startCliproxy } from './jobs/cliproxy.ts';
import { holdLease } from './jobs/lease.ts';
import { MARKER_PROCESS } from '@breader/shared/health';
import { startMarker, type MarkerHandle } from './jobs/marker.ts';
import { primaryToolUrl } from './jobs/pgTools.ts';
import { repairStorage } from './jobs/repair.ts';
import { updateYtDlp } from './jobs/ytdlp.ts';
import { due, recordError, recordLive, recordOk, recordWell } from './jobs/runs.ts';
import { asJob, listJobs, runKind, takeCommands, WORKER_JOBS } from './lib/admin.ts';
import { HOME_MACHINE } from './lib/away.ts';
import { report, startReporting } from './lib/report.ts';
import { makeStorage } from './lib/storage.ts';
import { log } from './log.ts';
import { connectCopies } from './mirror/copy.ts';
import { makeFeed } from './mirror/feed.ts';
import { feedEvery, sayUp } from './mirror/standby.ts';
import { makeFileMirror } from './mirror/files.ts';

/*
 * The laptop's background process: keeps the copy and the file mirror current, prunes feed
 * records it has read, cleans up, writes the nightly backups and tests that they restore, puts
 * back files missing from R2, takes comics nobody opens out of it, keeps Suwayomi's extensions
 * current, and runs the AI marker with the proxy for its AI accounts. It never runs on the
 * fallback. The admin page can switch each job off, or run it now (lib/admin.ts), and sees which
 * are running.
 *
 * If a second machine ever runs the same stack, each keeps its own copy, file mirror, Suwayomi and
 * yt-dlp current, but the jobs that must happen once (the backup, clean-up, the storage check, old
 * comics, pruning the feed, the AI marker) go to whichever holds the lease (jobs/lease.ts).
 */
startReporting('worker');
const env = loadEnv();
const primary = connectPrimary(env, 2, JOB_MS);
const mirror = connectMirror(env, 3, JOB_MS);
if (!mirror) throw new Error('The worker needs MIRROR_URL (the laptop’s copy).');
// Clean-up, the storage check and the restore test go through whole tables.
const slowPrimary = patient(primary.pool, SLOW_MS);
const slowMirror = patient(mirror.pool, SLOW_MS);
const storage = makeStorage(env);

// Every read copy (COPY_URLS), fed from here while this machine holds the lease; a standby on GCP
// feeds them while this one is quiet (mirror/standby.ts).
const copies = connectCopies(env);
const folder = migrationsBeside(import.meta.url);

const files = makeFileMirror(storage, env.FILES_DIR, primary.pool);
const stop = new AbortController();

let leading = false;
let leadingStop: AbortController | null = null;
let marker: MarkerHandle | null = null;

/** Starts or stops what only the lease's holder runs: the AI marker and its accounts' proxy. */
function lead(now: boolean) {
  if (now === leading) return;
  leading = now;
  if (!leading) {
    log.info({ machine: env.MACHINE }, 'another machine does the once-only jobs now');
    marker?.because('another machine took over');
    leadingStop?.abort();
    leadingStop = null;
    return;
  }
  log.info({ machine: env.MACHINE }, 'this machine does the once-only jobs now');
  leadingStop = new AbortController();
  const proxy = startCliproxy({ filesDir: env.FILES_DIR, adminToken: env.ADMIN_TOKEN, signal: leadingStop.signal });
  const report = (p: unknown) => recordLive(primary.pool, MARKER_PROCESS, p);
  marker = startMarker({ filesDir: env.FILES_DIR, signal: leadingStop.signal, env: proxy ?? undefined, report });
  if (copies.length) void feedEvery(primary.pool, copies, folder, leadingStop.signal);
}

async function checkLease() {
  let mine = false;
  try {
    // Heard from first, so a standby standing in hands the lease back (mirror/standby.ts).
    await sayUp(primary.pool, env.MACHINE);
    mine = await holdLease(primary.pool, env.MACHINE);
  } catch (err) {
    // Not knowing means not holding: the other machine may take it meanwhile.
    log.warn({ err }, 'could not check the lease');
  }
  lead(mine);
}
stop.signal.addEventListener('abort', () => leadingStop?.abort());

const feed = makeFeed(primary.pool, mirror.pool, { blob: files.enqueue, acks: () => leading });

const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
  const run = () => fn().catch((err) => log.warn({ err }, `${name} failed`));
  const t = setInterval(() => void run(), ms);
  stop.signal.addEventListener('abort', () => clearInterval(t));
  return run;
};

/**
 * A job the status page follows: each run that did something, or failed, is noted in job_runs.
 * One run at a time, and none while the admin page has it switched off, unless it asked for this one.
 */
const busy = new Set<string>();
/** The jobs only the lease's holder runs. */
const ONCE = new Set(['backup', 'restore-drill', 'clean-up', 'storage-check', 'comics-home', 'extension-trials']);
const job = (name: string, fn: (now: boolean) => Promise<object | null>) => async (now = false) => {
  if (busy.has(name)) return;
  if (ONCE.has(name) && !leading) return;
  busy.add(name);
  try {
    const detail = await asJob(primary.pool, name, () => fn(now), { evenIfOff: now });
    if (detail) await recordOk(primary.pool, name, detail);
  } catch (err) {
    log.error({ err }, `${name} failed`);
    report(err, { job: name });
    await recordError(primary.pool, name, err).catch(() => {});
  } finally {
    busy.delete(name);
  }
};

/** The restore test, with a connection to Supabase of its own: it's held throughout, and the lease must never wait for one. */
async function testRestore(backups: Backup[] = []) {
  const own = connectPrimary(env, 1, SLOW_MS);
  try {
    return await restoreDrill({
      mirrorUrl: env.MIRROR_URL!,
      mirror: slowMirror,
      primary: own.pool,
      primaryUrl: primaryToolUrl(env),
      storage,
      backupBucket: env.S3_BACKUP_BUCKET,
      backups,
    });
  } finally {
    await own.pool.end();
  }
}

const backup = job('backup', async (now) => {
  const made = await backupIfDue(env, storage, new Date(), now);
  if (!made.length) return null;
  // The restore test runs after a backup, once every four weeks.
  if (await due(primary.pool, 'restore-drill', 28)) {
    void job('restore-drill', () => testRestore(made))();
  }
  return { made: made.map((b) => ({ name: b.name, size: b.size, uploaded: b.uploaded })) };
});

const cleanUpJob = job('clean-up', () => cleanUp(slowPrimary, storage));

await checkLease();
every(30_000, 'lease', checkLease);
await files.scan(slowMirror).catch((err) => log.warn({ err }, 'file scan failed'));
const done = feed.run(stop.signal);
every(10 * 60_000, 'feed prune', async () => {
  if (leading) await pruneReadFeed(primary.pool);
});
void every(60 * 60_000, 'clean-up', cleanUpJob)();
if (env.BACKUP_RECIPIENT) void every(10 * 60_000, 'backup', backup)();
else log.warn('BACKUP_RECIPIENT is not set, so nightly backups are off');
// Once a day, a few minutes after start so a restart loop doesn't list R2 over and over.
const repair = job('storage-check', () => repairStorage({ mirror: slowMirror, primary: primary.pool, storage, filesDir: env.FILES_DIR }));
// The restore test by itself, from the admin page: fresh dumps restored, without a backup to check.
const drill = job('restore-drill', () => testRestore());
every(24 * 3_600_000, 'storage check', repair);
const first = setTimeout(() => void repair(), 10 * 60_000);
stop.signal.addEventListener('abort', () => clearTimeout(first));
/** Run now, from the admin page, by job name (filled in below). */
const runNow: Record<string, ((now?: boolean) => Promise<void>) | null> = {};
// Comics nobody opened lately leave R2 every hour, and come back once one is opened. Only the
// ThinkPad keeps them, so no other machine's worker takes one out.
if (env.MACHINE === HOME_MACHINE) {
  const comicFiles = { primary: primary.pool, storage, filesDir: env.FILES_DIR };
  const comicsHome = job('comics-home', () => moveComicsHome(comicFiles));
  every(60 * 60_000, 'comics home', comicsHome);
  runNow['comics-home'] = comicsHome;
  every(3_000, 'comics back', makeComicsBack(comicFiles));
}
// Suwayomi's extensions once a day too, the first time a quarter of an hour after start.
let extensions: ((now?: boolean) => Promise<void>) | null = null;
if (env.SUWAYOMI_URL) {
  const url = env.SUWAYOMI_URL;
  const home = extensionsClient(url);
  extensions = job('extensions', async () => {
    const updates = await updateExtensions(url);
    const store = await copyStore(primary.db, home);
    return { ...updates, ...store };
  });
  every(24 * 3_600_000, 'extension update', extensions);
  const soon = setTimeout(() => void extensions?.(), 15 * 60_000);
  stop.signal.addEventListener('abort', () => clearTimeout(soon));
  // Readers' own sources (extensions/keeper.ts): every approved one installed ahead, removed once it isn't.
  const readers = job('reader-extensions', async () => {
    const changed = await keepInstalled(primary.db, home);
    if (changed.installed.length === 0 && changed.removed.length === 0) {
      // Nothing to change is a good run too: one failure before it no longer shows as failing.
      await recordWell(primary.pool, 'reader-extensions');
      return null;
    }
    // The first run puts on hundreds: counted, not listed.
    return { installed: changed.installed.length, removed: changed.removed };
  });
  every(60_000, 'reader extensions', readers);
  runNow['reader-extensions'] = readers;
}
// Asked-for sources tried on the small test Suwayomi, and every approved or off one checked once a
// day: home only, never the fallback. One a minute, a run at a time: about a thousand a day.
if (env.SUWAYOMI_TRIAL_URL && env.ROLE === 'laptop') {
  const test = extensionsClient(env.SUWAYOMI_TRIAL_URL);
  const trials = job('extension-trials', () => tryNext(primary.db, test));
  every(60_000, 'extension trials', trials);
  runNow['extension-trials'] = trials;
}
// The monitor alerts when this goes quiet: the worker stopped, or the copy fell a minute behind.
if (env.HEARTBEAT_URL) {
  const url = env.HEARTBEAT_URL;
  void every(5 * 60_000, 'heartbeat', async () => {
    const { rows } = await mirror.pool.query<{ lag: number }>('SELECT extract(epoch FROM now() - updated_at)::int AS lag FROM mirror_state WHERE id = 1');
    if ((rows[0]?.lag ?? Infinity) < 60) await fetch(url, { signal: AbortSignal.timeout(10_000) });
  })();
}
// yt-dlp once a day too, for the marker's music, the first time half an hour after start.
const ytDlp = job('yt-dlp', () => updateYtDlp());
every(24 * 3_600_000, 'yt-dlp update', ytDlp);
const later = setTimeout(() => void ytDlp(), 30 * 60_000);
stop.signal.addEventListener('abort', () => clearTimeout(later));
// Run now, from the admin page: looked for every few seconds.
runNow['backup'] = env.BACKUP_RECIPIENT ? backup : null;
runNow['restore-drill'] = drill;
runNow['clean-up'] = cleanUpJob;
runNow['storage-check'] = repair;
runNow['extensions'] = extensions;
runNow['yt-dlp'] = ytDlp;
const jobNames = WORKER_JOBS.filter((n) => runNow[n]);
void listJobs(primary.pool, jobNames).catch((err) => log.warn({ err }, 'could not list the jobs'));
const mine = jobNames.map(runKind);
every(3_000, 'admin commands', async () => {
  // Taken by the lease's holder alone, so a run asked for isn't taken by a worker that skips it.
  if (!leading) return;
  for (const c of await takeCommands(primary.pool, mine)) {
    const name = c.kind.slice('run:'.length);
    log.info({ job: name }, 'run now, from the admin page');
    void runNow[name]?.(true);
  }
});
log.info({ files: env.FILES_DIR, machine: env.MACHINE, leading }, 'worker running');

const shutdown = () => {
  log.info('shutting down');
  marker?.because('the worker stopped');
  stop.abort();
  // The marker saves what it was doing as it ends, and its end is said, before the pools close.
  let markerGone = Promise.resolve();
  if (marker) markerGone = marker.exited();
  const finished = Promise.all([done, markerGone]);
  void finished.finally(() => Promise.all([primary.pool.end(), mirror.pool.end()]).finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
