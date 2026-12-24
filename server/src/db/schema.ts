import type { FeedbackPicks, TrialResult } from '@breader/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  char,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/*
 * The same schema runs in Supabase (the ledger) and in the laptop's copy. Tables marked "fed"
 * have change-log triggers (see drizzle/0001_change_feed.sql): every write to them is recorded,
 * and the worker replays the records into the copy. `version` is stamped by a trigger from one
 * sequence, so the copy can always tell which of two writes to a row is newer.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const big = (name: string) => bigint(name, { mode: 'number' });
const version = () => big('version').notNull().default(0);

/** What a key opens, and what an account owns. Fed. */
export const libraries = pgTable(
  'libraries',
  {
    id: text('id').primaryKey(),
    /** HMAC-SHA256(key, pepper). Null once key access is switched off. */
    keyHash: bytea('key_hash'),
    keyEnabled: boolean('key_enabled').notNull().default(true),
    /** Bumped when the key is replaced, which ends every session opened with the old one. */
    keyEpoch: integer('key_epoch').notNull().default(1),
    /**
     * The account that owns it. A key library claimed into an account keeps a retired row owned by
     * that account, so its old key can say where the books went instead of starting over.
     */
    ownerAccountId: text('owner_account_id'),
    /** An account library's key, sealed with a key derived from KEY_PEPPER (lib/seal.ts), so the owner can see it in any browser. Key-only libraries keep only the hash. */
    keySealed: text('key_sealed'),
    /** Rises by one on every push; rows changed by that push carry the new value. */
    rev: big('rev').notNull().default(0),
    quotaBytes: big('quota_bytes').notNull(),
    fileBytes: big('file_bytes').notNull(),
    usedBytes: big('used_bytes').notNull().default(0),
    createdAt: at('created_at').notNull().defaultNow(),
    lastActiveAt: at('last_active_at').notNull().defaultNow(),
    retiredAt: at('retired_at'),
    /** When its owner put it in the public feed (routes/shelf.ts); null, only its key opens it. */
    publicAt: at('public_at'),
    /**
     * Saved from the public feed: the library it's a copy of (routes/shelf.ts). It takes in what the
     * original gets and keeps what the original loses; only its own key holders take books out.
     */
    copyOf: text('copy_of'),
    /** The highest rev among tombstones purged so far. A browser that pulled from before it may have missed a removal. */
    purgedRev: big('purged_rev').notNull().default(0),
    version: version(),
  },
  (t) => [
    uniqueIndex('libraries_key_hash_idx').on(t.keyHash),
    // An account owns one live library.
    uniqueIndex('libraries_owner_idx').on(t.ownerAccountId).where(sql`${t.ownerAccountId} IS NOT NULL AND ${t.retiredAt} IS NULL`),
  ],
);

