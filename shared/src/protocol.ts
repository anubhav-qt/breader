import { z } from 'zod';
import { LIST_STATUSES } from './manga.ts';
import { LIBRARY_NAME_CHARS, PREFS_CHARS, SHELF_LIMIT, SPEECH_CHARS, SYNC } from './limits.ts';
import { MOST_TRACKER_SERIES, TrackerSeries } from './trackers.ts';

/*
 * The wire format between the app and the server. Both sides validate with these schemas, so a
 * change here is a change to the API: add fields as optional first (expand), and only remove
 * them once every client has stopped sending them (contract).
 */

/** Ids made in the browser: book ids (b + 16 hex), sample ids (alice) and UUIDs. */
export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Not a valid id');
/** The id of a write that mustn't happen twice (?once=): random, made by the app once for each action. */
export const OnceId = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/, 'Not a valid id');
export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'Not a SHA-256 hex digest');
const Millis = z.number().int().nonnegative();

/**
 * A book's genres on the wire: ids of lowercase letters joined by commas, so ids added later still
 * pass older servers.
 */
export const GenreList = z.string().regex(/^[a-z]{1,24}(,[a-z]{1,24}){0,19}$/, 'Not a genre');

/** CBZ: a manga or comic, its pages as pictures in a zip. */
export const Format = z.enum(['EPUB', 'PDF', 'TXT', 'MD', 'Text', 'CBZ']);
/** Placeholders are layout previews and never sync. remote: read from a catalogue, by its url. */
export const Source = z.enum(['file', 'sample', 'remote']);

/**
 * One copy of a remote book: a MangaDex series by its id, with the language its chapters are read
 * in after a colon when it isn't English (mangadex:<id>:pt-br), or a series on one of Breader's
 * Suwayomi sources by the source and its address there (sw:<source>:<address>, as SourceId in
 * manga.ts). Either may end with the group whose uploads it's read in, after a #, as
 * encodeURIComponent writes it (sw:<source>:<address>#Official). sw:42, a series by its number on
 * the laptop's own Suwayomi, is how they were named before, still let through so an app that
 * hasn't heard of the change can push.
 */
const REMOTE_COPY = String.raw`(mangadex:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:[a-z]{2,3}(-[a-z]{2,3})?)?|sw:\d{1,20}:[\w-]{1,400}|sw:[1-9]\d{0,9})(#[\w%.~!*'()-]{1,1000})?`;

/**
 * A remote book's url: its copy, then up to seven more after a | each, for the chapters it hasn't
 * got (books/remote.ts withAlso).
 */
export const REMOTE_URL = new RegExp(`^${REMOTE_COPY}(\\|${REMOTE_COPY}){0,7}$`);

export const Position = z.object({
  section: z.number().int().nonnegative(),
  block: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
});

/** A book's number in its series: 1, 2, sometimes 1.5 for a novella between them. */
const SeriesIndex = z.number().min(0).max(10_000);
/** A book's language: an ISO 639-1 code, 639-3 for a language with none, or `und` while it can't be told. */
export const BookLang = z.string().regex(/^[a-z]{2,3}$/, 'Not a language');

