import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { MOST_EXTENSIONS, PREFS_CHARS } from '@breader/shared';
import { libraryItems, readingStates, readingTime, trackerSeries } from '../db/schema.ts';
import { ApiError } from './errors.ts';

/*
 * Moving a key library into an account's library (routes/account.ts, `claimed`), in one transaction,
 * then retiring it. Nothing the reader has is dropped: a book only one of them has moves over, and
 * one both have becomes one, by the sync's own rules (sync/apply.ts). Its place is the later one read,
 * its mark the further, its time counted once, and the reader's own edits fill in where the account
 * has none.
 *
 * Rows are deleted and inserted rather than re-keyed in place, so the change feed tells the read
 * copies about both ends of the move. The retired row stays, owned by the account, so its key can
 * tell other browsers where the books went (routes/libraries.ts) and clean-up leaves it alone.
 */

/**
 * What becomes of each column that names a library, by table and column. A new one is listed here
 * once it's decided, and moved below if it moves (test/moveLibrary.test.ts looks for it).
 */
export const LIBRARY_COLUMNS: Record<string, string> = {
  'ai_books.library_id': 'moves, so a book the reader said yes to is still their own yes',
  'ai_first.library_id': 'moves, unless the account put a book first already',
  'blobs.owner_library_id': 'moves; a file the account has already is kept once',
  'comments.library_id': 'stays: nothing reads comments any more',
  'commenters.library_id': 'stays: nothing reads comments any more',
  'copied_books.copy_id': 'moves, so its files still open',
  'extension_asks.library_id': 'moves, once each',
  'feedback.library_id': 'moves, so the replies reach the reader',
  'language_asks.library_id': 'moves, once each',
  'libraries.copy_of': 'copies of it follow the account from now on',
  'library_extensions.library_id': 'moves, once each, as many as a library may have',
  'library_grants.library_id': 'asks to change it move; a yes was for the old library alone, so it is asked again',
  'library_grants.copy_id': 'stays: the copy it was asked from is retired',
  'library_grants.asker_id': 'moves, so a yes the reader was given is still theirs',
  'library_items.library_id': 'merged',
  'library_settings.library_id': 'merged: the account’s, then what it has none of, and both lists of shared libraries',
  'library_sources_off.library_id': 'moves, once each, unless that leaves no source on',
  'news_seen.who': 'moves, so a note already seen is not shown again',
  'page_panel_offers.library_id': 'moves, once each, so one reader never agrees with themselves',
  'page_votes.library_id': 'moves',
  'panel_votes.library_id': 'moves',
  'reading_states.library_id': 'merged',
  'reading_time.library_id': 'merged',
  'sync_clients.library_id': 'goes: its browsers start over in the account’s library',
  'tracker_asks.library_id': 'moves, once each',
  'tracker_links.library_id': 'moves, unless the account has that site connected and working',
  'tracker_series.library_id': 'merged',
  'voice_uses.library_id': 'merged: the most words heard',
  'voices.library_id': 'moves',
};

/** Tables whose rows are simply the account's from now on. */
const OWNED = ['ai_books', 'feedback', 'page_votes', 'panel_votes', 'voices'];
/** Tables with one row for each thing: a row the account has already stays as it is. */
const ONCE_EACH: Record<string, string[]> = {
  extension_asks: ['pkg', 'note', 'at'],
  language_asks: ['key', 'name', 'at'],
  page_panel_offers: ['chapter', 'n', 'round', 'data', 'network', 'at'],
  tracker_asks: ['key', 'name', 'at'],
};

/** The key library's ids of the books the account has under another id, and that id. */
type Names = Record<string, string>;

interface Move {
  c: pg.PoolClient;
  from: string;
  to: string;
}

const busy = () => new ApiError(409, 'try_again', 'Your libraries changed while Breader was moving books. Try again.');

