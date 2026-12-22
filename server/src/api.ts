import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { makeApp } from './app.ts';
import { makeAuth } from './auth.ts';
import { connectMirror, connectPrimary, patient, SLOW_MS } from './db/client.ts';
import { migrationsBeside } from './db/migrations.ts';
import { makeReads } from './db/reads.ts';
import { extensionsClient } from './extensions/client.ts';
import { keepWanted } from './extensions/keeper.ts';
import { readerSources } from './extensions/sources.ts';
import { copyRole, loadEnv, mangaArchiveMb, mangaCacheMb, onThinkPad } from './env.ts';
import { pruneStaleFeed } from './jobs/chores.ts';
import { fillBlanks } from './jobs/fill.ts';
import { checkCovers } from './jobs/covers.ts';
import { markAdult } from './jobs/adult.ts';
import { checkLangs, imageSampler } from './jobs/langs.ts';
import { checkAdultBooks } from './jobs/adultBooks.ts';
import { due, recordError, recordOk } from './jobs/runs.ts';
import { asJob, readAdminState, runKind, takeCommands } from './lib/admin.ts';
import { Archive } from './lib/archive.ts';
import { r2Answers } from './lib/answers.ts';
import { archiveTo, connectRedis, memoryRoom, near, type Redis, type Store } from './lib/cache.ts';
import { makeBusy } from './lib/busy.ts';
import { makeEgress, type Egress } from './lib/egress.ts';
import { withoutModels } from './lib/unasked.ts';
import { makeSeen } from './lib/seen.ts';
import { makeTidiers, type Tidiers } from './lib/tidier.ts';
import { report, startReporting } from './lib/report.ts';
import { makeStorage } from './lib/storage.ts';
import { log } from './log.ts';
import { connectCopy, runCopy } from './mirror/copy.ts';
import { makeManga, type MangaOptions } from './manga/index.ts';
import { makeCurate, pgChecks } from './manga/curate.ts';
import { makeCloud, type Cloud } from './manga/cloud.ts';
import { makePool as makeStoragePool, poolMembers, type Pool } from './manga/pool.ts';
import { makeUploads, type Uploads } from './manga/uploads.ts';
import { makeKeeper } from './manga/keeper.ts';
import { sharePace } from './manga/pace.ts';
import { prefetch, untilPrefetch } from './manga/prefetch.ts';
import { makeWalk, readersQuiet, shareReaderActivity, walkFiles, type Walk } from './manga/walk.ts';
import { makeShelf, type Kept, type SavedShelf } from './manga/shelf.ts';
import { makeSame, pgGroups } from './manga/same.ts';
import { makeEngine } from './engine/index.ts';
import { makePanels } from './panels/index.ts';
import { archiveOlder } from './panels/kept.ts';
import { PANEL_ROUND } from './panels/round.ts';
import { makeSpeech } from './speech/index.ts';
import { makeTrackerSites, trackerIds } from './trackers/index.ts';
import { withSealedKeys } from './trackers/sealedKeys.ts';
import { Rests } from './trackers/rests.ts';
import { runTrackers, type TrackerRun } from './trackers/run.ts';