/** A book as the app's BookRecord describes it, plus the ids of its stored file and cover. */
export const Book = z.object({
  id: Id,
  title: z.string().max(500),
  author: z.string().max(300),
  format: Format,
  source: Source,
  /** Samples: the bundled file, e.g. /samples/alice.epub. Remote books: where they're read (REMOTE_URL). */
  url: z.union([z.string().regex(/^\/samples\/[\w.-]+$/), z.string().regex(REMOTE_URL)]).optional(),
  shared: z.boolean(),
  /** Taken out of the reader's own books but left on the Shared Library. */
  sharedOnly: z.boolean().optional(),
  addedAt: Millis,
  words: z.number().int().nonnegative(),
  color: z.string().max(32),
  hasCover: z.boolean().optional(),
  progress: z.number().min(0).max(1),
  line: z.string().max(1000),
  lastOpened: Millis,
  fileId: Id.nullish(),
  coverId: Id.nullish(),
  /** True once the model said its cover is really this book's, false while it waits or after a no, none for a cover from before the check (server/src/jobs/covers.ts). Sent by the server only. */
  coverOk: z.boolean().optional(),
  /** The language its file is in, as the model said (ISO 639-1 or 639-3; `und` for a book with no words to tell by, or while no model can be reached; server/src/jobs/langs.ts); none until then. Sent by the server only. */
  lang: BookLang.optional(),
  /** A copy of a book on the Shared Library, started by this reader: the shared book's id. */
  origin: Id.nullish(),
  /** The series it belongs to, as its file says, and its number in it. */
  series: z.string().max(300).nullish(),
  seriesIndex: SeriesIndex.nullish(),
  /** The genres whoever added it filed it under (genres.ts), joined by commas; left out, none. */
  genre: GenreList.nullish(),
  /** True when it's 18+, false when it isn't, left out until known: a manga series as its site rates it (server jobs/adult.ts), a book as the model read it (jobs/adultBooks.ts). */
  adult: z.boolean().optional(),
});
export type Book = z.infer<typeof Book>;

/**
 * The reader's changes to a card. null clears a rename, colour, series or genres; '' takes a book out
 * of its series, or files it under no genre whatever it came with.
 */
export const Edit = z.object({
  title: z.string().max(500).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  favorite: z.boolean().optional(),
  series: z.string().max(300).nullable().optional(),
  seriesIndex: SeriesIndex.nullable().optional(),
  genre: z.union([GenreList, z.literal('')]).nullable().optional(),
  /** The reader lets an AI read the book along with them, for Revisit and 2 voices. */
  ai: z.boolean().optional(),
  /** The reader's own 18+ mark, over the one it has; null goes back to that. */
  adult: z.boolean().nullable().optional(),
  /** Where it is on the reader's list (reading, planning…); null goes by how far it's read. */
  status: z.enum(LIST_STATUSES).nullable().optional(),
  /** False keeps the series off the reader's connected AniList and MyAnimeList; null goes back to sending it. */
  track: z.boolean().nullable().optional(),
});
export type Edit = z.infer<typeof Edit>;

/**
 * How far the reader has really read, as against where the book is open: a jump ahead to look
 * doesn't move it, reading on does. It only goes forward, on every device, until the book is read
 * again from the start (n counts the readings).
 */
export const ReadMark = z.object({
  pos: Position,
  progress: z.number().min(0).max(1),
  line: z.string().max(1000),
  n: z.number().int().nonnegative().optional(),
  /** In a manga's chapter with no number (an extra): the numbered chapters read before it, for the lists. */
  chapters: z.number().int().nonnegative().max(1_000_000).optional(),
});
export type ReadMark = z.infer<typeof ReadMark>;

export const ReadState = z.object({
  pos: Position.optional(),
  progress: z.number().min(0).max(1),
  line: z.string().max(1000),
  lastOpened: Millis,
  words: z.number().int().nonnegative().optional(),
  /** Words read in it so far, on every device: it only grows. */
  wordsRead: z.number().int().nonnegative().optional(),
  mark: ReadMark.optional(),
});
export type ReadState = z.infer<typeof ReadState>;

/** Reader settings are an opaque object to the server; the app owns their shape. */
export const Prefs = z.record(z.string(), z.unknown()).refine((p) => JSON.stringify(p).length <= PREFS_CHARS, 'Settings are too large');
export type Prefs = z.infer<typeof Prefs>;

/* ---- Voices ---- */

/** Piper voices read in Normal mode (on the CPU), Kokoro voices in Immersive (on the GPU). */
export const VoiceEngine = z.enum(['piper', 'kokoro']);
export type VoiceEngine = z.infer<typeof VoiceEngine>;

/** The eSpeak voice the text is turned into sounds with: en-us, en (British), en-gb-x-rp… */
const VoiceLang = z.string().regex(/^en(-[a-z0-9]{1,12}){0,3}$/i, 'Only English voices can be read aloud');