/** Makes pushes safe to retry: each browser's highest applied mutation id. */
export const syncClients = pgTable(
  'sync_clients',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    lastMutationId: big('last_mutation_id').notNull().default(0),
    lastSeenAt: at('last_seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.clientId] })],
);

/**
 * A stored file in R2. Private files belong to one library and are only deduplicated inside it,
 * so nobody can probe whether someone else holds a file. Fed.
 */
export const blobs = pgTable(
  'blobs',
  {
    id: text('id').primaryKey(),
    sha256: text('sha256').notNull(),
    size: big('size').notNull(),
    mime: text('mime').notNull(),
    /** book | cover | voice | sample */
    kind: text('kind').notNull(),
    r2Key: text('r2_key').notNull(),
    ownerLibraryId: text('owner_library_id').references(() => libraries.id, { onDelete: 'set null' }),
    isPublic: boolean('is_public').notNull().default(false),
    /** pending (upload link issued) | ready | deleted */
    status: text('status').notNull().default('pending'),
    createdAt: at('created_at').notNull().defaultNow(),
    readyAt: at('ready_at'),
    /**
     * When nothing needed this file any more: its upload link was issued (pending), no book points
     * at it (ready), or it was deleted. Clean-up counts from here; null while a book uses it.
     */
    unusedSince: at('unused_since'),
    /**
     * Since when it's kept only on the ThinkPad, out of R2 (jobs/comics.ts): a comic nobody opened
     * for a while. Null while it's in R2.
     */
    awaySince: at('away_since'),
    /** When a reader last asked for it while it was away: later than away_since, it's wanted back in R2. */
    wantedAt: at('wanted_at'),
    version: version(),
  },
  (t) => [
    uniqueIndex('blobs_owner_sha_idx').on(t.ownerLibraryId, t.sha256),
    index('blobs_sha_idx').on(t.sha256),
  ],
);

/**
 * A book in a library: what the app's BookRecord holds, plus the reader's card edits kept as
 * separate fields so each one merges on its own. Removing a book leaves a tombstone. Fed.
 */
export const libraryItems = pgTable(
  'library_items',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    bookId: text('book_id').notNull(),
    title: text('title').notNull(),
    author: text('author').notNull(),
    format: text('format').notNull(),
    /** file | sample */
    source: text('source').notNull(),
    url: text('url'),
    shared: boolean('shared').notNull().default(false),
    /** Taken out of the reader's own books but left in their shared library. */
    sharedOnly: boolean('shared_only').notNull().default(false),
    addedAt: at('added_at').notNull(),
    words: integer('words').notNull().default(0),
    color: text('color').notNull(),
    hasCover: boolean('has_cover').notNull().default(false),
    progress: doublePrecision('progress').notNull().default(0),
    line: text('line').notNull().default(''),
    lastOpened: at('last_opened').notNull(),
    fileId: text('file_id').references(() => blobs.id),
    coverId: text('cover_id').references(() => blobs.id),
    /**
     * The cover the model checked and found right for the book (cover_checks): its blob id, so a
     * new cover counts as unchecked until it's checked too. Null for none yet.
     */
    coverOk: text('cover_ok'),
    /**
     * True when the cover shows only after the model's yes: every cover given since the check began,
     * and an older one it said no to. Null for a cover from before the check: it shows until a no.
     */
    coverWaits: boolean('cover_waits').default(true),
    /** A copy of a shared book, started by this reader: the first book's id, however many copies away. Its file stays the sharer's. */
    origin: text('origin'),
    /**
     * Put here by the reader whose upload its file is, into a library they may change: it shares the
     * file by itself, as the book it was copied from does. Null for every other book.
     */
    fromUploader: boolean('from_uploader'),
    /**
     * True when it's 18+, false when not, null until known: a manga series as its site rates it
     * (jobs/adult.ts), a book as the model read it from its file (book_adult, jobs/adultBooks.ts).
     */
    adult: boolean('adult'),
    /** When jobs/adult.ts last asked whether it's 18+; null until it has, so it asks again a month on. */
    adultAt: at('adult_at'),
    /**
     * The language the book is in, by its ISO 639-1 code (en, fr…, 639-3 for one with none), as the
     * model read it from its file (book_langs, jobs/langs.ts); `und` while it can't be told, and the
     * app asks the reader. Null until it has: reading aloud waits for it.
     */
    lang: text('lang'),
    /** The series the book's file names, and its number in it. */
    series: text('series'),
    seriesIndex: doublePrecision('series_index'),
    /**
     * The genre it was added with (shared genres.ts): the uploader's pick, or for a copy of a shared
     * book the sharer's. Null is unset. Kept apart from the reader's own, so it can be refiled here.
     */
    genre: text('genre'),
    editTitle: text('edit_title'),
    editColor: text('edit_color'),
    favorite: boolean('favorite').notNull().default(false),
    /** The reader's own series for it: '' for none, null to go by the file. */
    editSeries: text('edit_series'),
    editSeriesIndex: doublePrecision('edit_series_index'),
    /** The reader's own genre for it: '' for unset, null to go by the one it was added with. */
    editGenre: text('edit_genre'),
    /** The reader's own 18+ mark for it: true or false over `adult`, null to go by `adult`. */
    editAdult: boolean('edit_adult'),
    /**
     * Where it is on the reader's list (shared LIST_STATUSES: reading, planning, completed, paused,
     * dropped), as brought in from AniList or MyAnimeList or set by the reader. Null goes by how far it's read.
     */
    editStatus: text('edit_status'),
    /** False keeps the series off the reader's connected trackers (`trackers/run.ts`); null sends it. */
    editTrack: boolean('edit_track'),
    /**
     * An AI reads the book along with the reader, for Revisit and 2 voices (ai_notes). On here once
     * any library holding the same file said yes (ai_books), and on for good.
     */
    ai: boolean('ai').notNull().default(false),
    removedAt: at('removed_at'),
    rev: big('rev').notNull(),
    version: version(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.bookId] }),
    index('library_items_rev_idx').on(t.libraryId, t.rev),
    // Clean-up: old tombstones, and whether any book still points at a file.
    index('library_items_removed_idx').on(t.removedAt).where(sql`${t.removedAt} IS NOT NULL`),
    index('library_items_file_idx').on(t.fileId),
    index('library_items_cover_idx').on(t.coverId),
    // Each library's shared books, newest first (routes/shelf.ts).
    index('library_items_shelf_idx').on(t.addedAt).where(sql`${t.shared} AND ${t.removedAt} IS NULL`),
  ],
);

/** Where the reader is in each book. The most recent reading session wins. Fed. */
export const readingStates = pgTable(
  'reading_states',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    bookId: text('book_id').notNull(),
    /** The app's {section, block, offset}. */
    position: jsonb('position'),
    progress: doublePrecision('progress').notNull().default(0),
    line: text('line').notNull().default(''),
    words: integer('words'),
    /** Words read so far on every device; only grows. Copies of shared books kept past KEEP_WORDS. */
    wordsRead: integer('words_read').notNull().default(0),
    /** How far the reader has really read ({pos, progress, line, n}); only goes forward, whichever session is newer. */
    mark: jsonb('mark'),
    readAt: at('read_at').notNull(),
    rev: big('rev').notNull(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.bookId] }), index('reading_states_rev_idx').on(t.libraryId, t.rev)],
);

/**
 * Time spent reading, in seconds, per book and per day (the reader's own calendar day), as each
 * device counted it. Every device sends its own running count, so a retry or a resend never counts
 * twice; a book's total is the sum over days and devices. Kept for reading statistics. Fed.
 */