startReporting('api');
// AniList and MyAnimeList's app keys: the settings', else the sealed ones in the image (trackers/sealedKeys.ts).
const settled = withSealedKeys(loadEnv());
const env = settled.env;
if (settled.from === 'sealed') log.info('tracker keys: opened the sealed ones in the image');
if (settled.from === 'wrong token') log.warn('tracker keys: trackers-keys.enc doesn’t open with this ADMIN_TOKEN; seal it again (npm run seal-trackers -w server)');
if (env.NODE_ENV === 'production' && env.CLIENT_IP_HEADER === 'none') {
  log.warn('CLIENT_IP_HEADER is not set, so every reader shares one rate limit (the proxy’s address)');
}
// The engine sizes itself now (ENGINE_WORKERS, ENGINE_THREADS on the engine service, ADR 0002).
for (const gone of ['SPEECH_THREADS', 'PANEL_WORKERS', 'PANEL_THREADS']) {
  if (process.env[gone]) log.warn(`${gone} is gone: the engine sizes itself (ENGINE_WORKERS, ENGINE_THREADS on the engine service)`);
}
// Audiobooks are made on readers' own devices only now.
if (process.env.ENGINE_BOOKS) log.warn('ENGINE_BOOKS is gone: audiobooks are made on readers’ devices only');
const primary = connectPrimary(env);
const mirror = env.ROLE === 'laptop' ? connectMirror(env) : null;
// This server's read copy, any Postgres in any region (COPY_URL, mirror/copy.ts): migrated and kept
// current in the background, and read from once it has caught up (db/reads.ts). Without one, a
// laptop reads from its own copy, which its worker feeds. Neither: reads go to the primary.
const role = copyRole(process.env);
const isLeader = role.leader;
const diskOpts = role.clustered ? { shared: true, trim: isLeader } : undefined;
const copy = connectCopy(env);
const copying = new AbortController();
if (copy && isLeader) void runCopy(primary.pool, copy, migrationsBeside(import.meta.url), copying.signal);
const reads = makeReads(primary, copy ?? mirror);
// Answers worth keeping (manga's, AI notes) go to Redis when there's one, so they outlast a restart.
let redis: Redis | null = null;
if (env.REDIS_URL) redis = connectRedis(env.REDIS_URL);
sharePace(redis, role.copies);
const stopActivity = shareReaderActivity(redis, role.clustered && isLeader);
// The fallback has 512 MB and no Redis: each kind of answer it keeps in memory gets this much room
// (as JSON), so they can't fill it, and it does less ahead of readers (below).
const light = env.ROLE === 'fallback';
if (light) memoryRoom(2 * 1024 * 1024);
const storage = makeStorage(env);
// And what the sites were asked is kept in R2 behind that memory, so a restart there (the
// fallback sleeps and starts afresh) reads it back instead of asking again (lib/answers.ts).
let answers: Store | null = redis;
if (!answers && light) answers = r2Answers(storage);
// The server voice reads live for signed-in readers on slow devices. Audiobooks are made on readers'
// own devices, never here. Each engine owns its own scheduler (engine/, ADR 0002, ADR 0008): the
// laptop's at ENGINE_URLS, and Modal's on call behind them at ENGINE_FALLBACK_URLS (ADR 0004).
const engine = makeEngine(env);
const speech = engine ? makeSpeech(env, engine, diskOpts) : null;
// Manga on both: the fallback reads Suwayomi's sources through the one on AWS (SUWAYOMI_URL), or MangaDex alone without it.
const mangaOn = env.MANGADEX;
const mangaOptions: MangaOptions = { dir: env.MANGA_CACHE_DIR, cacheBytes: mangaCacheMb(env) * 1024 * 1024, store: answers, light, lookAtPages: !light, disk: diskOpts, downStore: redis };
// Everything fetched, kept for good on the laptop (lib/archive.ts).
const archiveMb = mangaArchiveMb(env);
let archive: Archive | null = null;
if (archiveMb > 0) {
  archive = new Archive(env.MANGA_ARCHIVE_DIR, archiveMb * 1024 * 1024, diskOpts);
  archiveTo(archive);
  mangaOptions.archive = archive;
}
if (env.SUWAYOMI_URL) {
  mangaOptions.suwayomi = env.SUWAYOMI_URL;
  // Readers' own sources are asked only for the readers who added them (extensions/sources.ts).
  mangaOptions.readerSources = readerSources(primary.db);
}
if (env.MAL_CLIENT_ID) mangaOptions.malClientId = env.MAL_CLIENT_ID;
// The storage pool (manga/pool.ts, ADR 0004): readers' chapters in several free buckets. Any
// server asks it for a page before asking the site.
let storagePool: Pool | null = null;
const poolOf = poolMembers(process.env);
if (env.POOL_MEMBERS && poolOf.length) {
  storagePool = makeStoragePool({ db: primary.pool, members: poolOf });
  const pages = storagePool;
  mangaOptions.pooled = (chapterId, n) => pages.page(chapterId, n);
}
// On the laptop only, taking turns at the same calls (lib/tidier.ts): the book jobs', Codex's Terra through
// the worker's proxy with NVIDIA's model behind it, and manga's, NVIDIA alone and only for readers
// (lib/unasked.ts). Both servers go by what manga's has said, kept in Supabase: which series found
// are one (manga/same.ts) and which cards don't belong in Browse's tabs (manga/curate.ts).
const tidiers: Tidiers = env.ROLE === 'laptop' ? makeTidiers(env) : { books: null, manga: null };
const tidier = tidiers.books;
if (mangaOn) {
  mangaOptions.same = makeSame({ groups: pgGroups(primary.pool), tidier: tidiers.manga, store: near(answers, 5_000) });
  mangaOptions.curate = makeCurate({ checks: pgChecks(primary.pool), tidier: tidiers.manga });
}
// On the ThinkPad, the manga walk and its shelf (manga/shelf.ts): searches look through the shelf first,
// and a series found whose site never names its kind takes the kind its saved copy has.
const walking = mangaOn && !light && archiveMb > 0 && (env.MANGA_WALK ?? onThinkPad(env));
let shelf: SavedShelf | null = null;
if (walking) {
  shelf = makeShelf(join(env.MANGA_ARCHIVE_DIR, 'walk', 'shelf.jsonl'), isLeader ? undefined : { tailMs: 15_000 });
}
mangaOptions.saved = shelf;
const manga = mangaOn ? makeManga(mangaOptions) : null;
// A regional server puts the chapters its readers fetch in the pool, where there's room (manga/uploads.ts).
let uploads: Uploads | null = null;
if (manga && storagePool && env.POOL_UPLOADS) uploads = makeUploads({ pool: storagePool, manga });
// Manga panels from the panel model, for any reader with a seat, wherever there's an engine. Without
// one readers' devices find them, and panels kept serve all.
let panels: ReturnType<typeof makePanels> | null = null;
if (manga && engine) panels = makePanels(env, engine, redis);
// On GCP, this month's egress, counted each minute (lib/egress.ts): near the owner's limit, /health
// says so and the app stops choosing this server.
let egress: Egress | null = null;
let egressAt: NodeJS.Timeout | undefined;
if (env.GCP_EGRESS_LIMIT_MB) {
  const counting = makeEgress({ file: env.EGRESS_FILE, card: env.EGRESS_CARD, limitMb: env.GCP_EGRESS_LIMIT_MB });
  const tick = () => void counting.tick().catch((err) => log.warn({ err }, 'couldn’t count this month’s egress'));
  tick();
  if (isLeader) egressAt = setInterval(tick, 60_000);
  egress = counting;
}
// The busy sign, where the owner set its threshold (lib/busy.ts).
let busy: (() => boolean) | null = null;
if (env.BUSY_LAG_MS) busy = makeBusy(env.BUSY_LAG_MS).busy;
// This server says how it is every 30 s, for the admin page's infra map (lib/seen.ts).
const seen = makeSeen({ env, pool: primary.pool, mirror, engine, egress, busy, redis });
// Asks the jobs that read books' files to run soon (languages, 18+), as a book's file comes in; set below, where they run.
const bookFiles = {
  poke: () => {
    if (!isLeader && redis) void redis.set('poke:book-files', Date.now(), 60_000);
  },
};
// AniList and MyAnimeList, for readers who connect their lists (trackers/).
const trackers = makeTrackerSites(env);
const deps = { bookFiles, env, db: primary.db, pool: primary.pool, mirror, copy, storage, auth: makeAuth(env, primary.db, redis), speech, manga, uploads, storagePool, egress, busy, panels, engine, redis, reads, seen, shelf, trackerSites: trackers.sites };
if (env.NODE_ENV === 'production' && !env.PUBLIC_URL) log.warn('PUBLIC_URL is not set, so logging in with Google can’t send readers back here');