/**
 * A voice a reader uploaded. `fileId` is the model (Piper's .onnx) or the pack (Kokoro's .bin);
 * Piper's settings (its .onnx.json) are `configId`. `sampleId` is a short line said in the voice.
 */
export const Voice = z.object({
  id: Id,
  name: z.string().trim().min(1).max(60),
  engine: VoiceEngine,
  lang: VoiceLang,
  fileId: Id,
  configId: Id.nullish(),
  sampleId: Id.nullish(),
  public: z.boolean(),
  /** Whose voice it sounds like, a woman's, a man's or neither, so 2 voices can read with it. Left out, it stays as it was. */
  gender: z.enum(['F', 'M', 'N']).optional(),
});
export type Voice = z.infer<typeof Voice>;

/* ---- Push ---- */

const MutationId = z.number().int().positive();
/** A calendar day, YYYY-MM-DD. */
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const Mutation = z.discriminatedUnion('type', [
  z.object({ id: MutationId, type: z.literal('book.put'), book: Book }),
  z.object({ id: MutationId, type: z.literal('book.files'), bookId: Id, fileId: Id.nullish(), coverId: Id.nullish() }),
  z.object({ id: MutationId, type: z.literal('book.remove'), bookId: Id }),
  z.object({ id: MutationId, type: z.literal('book.restore'), bookId: Id }),
  z.object({ id: MutationId, type: z.literal('edit.put'), bookId: Id, edit: Edit }),
  z.object({ id: MutationId, type: z.literal('read.put'), bookId: Id, read: ReadState }),
  z.object({ id: MutationId, type: z.literal('settings.put'), prefs: Prefs }),
  /** This device's running count of seconds spent reading a book on one day. */
  z.object({ id: MutationId, type: z.literal('time.put'), bookId: Id, day: Day, device: Id, seconds: z.number().int().min(0).max(86_400) }),
  /** Adds or changes one of this library's voices: its name, accent, sample or public switch. */
  z.object({ id: MutationId, type: z.literal('voice.put'), voice: Voice }),
  z.object({ id: MutationId, type: z.literal('voice.remove'), voiceId: Id }),
  /** Words this library has heard in someone's voice so far: it only grows. */
  z.object({ id: MutationId, type: z.literal('voice.use'), voiceId: Id, words: z.number().int().min(0).max(1_000_000_000) }),
  /** Series a list import found, with their ids on the lists: sent with the books, so one found by name alone never syncs before it's checked. */
  z.object({ id: MutationId, type: z.literal('tracker.put'), series: z.array(TrackerSeries).min(1).max(MOST_TRACKER_SERIES) }),
  /**
   * A series the reader checked: right after all (keep), or another picked in its place (to), which
   * takes its ids. Discarded, the book's removal says it: kept behind the removal, Undo brings it back unsure.
   */
  z.object({ id: MutationId, type: z.literal('tracker.checked'), bookId: Id, keep: z.boolean(), to: Id.optional() }),
]);
export type Mutation = z.infer<typeof Mutation>;
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A mutation before the outbox gives it an id. */
export type NewMutation = OmitEach<Mutation, 'id'>;

/**
 * The library this browser holds, sent with every push, pull (`library=`) and upload. A session on
 * another library is refused with `other_library` before anything changes, so two libraries never
 * mix. Older apps leave it out.
 */
const Holding = Id.optional();

export const PushRequest = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  libraryId: Holding,
  mutations: z.array(Mutation).min(1).max(SYNC.maxMutations),
});
export type PushRequest = z.infer<typeof PushRequest>;

/**
 * The database's sync timeline. It changes only when the database is restored from a backup, which
 * loses changes browsers have already seen: a browser that sees a new timeline (or a rev lower
 * than one it pulled) sends everything it holds again.
 */
const Timeline = z.string().max(64);

