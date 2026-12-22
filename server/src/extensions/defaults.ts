/*
 * Breader's Default Sources, besides MangaDex (MANGADEX_SOURCE, read straight from MangaDex): home's
 * worker puts each on its Suwayomi and marks it core (keepInstalled, keeper.ts), so every reader's
 * search asks it. Only while it's approved: one turned off or refused is never forced back on.
 * A source taken out of this list stays core until it's taken off home's Suwayomi: one no reader
 * should have goes in GONE_SOURCES too (shared), and is taken off by itself.
 */

/** English, picked by the owner on 2026-12-10. */
const ENGLISH = [
  'eu.kanade.tachiyomi.extension.all.mangafire', // MangaFire
  'eu.kanade.tachiyomi.extension.en.weebcentral', // Weeb Central
  'eu.kanade.tachiyomi.extension.en.asurascans', // Asura Scans
  'eu.kanade.tachiyomi.extension.en.mangago', // Mangago
  'eu.kanade.tachiyomi.extension.en.mangahere', // MangaHere
  'eu.kanade.tachiyomi.extension.en.mangatown', // MangaTown
  'eu.kanade.tachiyomi.extension.en.mangahubio', // MangaHub
] as const;

/**
 * Other languages, picked by the owner on 2026-12-10 from that day's trial: each passed it. MangaFire
 * covers Spanish, French, Japanese and Brazilian Portuguese too. A reader's search asks a language's
 * defaults only while that language is picked in the Sources window (the app sends the rest as off=).
 */
const OTHER_LANGUAGES = [
  'eu.kanade.tachiyomi.extension.es.inmanga', // InManga, Spanish
  'eu.kanade.tachiyomi.extension.ja.rawsakura', // RawSakura, Japanese
  'eu.kanade.tachiyomi.extension.pt.mangotoons', // Mango Toons, Brazilian Portuguese
  'eu.kanade.tachiyomi.extension.id.komikstation', // Komik Station, Indonesian
  'eu.kanade.tachiyomi.extension.id.softkomik', // Softkomik, Indonesian
  'eu.kanade.tachiyomi.extension.ko.toon11', // 11toon, Korean
  'eu.kanade.tachiyomi.extension.zh.dm5', // DM5, Chinese
  'eu.kanade.tachiyomi.extension.zh.kaobeimanhua', // Copy Manga, Chinese
  'eu.kanade.tachiyomi.extension.ru.inkstory', // InkStory, Russian
  'eu.kanade.tachiyomi.extension.ru.mangapoisk', // MangaPoisk, Russian
  'eu.kanade.tachiyomi.extension.vi.nettruyens', // NetTruyen, Vietnamese
  'eu.kanade.tachiyomi.extension.vi.cuutruyen', // CuuTruyen, Vietnamese
  'eu.kanade.tachiyomi.extension.th.tanukimanga', // Tanuki-Manga, Thai
  'eu.kanade.tachiyomi.extension.th.sodsaime', // Sodsaime, Thai
] as const;

/**
 * Every default source's store package. Each is approved as home copies the store, like those that
 * worked on 2026-12-05 (copyStore, keeper.ts), unless the owner refused it or checks turned it off.
 */
export const DEFAULT_SOURCES: readonly string[] = [...ENGLISH, ...OTHER_LANGUAGES];