// Panels from an earlier round of the model go to the archive before any reader is served, so
// readers get this round's (panels/kept.ts). Not done, the old ones are only served a while longer.
if (isLeader) {
  try {
    const moved = await archiveOlder(patient(primary.pool, SLOW_MS), PANEL_ROUND);
    if (moved > 0) log.info({ moved, round: PANEL_ROUND }, 'archived pages’ panels from earlier rounds');
  } catch (err) {
    log.warn({ err }, 'couldn’t archive pages’ panels from earlier rounds');
  }
  seen.start();
}
const server = serve({ fetch: makeApp(deps).fetch, port: env.PORT, hostname: '0.0.0.0' }, (info) =>
  log.info({ port: info.port, role: env.ROLE, copy: role.index, leader: isLeader, release: env.RELEASE }, 'api listening'),
);

// What runs behind readers may wait longer for the database than a request may.
const jobPool = patient(primary.pool);
const jobCopy = mirror ? patient(mirror.pool) : jobPool;
// Only copy 0 runs periodic background chores; follower copies serve HTTP only (ADR 0008).
const chores = isLeader
  ? setInterval(() => void pruneStaleFeed(jobPool).catch((err) => log.warn({ err }, 'feed prune failed')), 3_600_000)
  : undefined;

// Browse's lists are shelved ahead of readers (manga/suwayomi.ts), and again every 15 minutes.
let warming: NodeJS.Timeout | undefined;
if (isLeader && manga) {
  void manga.warm();
  warming = setInterval(() => void manga.warm(), 15 * 60_000);
}