export const PushResponse = z.object({
  rev: z.number(),
  /** Every mutation up to this id has been applied or rejected; drop them from the outbox. */
  lastMutationId: z.number(),
  rejected: z.array(z.object({ id: z.number(), code: z.string(), message: z.string() })),
  timeline: Timeline.optional(),
});
export type PushResponse = z.infer<typeof PushResponse>;

/* ---- Pull ---- */

export const SyncedBook = Book.extend({
  edit: Edit.extend({
    /** Someone else's library said yes to the AI switch for this book's file first. Pulled, never pushed. */
    aiElsewhere: z.boolean().optional(),
  }),
  removedAt: Millis.nullable(),
});
export type SyncedBook = z.infer<typeof SyncedBook>;

export const PullResponse = z.object({
  rev: z.number(),
  books: z.array(SyncedBook),
  reads: z.array(z.object({ bookId: Id, read: ReadState })),
  settings: Prefs.nullable(),
  timeline: Timeline.optional(),
  /**
   * Everything the library holds, not just what changed: sent when `since` is older than tombstones
   * the server has since purged. Books the browser holds that aren't listed were removed.
   */
  full: z.boolean().optional(),
  /**
   * Always the whole list: copies of shared books this library read too little of to keep
   * (KEEP_WORDS), whose owner has since made them private or removed them. They hide until the
   * owner shares them again.
   */
  lapsed: z.array(Id).optional(),
});
export type PullResponse = z.infer<typeof PullResponse>;

/* ---- Shared libraries ---- */

/*
 * Each library's shared books, open to anyone with its key, to read and copy but not to change. A
 * key is traded once for a token (POST /v1/shared/open) that opens only the shared books, so a
 * reader who keeps someone's library in their list keeps that token, not the key.
 */

/** A book in someone's shared library, as anyone with the key sees it. */
export const ShelfBook = z.object({
  id: Id,
  /** The book it's a copy of, if it is one: copies of copies all go by the first. */
  origin: Id.nullish(),
  title: z.string(),
  author: z.string(),
  format: Format,
  words: z.number(),
  color: z.string(),
  addedAt: Millis,
  /** Its first sentence. */
  line: z.string(),
  /** None for a series read from a catalogue. */
  fileId: Id.nullable(),
  coverId: Id.nullable(),
  /** As on a book: true after the model's yes, false while it waits or after a no, none for a cover from before the check. */
  coverOk: z.boolean().optional(),
  /** As on a book: the language its file is in, once the model said. */
  lang: BookLang.optional(),
  /** A series read from a catalogue: where (REMOTE_URL), for anyone it's shared with to read it there too. */
  url: z.string().regex(REMOTE_URL).optional(),
  series: z.string().nullish(),
  seriesIndex: z.number().nullish(),
  /** The sharer's genres for it, their own picks over the ones it was added with. */
  genre: z.string().nullish(),
  /** As on a book, with the sharer's own 18+ mark over it. */
  adult: z.boolean().optional(),
});
export type ShelfBook = z.infer<typeof ShelfBook>;

/** Opens a library's shared books, the token to come back with in place of the key. */
export const SharedToken = z.string().min(20).max(120).regex(/^[A-Za-z0-9_.-]+$/);

export const SharedOpenRequest = z.object({ key: z.string().max(64) });
export const SharedOpenResponse = z.object({
  token: SharedToken,
  /** What its owner named it, if they did. */
  name: z.string().nullable(),
  /** The library this browser is in itself. */
  own: z.boolean(),
});
export type SharedOpenResponse = z.infer<typeof SharedOpenResponse>;