/** Moves everything in library `from` into `to`, the library of account `userId`. Asked again, it changes nothing. */
export async function moveLibrary(pool: pg.Pool, from: string, to: string, userId: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const move: Move = { c, from, to };
    const ready = await lock(move, userId);
    if (ready) await moveAll(move, userId);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Locks both libraries, and those with copies of files both have, which will point at the account's
 * file: all in id order, so two moves can't wait on each other. False when it has moved already.
 */
async function lock({ c, from, to }: Move, userId: string): Promise<boolean> {
  await c.query(
    `SELECT 1 FROM libraries WHERE id = $1 OR id = $2 OR id IN (
       SELECT i.library_id FROM blobs f
         JOIN blobs t ON t.sha256 = f.sha256 AND t.owner_library_id = $2
         JOIN library_items i ON i.file_id = f.id OR i.cover_id = f.id
        WHERE f.owner_library_id = $1
     ) ORDER BY id FOR UPDATE`,
    [from, to],
  );
  const { rows } = await c.query<{ id: string; owner: string | null; retired: boolean }>(
    'SELECT id, owner_account_id AS owner, retired_at IS NOT NULL AS retired FROM libraries WHERE id = $1 OR id = $2',
    [from, to],
  );
  const old = rows.find((r) => r.id === from);
  const mine = rows.find((r) => r.id === to);
  if (!old || !mine || mine.retired || mine.owner !== userId) throw busy();
  if (old.retired && old.owner === userId) return false;
  if (old.retired || old.owner !== null) throw busy();
  return true;
}

async function moveAll(move: Move, userId: string): Promise<void> {
  const { c, from, to } = move;
  const bytes = await moveFiles(move);
  // No check against the account's room: books never stay behind for it.
  const { rows: [{ rev }] } = await c.query<{ rev: number }>(
    'UPDATE libraries SET rev = rev + 1, used_bytes = used_bytes + $2 WHERE id = $1 RETURNING rev',
    [to, bytes],
  );
  const names = await sameBooks(move);
  await moveBooks(move, rev, names);
  await moveReading(move, rev, names);
  await moveTrackers(move, names);
  await moveSettings(move, rev, names);
  await moveSources(move);
  await moveSharing(move, names);
  await moveRest(move, names);
  await c.query(
    `UPDATE libraries SET retired_at = now(), key_enabled = false, key_epoch = key_epoch + 1, owner_account_id = $2,
       used_bytes = greatest(0, used_bytes - $3) WHERE id = $1`,
    [from, userId, bytes],
  );
}

/* ---- Files ---- */

/**
 * The key library's files, the account's from now on. A file both have is kept once, as the
 * account's, and every book on the other one points at it, copies in other libraries too. Returns the
 * bytes the account gained.
 */
async function moveFiles({ c, from, to }: Move): Promise<number> {
  const both = [from, to];
  // The account's copy may be deleted, or never have arrived: it takes the one that's there.
  const revived = await c.query<{ id: string; size: number }>(
    `UPDATE blobs t SET status = 'ready', r2_key = f.r2_key, size = f.size, mime = f.mime, kind = f.kind, ready_at = f.ready_at, unused_since = NULL,
       away_since = f.away_since, wanted_at = f.wanted_at
     FROM blobs f
     WHERE f.owner_library_id = $1 AND f.status = 'ready' AND t.owner_library_id = $2 AND t.sha256 = f.sha256 AND t.status <> 'ready'
     RETURNING f.id, f.size`,
    both,
  );
  let bytes = 0;
  for (const file of revived.rows) bytes += Number(file.size);
  // Its row only: the stored file is the account's now.
  await c.query(`UPDATE blobs SET status = 'deleted', unused_since = now() WHERE id = ANY($1)`, [revived.rows.map((file) => file.id)]);

  const twice = `blobs f JOIN blobs t ON t.sha256 = f.sha256 AND t.owner_library_id = $2 WHERE f.owner_library_id = $1`;
  for (const set of ['file_id = t.id', 'cover_id = t.id, cover_ok = CASE WHEN i.cover_ok = f.id THEN t.id ELSE i.cover_ok END']) {
    const [column] = set.split(' ');
    await c.query(
      `WITH pointed AS (
         UPDATE library_items i SET ${set}, rev = l.rev + 1 FROM libraries l, ${twice} AND l.id = i.library_id AND i.${column} = f.id
         RETURNING i.library_id
       )
       UPDATE libraries SET rev = rev + 1 WHERE id IN (SELECT library_id FROM pointed)`,
      both,
    );
  }
  for (const column of ['file_id', 'config_id', 'sample_id']) {
    await c.query(`UPDATE voices v SET ${column} = t.id FROM ${twice} AND v.${column} = f.id`, both);
  }

  const { rows } = await c.query<{ size: number; status: string }>(
    `UPDATE blobs f SET owner_library_id = $2
     WHERE owner_library_id = $1 AND NOT EXISTS (SELECT 1 FROM blobs t WHERE t.owner_library_id = $2 AND t.sha256 = f.sha256)
     RETURNING size, status`,
    both,
  );
  for (const file of rows) {
    if (file.status === 'ready') bytes += Number(file.size);
  }
  return bytes;
}

/* ---- Books ---- */

interface BookKey {
  library_id: string;
  book_id: string;
  source: string;
  url: string | null;
  sha256: string | null;
}

/** What a book is, whatever its id: its file, or its series in a catalogue. Null when it can't be told. */
function whatItIs(b: BookKey): string | null {
  if (b.sha256) return `file ${b.sha256}`;
  if (b.source !== 'remote' || !b.url) return null;
  // Its own copy, without the group it's read in or the copies filling it in; MangaDex's without its language.
  const [copy] = b.url.split(/[#|]/);
  const [site, series] = copy.split(':');
  if (site === 'mangadex') return `series ${site}:${series}`;
  return `series ${copy}`;
}

/**
 * The books of the key library that the account has under another id. A book is matched once: a
 * library with two cards of one file keeps two. Books still there go first, then the reader's own.
 */
async function sameBooks({ c, from, to }: Move): Promise<Names> {
  const { rows } = await c.query<BookKey>(
    `SELECT i.library_id, i.book_id, i.source, i.url, b.sha256
       FROM library_items i LEFT JOIN blobs b ON b.id = i.file_id
      WHERE i.library_id = $1 OR i.library_id = $2
      ORDER BY i.removed_at IS NOT NULL, i.shared_only, i.added_at, i.book_id`,
    [from, to],
  );
  const old = rows.filter((b) => b.library_id === from);
  const mine = rows.filter((b) => b.library_id === to);
  const oldIds = new Set(old.map((b) => b.book_id));
  const mineIds = new Set(mine.map((b) => b.book_id));

  // The account's books that have no book of the same id coming.
  const free = new Map<string, string[]>();
  for (const b of mine) {
    const what = whatItIs(b);
    if (!what || oldIds.has(b.book_id)) continue;
    free.set(what, [...(free.get(what) ?? []), b.book_id]);
  }
  const names: Names = {};
  for (const b of old) {
    const what = whatItIs(b);
    if (!what || mineIds.has(b.book_id)) continue;
    const id = free.get(what)?.shift();
    if (id) names[b.book_id] = id;
  }
  return names;
}

/** What each column of a row both libraries have becomes, but for its key and `version`. A new column doesn't compile until it's here. */
type Merged<T extends PgTable, K extends string> = Record<Exclude<keyof T['$inferSelect'], K | 'libraryId' | 'bookId' | 'version'>, string>;

/** Only the key library still has the book: the account's was removed. */
const ONLY_OLD = '(t.removed_at IS NOT NULL AND excluded.removed_at IS NULL)';
/** The account's, or the key library's where the account has none or removed the book. */
const filled = (column: string) => `CASE WHEN ${ONLY_OLD} THEN coalesce(excluded.${column}, t.${column}) ELSE coalesce(t.${column}, excluded.${column}) END`;
/** What both say together while both have the book, else what the one that still has it says. */
const together = (column: string, how: 'OR' | 'AND') => `CASE
  WHEN ${ONLY_OLD} THEN excluded.${column}
  WHEN t.removed_at IS NULL AND excluded.removed_at IS NULL THEN t.${column} ${how} excluded.${column}
  ELSE t.${column} END`;
/** The key library's from the session read later, which wins as in the sync's read.put. */
const later = (column: string, at: string) => `CASE WHEN t.${at} <= excluded.${at} THEN excluded.${column} ELSE t.${column} END`;

/** The reader's own upload over a copy of someone's, which goes when they stop sharing it. */
const OLD_FILE = '(excluded.file_id IS NOT NULL AND (t.file_id IS NULL OR (t.origin IS NOT NULL AND excluded.origin IS NULL)))';
const withFile = (column: string) => `CASE WHEN ${OLD_FILE} THEN excluded.${column} ELSE t.${column} END`;
const withCover = (column: string) => `CASE WHEN t.cover_id IS NULL THEN excluded.${column} ELSE t.${column} END`;

const BOOK: Merged<typeof libraryItems, never> = {
  title: filled('title'),
  author: `coalesce(nullif(t.author, ''), excluded.author)`,
  format: filled('format'),
  source: filled('source'),
  url: filled('url'),
  shared: together('shared', 'OR'),
  sharedOnly: together('shared_only', 'AND'),
  addedAt: 'least(t.added_at, excluded.added_at)',
  words: 'coalesce(nullif(t.words, 0), excluded.words)',
  color: filled('color'),
  hasCover: 't.has_cover OR excluded.has_cover',
  progress: later('progress', 'last_opened'),
  line: later('line', 'last_opened'),
  lastOpened: 'greatest(t.last_opened, excluded.last_opened)',
  fileId: withFile('file_id'),
  origin: withFile('origin'),
  fromUploader: withFile('from_uploader'),
  coverId: withCover('cover_id'),
  coverOk: withCover('cover_ok'),
  coverWaits: withCover('cover_waits'),
  adult: 'coalesce(t.adult, excluded.adult)',
  adultAt: 'CASE WHEN t.adult IS NULL THEN excluded.adult_at ELSE t.adult_at END',
  lang: `coalesce(nullif(t.lang, 'und'), excluded.lang, t.lang)`,
  series: 'coalesce(t.series, excluded.series)',
  seriesIndex: 'CASE WHEN t.series IS NULL THEN excluded.series_index ELSE t.series_index END',
  genre: 'coalesce(t.genre, excluded.genre)',
  editTitle: filled('edit_title'),
  editColor: filled('edit_color'),
  favorite: 't.favorite OR excluded.favorite',
  editSeries: filled('edit_series'),
  // A number goes with its series.
  editSeriesIndex: `CASE WHEN t.edit_series IS NOT NULL AND excluded.edit_series IS NOT NULL AND NOT ${ONLY_OLD} THEN t.edit_series_index ELSE ${filled('edit_series_index')} END`,
  editGenre: filled('edit_genre'),
  editAdult: filled('edit_adult'),
  editStatus: filled('edit_status'),
  editTrack: filled('edit_track'),
  ai: 't.ai OR excluded.ai',
  // A book still in either is a book the reader has.
  removedAt: 'CASE WHEN t.removed_at IS NULL OR excluded.removed_at IS NULL THEN NULL ELSE greatest(t.removed_at, excluded.removed_at) END',
  rev: 'excluded.rev',
};

/** A manga series' mark goes by its chapter (shared/src/marks.ts). */
const IS_SERIES = `EXISTS (SELECT 1 FROM library_items i WHERE i.library_id = t.library_id AND i.book_id = t.book_id AND i.source = 'remote')`;

const READING: Merged<typeof readingStates, never> = {
  position: later('position', 'read_at'),
  progress: later('progress', 'read_at'),
  line: later('line', 'read_at'),
  words: 'CASE WHEN t.read_at <= excluded.read_at THEN coalesce(excluded.words, t.words) ELSE coalesce(t.words, excluded.words) END',
  wordsRead: 'greatest(t.words_read, excluded.words_read)',
  mark: `CASE WHEN mark_later(excluded.mark, t.mark, ${IS_SERIES}) THEN excluded.mark ELSE t.mark END`,
  readAt: 'greatest(t.read_at, excluded.read_at)',
  rev: 'excluded.rev',
};

const HAS_IDS = (row: string) => `coalesce(${row}.anilist_id, ${row}.mal_id, ${row}.mangabaka_id) IS NOT NULL`;
/** The key library's ids stand in for the account's: it has none, or only a guess where these are sure. */
const OLD_IDS = `(${HAS_IDS('excluded')} AND (NOT ${HAS_IDS('t')} OR (excluded.sure AND NOT t.sure)))`;
/** Both name the same series, so one's ids fill in the other's. */
const SAME_IDS = `(excluded.sure
  AND coalesce(t.anilist_id = excluded.anilist_id, true)
  AND coalesce(t.mal_id = excluded.mal_id, true)
  AND coalesce(t.mangabaka_id = excluded.mangabaka_id, true))`;
const listId = (column: string) => `CASE WHEN ${OLD_IDS} THEN excluded.${column} WHEN ${SAME_IDS} THEN coalesce(t.${column}, excluded.${column}) ELSE t.${column} END`;

const TRACKED: Merged<typeof trackerSeries, never> = {
  anilistId: listId('anilist_id'),
  malId: listId('mal_id'),
  mangabakaId: listId('mangabaka_id'),
  mangabakaAt: listId('mangabaka_at'),
  sure: `CASE WHEN ${OLD_IDS} THEN excluded.sure ELSE t.sure END`,
  listed: `CASE WHEN ${OLD_IDS} THEN excluded.listed ELSE coalesce(nullif(t.listed, ''), excluded.listed) END`,
  foundAt: `CASE WHEN ${OLD_IDS} THEN excluded.found_at ELSE t.found_at END`,
  sent: `CASE WHEN ${OLD_IDS} THEN '{}'::jsonb ELSE t.sent END`,
};

/** A table's columns as the app and as Postgres name them, `version` left to its trigger. */
function columnsOf(table: PgTable): { key: string; name: string }[] {
  const names = new Set(getTableConfig(table).columns.map((col) => col.name));
  const all = Object.entries(table).filter(([, col]) => names.has((col as { name?: string })?.name ?? ''));
  return all.map(([key, col]) => ({ key, name: (col as { name: string }).name })).filter((col) => col.name !== 'version');
}

/** A book's id in the account's library; $3 is the Names. */
const BOOK_ID = 'coalesce($3::jsonb ->> g.book_id, g.book_id)';

/**
 * Moves a table's rows about books, under their ids in the account. `over` says what else changes on
 * the way (`g`, the row that goes), `merged` what a row both have becomes. $4 is the new rev.
 */
async function moveRows({ c, from, to }: Move, rev: number, names: Names, table: PgTable, over: Record<string, string>, merged: Record<string, string>) {
  const { name: tableName } = getTableConfig(table);
  const columns = columnsOf(table);
  const keys: Record<string, string> = { libraryId: '$2', bookId: BOOK_ID, ...over };
  const values = columns.map((col) => keys[col.key] ?? `g.${col.name}`);
  const key = columns.filter((col) => !(col.key in merged)).map((col) => col.name);
  const sets = columns.filter((col) => col.key in merged).map((col) => `${col.name} = ${merged[col.key]}`);
  await c.query(
    `WITH g AS (DELETE FROM ${tableName} WHERE library_id = $1 RETURNING *), n AS (SELECT $4::bigint AS rev)
     INSERT INTO ${tableName} AS t (${columns.map((col) => col.name).join(', ')})
     SELECT ${values.join(', ')} FROM g, n
     ON CONFLICT (${key.join(', ')}) DO UPDATE SET ${sets.join(', ')}`,
    [from, to, JSON.stringify(names), rev],
  );
}

async function moveBooks(move: Move, rev: number, names: Names): Promise<void> {
  await moveRows(move, rev, names, libraryItems, { rev: 'n.rev' }, BOOK);
}

/** Reading places, then the time read. Books first: a mark goes by what its book is. */
async function moveReading(move: Move, rev: number, names: Names): Promise<void> {
  await moveRows(move, rev, names, readingStates, { rev: 'n.rev' }, READING);
  // A device keeps one count a day for each book id. One counted under another id is kept as a
  // device of its own: neither count hides the other, whichever goes on growing.
  const device = `CASE WHEN $3::jsonb ->> g.book_id IS NULL THEN g.device ELSE g.device || ':' || g.book_id END`;
  await moveRows(move, rev, names, readingTime, { rev: 'n.rev', device }, { seconds: 'greatest(t.seconds, excluded.seconds)', rev: 'excluded.rev' });
}

/* ---- Lists ---- */

/**
 * The lists it found series on, and the sites it connected that the account hasn't, or whose login
 * there broke. What was sent went to the other library's lists, so each moved series and each newly
 * connected site starts over; a series still unsure stays unsure.
 */
async function moveTrackers(move: Move, names: Names): Promise<void> {
  const { c, from, to } = move;
  await moveRows(move, 0, names, trackerSeries, { sent: `'{}'::jsonb` }, TRACKED);
  await c.query(
    `DELETE FROM tracker_links t USING tracker_links f
      WHERE t.library_id = $2 AND f.library_id = $1 AND f.tracker = t.tracker AND t.broken_at IS NOT NULL AND f.broken_at IS NULL`,
    [from, to],
  );
  const { rows: links } = await c.query<{ tracker: string }>(
    `WITH g AS (DELETE FROM tracker_links WHERE library_id = $1 RETURNING *)
     INSERT INTO tracker_links (library_id, tracker, user_name, access_sealed, refresh_sealed, expires_at, asked_at, broken_at, created_at)
     SELECT $2, tracker, user_name, access_sealed, refresh_sealed, expires_at, asked_at, broken_at, created_at FROM g
     ON CONFLICT DO NOTHING RETURNING tracker`,
    [from, to],
  );
  for (const { tracker } of links) {
    await c.query('UPDATE tracker_series SET sent = sent - $2::text WHERE library_id = $1', [to, tracker]);
  }
}

/* ---- Settings ---- */

type Prefs = Record<string, unknown>;
/** The reader's list of shared libraries in the synced settings (frontend data/shelf.ts): each by its key's token. */
const SHARED_LIST = 'sharedLibraries';

const isObject = (v: unknown): v is Prefs => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The library a list's entry opens: its token starts with its id. */
function entryLibrary(entry: Prefs): string {
  const token = String(entry.token ?? '');
  return token.slice(0, token.lastIndexOf('.'));
}

/** Both lists of shared libraries as one, each library once, neither of the two moving among them. */
function bothLists(old: unknown, mine: unknown, { from, to }: Move): Prefs[] {
  const seen = new Set([from, to]);
  const numbers = new Set<unknown>();
  const out: Prefs[] = [];
  for (const list of [mine, old]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isObject(entry) || seen.has(entryLibrary(entry))) continue;
      seen.add(entryLibrary(entry));
      const { n, ...rest } = entry;
      // Its number in "Shared 2", unless another has it: the app gives it the next one free.
      if (n === undefined || numbers.has(n)) {
        out.push(rest);
        continue;
      }
      numbers.add(n);
      out.push(entry);
    }
  }
  return out;
}

/** The account's settings, with the key library's where it has none. One kept by book goes by the book's id now. */
function bothPrefs(old: Prefs, mine: Prefs, names: Names): Prefs {
  const out: Prefs = { ...old, ...mine };
  for (const [setting, value] of Object.entries(old)) {
    if (!isObject(value)) continue;
    const renamed: Prefs = {};
    for (const [key, v] of Object.entries(value)) renamed[names[key] ?? key] = v;
    const own = mine[setting];
    if (own === undefined) out[setting] = renamed;
    if (isObject(own)) out[setting] = { ...renamed, ...own };
  }
  return out;
}

async function moveSettings(move: Move, rev: number, names: Names): Promise<void> {
  const { c, from, to } = move;
  const { rows } = await c.query<{ library_id: string; prefs: Prefs }>('SELECT library_id, prefs FROM library_settings WHERE library_id = $1 OR library_id = $2', [from, to]);
  const old = rows.find((r) => r.library_id === from)?.prefs;
  if (!old) return;
  const mine = rows.find((r) => r.library_id === to)?.prefs ?? {};
  let list: Prefs = {};
  if (old[SHARED_LIST] || mine[SHARED_LIST]) list = { [SHARED_LIST]: bothLists(old[SHARED_LIST], mine[SHARED_LIST], move) };
  // Settings longer than a push may carry would never sync again: then only the list comes, or nothing.
  const tries = [{ ...bothPrefs(old, mine, names), ...list }, { ...mine, ...list }, mine];
  const prefs = tries.find((p) => JSON.stringify(p).length <= PREFS_CHARS) ?? mine;
  await c.query(
    `INSERT INTO library_settings (library_id, prefs, rev) VALUES ($1, $2, $3)
     ON CONFLICT (library_id) DO UPDATE SET prefs = excluded.prefs, rev = excluded.rev`,
    [to, JSON.stringify(prefs), rev],
  );
  await c.query('DELETE FROM library_settings WHERE library_id = $1', [from]);
}

/* ---- Manga sources ---- */

/** Sources the reader added or turned off, the account's first. */
async function moveSources({ c, from, to }: Move): Promise<void> {
  const both = [from, to];
  await c.query(
    `INSERT INTO library_extensions (library_id, pkg, added_at)
     SELECT $2, pkg, added_at FROM library_extensions
      WHERE library_id = $1 AND pkg NOT IN (SELECT pkg FROM library_extensions WHERE library_id = $2)
      ORDER BY added_at DESC, pkg
      LIMIT greatest(0, $3 - (SELECT count(*) FROM library_extensions WHERE library_id = $2))`,
    [...both, MOST_EXTENSIONS],
  );
  await c.query('DELETE FROM library_extensions WHERE library_id = $1', [from]);

  const { rows: off } = await c.query<{ pkg: string }>(
    `WITH g AS (DELETE FROM library_sources_off WHERE library_id = $1 RETURNING *)
     INSERT INTO library_sources_off (library_id, pkg, off_at) SELECT $2, pkg, off_at FROM g
     ON CONFLICT DO NOTHING RETURNING pkg`,
    both,
  );
  // One source always stays on (routes/extensions.ts): with none left, the account's own picks stand.
  const { rows: on } = await c.query(
    `SELECT 1 FROM (SELECT 'mangadex' AS pkg UNION SELECT pkg FROM extensions WHERE core) d
      WHERE d.pkg NOT IN (SELECT pkg FROM library_sources_off WHERE library_id = $1)
     UNION ALL
     SELECT 1 FROM library_extensions l JOIN extensions e ON e.pkg = l.pkg
      WHERE l.library_id = $1 AND e.state = 'approved' AND e.listed AND NOT e.core
     LIMIT 1`,
    [to],
  );
  if (on.length > 0) return;
  await c.query('DELETE FROM library_sources_off WHERE library_id = $1 AND pkg = ANY($2)', [to, off.map((o) => o.pkg)]);
}

/* ---- Shared libraries ---- */

/** Copies saved from Public, and asks to change a library, both ways. */
async function moveSharing({ c, from, to }: Move, names: Names): Promise<void> {
  const both = [from, to];
  await c.query('UPDATE libraries SET copy_of = NULLIF($2::text, id) WHERE copy_of = $1', both);
  await c.query(
    `WITH g AS (DELETE FROM copied_books WHERE copy_id = $1 RETURNING *)
     INSERT INTO copied_books (copy_id, book_id, at) SELECT $2, ${BOOK_ID}, at FROM g ON CONFLICT DO NOTHING`,
    [...both, JSON.stringify(names)],
  );

  // The reader's asks of others. Asked from both, the yes stays, else the account's.
  await c.query(
    `DELETE FROM library_grants g USING library_grants o
      WHERE g.library_id = o.library_id AND g.copy_id = o.copy_id
        AND ((g.asker_id = $1 AND o.asker_id = $2 AND (g.state <> 'given' OR o.state = 'given'))
          OR (g.asker_id = $2 AND o.asker_id = $1 AND g.state <> 'given' AND o.state = 'given'))`,
    both,
  );
  await c.query('UPDATE library_grants SET asker_id = $2 WHERE asker_id = $1', both);

  // Others' asks to change this one. A yes would reach the account's whole library now, so it's asked
  // for again; and with the account's library not in Public, asks end as when one is taken out.
  await c.query(
    `UPDATE library_grants g SET library_id = $2, answered_at = CASE WHEN l.public_at IS NULL THEN now() END,
       state = CASE WHEN l.public_at IS NOT NULL THEN 'asked' WHEN g.state = 'given' THEN 'taken' ELSE 'refused' END
     FROM libraries l
     WHERE l.id = $2 AND g.library_id = $1 AND g.state IN ('asked', 'given')
       AND NOT EXISTS (SELECT 1 FROM library_grants o WHERE o.library_id = $2 AND o.copy_id = g.copy_id AND o.asker_id = g.asker_id)`,
    both,
  );
  // An ask between the two is the reader asking themselves.
  await c.query('DELETE FROM library_grants WHERE asker_id = $2 AND library_id = ANY($1)', [both, to]);
}

/* ---- The rest ---- */

async function moveRest({ c, from, to }: Move, names: Names): Promise<void> {
  const both = [from, to];
  for (const table of OWNED) {
    await c.query(`UPDATE ${table} SET library_id = $2 WHERE library_id = $1`, both);
  }
  for (const [table, columns] of Object.entries(ONCE_EACH)) {
    const list = columns.join(', ');
    await c.query(
      `WITH g AS (DELETE FROM ${table} WHERE library_id = $1 RETURNING *)
       INSERT INTO ${table} (library_id, ${list}) SELECT $2, ${list} FROM g ON CONFLICT DO NOTHING`,
      both,
    );
  }
  await c.query(
    `WITH g AS (DELETE FROM ai_first WHERE library_id = $1 RETURNING *)
     INSERT INTO ai_first (library_id, book_id, at) SELECT $2, ${BOOK_ID}, at FROM g ON CONFLICT DO NOTHING`,
    [...both, JSON.stringify(names)],
  );
  await c.query(
    `WITH g AS (DELETE FROM voice_uses WHERE library_id = $1 RETURNING *)
     INSERT INTO voice_uses AS t (library_id, voice_id, words, used_at) SELECT $2, voice_id, words, used_at FROM g
     ON CONFLICT (library_id, voice_id) DO UPDATE SET words = greatest(t.words, excluded.words), used_at = greatest(t.used_at, excluded.used_at)`,
    both,
  );
  await c.query(`INSERT INTO news_seen (who, note, at) SELECT 'lib:' || $2, note, at FROM news_seen WHERE who = 'lib:' || $1 ON CONFLICT DO NOTHING`, both);
  await c.query('DELETE FROM sync_clients WHERE library_id = $1', [from]);
}