export const readingTime = pgTable(
  'reading_time',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    bookId: text('book_id').notNull(),
    /** YYYY-MM-DD, in the reader's time zone. */
    day: text('day').notNull(),
    device: text('device').notNull(),
    seconds: integer('seconds').notNull(),
    rev: big('rev').notNull(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.bookId, t.day, t.device] }), index('reading_time_rev_idx').on(t.libraryId, t.rev)],
);

/**
 * A voice a reader uploaded to read aloud with: Piper (Normal mode) or Kokoro (Immersive). Its
 * owner can make it public or private any time. Readers who have heard KEEP_WORDS in it keep it
 * (voice_uses), private, removed, or after its library is gone. Fed.
 */
export const voices = pgTable(
  'voices',
  {
    id: text('id').primaryKey(),
    /** The owner. Null once its key library expired; then only readers who keep it see it. */
    libraryId: text('library_id').references(() => libraries.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    /** piper | kokoro */
    engine: text('engine').notNull(),
    /** The eSpeak voice for its accent: en-us, en… */
    lang: text('lang').notNull(),
    fileId: text('file_id').notNull().references(() => blobs.id),
    /** Piper's settings (.onnx.json). */
    configId: text('config_id').references(() => blobs.id),
    sampleId: text('sample_id').references(() => blobs.id),
    isPublic: boolean('is_public').notNull().default(false),
    /** F, M or N (neither), as its owner tagged it, for 2 voices; null if never tagged. */
    gender: text('gender'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    removedAt: at('removed_at'),
    version: version(),
  },
  (t) => [
    index('voices_library_idx').on(t.libraryId),
    // The voice list: every library's public voices, newest first.
    index('voices_public_idx').on(t.createdAt).where(sql`${t.isPublic} AND ${t.removedAt} IS NULL`),
    index('voices_file_idx').on(t.fileId),
  ],
);

/** Words a library has heard in someone's voice; they only grow. Fed. */
export const voiceUses = pgTable(
  'voice_uses',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    voiceId: text('voice_id').notNull().references(() => voices.id, { onDelete: 'cascade' }),
    words: integer('words').notNull().default(0),
    usedAt: at('used_at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.voiceId] }), index('voice_uses_voice_idx').on(t.voiceId)],
);

/**
 * What an AI made from a book's file, read through once offline (ai/procedure.md) and loaded by
 * `npm --prefix ai run import`: Revisit notes and voice marks, as ai/out/<sha256>.json has them.
 * By the file's SHA-256, so every library holding that file shares it, and each reader gets only
 * what's before their mark (lib/ai.ts). `made` and `by` say when and by which model. Fed.
 */
export const aiNotes = pgTable('ai_notes', {
  sha256: text('sha256').primaryKey(),
  data: jsonb('data').notNull(),
  made: at('made').notNull(),
  by: text('by').notNull(),
  importedAt: at('imported_at').notNull().defaultNow(),
  version: version(),
});

/**
 * A book file someone let an AI read along with them, by its SHA-256. Once one library says yes,
 * the AI switch is on for every library holding the same file, those that had it and those that
 * get it later, and stays on (sync/ai.ts). Fed.
 */
export const aiBooks = pgTable('ai_books', {
  sha256: text('sha256').primaryKey(),
  /**
   * The library that said yes first, so every other one holding the file can be told someone else
   * turned it on. Null for files said yes to before it was kept. No foreign key: it stays someone
   * else's for the rest even once that library is gone.
   */
  libraryId: text('library_id'),
  at: at('at').notNull().defaultNow(),
  version: version(),
});

/**
 * The book a library wants the AI marker to do before its others (routes/ai.ts), by its id in that
 * library. Each library's first book goes ahead of every library's other books (ai/tools/marker.ts).
 * Not fed: only the marker and the API read it, both from Supabase.
 */
export const aiFirst = pgTable('ai_first', {
  libraryId: text('library_id').primaryKey().references(() => libraries.id, { onDelete: 'cascade' }),
  bookId: text('book_id').notNull(),
  at: at('at').notNull().defaultNow(),
});

/**
 * Which series a search found are one series, as the model told (manga/same.ts): each card, by its id
 * where it was found, and its group. Cards in one group are shown as one. A card the model looked at
 * and found no other copy of is a group of its own, so it isn't asked about again. `names` are the
 * card's names, keyed (shared seriesName), so a sheet looking for its series' other copies looks
 * under every name its group goes by. Not fed: only the API reads it, from Supabase.
 */
export const seriesMatches = pgTable(
  'series_matches',
  {
    card: text('card').primaryKey(),
    canon: text('canon').notNull(),
    names: text('names').array().notNull().default(sql`'{}'::text[]`),
    /** The model that said so. */
    by: text('by').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('series_matches_canon_idx').on(t.canon), index('series_matches_names_idx').using('gin', t.names)],
);

/**
 * Whether a card belongs in a Browse tab, as the model told (manga/curate.ts): by the tab (its order,
 * language, kinds and what's allowed) and the card's id. Those that don't are left out of it. Not
 * fed: only the API reads it, from Supabase.
 */
export const recChecks = pgTable(
  'rec_checks',
  {
    tab: text('tab').notNull(),
    card: text('card').notNull(),
    hide: boolean('hide').notNull(),
    /** Why it's left out, in a few words. */
    why: text('why').notNull().default(''),
    by: text('by').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tab, t.card] })],
);