export const SharedBooksRequest = z.object({ token: SharedToken });
export const SharedBooksResponse = z.object({
  name: z.string().nullable(),
  books: z.array(ShelfBook),
  /** It's in the public feed. */
  public: z.boolean(),
  /**
   * key: opened with its key, to read, add to and take from; grant: the same by the owner's yes to
   * this reader alone; public: found in the feed, to read only.
   */
  access: z.enum(['key', 'grant', 'public']),
  /** This token may put it in the public feed or take it out: a key to a library made only to share. */
  mayPublish: z.boolean(),
  /** This token may name it for everyone it's open to: a key to a library made only to share, copies too. */
  mayName: z.boolean(),
  /** A copy saved from the feed, opened with its key: what it's a copy of, and the ask to change that. */
  copy: z.object({
    /** The original's id: its feed token starts with it. */
    of: z.string(),
    /** none: not asked; asked: waiting; given: `grant` changes the original; refused or taken: may ask again. */
    asked: z.enum(['none', 'asked', 'given', 'refused', 'taken']),
    /** The reader's own yes: only a browser signed in to their library gets it. */
    grant: SharedToken.nullable(),
    /** The original is still public: it feeds this copy and takes asks. */
    live: z.boolean(),
  }).optional(),
});
export type SharedBooksResponse = z.infer<typeof SharedBooksResponse>;

/** Saves a library from the feed as a copy of the reader's own: its token, its name and the original's id. */
export const SharedCopyRequest = z.object({ token: SharedToken });
export const SharedCopyResponse = z.object({ token: SharedToken, name: z.string().nullable(), of: z.string() });
export type SharedCopyResponse = z.infer<typeof SharedCopyResponse>;

/** Takes books out of a library by its key or a grant: out of its sharing only, where they're its owner's own. */
export const SharedRemoveRequest = z.object({ token: SharedToken, ids: z.array(Id).min(1).max(SHELF_LIMIT) });
export const SharedRemoveResponse = z.object({ removed: z.number() });
export type SharedRemoveResponse = z.infer<typeof SharedRemoveResponse>;

/** The longest note an ask to change a library carries. */
export const ASK_NOTE_CHARS = 500;

/** Asks a copy's original's owner to let the reader change it, by the copy's key token, with a note or none: for the reader's own library alone. */
export const SharedAskRequest = z.object({ token: SharedToken, note: z.string().trim().max(ASK_NOTE_CHARS).optional() });
export const SharedAskResponse = z.object({ asked: z.enum(['asked', 'given']) });
export type SharedAskResponse = z.infer<typeof SharedAskResponse>;

/** An ask to change a library, as its owner sees it: the asker's copy's short id, and their note. */
export const LibraryAsk = z.object({
  id: z.string(),
  tag: z.string(),
  note: z.string().nullable(),
  askedAt: Millis,
  state: z.enum(['asked', 'given']),
});
export type LibraryAsk = z.infer<typeof LibraryAsk>;

/** The open and given asks to change a library: one made only to share by its key's token, else the reader's own. */
export const SharedAsksRequest = z.object({ token: SharedToken.optional() });
export const SharedAsksResponse = z.object({ asks: z.array(LibraryAsk) });
export type SharedAsksResponse = z.infer<typeof SharedAsksResponse>;

/** Says yes or no to an ask; no to one given already takes it back. */
export const SharedAnswerRequest = z.object({ token: SharedToken.optional(), id: z.string().max(64), give: z.boolean() });
export const SharedAnswerResponse = z.object({ state: z.enum(['given', 'refused', 'taken']) });
export type SharedAnswerResponse = z.infer<typeof SharedAnswerResponse>;

/** A signed link to one of its shared books' files, or a cover. */
export const SharedLinkRequest = z.object({ token: SharedToken, fileId: Id });

/** A book someone with a library's key adds to it. */
export const SharedAddRequest = z.object({ token: SharedToken, book: Book });
export const SharedAddResponse = z.object({ added: z.boolean() });
export type SharedAddResponse = z.infer<typeof SharedAddResponse>;

/** A library made only to share, by its name: anyone given its key sees and adds to it. */
export const SharedCreateRequest = z.object({ name: z.string().trim().min(1).max(LIBRARY_NAME_CHARS) });
export const SharedCreateResponse = z.object({ token: SharedToken, name: z.string(), key: z.string() });
export type SharedCreateResponse = z.infer<typeof SharedCreateResponse>;