// Copies whose pages stopped coming (manga/down.ts): each tried again an hour after it went down, then each hour.
let downAt: NodeJS.Timeout | undefined;
if (isLeader && manga) {
  const page = (chapterId: string, n: number) => manga.sourcePage(chapterId, n, true);
  const listed = async (place: string) => (await manga.sourceChapters(place)).chapters.map((c) => c.id);
  const checkDown = () => manga.down.check(page, listed).catch((err) => log.warn({ err }, 'checking copies down failed'));
  downAt = setInterval(() => void checkDown(), 5 * 60_000);
}

// And once a day, at 04:00 in India, the first 50 of each of Browse's lists and everything
// their sheets ask for (manga/prefetch.ts). Here, not in the worker, as MangaDex's limits are one
// address's and this process keeps to them. Also soon after a start, when the last was over a day
// ago: the laptop may have been off at that hour. Not on the fallback: some 900 series' answers
// and covers at once is more than its memory holds, and a restart there loses them anyway.
const prefetching = new AbortController();
let prefetchAt: NodeJS.Timeout | undefined;
// On the ThinkPad, the never ending manga walk (manga/walk.ts): its daily update pass runs after
// the prefetch, and the walk goes on whenever readers are quiet and neither is running.
/** The prefetch or the update pass is running: the walk waits. */
let dailyRunning = false;
/** Whether the walk may go on: readers quiet, the daily run done, and the server not busy. */
const walkQuiet = () => {
  if (dailyRunning) return false;
  if (busy?.()) return false;
  return readersQuiet();
};
let walk: Walk | null = null;
if (isLeader && manga && walking && shelf) {
  const store = walkFiles(join(env.MANGA_ARCHIVE_DIR, 'walk'));
  walk = makeWalk(manga, { store, quiet: walkQuiet, shelf });
  // Series the walk saved before it had a shelf go on it, from their cards and copies as kept. No
  // model is asked: what's kept without its word is made again behind a reader (lib/unasked.ts).
  const kept: Kept = {
    card: (id) => manga.anilist.cardKept(id),
    found: (ids, adult) => manga.aniFoundKept(ids, 'en', adult),
  };
  const filling = shelf;
  const fillShelf = async () => {
    const { seen } = await store.load();
    const added = await filling.fill(seen, kept);
    if (added > 0) log.info({ added }, 'put the walk’s earlier series on its shelf');
  };
  void withoutModels(fillShelf).catch((err) => log.warn({ err }, 'couldn’t put the walk’s earlier series on its shelf'));
}
let commands: NodeJS.Timeout | undefined;
/** What the admin page may ask this process to run now, by command. */
const runNow: Record<string, () => void> = {};
/** What each job set up below does as the server stops. */
const stopping: Array<() => void> = [];
if (isLeader && manga && !light) {
  let running = false;
  // `now`: asked for from the admin page, which runs it even while it's switched off there.
  const run = async (now = false) => {
    if (running) return;
    running = true;
    dailyRunning = true;
    try {
      const r = await asJob(jobPool, 'manga-prefetch', () => prefetch(manga, prefetching.signal), { evenIfOff: now });
      if (r) {
        log.info(r, 'prefetched Browse’s first screens');
        if (!prefetching.signal.aborted) await recordOk(jobPool, 'manga-prefetch', r);
      }
    } catch (err) {
      log.error({ err }, 'manga prefetch failed');
      report(err, { job: 'manga-prefetch' });
      await recordError(jobPool, 'manga-prefetch', err).catch(() => {});
    }
    try {
      if (walk && !prefetching.signal.aborted) await updatePass(walk, now);
    } finally {
      running = false;
      dailyRunning = false;
    }
  };
  const daily = () => {
    prefetchAt = setTimeout(() => void run().finally(daily), untilPrefetch());
  };
  daily();
  const soon = setTimeout(() => {
    void due(jobPool, 'manga-prefetch', 1).then((yes) => { if (yes) void run(); }, (err) => log.warn({ err }, 'manga prefetch check failed'));
  }, 5 * 60_000);
  prefetching.signal.addEventListener('abort', () => clearTimeout(soon));
  runNow[runKind('manga-prefetch')] = () => void run(true);
}

