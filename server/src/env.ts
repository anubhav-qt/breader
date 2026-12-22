import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .transform((v) => v === 'true' || v === '1');
const list = z.string().transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** laptop: the home server, with the mirror. fallback: the free-tier copy that only knows Supabase. */
  ROLE: z.enum(['laptop', 'fallback']).default('laptop'),
  /**
   * This machine's name, in case more than one ever runs the laptop's stack: the jobs that must
   * happen once go to one of them at a time.
   */
  MACHINE: z.string().min(1).default('laptop'),
  PORT: z.coerce.number().int().default(8787),
  /** How many clustered API worker processes to run on one port (ADR 0008); 1 runs in-process. */
  API_COPIES: z.coerce.number().int().min(1).max(16).default(1),
  RELEASE: z.string().default('dev'),

  /** Supabase (through its session pooler, which works over IPv4). Every write goes here first. */
  PRIMARY_URL: z.string().min(1),
  /** Supabase's session pooler, when PRIMARY_URL is the transaction pooler: LISTEN only hears anything through a session. */
  PRIMARY_SESSION_URL: z.string().optional(),
  /** off for local Docker; require for Supabase. */
  PRIMARY_SSL: z.enum(['off', 'require']).default('off'),
  /** The laptop's copy. Unset on the fallback. */
  MIRROR_URL: z.string().optional(),
  /**
   * This server's read copy (ADR 0001, point 5): any Postgres, in any region, near this server or
   * not, through a session connection (not a transaction pooler). The server migrates it, reads from
   * it what may come from a copy (db/reads.ts), and keeps it current from PRIMARY_URL's feed unless
   * another server reading the same copy already does (mirror/copy.ts). Unset: every read goes to
   * PRIMARY_URL. Any number of servers may share one copy; each copy needs only one.
   */
  COPY_URL: z.string().optional(),
  /** The copy's name in feed_copies, where its place in the feed is kept. Defaults to user@host/database from COPY_URL. */
  COPY_NAME: z.string().min(1).max(100).optional(),
  /** require (the default) for a database reached over the internet; off for a local one. */
  COPY_SSL: z.enum(['off', 'require']).default('require'),
  /**
   * Every read copy, for a feeder of them all (mirror/standby.ts): the ThinkPad's worker feeds each
   * while it holds the lease, and a standby (GCP) while the ThinkPad is quiet. Comma separated; a
   * copy's own server feeds it too, one feeder at a time (its feed lock). COPY_SSL applies to each.
   */
  COPY_URLS: list.default([]),
  /** The machine a standby stands in for (mirror/standby.ts): the ThinkPad's MACHINE. */
  STANDBY_FOR: z.string().min(1).default('laptop'),

  /** Secret mixed into the key HMAC. Changing it makes every stored key hash unusable. */
  KEY_PEPPER: z.string().min(32),
  /** Signs session cookies. Must match between the laptop and the fallback. */
  SESSION_SECRET: z.string().min(32),
  /** The parent domain (breader.example) so api. and fb. share the session. Unset for localhost. */
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SECURE: bool.default(true),
  ALLOWED_ORIGINS: list.default([]),
  /**
   * Where the reader's address comes from, for rate limits. Only a header the proxy in front sets
   * itself can be trusted: cf-connecting-ip behind Cloudflare (the tunnel, and Render's edge), the
   * right-most x-forwarded-for entry behind one proxy that appends it. Not x-forwarded-for on Render:
   * its last entry is Render's internal proxy. none: the connection's own address, for local
   * development. Anything else lets a script pick its own address.
   */
  CLIENT_IP_HEADER: z.enum(['none', 'cf-connecting-ip', 'x-forwarded-for']).default('none'),
  /** Opens /admin, the status page. The page is off without it. */
  ADMIN_TOKEN: z.string().min(32).optional(),
  /**
   * What the AWS watcher says it is with (infra/aws/watch.sh, the same in its .env): only an ask with it
   * is noted as the watcher's. Unset, any ask that says so is, as before there was one.
   */
  WATCH_KEY: z.string().min(16).optional(),
  /**
   * The worker's CLIProxyAPI, for the AI accounts on the admin page (lib/cliproxy.ts). Defaults to
   * the worker on the compose network, http://worker:8327.
   */
  CLIPROXY_URL: z.string().url().optional(),
  /** Sentry project DSN. Errors are only logged without it. */
  SENTRY_DSN: z.string().url().optional(),

  /**
   * Accounts (src/auth.ts). PUBLIC_URL is this server's own address (https://api.… on the laptop,
   * https://fb.… on Render): Google sends readers back to it after they log in. APP_URL is the
   * app, for links in emails; it defaults to the first ALLOWED_ORIGINS entry.
   */
  PUBLIC_URL: z.string().url().optional(),
  APP_URL: z.string().url().optional(),
  /** Log in with Google. Off without both. */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Account emails through Resend. Without it the links are logged instead of sent. */
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().default('breader <hello@breader.site>'),

  S3_ENDPOINT: z.string().url(),
  /** The endpoint browsers use for signed links, when it differs (Docker: http://localhost:9000). */
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_BACKUP_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),
  /** Local stand-ins only: create buckets and their CORS rules on start. */
  S3_CREATE_BUCKETS: bool.default(false),

  /** Worker: where the laptop keeps its copy of every file, and its backups. */
  FILES_DIR: z.string().default('/data/files'),
  BACKUP_DIR: z.string().default('/data/backups'),
  /** age public key (age1…) that backups are encrypted to. Backups are off without it. */
  BACKUP_RECIPIENT: z.string().optional(),
  /** Uptime monitor heartbeat URL. The worker calls it every 5 minutes while the copy is current. */
  HEARTBEAT_URL: z.string().url().optional(),

  /**
   * The owner's accounts, by email, once the address is confirmed: a seat at the panel model always,
   * and their devices' panels kept at once. (The server voice was once theirs alone; it's now for any
   * signed-in reader with a confirmed address, on a device too slow to read itself.)
   */
  SPEECH_EMAILS: list.transform((l) => l.map((e) => e.toLowerCase())).default([]),
  /** Where the laptop keeps the voices' files once downloaded. */
  SPEECH_DIR: z.string().default('/data/voices'),
  /**
   * Sentences it has said, kept in SPEECH_DIR/said up to this many MB (about 22 MB an hour of
   * listening), the ones heard longest ago going first, so one heard again isn't spoken again.
   */
  SPEECH_CACHE_MB: z.coerce.number().int().min(16).max(1_000_000).default(4096),
  /**
   * Manga panels found with the panel model (src/panels/), for this many readers at once. The
   * model itself is the engine's (PANEL_MODEL, engine/serve.ts).
   */
  PANEL_SEATS: z.coerce.number().int().min(1).max(100).default(8),

  /**
   * The engines that run the voices and the panel model (src/engine/, ADR 0002): a service of
   * their own, `node dist/engine/main.js`, beside the API (http://engine:8790) or on another
   * machine. None: the server voice and panels are off here. ENGINE_TOKEN, when set,
   * is what the API shows them (they ask for it when they have it too). An engine sizes itself:
   * ENGINE_WORKERS, ENGINE_THREADS, ENGINE_MEMORY_MB and ENGINE_LOW_MB are its own settings
   * (engine/serve.ts).
   */
  ENGINE_URLS: list.default([]),
  /**
   * Engines on call (ADR 0004: Modal, infra/modal), with the same ENGINE_TOKEN: a job goes to them
   * only when every engine at ENGINE_URLS is down or busy, or with none there (Azure, GCP).
   */
  ENGINE_FALLBACK_URLS: list.default([]),
  ENGINE_TOKEN: z.string().min(16).optional(),

  /**
   * Manga through the server (src/manga/): on unless this says false. Pages read are kept in
   * MANGA_CACHE_DIR, up to MANGA_CACHE_MB, the pages used longest ago going first, and never so
   * many that the disk has less than a few GB left: 150 GB by default on the ThinkPad (onThinkPad),
   * enough that a page fetched once stays, and 2 GB elsewhere.
   */
  MANGADEX: bool.default(true),
  /** Breader's MyAnimeList app's client id: reads a reader's public list to bring it in (manga/mal.ts). */
  MAL_CLIENT_ID: z.string().min(1).optional(),
  /** Its secret: with it, readers connect MyAnimeList to keep their list in step (trackers/). */
  MAL_CLIENT_SECRET: z.string().min(1).optional(),
  /** Breader's AniList app (anilist.co/settings/developer): readers connect AniList with it (trackers/). */
  ANILIST_CLIENT_ID: z.string().min(1).optional(),
  ANILIST_CLIENT_SECRET: z.string().min(1).optional(),
  /** Breader's MangaBaka app (mangabaka.org/my/apps, a Web app): readers connect MangaBaka with it (trackers/). */
  MANGABAKA_CLIENT_ID: z.string().min(1).optional(),
  MANGABAKA_CLIENT_SECRET: z.string().min(1).optional(),
  /** Whether this server sends readers' manga to their connected lists every minute (trackers/run.ts); on the ThinkPad by default. */
  TRACKER_SYNC: bool.optional(),
  MANGA_CACHE_DIR: z.string().default('/data/manga'),
  MANGA_CACHE_MB: z.coerce.number().int().min(16).max(1_000_000).optional(),
  /**
   * Everything fetched from AniList, MangaDex and the sources, kept for good apart from the page
   * cache (lib/archive.ts): every answer, and the pages and covers read. In MANGA_ARCHIVE_DIR (in the
   * manga volume, so it needs nothing new), up to MANGA_ARCHIVE_MB: 100 GB by default on the
   * ThinkPad, 1 GB on another laptop, and none on the fallback, whose disk doesn't last. 0 turns it off.
   */
  MANGA_ARCHIVE_DIR: z.string().default('/data/manga/archive'),
  MANGA_ARCHIVE_MB: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /**
   * Keeps every library's manga on the disk ahead of its readers (manga/keeper.ts): the chapter
   * each series is read to and the next ones. On by default on the ThinkPad only.
   */
  MANGA_KEEP: bool.optional(),
  /**
   * The never ending manga walk and its daily update pass (manga/walk.ts): series saved ahead of
   * readers, deeper each day, in MANGA_ARCHIVE_DIR. On by default on the ThinkPad only.
   */
  MANGA_WALK: bool.optional(),
  /**
   * The storage pool (manga/pool.ts, ADR 0004): readers' chapters in several free buckets, the home
   * first (R2), comma separated. Each bucket's settings are POOL_<NAME>_ENDPOINT, _REGION, _BUCKET,
   * _KEY_ID, _SECRET, _PUBLIC_URL, _MB (its room, every other bucket on its account included),
   * _WRITES (a month's writes, only where set) and _PATH_STYLE. Off without it. No bucket is kept
   * cold: chapters the pool lets go stay on the ThinkPad's disk.
   */
  POOL_MEMBERS: z.string().min(1).optional(),
  /**
   * Chapters this server fetches for its readers go in the pool too, where there's room (regional
   * servers; manga/uploads.ts). The ThinkPad's keeper puts them there anyway.
   */
  POOL_UPLOADS: bool.optional(),
  /**
   * Sends no pictures or sound (lib/media.ts): pages and covers go on to the storage pool or to
   * MEDIA_ELSEWHERE. For a server whose sending is costly (GCP).
   */
  JSON_ONLY: bool.optional(),
  /** A server that sends pictures, for JSON_ONLY's pages and covers the pool hasn't: an Azure one. */
  MEDIA_ELSEWHERE: z.string().url().optional(),
  /**
   * This month's egress, counted (lib/egress.ts): near this many MB, /health says so and the app
   * stops choosing this server. Off when unset. The owner's: 800 on GCP.
   */
  GCP_EGRESS_LIMIT_MB: z.coerce.number().positive().optional(),
  /** Where the month's egress count is kept, across starts. */
  EGRESS_FILE: z.string().min(1).default('/data/egress/egress.json'),
  /**
   * How often this API server says how it is in server_seen (lib/seen.ts), in seconds. Every 30 s
   * by default; longer where egress costs (GCP, 120).
   */
  SEEN_EVERY_S: z.coerce.number().int().min(10).max(600).default(30),
  /** The network card whose sent bytes are counted (/proc/net/dev). */
  EGRESS_CARD: z.string().min(1).default('ens4'),
  /**
   * /health says busy when the event loop's delay passes this many ms (lib/busy.ts), and the app
   * prefers another server. Off when unset: the owner sets it from load-test numbers.
   */
  BUSY_LAG_MS: z.coerce.number().positive().optional(),
  /**
   * Redis (redis://redis:6379), where MangaDex's answers are kept so they outlast a restart.
   * Without it they're kept in memory. Redis not answering never stops a reader.
   */
  REDIS_URL: z.string().url().optional(),
  /**
   * Breader's own Suwayomi server, whose sources a manga search looks in too: the laptop's
   * (http://suwayomi:4567), or for the fallback its own on Azure, with its login
   * (https://user:password@host, infra/azure/). It's off without its address.
   */
  SUWAYOMI_URL: z.string().url().optional(),
  /**
   * A small Suwayomi kept for trying readers' asked-for sources (extensions/trial.ts), so a heavy
   * or broken one never reaches SUWAYOMI_URL. The worker's trials are off without it.
   */
  SUWAYOMI_TRIAL_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof Env>;

