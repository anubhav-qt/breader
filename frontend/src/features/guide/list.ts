import type { ShortcutId } from '../keys/bindings';

/*
 * Everything Breader does, for the guide (Guide.tsx): what each thing is, in a line, and where it's
 * found. Anything new goes here, with the day it came as `since`, so it shows as New to readers
 * who were here before it, and the dot on settings says so. Keep this list in step with the app.
 */

export type Group = 'Start' | 'Your library' | 'Reading' | 'Listening' | 'AI reading along' | 'Audiobooks' | 'Manga' | 'Sharing';

export const GROUPS: Group[] = ['Start', 'Your library', 'Reading', 'Listening', 'AI reading along', 'Audiobooks', 'Manga', 'Sharing'];

/** What a feature's Show me does (App.tsx). */
export type Go = 'add' | 'paste' | 'browse' | 'login' | 'key' | 'libraries' | 'select' | 'shortcuts';

export interface Feature {
  id: string;
  group: Group;
  name: string;
  /** What it does, in a line. */
  what: string;
  /** Where it's found. */
  where: string;
  /** Its shortcuts, where it has any: their keys show as the reader has them (features/keys). */
  keys?: ShortcutId[];
  /** The day it came, for New. */
  since?: number;
  go?: Go;
  /** What else readers call it, for the search alone. */
  also?: string;
  /** Only where there's a mouse: dragging a file in. */
  mouse?: boolean;
}

/** A day in UTC; `h` is the hour it shipped, for a line that ships after readers opened the guide that day. */
const day = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h);

