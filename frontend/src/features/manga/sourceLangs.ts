import { langsIn, mangaLang } from '@breader/shared/manga';
import { languageAskKey, type ExtensionCard, type ExtensionsAnswer } from '@breader/shared/extensions';
import { byLang, LANGS, langName } from '../../lib/mangadex';

/*
 * What the languages picked (lib/mangaLangs.ts) do to sources (docs/extensions-plan.md, decision 8):
 * which of Breader's Default Sources a search asks and which the Sources window lists. A source for
 * every language (MangaDex, MangaFire) is always listed and asked; one for another language the
 * library ticked as its own, or an English default, is listed greyed and never asked (lookOf, sources.ts).
 */

/** Store codes come in any case and some in another name (pt-BR, zh-Hans): compared as MangaDex names them. */
const keyOf = mangaLang;

/** Not one language: never in the dropdown, always listed and asked. */
function forEvery(code: string): boolean {
  const key = keyOf(code);
  return key === 'all' || key === 'other';
}

/** A language's name, from its store code. */
export function sourceLangName(code: string): string {
  return langName(keyOf(code));
}

/** The languages the sources are for, English first, then A to Z by name. */
export function langsOf(list: ExtensionsAnswer): string[] {
  const found = new Set<string>(['en']);
  for (const card of [...list.core, ...list.approved]) {
    if (forEvery(card.lang)) continue;
    found.add(keyOf(card.lang));
  }
  return byLang([...found]);
}

/** The languages Browse offers: MangaDex's, and those the sources are for once they're known. */
export function browseLangs(list: ExtensionsAnswer | null): string[] {
  if (!list) return byLang(LANGS);
  return byLang([...LANGS, ...langsOf(list)]);
}

/** The pick with one language ticked or unticked. */
export function withLang(langs: string[], lang: string): string[] {
  const key = keyOf(lang);
  if (langs.includes(key)) return langs.filter((l) => l !== key);
  return [...langs, key];
}

/** A card for one of the languages picked, or for every language. */
export function inLangs(card: ExtensionCard, langs: string[]): boolean {
  if (forEvery(card.lang)) return true;
  return langs.includes(keyOf(card.lang));
}

/** Of Breader's Default Sources, those for a language not picked: a search doesn't ask them. */
export function langsOff(list: ExtensionsAnswer, langs: string[]): string[] {
  return list.core.filter((card) => !inLangs(card, langs)).map((card) => card.pkg);
}

/** The dropdown's word: the one language, how many, or Languages when none is picked. */
export function pickedName(langs: string[]): string {
  if (langs.length === 0) return 'Languages';
  if (langs.length === 1) return sourceLangName(langs[0]);
  return `${langs.length} Languages`;
}

/** The languages of a search in words, for one that found nothing: English, English or Korean, 3 languages. Null for any. */
export function langsSaid(lang: string): string | null {
  const names = langsIn(lang).map(langName);
  if (names.length === 0) return null;
  if (names.length > 2) return `${names.length} languages`;
  return names.join(' or ');
}

/** A language's name typed can be asked for: not empty, not asked already, not one listed (by name or code). */
export function canAskLang(typed: string, langs: string[], asked: string[]): boolean {
  const key = languageAskKey(typed);
  if (key === '') return false;
  for (const name of asked) {
    if (languageAskKey(name) === key) return false;
  }
  for (const lang of langs) {
    if (lang === key) return false;
    if (sourceLangName(lang).toLowerCase() === key) return false;
  }
  return true;
}