/** The key of a library made only to share, to give to more people; null for anyone's own library. */
export const SharedKeyRequest = z.object({ token: SharedToken });
export const SharedKeyResponse = z.object({ key: z.string().nullable() });
export type SharedKeyResponse = z.infer<typeof SharedKeyResponse>;

/*
 * The public feed. A library its owner makes public is listed for everyone, with a token that reads
 * its shared books while it stays public. That token never adds to them or gives out the key.
 */

/** Puts a library in the feed or takes it out: one made only to share by its key's token, else the reader's own. */
export const SharedPublicRequest = z.object({ token: SharedToken.optional(), on: z.boolean() });
export const SharedPublicResponse = z.object({ public: z.boolean() });
export type SharedPublicResponse = z.infer<typeof SharedPublicResponse>;

/** Names a library made only to share, by its key's token, for everyone it's open to; an empty name takes it away. */
export const SharedNameRequest = z.object({ token: SharedToken, name: z.string().trim().max(LIBRARY_NAME_CHARS) });
export const SharedNameResponse = z.object({ name: z.string().nullable() });
export type SharedNameResponse = z.infer<typeof SharedNameResponse>;

/** A library in the public feed. */
export const FeedLibrary = z.object({
  token: SharedToken,
  name: z.string().nullable(),
  /** A short id of its own, to tell it apart while it has no name: "3fa94c’s shared library". */
  tag: z.string(),
  /** Its shared books, and manga, as anyone sees them. */
  books: z.number(),
  manga: z.number(),
  /** How many of its manga are 18+; left out by a server from before. */
  adult: z.number().optional(),
  /** How many of its books are 18+; left out by a server from before. */
  adultBooks: z.number().optional(),
  /** How many other libraries keep it in their shared list. */
  saves: z.number(),
  /** When a book last came into it, or it went public if none has since. */
  updatedAt: Millis,
  /** The library this browser is in itself. */
  own: z.boolean(),
});
export type FeedLibrary = z.infer<typeof FeedLibrary>;
export const FeedResponse = z.object({ libraries: z.array(FeedLibrary) });
export type FeedResponse = z.infer<typeof FeedResponse>;

/* ---- Voice list ---- */

/** A voice as the voice list shows it. */
export const ListedVoice = Voice.extend({
  addedAt: Millis,
  /** The model's or pack's size in bytes, for download progress. */
  fileSize: z.number(),
  /** This library's own. */
  mine: z.boolean(),
  /** Words this library has heard in it. Past KEEP_WORDS it stays, private or removed. */
  words: z.number(),
  /** Its owner removed it; it's listed only for readers who keep it. */
  removed: z.boolean().optional(),
});
export type ListedVoice = z.infer<typeof ListedVoice>;

export const VoicesResponse = z.object({ voices: z.array(ListedVoice) });
export type VoicesResponse = z.infer<typeof VoicesResponse>;

/* ---- Manga panels from the panel model ---- */

/** How many readers the server is finding panels for (`used`), of how many it can at once (`seats`). */
export const PanelSeats = z.object({ used: z.number().int(), seats: z.number().int() });
export type PanelSeats = z.infer<typeof PanelSeats>;

/** Whether the server finds manga pages' panels, with which round of the model, and how full it is. */
export const PanelsState = PanelSeats.extend({ allowed: z.boolean(), round: z.number().int() });
export type PanelsState = z.infer<typeof PanelsState>;

/** A device asking for a seat, or keeping or leaving one, by an id it made up for itself. */
export const PanelSeatAsk = z.object({ device: z.string().regex(/^[\w-]{8,64}$/) });
export type PanelSeatAsk = z.infer<typeof PanelSeatAsk>;

/** Whether the reader has a seat now. */
export const PanelSeat = PanelSeats.extend({ seated: z.boolean() });
export type PanelSeat = z.infer<typeof PanelSeat>;

