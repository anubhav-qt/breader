/**
 * How a table comes back after Supabase is lost:
 *   fed      the laptop's copy has it, so the nightly dump of the copy does too (FED_TABLES);
 *   primary  the copy never has it, so each night it's dumped from Supabase itself (jobs/backup.ts);
 *   again    in no backup, as it's made again: why that's fine.
 */
export type Kept = 'fed' | 'primary' | { again: string };

/** Every table in schema.ts. A new one must choose (test/backup.test.ts). */
export const KEPT: Record<string, Kept> = {
  sync_meta: 'fed',
  users: 'fed',
  accounts: 'fed',
  account_keys: 'fed',
  libraries: 'fed',
  copied_books: 'fed',
  blobs: 'fed',
  library_items: 'fed',
  reading_states: 'fed',
  library_settings: 'fed',
  reading_time: 'fed',
  voices: 'fed',
  voice_uses: 'fed',
  ai_notes: 'fed',
  ai_books: 'fed',
  commenters: 'fed',
  comments: 'fed',
  page_panels: 'fed',
  tracker_links: 'fed',
  tracker_series: 'fed',

  // What readers chose, asked for and wrote.
  library_grants: 'primary',
  library_extensions: 'primary',
  library_sources_off: 'primary',
  extension_asks: 'primary',
  tracker_asks: 'primary',
  language_asks: 'primary',
  feedback: 'primary',
  ai_first: 'primary',
  news_seen: 'primary',
  // What the owner decided.
  extensions: 'primary',
  admin_state: 'primary',
  panel_votes: 'primary',
  page_votes: 'primary',
  // One small answer a book: without them a model is asked about every book again.
  ai_fills: 'primary',
  cover_checks: 'primary',
  book_langs: 'primary',
  book_adult: 'primary',

  // Never in a backup on purpose: a login ended since would work again.
  auth_sessions: { again: 'readers log in again' },
  verifications: { again: 'links in emails that end within hours; readers ask for another' },
  sync_clients: { again: 'each browser gets a row at its next push, and sends all it holds after a restore' },
  series_matches: { again: 'the model is asked again as readers search' },
  rec_checks: { again: 'the model is asked again as readers open Browse' },
  page_panels_archive: { again: 'an earlier round of the panel model, kept as a release, finds the same panels' },
  page_panel_offers: { again: 'let go of after 30 days anyway; devices send them again as pages are read' },
  done_once: { again: 'let go of after 3 days anyway; only an ask sent again within moments needs it' },
  pool_chapters: { again: 'chapters are put in the pool again, under the same names, as they are read' },
  pool_buckets: { again: 'measured again each day' },
  job_runs: { again: 'each job writes its row as it runs' },
  admin_commands: { again: 'a button pressed on the admin page, done within minutes' },
  change_log: { again: 'the feed to the copies, which load afresh after a restore' },
  feed_state: { again: 'how far the laptop has read the feed' },
  feed_copies: { again: 'how far each copy has read the feed' },
  mirror_state: { again: 'a copy’s own place in the feed' },
  mirror_tombstones: { again: 'a copy’s own deletes' },
  worker_lease: { again: 'taken again within a minute' },
  worker_seen: { again: 'said again every 30 seconds' },
  server_seen: { again: 'said again every 30 seconds' },
};

/** The tables dumped from Supabase itself. */
export const PRIMARY_TABLES = Object.keys(KEPT).filter((t) => KEPT[t] === 'primary');
