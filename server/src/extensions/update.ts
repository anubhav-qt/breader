import { log } from '../log.ts';
import { extensionsClient } from './client.ts';

/*
 * Keeps the extensions of Breader's Suwayomi server current (manga/suwayomi.ts reads through
 * them). A site that moves to a new address or changes its pages is mostly mended by its
 * extension's next version, so once a day the worker has Suwayomi fetch the store's list again,
 * and each installed extension with a newer version takes it. Installing and removing readers'
 * own extensions is the keeper's (keeper.ts); the core stays a person's choice, at Suwayomi's page.
 */

/**
 * Updates every installed extension that has a newer version. Says which were updated and which
 * couldn't be, or null when none had one. One that fails doesn't stop the rest.
 */
export async function updateExtensions(url: string, fetchFn: typeof fetch = fetch): Promise<{ updated: string[]; failed: string[] } | null> {
  const client = extensionsClient(url, fetchFn);
  const due = (await client.list()).filter((x) => x.isInstalled && x.hasUpdate);
  if (due.length === 0) return null;

  const updated: string[] = [];
  const failed: string[] = [];
  for (const x of due) {
    try {
      updated.push(await client.update(x.pkgName));
    } catch (err) {
      log.warn({ err, extension: x.name }, 'a Suwayomi extension couldn’t be updated');
      failed.push(x.name);
    }
  }
  if (updated.length > 0) log.info({ updated }, 'updated Suwayomi extensions');
  if (failed.length > 0 && updated.length === 0) throw new Error(`No extension could be updated: ${failed.join(', ')}`);
  return { updated, failed };
}