/**
 * What the model filled in for a book nobody had (jobs/fill.ts): its genres, author and series, by its
 * file's SHA-256 (sha:…) or a manga's address (url:…), so every library holding it shares one
 * answer. Empty where the model couldn't tell. Copied into each library's books where they're still
 * blank, never over what someone picked. Not fed: only the API reads it, from Supabase.
 */
export const aiFills = pgTable('ai_fills', {
  key: text('key').primaryKey(),
  /** Genre ids joined by commas (shared genres.ts), '' for none. */
  genres: text('genres').notNull().default(''),
  author: text('author').notNull().default(''),
  series: text('series'),
  seriesIndex: doublePrecision('series_index'),
  by: text('by').notNull(),
  at: at('at').notNull().defaultNow(),
});

/**
 * Whether a book's cover is really its front cover, as the model saw it: not blank, not something
 * else. Asked once by the cover image's SHA-256, whichever libraries hold it, and kept. Books only,
 * never manga. Copied into each library's books as `cover_ok` (jobs/covers.ts). Not fed.
 */
export const coverChecks = pgTable('cover_checks', {
  key: text('key').primaryKey(),
  ok: boolean('ok').notNull(),
  by: text('by').notNull(),
  at: at('at').notNull().defaultNow(),
});

/**
 * The language each book file is in, asked of the model once per file, by its SHA-256, whichever
 * libraries hold it (jobs/langs.ts): an ISO 639-1 code (en, fr…), any language at all, or `und`
 * with no words to tell by (`by` none), while no model answers (`by` offline) or when its file
 * couldn't be read (`by` unread): the last two are asked again later. Copied into those libraries'
 * books as `lang`.
 */
export const bookLangs = pgTable('book_langs', {
  key: text('key').primaryKey(),
  lang: text('lang').notNull(),
  by: text('by').notNull(),
  at: at('at').notNull().defaultNow(),
});

/**
 * Whether each book file is 18+, asked of the model once per file, by its SHA-256, whichever
 * libraries hold it (jobs/adultBooks.ts), with who said it. Copied into those libraries' books as `adult`.
 */
export const bookAdult = pgTable('book_adult', {
  key: text('key').primaryKey(),
  adult: boolean('adult').notNull(),
  by: text('by').notNull(),
  at: at('at').notNull().defaultNow(),
});

/**
 * Each book a copy of a public library took in from it, kept after the copy's own book is removed
 * and its tombstone purged, so it never comes back. A book here is the copy's for good: its file
 * opens from the copy whatever the original does with it (lib/shelf.ts `source`). Fed.
 */