/** The walk's daily update pass, after the prefetch (manga/walk.ts). */
async function updatePass(w: Walk, now: boolean) {
  try {
    const r = await asJob(jobPool, 'manga-update', () => w.update(prefetching.signal), { evenIfOff: now });
    if (!r) return;
    log.info(r, 'fetched again the series the sites updated');
    if (!prefetching.signal.aborted) await recordOk(jobPool, 'manga-update', r);
  } catch (err) {
    log.error({ err }, 'the manga update pass failed');
    report(err, { job: 'manga-update' });
    await recordError(jobPool, 'manga-update', err).catch(() => {});
  }
}

// The walk itself: a page of a list a turn, between turns a look whether readers are quiet and
// whether the admin page switched it off. Its job_runs detail is the day's count, by list.
let walkAt: NodeJS.Timeout | undefined;
if (walk) {
  const w = walk;
  const started = Date.now();
  let failed = 0;
  const turn = async () => {
    try {
      if (!walkQuiet()) return 30_000;
      const r = await asJob(jobPool, 'manga-walk', () => w.turn(prefetching.signal));
      // Switched off on the admin page.
      if (r === null) {
        const off = await readAdminState(jobPool).then((s) => s.jobsOff.includes('manga-walk'), () => false);
        if (off) return 5 * 60_000;
        // Every list walked to its end: only the update pass is left.
        return 60 * 60_000;
      }
      failed += r.failed;
      const today = await w.today();
      if (!prefetching.signal.aborted) await recordOk(jobPool, 'manga-walk', { ...today, failed, hours: Math.round((Date.now() - started) / 3_600_000) });
      // Nothing saved (a page all saved before, or every site late): a moment before the next.
      if (r.saved === 0) return 5_000;
      return 0;
    } catch (err) {
      log.error({ err }, 'the manga walk failed');
      report(err, { job: 'manga-walk' });
      await recordError(jobPool, 'manga-walk', err).catch(() => {});
      return 5 * 60_000;
    }
  };
  const again = (ms: number) => {
    // Shutting down: no more turns.
    if (prefetching.signal.aborted) return;
    walkAt = setTimeout(() => void turn().then(again), ms);
  };
  again(10 * 60_000);
  runNow[runKind('manga-update')] = () => void updatePass(w, true);
}

