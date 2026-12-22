import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { Encrypter } from 'age-encryption';
import type { Env } from '../env.ts';
import type { Storage } from '../lib/storage.ts';
import { log } from '../log.ts';
import { copyDump, finished, localTools, primaryDump, primaryToolUrl, type PgTools } from './pgTools.ts';

const KEEP_LOCAL = 14;

export interface Backup {
  name: string;
  path: string;
  size: number;
  /** Of the encrypted file, so R2 refuses a damaged upload and the restore test can check it. */
  sha256: string;
  uploaded: boolean;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** What's dumped each night. */
interface Dump {
  /** Its files are this and the day. */
  prefix: string;
  args: string[];
}

function nightly(env: Env, mirrorUrl: string, tools: PgTools): Dump[] {
  return [
    { prefix: 'breader-', args: copyDump(tools.url(mirrorUrl)) },
    // Not named breader-: a server from before this dump counts every breader- file as one kind, and
    // after a roll back to one it would delete the copy's.
    { prefix: 'primary-', args: primaryDump(tools.url(primaryToolUrl(env))) },
  ];
}

/**
 * Nightly after 03:00 (TZ), two dumps, as Supabase's free plan keeps no backups of its own: the whole
 * of the laptop's copy, which costs no Supabase egress, and from Supabase the small tables the copy
 * never has (db/kept.ts). Each is encrypted with age to BACKUP_RECIPIENT, kept on the laptop for 14
 * days and uploaded to the R2 backup bucket. Restore: infra/README.md, Supabase is lost.
 * One that fails doesn't stop the other, and is tried again at the next call. Gives those it made.
 * `force`, from the admin page's Run now: at any hour, in place of today's if there are any.
 */
export async function backupIfDue(env: Env, storage: Storage, now = new Date(), force = false, tools = localTools): Promise<Backup[]> {
  if (!env.BACKUP_RECIPIENT || !env.MIRROR_URL) return [];
  if (!force && now.getHours() < 3) return [];
  await mkdir(env.BACKUP_DIR, { recursive: true });

  const made: Backup[] = [];
  const failed: Error[] = [];
  for (const dump of nightly(env, env.MIRROR_URL, tools)) {
    const name = `${dump.prefix}${now.toLocaleDateString('en-CA')}.dump.age`;
    if (!force && (await stat(join(env.BACKUP_DIR, name)).catch(() => null))) continue;
    try {
      made.push(await writeBackup(env, storage, now, name, tools.spawn('pg_dump', dump.args)));
      await letOldGo(env.BACKUP_DIR, dump.prefix);
    } catch (err) {
      failed.push(err as Error);
    }
  }
  if (failed.length) throw new AggregateError(failed, failed.map((e) => e.message).join('; '));
  return made;
}

async function writeBackup(env: Env, storage: Storage, now: Date, name: string, dump: ChildProcess): Promise<Backup> {
  const path = join(env.BACKUP_DIR, name);
  const part = `${path}.part`;
  const seal = async () => {
    const age = new Encrypter();
    age.addRecipient(env.BACKUP_RECIPIENT!);
    const sealed = await age.encrypt(Readable.toWeb(dump.stdout as Readable) as unknown as globalThis.ReadableStream<Uint8Array>);
    await pipeline(Readable.fromWeb(sealed as unknown as ReadableStream<Uint8Array>), createWriteStream(part));
  };
  // Both over before the half-made file goes, so nothing is still writing it.
  const ends = await Promise.allSettled([finished(dump, 'pg_dump'), seal()]);
  const failed = ends.find((e) => e.status === 'rejected');
  if (failed) {
    await rm(part, { force: true });
    throw failed.reason;
  }
  await rename(part, path);
  const { size } = await stat(path);
  const sha256 = await sha256File(path);

  // R2 lifecycle rules keep daily/ for 7 days and weekly/ (Sundays) for 28.
  if (env.S3_BACKUP_BUCKET) {
    await storage.put(`daily/${name}`, createReadStream(path), size, env.S3_BACKUP_BUCKET, sha256);
    if (now.getDay() === 0) await storage.put(`weekly/${name}`, createReadStream(path), size, env.S3_BACKUP_BUCKET, sha256);
  }
  log.info({ name, size, uploaded: !!env.S3_BACKUP_BUCKET }, 'backup written');
  return { name, path, size, sha256, uploaded: !!env.S3_BACKUP_BUCKET };
}

/** Keeps the newest of one kind of dump. The day follows the prefix, so one kind never counts as the other. */
async function letOldGo(dir: string, prefix: string) {
  const ours = new RegExp(`^${prefix}\\d{4}-\\d{2}-\\d{2}\\.dump\\.age$`);
  const old = (await readdir(dir)).filter((f) => ours.test(f)).sort().slice(0, -KEEP_LOCAL);
  await Promise.all(old.map((f) => rm(join(dir, f), { force: true })));
}