export const copiedBooks = pgTable(
  'copied_books',
  {
    copyId: text('copy_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    bookId: text('book_id').notNull(),
    at: at('at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.copyId, t.bookId] })],
);

/**
 * A reader's ask to change a public library they saved a copy of, and its owner's answer. Given, it
 * makes a token of its own (lib/shelf.ts `grantToken`) that adds to and takes from the library, for
 * the asker alone (signed in to `askerId`), until the owner takes it back or takes the library out of
 * Public. One per asker and copy: asking again opens it again.
 */
export const libraryGrants = pgTable(
  'library_grants',
  {
    id: text('id').primaryKey(),
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    copyId: text('copy_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    /** The asker's own library: only a browser signed in to it changes the library by this yes. */
    askerId: text('asker_id').references(() => libraries.id, { onDelete: 'cascade' }),
    note: text('note'),
    /** asked | given | refused | taken */
    state: text('state').notNull().default('asked'),
    askedAt: at('asked_at').notNull().defaultNow(),
    answeredAt: at('answered_at'),
  },
  (t) => [
    uniqueIndex('library_grants_asker_idx').on(t.libraryId, t.copyId, t.askerId),
    index('library_grants_library_idx').on(t.libraryId, t.state),
  ],
);

/**
 * The name a library commented under, from when readers could comment. Nothing reads or writes it;
 * dropped a release later (TODO.md). Fed.
 */
export const commenters = pgTable(
  'commenters',
  {
    libraryId: text('library_id').primaryKey().references(() => libraries.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    fold: text('fold').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [uniqueIndex('commenters_fold_idx').on(t.fold)],
);

/**
 * What readers said about a book, from when readers could comment. Nothing reads or writes it;
 * dropped a release later (TODO.md). Fed.
 */
export const comments = pgTable(
  'comments',
  {
    id: text('id').primaryKey(),
    book: text('book').notNull(),
    section: integer('section').notNull(),
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    progress: doublePrecision('progress').notNull().default(0),
    parentId: text('parent_id'),
    createdAt: at('created_at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [index('comments_book_idx').on(t.book, t.section, t.createdAt), index('comments_library_idx').on(t.libraryId)],
);

/** Reading style, typeface, size and theme, so they follow the reader between browsers. Fed. */
export const librarySettings = pgTable('library_settings', {
  libraryId: text('library_id').primaryKey().references(() => libraries.id, { onDelete: 'cascade' }),
  prefs: jsonb('prefs').notNull().default(sql`'{}'::jsonb`),
  rev: big('rev').notNull(),
  version: version(),
});

/**
 * One row naming the database's sync timeline. Restoring from a backup gives it a new one (see
 * migrate.ts), which tells every browser that the server lost changes it had seen, so it sends
 * what it holds again instead of taking the older state. Fed.
 */
export const syncMeta = pgTable('sync_meta', {
  id: integer('id').primaryKey().default(1),
  timeline: text('timeline').notNull(),
  version: version(),
});

/*
 * Accounts, through Better Auth (src/auth.ts), which reads and writes these four tables. Accounts
 * and their logins are fed, so the laptop's copy and its backups keep them; login sessions and
 * email links are short-lived and stay in Supabase only.
 */

/** A person who has logged in. Fed. */
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
  version: version(),
});

/**
 * A logged-in reader's keyboard shortcuts, only the ones they changed (shared KeysKept), so they
 * follow the account to every device. Never a library's: a library's key can be shared. Fed.
 */
export const accountKeys = pgTable('account_keys', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  keys: jsonb('keys').notNull(),
  updatedAt: at('updated_at').notNull().defaultNow(),
  version: version(),
});

/**
 * AniList, MyAnimeList or MangaBaka connected to a library (trackers/), its login's tokens sealed (lib/seal.ts),
 * to keep the reader's list where they are. Fed.
 */
export const trackerLinks = pgTable(
  'tracker_links',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    /** anilist | mal | mangabaka */
    tracker: text('tracker').notNull(),
    /** The user name on the site. */
    userName: text('user_name').notNull(),
    accessSealed: text('access_sealed').notNull(),
    /** MyAnimeList's or MangaBaka's refresh token, sealed; null on AniList. */
    refreshSealed: text('refresh_sealed'),
    expiresAt: at('expires_at'),
    /** Sync now: every series is caught up on the next run, then this is cleared. */
    askedAt: at('asked_at'),
    /** The site stopped taking the login: nothing is sent until the reader connects again. */
    brokenAt: at('broken_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.tracker] })],
);

/**
 * A library series' ids on AniList and MyAnimeList, and what was last sent to each list. Set by an
 * import, or found by the sync (trackers/ids.ts). One found by name alone waits for the reader's
 * check before anything is sent. Fed.
 */
export const trackerSeries = pgTable(
  'tracker_series',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    bookId: text('book_id').notNull(),
    anilistId: integer('anilist_id'),
    malId: integer('mal_id'),
    /** Its MangaBaka id, found by its AniList or MyAnimeList id (trackers/run.ts). */
    mangabakaId: integer('mangabaka_id'),
    /** When MangaBaka was last asked for it; null: not yet. */
    mangabakaAt: at('mangabaka_at'),
    sure: boolean('sure').notNull(),
    /** Its title on the reader's list, to check it by; '' when it wasn't imported. */
    listed: text('listed').notNull().default(''),
    /** When the sync last looked for its ids; null for an import's. */
    foundAt: at('found_at'),
    /** What was last sent to each list: { anilist: { read, status }, mal: … }. */
    sent: jsonb('sent').notNull().default(sql`'{}'::jsonb`),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.bookId] })],
);

/** One way to log in: a password (provider "credential") or Google. Fed. */
export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: at('access_token_expires_at'),
    refreshTokenExpiresAt: at('refresh_token_expires_at'),
    scope: text('scope'),
    /** The password hash, for provider "credential". */
    password: text('password'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [index('accounts_user_idx').on(t.userId)],
);

/** A logged-in browser. Separate from key sessions (lib/session.ts), which name a library. */
export const authSessions = pgTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    expiresAt: at('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [index('auth_sessions_user_idx').on(t.userId)],
);

/** Email confirmation and password reset tokens. */
export const verifications = pgTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier)],
);

/** The worker's jobs: when each last worked, and the last failure. Shown on the status page. */
export const jobRuns = pgTable('job_runs', {
  name: text('name').primaryKey(),
  lastOkAt: at('last_ok_at'),
  lastError: text('last_error'),
  lastErrorAt: at('last_error_at'),
  /** What the last good run did, e.g. how many files it removed. The AI marker's says what it's doing now. */
  detail: jsonb('detail'),
  /** Since when it's running, while it is. */
  runningSince: at('running_since'),
});

/**
 * Manga pages' panels, kept for every reader once anyone's are known (panels/kept.ts): found on the
 * laptop, sent by the owner's device, or sent alike by two libraries' devices. `chapter` is
 * `md:<MangaDex chapter>` or a source's chapter id (sw:<source>:<address>:<its address>), and `n`
 * the page, whichever size of it was read; `data` is {w, h, panels, sure} (shared PagePanels) in the pixels of the one found. `by` says
 * who: server, owner or agreed. A later round replaces an earlier one. Fed, so every read copy has
 * them (ADR 0001, point 7).
 */
export const pagePanels = pgTable(
  'page_panels',
  {
    chapter: text('chapter').notNull(),
    n: integer('n').notNull(),
    round: integer('round').notNull(),
    data: jsonb('data').notNull(),
    by: text('by').notNull(),
    at: at('at').notNull().defaultNow(),
    version: version(),
  },
  (t) => [primaryKey({ columns: [t.chapter, t.n] })],
);

/**
 * Pages' panels from an earlier round of the panel model, moved out of page_panels as the API starts
 * on a newer round (panels/kept.ts, archiveOlder), so readers get the new round's. Kept to compare
 * rounds or train on, never sent to readers. One row a page a round. Not fed.
 */