// On the ThinkPad, every library's manga is kept on its SSD ahead of its readers (manga/keeper.ts):
// a turn every 15 minutes, the first soon after a start. Its reads go to the laptop's copy, sparing
// Supabase.
let keepAt: NodeJS.Timeout | undefined;
if (isLeader && manga && (env.MANGA_KEEP ?? onThinkPad(env))) {
  // Readers' next chapters in the storage pool (ADR 0003, ADR 0004), when it's set.
  let cloud: Cloud | undefined;
  if (storagePool) cloud = makeCloud({ pool: storagePool, manga });
  const keeper = makeKeeper(manga, jobCopy, undefined, cloud);
  let keeping = false;
  const turn = async (now = false) => {
    if (keeping) return;
    keeping = true;
    try {
      const r = await asJob(jobPool, 'manga-keep', () => keeper.run(prefetching.signal), { evenIfOff: now });
      if (!r) return;
      log.info(r, 'kept libraries’ manga on disk');
      if (!prefetching.signal.aborted) await recordOk(jobPool, 'manga-keep', r);
    } catch (err) {
      log.error({ err }, 'keeping libraries’ manga failed');
      report(err, { job: 'manga-keep' });
      await recordError(jobPool, 'manga-keep', err).catch(() => {});
    } finally {
      keeping = false;
    }
  };
  const again = (ms: number) => {
    keepAt = setTimeout(() => void turn().finally(() => again(15 * 60_000)), ms);
  };
  again(2 * 60_000);
  runNow[runKind('manga-keep')] = () => void turn(true);
}

// Which library manga are 18+, for the app's 18+ switches (jobs/adult.ts): the ones the app didn't
// say, asked of MangaDex or the source every 30 minutes, the first soon after a start, and a minute
// after a full run while more wait. Where the manga is kept, so its answers are mostly on disk.
let adultAt: NodeJS.Timeout | undefined;
if (isLeader && manga && (env.MANGA_KEEP ?? onThinkPad(env))) {
  let marking = false;
  /** Marks a run of series, and says whether more are waiting. */
  const run = async (now = false): Promise<boolean> => {
    if (marking) return false;
    marking = true;
    try {
      const r = await asJob(jobPool, 'manga-adult', () => markAdult(jobPool, manga, prefetching.signal), { evenIfOff: now });
      if (!r) return false;
      if (r.asked || r.books) log.info(r, 'marked which library manga are 18+');
      if (!prefetching.signal.aborted) await recordOk(jobPool, 'manga-adult', r);
      return r.more;
    } catch (err) {
      log.error({ err }, 'marking 18+ manga failed');
      report(err, { job: 'manga-adult' });
      await recordError(jobPool, 'manga-adult', err).catch(() => {});
      return false;
    } finally {
      marking = false;
    }
  };
  const again = (ms: number) => {
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- run() catches its own failures
    adultAt = setTimeout(async () => {
      const more = await run();
      if (prefetching.signal.aborted) return;
      let next = 30 * 60_000;
      if (more) next = 60_000;
      again(next);
    }, ms);
  };
  again(4 * 60_000);
  runNow[runKind('manga-adult')] = () => void run(true);
}

// Readers' manga sent to their connected AniList and MyAnimeList lists every minute (trackers/run.ts):
// on the ThinkPad, or where TRACKER_SYNC says. A lock keeps two servers from running at once.
let trackersAt: NodeJS.Timeout | undefined;
if (isLeader && Object.keys(trackers.sites).length > 0 && (env.TRACKER_SYNC ?? onThinkPad(env))) {
  const run: TrackerRun = { pool: jobPool, pepper: env.KEY_PEPPER, sites: trackers.sites, ids: null, rests: new Rests() };
  if (manga) run.ids = trackerIds(manga, trackers.anilist);
  let syncing = false;
  const turn = async (now = false) => {
    if (syncing) return;
    syncing = true;
    try {
      const r = await asJob(jobPool, 'trackers', () => runTrackers(run, prefetching.signal), { evenIfOff: now });
      if (r && (r.sent || r.found)) log.info(r, 'sent readers’ manga to their lists');
      if (r && !prefetching.signal.aborted) await recordOk(jobPool, 'trackers', r);
    } catch (err) {
      log.error({ err }, 'sending readers’ manga to their lists failed');
      report(err, { job: 'trackers' });
      await recordError(jobPool, 'trackers', err).catch(() => {});
    } finally {
      syncing = false;
    }
  };
  const again = (ms: number) => {
    trackersAt = setTimeout(() => void turn().finally(() => {
      if (!prefetching.signal.aborted) again(60_000);
    }), ms);
  };
  again(30_000);
  runNow[runKind('trackers')] = () => void turn(true);
}