/** A page's panels: each one's four corners in the picture's pixels, top left first, in reading order. */
export const PagePanels = z.object({
  round: z.number().int(),
  w: z.number().int(),
  h: z.number().int(),
  panels: z.array(z.array(z.tuple([z.number(), z.number()]))),
  sure: z.array(z.number()),
});
export type PagePanels = z.infer<typeof PagePanels>;

/** A chapter's pages' panels kept for every reader, by page (server panels/kept.ts). */
export const ChapterPanels = z.object({ pages: z.record(z.string(), PagePanels) });
export type ChapterPanels = z.infer<typeof ChapterPanels>;

/** A page's panels as a reader's device found them, to be kept for everyone once another's agree. */
export const PanelsOffer = PagePanels.extend({
  w: z.number().int().min(1).max(20_000),
  h: z.number().int().min(1).max(20_000),
  panels: z.array(z.array(z.tuple([z.number(), z.number()])).length(4)).max(64),
  sure: z.array(z.number().min(0).max(1)).max(64),
}).refine(
  (p) => p.sure.length === p.panels.length && p.panels.every((q) => q.every(([x, y]) => x >= -p.w / 20 && x <= p.w * 1.05 && y >= -p.h / 20 && y <= p.h * 1.05)),
  'Those panels aren’t on the page.',
);
export type PanelsOffer = z.infer<typeof PanelsOffer>;

/** Whether a device's panels for a page are kept for everyone now. */
export const PanelsOffered = z.object({ kept: z.boolean() });
export type PanelsOffered = z.infer<typeof PanelsOffered>;

/** A panel's four corners as the model gave them, in whole pixels of the picture it read. */
const PanelCorners = z.array(z.tuple([z.number().int(), z.number().int()])).length(4);

/**
 * The owner's thumbs up (good) or down on one panel the model found, as data to train it on later
 * (server routes/panels.ts): its corners as the model gave them, not as shown, with the size of the
 * picture they're in and the round that found them. No `good` takes the vote back.
 */
export const PanelVote = z
  .object({
    w: z.number().int().min(1).max(20_000),
    h: z.number().int().min(1).max(20_000),
    round: z.number().int().min(0).max(100_000),
    quad: PanelCorners,
    good: z.boolean().nullable(),
  })
  .refine((v) => v.quad.every(([x, y]) => x >= 0 && x <= v.w && y >= 0 && y <= v.h), 'That panel isn’t on the page.');
export type PanelVote = z.infer<typeof PanelVote>;

/**
 * The owner's thumbs up or down on a whole page: whether the model found all its panels right. With
 * it go the panels the model gave for the page (none, for a page it left whole), so the vote says
 * what it was on. No `good` takes the vote back.
 */
export const PageVote = z
  .object({
    w: z.number().int().min(1).max(20_000),
    h: z.number().int().min(1).max(20_000),
    round: z.number().int().min(0).max(100_000),
    quads: z.array(PanelCorners).max(100),
    good: z.boolean().nullable(),
  })
  .refine((v) => v.quads.every((q) => q.every(([x, y]) => x >= 0 && x <= v.w && y >= 0 && y <= v.h)), 'Those panels aren’t on the page.');
export type PageVote = z.infer<typeof PageVote>;

/** A page's votes, by the corners voted on, and the vote on the page whole (null: none). */
export const PanelVotes = z.object({ votes: z.array(z.object({ quad: PanelCorners, good: z.boolean() })), page: z.boolean().nullable() });
export type PanelVotes = z.infer<typeof PanelVotes>;

/** Whether this account votes on panels: the owner's. */
export const PanelRater = z.object({ rater: z.boolean() });
export type PanelRater = z.infer<typeof PanelRater>;

/* ---- The server voice ---- */

/** Whether this account may read aloud with the server's voices, and which voices those are. */
export const SpeechState = z.object({ allowed: z.boolean(), voices: z.array(z.string()) });
export type SpeechState = z.infer<typeof SpeechState>;

/** A voice by its key in the app's catalog (piper:kristin). */
const SpeechVoice = z.string().min(1).max(64);

export const SpeechReadyRequest = z.object({ voice: SpeechVoice });
export type SpeechReadyRequest = z.infer<typeof SpeechReadyRequest>;