export const pagePanelsArchive = pgTable(
  'page_panels_archive',
  {
    chapter: text('chapter').notNull(),
    n: integer('n').notNull(),
    round: integer('round').notNull(),
    data: jsonb('data').notNull(),
    by: text('by').notNull(),
    at: at('at').notNull(),
    archivedAt: at('archived_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chapter, t.n, t.round] })],
);

/**
 * A page's panels as one library's device found them, until another library's on another network agree (panels/kept.ts).
 * Let go of after 30 days unmatched (jobs/cleanup.ts).
 */
export const pagePanelOffers = pgTable(
  'page_panel_offers',
  {
    chapter: text('chapter').notNull(),
    n: integer('n').notNull(),
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    round: integer('round').notNull(),
    data: jsonb('data').notNull(),
    /** The network it was sent from (lib/network.ts), never the address itself; null when it isn't known. */
    network: text('network'),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chapter, t.n, t.libraryId] }), index('page_panel_offers_at_idx').on(t.at)],
);

/**
 * The owner's thumbs up (good) or down on a panel the model found, read in the Panels layout, to
 * train the panel model on later (routes/panels.ts). The page as page_panels names it; `quad` its
 * four corners as the model gave them, in the pixels of the picture it read (w by h), not as the
 * app shows them; `round` the model's round that found it. One vote a panel, the latest. Not fed.
 */
export const panelVotes = pgTable(
  'panel_votes',
  {
    chapter: text('chapter').notNull(),
    n: integer('n').notNull(),
    quad: jsonb('quad').notNull(),
    w: integer('w').notNull(),
    h: integer('h').notNull(),
    round: integer('round').notNull(),
    good: boolean('good').notNull(),
    libraryId: text('library_id').references(() => libraries.id, { onDelete: 'set null' }),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chapter, t.n, t.quad] }), index('panel_votes_at_idx').on(t.at)],
);

/**
 * The owner's thumbs up (good) or down on a whole page read in the Panels layout: whether the model
 * found all its panels right (routes/panels.ts). `quads` the panels it gave for the page, as in
 * panel_votes: none for a page it left whole, where good says it was right to. One vote a page, the
 * latest. To learn from, where panel_votes only check a round (ai/panels/README.md). Not fed.
 */
export const pageVotes = pgTable(
  'page_votes',
  {
    chapter: text('chapter').notNull(),
    n: integer('n').notNull(),
    quads: jsonb('quads').notNull(),
    w: integer('w').notNull(),
    h: integer('h').notNull(),
    round: integer('round').notNull(),
    good: boolean('good').notNull(),
    libraryId: text('library_id').references(() => libraries.id, { onDelete: 'set null' }),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chapter, t.n] }), index('page_votes_at_idx').on(t.at)],
);

/** What the admin page changes: one row, id 1 (shared/src/admin.ts, AdminState). */
export const adminState = pgTable('admin_state', {
  id: integer('id').primaryKey(),
  data: jsonb('data').notNull(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/**
 * What the admin page asks to be done once, for the process that does it to take: a job run now
 * by the worker, a book tried again, stopped or a step done again by the AI marker.
 */
export const adminCommands = pgTable(
  'admin_commands',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: at('at').notNull().defaultNow(),
    kind: text('kind').notNull(),
    args: jsonb('args').notNull(),
    doneAt: at('done_at'),
  },
  (t) => [index('admin_commands_open_idx').on(t.kind).where(sql`${t.doneAt} IS NULL`)],
);

/** One picture sent with feedback, as it's kept in the file store (lib/feedbackPictures.ts). */
export interface KeptPicture {
  key: string;
  w: number;
  h: number;
  bytes: number;
}

/**
 * What readers ask for or tell us (routes/feedback.ts), read on the admin page. The library is
 * the one they were signed into, if any, and goes when it does. Not fed: only the admin reads it,
 * and the library that sent it, told once that it's being worked on and once that it's done
 * (`told_*`), with the admin's one line on what it became (`reply`).
 */
export const feedback = pgTable(
  'feedback',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: at('at').notNull().defaultNow(),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    libraryId: text('library_id').references(() => libraries.id, { onDelete: 'set null' }),
    /** The browser's own random id (FeedbackSender), so a reader with no library is told too. */
    sender: text('sender'),
    release: text('release'),
    doneAt: at('done_at'),
    workingAt: at('working_at'),
    reply: text('reply'),
    toldWorkingAt: at('told_working_at'),
    toldDoneAt: at('told_done_at'),
    /** What the reader picked instead of writing it, if anything. */
    picks: jsonb('picks').$type<FeedbackPicks>(),
    pictures: jsonb('pictures').$type<KeptPicture[]>(),
  },
  (t) => [index('feedback_at_idx').on(t.at), index('feedback_library_idx').on(t.libraryId), index('feedback_sender_idx').on(t.sender)],
);

/**
 * Every Mihon extension in the store, and where it stands for readers (extensions/, shared
 * extensions.ts): copied from the store by home's worker, tried on the test Suwayomi, approved
 * or refused by the owner. Not fed: read and written on the primary.
 */
export const extensions = pgTable(
  'extensions',
  {
    pkg: text('pkg').primaryKey(),
    name: text('name').notNull(),
    lang: text('lang').notNull(),
    adult: boolean('adult').notNull().default(false),
    /** An ExtensionState. */
    state: text('state').notNull().default('new'),
    /** The last trial or daily check (TrialResult). */
    trial: jsonb('trial').$type<TrialResult>(),
    /** Daily checks failed in a row. */
    fails: integer('fails').notNull().default(0),
    /**
     * On home's Suwayomi by the owner's choice, not for readers: every reader's search asks it.
     * Set by home's keeper (extensions/keeper.ts).
     */
    core: boolean('core').notNull().default(false),
    /** Installed on home's Suwayomi for readers; null when it isn't, or is core. */
    installedAt: at('installed_at'),
    /** When its daily check last ran. */
    checkedAt: at('checked_at'),
    /** Still in the store the last time it was copied. */
    listed: boolean('listed').notNull().default(true),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index('extensions_state_idx').on(t.state)],
);

/** The extensions a library added: its own sources, beside the core. Not fed. */
export const libraryExtensions = pgTable(
  'library_extensions',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    pkg: text('pkg').notNull().references(() => extensions.pkg, { onDelete: 'cascade' }),
    addedAt: at('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.pkg] }), index('library_extensions_pkg_idx').on(t.pkg)],
);

/**
 * One of Breader's Default Sources a library turned off (the core, or MangaDex by its name): its
 * searches don't ask it. No row: on. Not fed.
 */
export const librarySourcesOff = pgTable(
  'library_sources_off',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    pkg: text('pkg').notNull(),
    offAt: at('off_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.pkg] })],
);

/** A library asking the owner for an extension not approved yet, with its note. Not fed. */
export const extensionAsks = pgTable(
  'extension_asks',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    pkg: text('pkg').notNull().references(() => extensions.pkg, { onDelete: 'cascade' }),
    note: text('note').notNull().default(''),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.pkg] }), index('extension_asks_pkg_idx').on(t.pkg)],
);