// What nobody gave a book (its genres, author, series), filled in by the model every 30 minutes, the
// first soon after a start (jobs/fill.ts). Each book is asked about once, whichever libraries hold it.
let fillAt: NodeJS.Timeout | undefined;
if (isLeader && tidier) {
  let filling = false;
  const fill = async (now = false) => {
    if (filling) return;
    filling = true;
    try {
      const r = await asJob(jobPool, 'ai-fill', () => fillBlanks(jobPool, tidier, prefetching.signal), { evenIfOff: now });
      if (!r) return;
      if (r.asked || r.books) log.info(r, 'NVIDIA filled in what books left blank');
      if (!prefetching.signal.aborted) await recordOk(jobPool, 'ai-fill', r);
    } catch (err) {
      log.error({ err }, 'filling in books failed');
      report(err, { job: 'ai-fill' });
      await recordError(jobPool, 'ai-fill', err).catch(() => {});
    } finally {
      filling = false;
    }
  };
  const again = (ms: number) => {
    fillAt = setTimeout(() => void fill().finally(() => again(30 * 60_000)), ms);
  };
  again(3 * 60_000);
  runNow[runKind('ai-fill')] = () => void fill(true);
}

// Whether each book's cover is really its cover, asked of the model every 30 minutes, the first
// soon after a start (jobs/covers.ts), and a minute after a full run while covers are waiting.
// Each cover image is asked about once. Books only.
let coversAt: NodeJS.Timeout | undefined;
if (isLeader && tidier) {
  let checking = false;
  /** Checks a run of covers, and says whether more are waiting. */
  const check = async (now = false): Promise<boolean> => {
    if (checking) return false;
    checking = true;
    try {
      const r = await asJob(jobPool, 'ai-covers', () => checkCovers(jobPool, tidier, storage, prefetching.signal), { evenIfOff: now });
      if (!r) return false;
      if (r.asked || r.books) log.info(r, 'the model checked books’ covers');
      if (!prefetching.signal.aborted) await recordOk(jobPool, 'ai-covers', r);
      return r.more;
    } catch (err) {
      log.error({ err }, 'checking covers failed');
      report(err, { job: 'ai-covers' });
      await recordError(jobPool, 'ai-covers', err).catch(() => {});
      return false;
    } finally {
      checking = false;
    }
  };
  const again = (ms: number) => {
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- check() catches its own failures
    coversAt = setTimeout(async () => {
      const more = await check();
      if (prefetching.signal.aborted) return;
      let next = 30 * 60_000;
      if (more) next = 60_000;
      again(next);
    }, ms);
  };
  again(5 * 60_000);
  runNow[runKind('ai-covers')] = () => void check(true);
}

/**
 * A job that reads books' files (their language, whether they're 18+): run a few seconds after a
 * book's file comes in, and every 30 minutes for any left (books from before, or one no model
 * could answer about), a minute after a full run while more wait. Returns its poke.
 */
function bookFileJob(kind: 'ai-langs' | 'ai-adult', what: string, run: () => Promise<{ asked: number; books: number; more: boolean }>): () => void {
  let at: NodeJS.Timeout | undefined;
  let checking = false;
  /** Asked for while a run was going: another run follows it soon, for the book that came in. */
  let pokedMeanwhile = false;
  /** One run, and whether more are waiting. */
  const check = async (now = false): Promise<boolean> => {
    if (checking) return false;
    checking = true;
    try {
      const r = await asJob(jobPool, kind, run, { evenIfOff: now });
      if (!r) return false;
      if (r.asked || r.books) log.info(r, `the model told ${what}`);
      if (!prefetching.signal.aborted) await recordOk(jobPool, kind, r);
      return r.more;
    } catch (err) {
      log.error({ err }, `telling ${what} failed`);
      report(err, { job: kind });
      await recordError(jobPool, kind, err).catch(() => {});
      return false;
    } finally {
      checking = false;
    }
  };
  const again = (ms: number) => {
    clearTimeout(at);
    at = setTimeout(() => void turn(), ms);
  };
  /** One run, then the next: soon after a poke, a minute while more wait, else in 30 minutes. */
  const turn = async (now = false) => {
    // A run is going: as it ends, it sets when the next one is.
    if (checking) return;
    const more = await check(now);
    if (prefetching.signal.aborted) return;
    if (pokedMeanwhile) {
      pokedMeanwhile = false;
      again(2_000);
    } else if (more) {
      again(60_000);
    } else {
      again(30 * 60_000);
    }
  };
  again(60_000);
  stopping.push(() => clearTimeout(at));
  runNow[runKind(kind)] = () => {
    if (checking) {
      pokedMeanwhile = true;
      return;
    }
    void turn(true);
  };
  return () => {
    if (checking) {
      pokedMeanwhile = true;
      return;
    }
    again(2_000);
  };
}