/**
 * The ThinkPad, in production: the laptop that is MACHINE=laptop (Render is the fallback). Its SSD
 * has the room to keep manga by the tens of GB.
 */
export const onThinkPad = (env: Pick<Env, 'ROLE' | 'MACHINE' | 'NODE_ENV'>) =>
  env.ROLE === 'laptop' && env.MACHINE === 'laptop' && env.NODE_ENV === 'production';

/** Manga pages kept on disk, in MB: MANGA_CACHE_MB, or 150 GB on the ThinkPad and 2 GB elsewhere. */
export const mangaCacheMb = (env: Env) => env.MANGA_CACHE_MB ?? (onThinkPad(env) ? 153_600 : 2048);

/** The archive's budget, in MB (MANGA_ARCHIVE_MB); 0 when there's none. */
export const mangaArchiveMb = (env: Env) => env.MANGA_ARCHIVE_MB ?? (onThinkPad(env) ? 102_400 : env.ROLE === 'laptop' ? 1024 : 0);

export interface CopyRole {
  index: number;
  copies: number;
  /** Copy 0 owns background jobs and disk-cache cleanup; followers serve HTTP only. */
  leader: boolean;
  /** True when running with more than one API copy (or under cluster.ts with COPY set). */
  clustered: boolean;
}