/**
 * A tracker a reader asked to connect (Settings, Connect Trackers): any name, kept by its lower-case
 * form so the same one asked twice counts once. The admin page's Sources part lists them; Done
 * clears a name for every library. Not fed.
 */
export const trackerAsks = pgTable(
  'tracker_asks',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    /** The name in lower case, its spaces made one. */
    key: text('key').notNull(),
    /** The name as the reader typed it. */
    name: text('name').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.key] }), index('tracker_asks_key_idx').on(t.key)],
);

/**
 * A language a reader asked for in Browse's Sources window (Request a Language): any name, kept by its
 * lower-case form so the same one asked twice counts once. The admin page's Sources part lists them;
 * Done clears a name for every library. Not fed.
 */
export const languageAsks = pgTable(
  'language_asks',
  {
    libraryId: text('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    /** The name in lower case, its spaces made one. */
    key: text('key').notNull(),
    /** The name as the reader typed it. */
    name: text('name').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.libraryId, t.key] }), index('language_asks_key_idx').on(t.key)],
);

/**
 * Who has been shown a note of what's new (routes/news.ts): an account or key library
 * (`lib:<id>`), or an address (`ip:<HMAC of it>`, never the address itself). Not fed.
 */
export const newsSeen = pgTable(
  'news_seen',
  {
    who: text('who').notNull(),
    note: text('note').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.who, t.note] })],
);

/**
 * Writes the app may send again but that mustn't happen twice (lib/once.ts): a hash of each one's
 * path and random id, and its answer, sealed. Let go of after some days (jobs/cleanup.ts). Not fed.
 */
export const doneOnce = pgTable(
  'done_once',
  {
    mark: text('mark').primaryKey(),
    /** Null only inside the transaction that does the work. */
    answer: text('answer'),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('done_once_at_idx').on(t.at)],
);

/** Every write to a fed table, in the order the worker must read them: (txid, id). */
export const changeLog = pgTable(
  'change_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    txid: big('txid').notNull(),
    tbl: text('tbl').notNull(),
    pk: jsonb('pk').notNull(),
    /** I, U or D */
    op: char('op', { length: 1 }).notNull(),
    /** The whole row after the change; null for deletes. */
    row: jsonb('row'),
    version: big('version').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [index('change_log_cursor_idx').on(t.txid, t.id), index('change_log_at_idx').on(t.at)],
);

/**
 * One row in Supabase describing the feed: how far the laptop has read (so consumed records can
 * be pruned, and lag measured from anywhere), and the newest txid ever pruned unread (so a laptop
 * that was away too long knows to reload everything).
 */
export const feedState = pgTable('feed_state', {
  id: integer('id').primaryKey().default(1),
  ackTxid: big('ack_txid').notNull().default(0),
  ackId: big('ack_id').notNull().default(0),
  ackAt: at('ack_at'),
  lostTxid: big('lost_txid').notNull().default(0),
});

/**
 * How far each read copy has read the feed (ADR 0001, point 6): the laptop's (`laptop`) and each
 * other server's (named by mirror/copy.ts). The feed is pruned only up to the slowest. `lost_txid`: the
 * newest txid pruned before this copy read it, so it reloads. A copy unheard of for as long as the
 * feed is kept loses its row, and reloads if it ever comes back.
 */