// The language each book is in (jobs/langs.ts, ADR 0006), so it reads aloud in that language's
// voices; and whether it's 18+ (jobs/adultBooks.ts), for the 18+ switch. Both read a few passages.
const sampler = isLeader ? imageSampler() : null;
if (isLeader && tidier && !sampler) log.warn('the sampler (ai/dist/sample.js) isn’t in this build, so books’ languages and 18+ aren’t asked');
if (isLeader && tidier && sampler) {
  const langsPoke = bookFileJob('ai-langs', 'books’ languages', () => checkLangs(jobPool, tidier, storage, sampler, prefetching.signal));
  const adultPoke = bookFileJob('ai-adult', 'which books are 18+', () => checkAdultBooks(jobPool, tidier, storage, sampler, prefetching.signal));
  bookFiles.poke = () => {
    langsPoke();
    adultPoke();
  };
  if (role.clustered && redis) {
    const r = redis;
    let lastPoke = 0;
    const pokeCheck = setInterval(() => {
      void r.get('poke:book-files').then((v) => {
        if (typeof v === 'number' && v > lastPoke) {
          lastPoke = v;
          bookFiles.poke();
        }
      }).catch(() => {});
    }, 5_000);
    stopping.push(() => clearInterval(pokeCheck));
  }
}

// On the fallback, Breader's Default Sources and readers' own go on its Suwayomi, which starts each
// wake with three (keepWanted, extensions/keeper.ts): every minute while it's awake.
let wantedAt: NodeJS.Timeout | undefined;
if (isLeader && manga && light && env.SUWAYOMI_URL) {
  const here = extensionsClient(env.SUWAYOMI_URL);
  let putting = false;
  const putIn = async () => {
    if (putting) return;
    putting = true;
    try {
      await keepWanted(primary.db, here);
    } catch (err) {
      log.warn({ err }, 'sources couldn’t be put on this Suwayomi');
    } finally {
      putting = false;
    }
  };
  wantedAt = setInterval(() => void putIn(), 60_000);
}

// Run now, from the admin page.
if (isLeader && Object.keys(runNow).length) {
  commands = setInterval(() => {
    void takeCommands(jobPool, Object.keys(runNow)).then(
      (cs) => { for (const c of cs) runNow[c.kind]?.(); },
      (err) => log.warn({ err }, 'admin commands check failed'),
    );
  }, 5_000);
}

const stop = () => {
  log.info('shutting down');
  clearInterval(chores);
  clearInterval(egressAt);
  clearInterval(warming);
  clearInterval(downAt);
  clearTimeout(prefetchAt);
  clearTimeout(keepAt);
  clearTimeout(adultAt);
  clearTimeout(trackersAt);
  clearInterval(wantedAt);
  clearTimeout(walkAt);
  clearTimeout(fillAt);
  clearTimeout(coversAt);
  for (const halt of stopping) halt();
  clearInterval(commands);
  stopActivity();
  archive?.close();
  shelf?.close?.();
  seen.stop();
  prefetching.abort();
  copying.abort();
  void speech?.close();
  void panels?.close();
  void engine?.close();
  void redis?.close();
  server.close(() => {
    void Promise.all([primary.pool.end(), mirror?.pool.end(), copy?.pool.end()]).finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