/** A voice being made ready on the server: its files arriving there, in bytes, then loading. */
export const SpeechReady = z.object({ ready: z.boolean(), loaded: z.number(), total: z.number() });
export type SpeechReady = z.infer<typeof SpeechReady>;

/** Something to say. The answer is MP3, with its length in samples and its rate in x-samples and x-rate. */
export const SpeechRequest = z.object({
  voice: SpeechVoice,
  text: z.string().min(1).max(SPEECH_CHARS),
  /** From apps before ADR 0005, which had the voice read at a speed: it's read at 1x now. */
  speed: z.number().min(0.5).max(2.5).optional(),
});
export type SpeechRequest = z.infer<typeof SpeechRequest>;

/* ---- Libraries ---- */

export const LibraryInfo = z.object({
  id: Id,
  rev: z.number(),
  keyOnly: z.boolean(),
  usedBytes: z.number(),
  quotaBytes: z.number(),
  fileBytes: z.number(),
  /** Key-only libraries are deleted after a year unused. */
  expiresAt: Millis.nullable(),
});
export type LibraryInfo = z.infer<typeof LibraryInfo>;

export const RegisterRequest = z.object({ libraryId: Id, key: z.string().max(64) });
export const OpenRequest = z.object({ key: z.string().max(64) });
export const LibraryResponse = z.object({ library: LibraryInfo });
export type LibraryResponse = z.infer<typeof LibraryResponse>;

/* ---- Accounts ---- */

/** Turns a login into a session for the account's library (POST /v1/session/account). */
export const AccountRequest = z.object({
  /** This browser's key: an account that takes over this browser's key library keeps it. */
  key: z.string().max(64).optional(),
  /**
   * This browser holds another library's books: true moves them into the account's library,
   * false leaves them in their own (their key still opens them). Unset asks first ("choose").
   */
  claim: z.boolean().optional(),
});
export type AccountRequest = z.infer<typeof AccountRequest>;

export const Account = z.object({ email: z.string(), name: z.string(), emailVerified: z.boolean() });
export type Account = z.infer<typeof Account>;

/**
 *   adopted   this browser's key library became the account's (a first login)
 *   created   the account got a new, empty library
 *   opened    the account's library, which this browser didn't have
 *   claimed   this browser's books moved into the account's library
 *   switched  the account's library; this browser's books stayed behind in theirs
 *   same      this browser already had the account's library
 *   choose    nothing yet: this browser holds `books` books of another library; ask, then send claim
 */
export const AccountOutcome = z.enum(['adopted', 'created', 'opened', 'claimed', 'switched', 'same', 'choose']);
export type AccountOutcome = z.infer<typeof AccountOutcome>;

export const AccountResponse = z.object({
  outcome: AccountOutcome,
  account: Account,
  library: LibraryInfo.optional(),
  /** The account library's key, for this browser to keep. */
  key: z.string().nullable().optional(),
  books: z.number().optional(),
});
export type AccountResponse = z.infer<typeof AccountResponse>;

/* ---- Files ---- */

export const UploadRequest = z.object({
  sha256: Sha256,
  size: z.number().int().positive(),
  mime: z.string().max(100),
  /** voice: a voice's model, pack or settings. sample: a line said in it. */
  kind: z.enum(['book', 'cover', 'voice', 'sample']),
  libraryId: Holding,
});
export type UploadRequest = z.infer<typeof UploadRequest>;

export const UploadResponse = z.object({
  fileId: Id,
  /** ready: the file is already stored, so skip the upload. upload: PUT it to upload.url. */
  status: z.enum(['ready', 'upload']),
  upload: z
    .object({ url: z.string(), headers: z.record(z.string(), z.string()), expiresAt: Millis })
    .optional(),
});
export type UploadResponse = z.infer<typeof UploadResponse>;

export const ApiError = z.object({ code: z.string(), message: z.string() });
export type ApiError = z.infer<typeof ApiError>;