export const FEATURES: Feature[] = [
  // Start
  { id: 'add', group: 'Start', name: 'Add a book', what: 'EPUB, PDF, TXT, Markdown or CBZ. Pick several files to add them together.', where: '+ Add, then Add Books/Manga', go: 'add' },
  { id: 'paste', group: 'Start', name: 'Paste text', what: 'Paste any text and read it as a book.', where: '+ Add, then Add Books/Manga, then Paste text', go: 'paste' },
  { id: 'drop', group: 'Start', name: 'Drop files in', what: 'Drop book files anywhere on the library to add them.', where: 'The library', mouse: true },
  { id: 'browse', group: 'Start', name: 'Find manga', what: 'Search MangaDex and other sites at once, in the languages you tick, or look through what’s popular, new or top rated.', where: '+ Add, then Browse Manga', go: 'browse' },
  { id: 'login', group: 'Start', name: 'Log in', what: 'Keeps your books and places on every device. Email or Google.', where: 'Settings, then Log in', go: 'login', also: 'account password backup' },
  { id: 'whats-new', group: 'Start', name: 'What’s new', what: 'After each update, a note says in a line or two what changed. It shows once.', where: 'Shows by itself, over the library', since: day(2026, 11, 9) },
  { id: 'see-how', group: 'Start', name: 'See how', what: 'On an empty shelf, tap a card to watch how it’s done, then start it.', where: 'The cards under Start with a book, or a manga', since: day(2026, 11, 9) },
  { id: 'feedback', group: 'Start', name: 'Request Feature / Report Bug', what: 'Ask for something Breader should do, or report what went wrong, with a picture of the page. We read every one.', where: 'Settings, or the camera at the top. On a phone, the library’s is in Settings', since: day(2026, 12, 24), also: 'feedback screenshot camera idea problem' },
  { id: 'shortcuts', group: 'Start', name: 'Keyboard shortcuts', what: 'Change any shortcut, or give one more keys.', where: 'Settings, then Keyboard shortcuts', go: 'shortcuts', mouse: true, since: day(2026, 12, 3) },

  // Your library
  { id: 'shelves', group: 'Your library', name: 'Books and Manga', what: 'Two shelves, each with your own library and the shared ones.', where: 'Books or Manga, at the top' },
  { id: 'recent', group: 'Your library', name: 'Recent', what: 'What you read last, big, in its cover’s colour. Pick another in its ⋯, or From the Cover to go back.', where: 'The top of the library', since: day(2026, 12, 4) },
  { id: 'group-by', group: 'Your library', name: 'Group by', what: 'The rest of your books by series, status, genre or date; manga by status, genre or date.', where: 'The heading under Recent', since: day(2026, 12, 4) },
  { id: 'find-title', group: 'Your library', name: 'Find a title', what: 'Show only the books or manga whose title has what you type.', where: 'The magnifier beside the heading under Recent', since: day(2026, 12, 4) },
  { id: 'edit', group: 'Your library', name: 'Edit a book', what: 'Its name, series, genres and colour. Mark it finished or a favourite, or remove it.', where: 'The ⋯ on its card, or right-click the card', also: 'delete rename' },
  { id: 'any-colour', group: 'Your library', name: 'Any colour', what: 'Give a book any colour: tap the rainbow after the colours, or type or paste its code, like #2f6f8f.', where: 'The ⋯ on its card, under Colour', since: day(2026, 11, 9) },
  { id: 'series', group: 'Your library', name: 'Series', what: 'Books of a series sit together, in order. Breader guesses the series as you add a book.', where: 'A book’s ⋯, then Series' },
  { id: 'select', group: 'Your library', name: 'Select', what: 'Pick many books to add to libraries or remove at once.', where: 'The ticked circle at the top', go: 'select' },
  { id: 'rename', group: 'Your library', name: 'Rename libraries', what: 'Call Personal and Shared what you like.', where: 'Settings, then Rename libraries' },
  { id: 'covers', group: 'Your library', name: 'Only covers', what: 'Books and manga as their covers alone. Turn it off to see each title and how far you are.', where: 'Settings' },
  { id: 'theme', group: 'Your library', name: 'Light or dark', what: 'The library light or dark. Books have their own themes in Aa.', where: 'The moon or sun at the top' },

  // Reading
  { id: 'contents', group: 'Reading', name: 'Chapters', what: 'Jump to any chapter.', where: 'The chapter’s name, at the top of a book' },
  { id: 'jump', group: 'Reading', name: 'Jump anywhere', what: 'The dots along the bottom are the whole book. Click one to go there.', where: 'The bottom of a book', keys: ['jump'] },
  { id: 'find', group: 'Reading', name: 'Find', what: 'Search the book for words.', where: 'The magnifier, at the top of a book. On a phone, tap the chapter’s name', keys: ['find'] },
  { id: 'look', group: 'Reading', name: 'Look', what: 'Typeface, size, spacing and theme. Pages or scrolling.', where: 'Aa, at the top of a book', keys: ['bigger', 'smaller'], also: 'font dark mode night' },
  { id: 'pdf-as', group: 'Reading', name: 'PDFs as text', what: 'Read a PDF as text in your own typeface and size, or as its printed pages. Listen and Immersive work in both.', where: 'Aa, then Show as, in a PDF', since: day(2026, 12, 23) },
  { id: 'full', group: 'Reading', name: 'Full screen', what: 'Just the words on the whole screen.', where: 'The corners icon, at the top of a book', keys: ['full'] },
  { id: 'place', group: 'Reading', name: 'Your place', what: 'Kept as you read. Read on from an earlier chapter and Breader asks which place to keep.', where: 'Happens by itself', also: 'bookmark' },

  // Listening
  { id: 'listen', group: 'Listening', name: 'Listen', what: 'A voice reads the page aloud, from where you pick.', where: 'Listen, at the bottom of a book', keys: ['toggle'], also: 'read aloud tts text to speech' },
  { id: 'immersive', group: 'Listening', name: 'Immersive', what: 'The page dims and the words light up at your pace, with a voice or without.', where: 'Immersive, at the bottom of a book' },
  { id: 'voices', group: 'Listening', name: 'Voices and speed', what: 'Voices in the book’s language, each with a hello to hear before it downloads.', where: 'The button right of Read, Listen and Immersive', keys: ['slower', 'faster'] },
  { id: 'languages', group: 'Listening', name: '15 languages', what: 'Books read aloud in voices of their own language, from Arabic and Hindi to Japanese and Swedish. Others can use this device’s own voice, where it has one.', where: 'Happens by itself', since: day(2026, 12, 23), also: 'English French German Spanish Portuguese Dutch Finnish Italian Korean Norwegian Polish' },
  { id: 'speed-bar', group: 'Listening', name: 'Speed on the play row', what: 'Minus and plus, in words a minute: how fast the voice reads, or Immersive’s pace. Change it as it reads.', where: 'The right of the play row, at the bottom of a book', since: day(2026, 11, 9) },
  { id: 'sayas', group: 'Listening', name: 'Say it your way', what: 'Click a word while a voice reads, or select a few, to change how it’s said.', where: 'Any word, while a voice reads' },
  { id: 'voice-anywhere', group: 'Listening', name: 'Any device', what: 'This device reads aloud itself. One too slow to keep up has Breader’s computer read for it, in the same voice.', where: 'Happens by itself', since: day(2026, 11, 9) },
  { id: 'read-on-server', group: 'Listening', name: 'Read on server', what: 'On a phone or tablet, Breader’s computer reads aloud for it, in the same voice. On to start with; turn it off and the phone reads itself.', where: 'Read aloud, under Voices, on a phone', since: day(2026, 11, 9) },
  { id: 'sleep', group: 'Listening', name: 'Did you sleep?', what: 'After an hour untouched the voice fades out, then shows where you were, to go back to.', where: 'Happens by itself' },

  // AI reading along
  { id: 'ai', group: 'AI reading along', name: 'Let an AI read along', what: 'An AI reads the book ahead of you, for everything below. Once on, it stays on.', where: 'A book’s ⋯, or when you add it' },
  { id: 'two', group: 'AI reading along', name: '2 voices', what: 'One voice tells the story and another speaks what people say.', where: 'The voices, once the AI has read the book' },
  { id: 'cast', group: 'AI reading along', name: 'Character voices', what: 'Each person in the book gets a voice of their own, yours to change.', where: 'The voices, once the AI has read the book' },
  { id: 'music', group: 'AI reading along', name: 'Music', what: 'Each scene gets music to suit it, while a voice reads or in Immersive.', where: 'The voices, once the AI has read the book' },
  { id: 'revisit', group: 'AI reading along', name: 'Revisit', what: 'Who’s who, where’s where and words to know, from only what you’ve read.', where: 'Revisit, at the bottom left of a book' },
  { id: 'first', group: 'AI reading along', name: 'AI reads this one first', what: 'The AI reads this book before your others.', where: 'A book’s ⋯, while its AI is reading' },

  // Audiobooks
  { id: 'audiobook', group: 'Audiobooks', name: 'Make an audiobook', what: 'Any book with words, made on this device while Breader is open, and kept as MP3. Listen while the rest is made.', where: 'The arrow on a book’s card', since: day(2026, 11, 7) },
  { id: 'audiobook-bar', group: 'Audiobooks', name: 'Keep listening', what: 'Close the audiobook and it plays on. Play and pause stay at the top, beside Select.', where: 'The top of the library', keys: ['toggle', 'back5', 'on5', 'back10', 'on10', 'prev', 'next'], since: day(2026, 11, 7) },

  // Manga
  { id: 'import-list', group: 'Manga', name: 'Import list', what: 'Bring in your AniList or MyAnimeList manga list by your user name, or your MangaBaka list once it’s linked: each series, where it is on your list and how far you read. Any it isn’t sure of are dashed, to check.', where: '+ Add, then Import from Connected Trackers', since: day(2026, 12, 6) },
  { id: 'sync-lists', group: 'Manga', name: 'Sync AniList, MAL and MangaBaka', what: 'Connect your AniList, MyAnimeList or MangaBaka account and your list keeps up as you read: how far you are and where each series sits. Sync all puts the rest of your manga on it too. Missing one? Request a Tracker.', where: 'Settings, then Connect Trackers', since: day(2026, 12, 6) },
  { id: 'sync-one', group: 'Manga', name: 'Keep a series off your lists', what: 'Turn off Sync to connected trackers and that series never goes to AniList or MyAnimeList.', where: 'A series’ ⋯, or its page', since: day(2026, 12, 4) },
  { id: 'own-sources', group: 'Manga', name: 'Your own sources', what: 'Breader’s Default Sources come ticked: untick any you don’t want. Tick more sites to search, for your library alone. Ask for one that isn’t there by its name.', where: 'Find manga, then Sources in the search box', go: 'browse', since: day(2026, 12, 5) },
  { id: 'series-page', group: 'Manga', name: 'A series’ page', what: 'Its chapters, each read from the sharpest copy found.', where: 'Pick a series in Find manga' },
  { id: 'coloured', group: 'Manga', name: 'Coloured', what: 'Where a series has a copy in colour, each page fades to its colour page, the rest stay as they are.', where: 'A series’ page, its ⋯, or the squares beside Aa', since: day(2026, 12, 10) },
  { id: 'panels', group: 'Manga', name: 'Panel by panel', what: 'One panel at a time, fitted to the screen.', where: 'Aa, then Layout, then Panels' },
  { id: 'panels-anywhere', group: 'Manga', name: 'Panels on any device', what: 'This device finds a page’s panels itself. One that can’t has Breader’s computer find them.', where: 'Happens by itself, in Panels', since: day(2026, 11, 9) },
  { id: 'panels-on-server', group: 'Manga', name: 'Panels on server', what: 'Breader’s computer finds a page’s panels for this device. Off to start with; this device finds them itself.', where: 'Aa, in the Panels layout', since: day(2026, 11, 10) },
  { id: 'zoom', group: 'Manga', name: 'Zoom', what: 'Tap a panel to bring it close. Tap twice to zoom where you tapped, and drag it about.', where: 'Any manga page' },
  { id: 'direction', group: 'Manga', name: 'Direction', what: 'Left to right (the start) or right to left, one page or two side by side.', where: 'Aa, in a manga' },
  { id: 'offline', group: 'Manga', name: 'Download', what: 'Keep a whole series in this browser to read offline.', where: 'A manga’s ⋯, then Download' },
  { id: 'offline-chapters', group: 'Manga', name: 'Download chapters', what: 'Pick the chapters to keep in this browser and read offline, one or many at once.', where: 'A series’ page: the arrow beside a chapter, or Download chapters above them', since: day(2026, 12, 7) },
  { id: 'hide-adult', group: 'Manga', name: 'Hide 18+', what: 'Hide 18+ manga in Personal, Shared and Public at once, until you show them again. In Public, a library with any 18+ manga goes too. A series in your library opens either way.', where: 'The 18+ icon at the top right, in Personal, Shared or Public', since: day(2026, 11, 28) },

  // Sharing
  { id: 'share', group: 'Sharing', name: 'Add to a library', what: 'Tick any library you may change to put a book in it, untick to take it out.', where: 'A book’s ⋯, then Libraries; on a manga’s page, Add to', since: day(2026, 11, 27) },
  { id: 'key', group: 'Sharing', name: 'Your key', what: 'Opens all your books, to read and to change. Keep it to yourself.', where: 'Settings, then Library key', go: 'key' },
  { id: 'open-key', group: 'Sharing', name: 'Open someone’s library', what: 'Paste their key to read what they share.', where: 'Shared, then the arrow beside it', go: 'libraries' },
  { id: 'keep', group: 'Sharing', name: 'Keep a shared book', what: 'Put a book someone shares in your own library, or in any other.', where: 'The plus on its card', since: day(2026, 11, 27) },
  { id: 'new-shared', group: 'Sharing', name: 'More shared libraries', what: 'Libraries only for sharing, each with a key of its own.', where: 'Shared, then the arrow, then New shared library', go: 'libraries' },
  { id: 'public-feed', group: 'Sharing', name: 'Public', what: 'Libraries anyone can find. Look through one, or save a copy of your own that takes in what its owner adds.', where: 'Public, beside Shared', since: day(2026, 11, 26) },
  { id: 'public-book', group: 'Sharing', name: 'Read from Public', what: 'A book opens its page: read it, or add it to any library. A manga opens its chapters.', where: 'Public, any cover', since: day(2026, 11, 27) },
  { id: 'make-public', group: 'Sharing', name: 'Make a library public', what: 'Put it in Public for anyone to find. Off again, only its key opens it.', where: 'Shared, then the arrow, then the globe beside it', go: 'libraries', since: day(2026, 11, 26) },
  { id: 'rename-public', group: 'Sharing', name: 'Rename your library', what: 'One name for it everywhere: in Shared, in Public, and for everyone with its key.', where: 'Shared, then the arrow, then the pencil; or open it in Public and tap the pencil', go: 'libraries', since: day(2026, 11, 26) },
  { id: 'ask-change', group: 'Sharing', name: 'Ask to change the original', what: 'Ask the owner of a library you saved, with a note if you like. Once they say yes, you add and take out books in theirs too.', where: 'Shared, then the arrow, then the people icon on your copy', go: 'libraries', since: day(2026, 11, 26) },
  { id: 'answer-asks', group: 'Sharing', name: 'Answer asks', what: 'Let someone change your library, or say no. Take it back any time.', where: 'Shared, then the arrow, under that library', go: 'libraries', since: day(2026, 11, 26) },
  { id: 'take-out', group: 'Sharing', name: 'Take books out', what: 'Take books out of a shared library you may change. Your own stay yours, only unshared.', where: 'Select, then Remove, in that library', since: day(2026, 11, 26) },
];