export const feedCopies = pgTable('feed_copies', {
  name: text('name').primaryKey(),
  ackTxid: big('ack_txid').notNull().default(0),
  ackId: big('ack_id').notNull().default(0),
  ackAt: at('ack_at'),
  lostTxid: big('lost_txid').notNull().default(0),
});

/**
 * Which machine's worker does the jobs that must happen once (backups, clean-up, the AI marker),
 * when the laptop and the backup both run the stack, and till when unless it renews (jobs/lease.ts).
 */
export const workerLease = pgTable('worker_lease', {
  id: integer('id').primaryKey().default(1),
  holder: text('holder').notNull(),
  until: at('until').notNull(),
});

/**
 * When each machine's worker last said it's up, every 30 s whether it holds the lease or not. A
 * standby (mirror/standby.ts) stands in only while the machine it stands in for is quiet, and
 * hands the lease back as soon as it's heard from again.
 */
export const workerSeen = pgTable('worker_seen', {
  machine: text('machine').primaryKey(),
  at: at('at').notNull().defaultNow(),
});

/**
 * When each API server last said how it is, every 30 s (lib/seen.ts), for the admin page's infra
 * map: its release, when it started, and in `detail` its engines, egress, read copy and the AWS
 * watcher's last ask. A standby asleep says nothing, so nobody wakes it by asking. Not fed.
 */
export const serverSeen = pgTable('server_seen', {
  machine: text('machine').primaryKey(),
  role: text('role').notNull(),
  release: text('release').notNull(),
  startedAt: at('started_at').notNull(),
  at: at('at').notNull().defaultNow(),
  detail: jsonb('detail').notNull().default({}),
});

/**
 * The storage pool's chapters (manga/pool.ts, ADR 0004): which bucket holds each, by its key (the
 * first 32 hex characters of SHA-256 of the chapter's id, as in ADR 0003). A row is made before its
 * pages are put, so two servers never put one chapter, and the room is counted from here. `done`
 * once the pages and then the index are in. `wanted_at`: when a reader or the keeper last wanted
 * it; the least lately wanted leave first when room is needed. Not fed: only servers read it.
 */
export const poolChapters = pgTable(
  'pool_chapters',
  {
    key: text('key').primaryKey(),
    chapter: text('chapter').notNull(),
    bucket: text('bucket').notNull(),
    pages: integer('pages').notNull().default(0),
    bytes: big('bytes').notNull(),
    done: boolean('done').notNull().default(false),
    at: at('at').notNull().defaultNow(),
    wantedAt: at('wanted_at').notNull().defaultNow(),
  },
  (t) => [index('pool_chapters_bucket_idx').on(t.bucket), index('pool_chapters_wanted_idx').on(t.wantedAt)],
);

/**
 * Each pool bucket's account: what its other buckets hold, measured once a day (every bucket on the
 * account counts against its free room), and this month's writes. Not fed.
 */
export const poolBuckets = pgTable('pool_buckets', {
  name: text('name').primaryKey(),
  others: big('others').notNull().default(0),
  measuredAt: at('measured_at'),
  month: text('month').notNull().default(''),
  writes: integer('writes').notNull().default(0),
});

/**
 * Read copies only (the laptop's, and each other server's): the copy's read position in the feed. `fed`:
 * the fed tables it was last loaded with, so a table newly fed makes it load afresh. `caught_up_at`:
 * Supabase's time when the feed last found nothing left to copy, so the copy has every write made
 * before it (db/reads.ts).
 */
export const mirrorState = pgTable('mirror_state', {
  id: integer('id').primaryKey().default(1),
  cursorTxid: big('cursor_txid').notNull().default(0),
  cursorId: big('cursor_id').notNull().default(0),
  loadedAt: at('loaded_at'),
  updatedAt: at('updated_at').notNull().defaultNow(),
  fed: text('fed'),
  caughtUpAt: at('caught_up_at'),
});

/** Read copies only: deletes they have applied, so an older write that arrives late can't undo them. */
export const mirrorTombstones = pgTable(
  'mirror_tombstones',
  {
    tbl: text('tbl').notNull(),
    pk: jsonb('pk').notNull(),
    version: big('version').notNull(),
    at: at('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tbl, t.pk] })],
);

/**
 * Fed tables and their primary keys, in the order a full reload copies them: a table after every
 * fed table its foreign keys point to (test/copy-keys.test.ts checks it).
 */
export const FED_TABLES = {
  sync_meta: ['id'],
  users: ['id'],
  accounts: ['id'],
  account_keys: ['user_id'],
  libraries: ['id'],
  copied_books: ['copy_id', 'book_id'],
  blobs: ['id'],
  library_items: ['library_id', 'book_id'],
  reading_states: ['library_id', 'book_id'],
  library_settings: ['library_id'],
  reading_time: ['library_id', 'book_id', 'day', 'device'],
  voices: ['id'],
  voice_uses: ['library_id', 'voice_id'],
  ai_notes: ['sha256'],
  ai_books: ['sha256'],
  commenters: ['library_id'],
  comments: ['id'],
  page_panels: ['chapter', 'n'],
  tracker_links: ['library_id', 'tracker'],
  tracker_series: ['library_id', 'book_id'],
} as const;
export type FedTable = keyof typeof FED_TABLES;