/** Resolves this API process's cluster copy role from API_COPIES and COPY. */
export function copyRole(source: NodeJS.ProcessEnv = process.env): CopyRole {
  const rawCopies = Number(source.API_COPIES ?? 1);
  const copies = Number.isInteger(rawCopies) && rawCopies >= 1 && rawCopies <= 16 ? rawCopies : 1;
  const rawIndex = Number(source.COPY ?? 0);
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0;
  const clustered = copies > 1 || (source.COPY !== undefined && source.COPY !== '');
  return { index, copies, leader: index === 0, clustered };
}

/**
 * infra/dev.env's KEY_PEPPER, SESSION_SECRET and ADMIN_TOKEN, which anyone can read in the
 * repository: a production server never starts with one of them.
 */
const PUBLIC_SECRETS = new Set([
  'a6096198ed2e56c581407d266e0699a8e8b3ed0ebe374a9ae953328714e2fd10',
  '622f7269212f0b82da4658fb28be0e78fcbff79752c6452e41e857f59b562072',
  'dev-admin-6c0f3a9e2b7d41e58a1f9c3b0d6e2a47',
]);

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // A blank line in .env (HEARTBEAT_URL=) means "not set".
  const parsed = Env.safeParse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${problems}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production') {
    for (const name of ['KEY_PEPPER', 'SESSION_SECRET', 'ADMIN_TOKEN'] as const) {
      const value = env[name];
      if (value && PUBLIC_SECRETS.has(value)) {
        throw new Error(`${name} is the one in infra/dev.env, which is public: make one of its own (infra/README.md, Secrets)`);
      }
    }
  }
  return env;
}
