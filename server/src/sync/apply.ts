import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { KOKORO_PACK_BYTES, REMOTE_URL, type Mutation } from '@breader/shared';
import type { Db } from '../db/client.ts';
import { blobs, libraryItems, librarySettings, readingStates, readingTime, voices, voiceUses } from '../db/schema.ts';
import { ApiError } from '../lib/errors.ts';
import { forgetSaves, sharedSomewhere, usedBy } from '../lib/shelf.ts';
import { usable } from '../lib/voices.ts';
import { checkSeries, saveSeries } from '../trackers/series.ts';
import { settleAi } from './ai.ts';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const notFound = () => new ApiError(404, 'not_found', 'That book isn’t in this library.');

/**
 * A file id a book may point at: ready, and this library’s own, public, shared in some library (a
 * copy of a shared book), or one a book here points at already. The share lock holds until the
 * push commits, so clean-up (jobs/cleanup.ts) can't delete the file in between.
 */
async function checkFile(tx: Tx, libraryId: string, fileId: string | null | undefined, uploader?: string) {
  if (!fileId) return;
  const allowed = [eq(blobs.ownerLibraryId, libraryId), eq(blobs.isPublic, true), sharedSomewhere(blobs.id), usedBy(libraryId, blobs.id)];
  // A reader putting their own upload into a library they may change.
  if (uploader) allowed.push(eq(blobs.ownerLibraryId, uploader));
  const [b] = await tx
    .select({ id: blobs.id })
    .from(blobs)
    .where(and(
      eq(blobs.id, fileId),
      eq(blobs.status, 'ready'),
      or(...allowed),
    ))
    .for('share', { of: blobs });
  if (!b) throw new ApiError(400, 'file_missing', 'That file hasn’t finished uploading.');
}

/** One of this library's own uploads, of this kind, for a voice. Share-locked like checkFile. */
async function checkOwnFile(tx: Tx, libraryId: string, fileId: string, kind: 'voice' | 'sample', size?: number) {
  const [b] = await tx
    .select({ size: blobs.size })
    .from(blobs)
    .where(and(eq(blobs.id, fileId), eq(blobs.status, 'ready'), eq(blobs.ownerLibraryId, libraryId), eq(blobs.kind, kind)))
    .for('share', { of: blobs });
  if (!b) throw new ApiError(400, 'file_missing', 'That file hasn’t finished uploading.');
  if (size !== undefined && b.size !== size) throw new ApiError(400, 'bad_voice', 'That isn’t a Kokoro voice pack.');
}

const voiceGone = () => new ApiError(404, 'not_found', 'That voice isn’t available.');

/** The language a file is in, once the model has said (jobs/langs.ts); null until then. */
function fileLang(fileId: string) {
  return sql`(SELECT bl.lang FROM blobs b JOIN book_langs bl ON bl.key = b.sha256 WHERE b.id = ${fileId})`;
}

/** Whether a file is 18+, once the model has said (jobs/adultBooks.ts); null until then, and for manga. */
function fileAdult(fileId: string) {
  return sql`(SELECT ba.adult FROM blobs b JOIN book_adult ba ON ba.key = b.sha256 WHERE b.id = ${fileId})`;
}

/**
 * A book given a different cover waits for the model's yes before it shows (jobs/covers.ts); the
 * same cover again keeps what it had, so one from before the check still shows.
 */
function newCoverWaits(cover: SQL) {
  return sql`CASE WHEN ${cover} IS NOT NULL AND ${cover} IS DISTINCT FROM ${libraryItems.coverId} THEN true ELSE ${libraryItems.coverWaits} END`;
}

const item = (libraryId: string, bookId: string) => and(eq(libraryItems.libraryId, libraryId), eq(libraryItems.bookId, bookId));

/** Whether a book is a manga series read from a catalogue: its mark goes by the chapter (shared/src/marks.ts). */
function isSeries(libraryId: string, bookId: string) {
  return sql`EXISTS (SELECT 1 FROM ${libraryItems} WHERE ${item(libraryId, bookId)} AND ${libraryItems.source} = 'remote')`;
}

/** A series on a source named the old way, by its number on the laptop's own Suwayomi (sw:42), not by its site and address. */
const OLD_SOURCE_ID = /(^|\|)sw:\d+(#|\||$)/;

/**
 * The url a remote book keeps: never one naming a source's series the old way over one naming it
 * by its site and address, which a device that hasn't pulled since the move would push back.
 */
async function urlToKeep(tx: Tx, libraryId: string, bookId: string, url: string | undefined): Promise<string | null> {
  if (!url) return null;
  if (!OLD_SOURCE_ID.test(url)) return url;
  const [had] = await tx.select({ url: libraryItems.url }).from(libraryItems).where(item(libraryId, bookId));
  if (had?.url && !OLD_SOURCE_ID.test(had.url)) return had.url;
  return url;
}

/**
 * Applies one queued change inside the push transaction. Every row it touches is stamped with
 * `rev`, the library's new revision, so the next pull from any browser picks it up. A book whose
 * AI switch is on after it adds its file's SHA-256 to `ai`, for the push to spread (sync/ai.ts).
 * `uploader`: a library whose own uploads a book put here may point at (routes/shelf.ts /shared/add).
 */
export async function applyMutation(tx: Tx, libraryId: string, rev: number, m: Mutation, ai?: Set<string>, uploader?: string): Promise<void> {
  const settle = async (bookId: string) => {
    const sha = await settleAi(tx, libraryId, bookId, rev);
    if (sha) ai?.add(sha);
  };
  switch (m.type) {
    case 'book.put': {
      const b = m.book;
      // A sample is its bundled file and a remote book its series in a catalogue: only they have a url.
      const ok = b.source === 'sample' ? b.url?.startsWith('/samples/') : b.source === 'remote' ? REMOTE_URL.test(b.url ?? '') : !b.url;
      if (!ok) throw new ApiError(400, 'bad_book', 'Only bundled samples and remote books have a url.');
      // A remote book's pages come from its catalogue, never from a stored file.
      if (b.source === 'remote' && b.fileId) throw new ApiError(400, 'bad_book', 'A remote book has no file.');
      await checkFile(tx, libraryId, b.fileId, uploader);
      await checkFile(tx, libraryId, b.coverId, uploader);
      const url = await urlToKeep(tx, libraryId, b.id, b.url);
      await tx
        .insert(libraryItems)
        .values({
          libraryId,
          bookId: b.id,
          title: b.title,
          author: b.author,
          format: b.format,
          source: b.source,
          url,
          shared: b.shared,
          sharedOnly: !!b.sharedOnly,
          addedAt: new Date(b.addedAt),
          words: b.words,
          color: b.color,
          hasCover: !!b.hasCover || !!b.coverId,
          progress: b.progress,
          line: b.line,
          lastOpened: new Date(b.lastOpened),
          fileId: b.fileId ?? null,
          coverId: b.coverId ?? null,
          lang: b.fileId ? fileLang(b.fileId) : null,
          origin: b.origin ?? null,
          series: b.series?.trim() || null,
          seriesIndex: b.seriesIndex ?? null,
          genre: b.genre ?? null,
          adult: b.fileId ? sql`coalesce(${fileAdult(b.fileId)}, ${b.adult ?? null}::boolean)` : (b.adult ?? null),
          rev,
        })
        .onConflictDoUpdate({
          target: [libraryItems.libraryId, libraryItems.bookId],
          // The book's own details. Card edits and removal have their own mutations.
          set: {
            title: sql`excluded.title`,
            // A file naming no author or series keeps what the model filled in (jobs/fill.ts).
            author: sql`coalesce(nullif(excluded.author, ''), ${libraryItems.author})`,
            format: sql`excluded.format`,
            source: sql`excluded.source`,
            url: sql`excluded.url`,
            shared: sql`excluded.shared`,
            sharedOnly: sql`excluded.shared_only`,
            words: sql`excluded.words`,
            color: sql`excluded.color`,
            hasCover: sql`excluded.has_cover or ${libraryItems.hasCover}`,
            line: sql`excluded.line`,
            fileId: sql`coalesce(excluded.file_id, ${libraryItems.fileId})`,
            coverId: sql`coalesce(excluded.cover_id, ${libraryItems.coverId})`,
            coverWaits: newCoverWaits(sql`excluded.cover_id`),
            // A new file brings its own language, or none yet; no file keeps the one it had.
            lang: sql`CASE WHEN excluded.file_id IS NULL THEN ${libraryItems.lang} ELSE excluded.lang END`,
            origin: sql`coalesce(excluded.origin, ${libraryItems.origin})`,
            series: sql`coalesce(excluded.series, ${libraryItems.series})`,
            seriesIndex: sql`CASE WHEN excluded.series IS NULL THEN ${libraryItems.seriesIndex} ELSE excluded.series_index END`,
            // Set when the book is added; a later put without one (an older app) keeps it.
            genre: sql`coalesce(excluded.genre, ${libraryItems.genre})`,
            // Said by the app as it adds a manga, or kept for a book's file; from then on the jobs
            // keep it right (jobs/adult.ts, jobs/adultBooks.ts), so an app's later put, which may
            // carry what it was told before, never changes it. A new file brings its own.
            adult: sql`CASE WHEN excluded.file_id IS NOT NULL AND excluded.file_id IS DISTINCT FROM ${libraryItems.fileId} THEN excluded.adult ELSE coalesce(${libraryItems.adult}, excluded.adult) END`,
            rev,
          },
        });
      await settle(b.id);
      return;
    }

    case 'book.files': {
      await checkFile(tx, libraryId, m.fileId);
      await checkFile(tx, libraryId, m.coverId);
      const done = await tx
        .update(libraryItems)
        .set({
          fileId: m.fileId ? m.fileId : sql`${libraryItems.fileId}`,
          coverId: m.coverId ? m.coverId : sql`${libraryItems.coverId}`,
          hasCover: m.coverId ? true : sql`${libraryItems.hasCover}`,
          coverWaits: newCoverWaits(m.coverId ? sql`${m.coverId}::text` : sql`null`),
          lang: m.fileId ? fileLang(m.fileId) : sql`${libraryItems.lang}`,
          adult: m.fileId ? fileAdult(m.fileId) : sql`${libraryItems.adult}`,
          rev,
        })
        .where(item(libraryId, m.bookId))
        .returning({ id: libraryItems.bookId });
      if (!done.length) throw notFound();
      await settle(m.bookId);
      return;
    }

    case 'book.remove':
    case 'book.restore': {
      const done = await tx
        .update(libraryItems)
        .set({ removedAt: m.type === 'book.remove' ? sql`coalesce(${libraryItems.removedAt}, now())` : null, rev })
        .where(item(libraryId, m.bookId))
        .returning({ id: libraryItems.bookId });
      if (!done.length) throw notFound();
      return;
    }

    case 'edit.put': {
      // Each field on its own: renaming on one device and recolouring on another both stick.
      const set: Partial<typeof libraryItems.$inferInsert> = { rev };
      if (m.edit.title !== undefined) set.editTitle = m.edit.title?.trim() || null;
      if (m.edit.color !== undefined) set.editColor = m.edit.color;
      if (m.edit.favorite !== undefined) set.favorite = m.edit.favorite;
      if (m.edit.series !== undefined) set.editSeries = m.edit.series === null ? null : m.edit.series.trim();
      if (m.edit.seriesIndex !== undefined) set.editSeriesIndex = m.edit.seriesIndex;
      if (m.edit.genre !== undefined) set.editGenre = m.edit.genre;
      if (m.edit.ai !== undefined) set.ai = m.edit.ai;
      if (m.edit.adult !== undefined) set.editAdult = m.edit.adult;
      if (m.edit.status !== undefined) set.editStatus = m.edit.status;
      if (m.edit.track !== undefined) set.editTrack = m.edit.track;
      const done = await tx.update(libraryItems).set(set).where(item(libraryId, m.bookId)).returning({ id: libraryItems.bookId });
      if (!done.length) throw notFound();
      // Once on, on for good: a switch turned off goes back on.
      if (m.edit.ai !== undefined) await settle(m.bookId);
      return;
    }

    case 'read.put': {
      // The most recent reading session wins, by the device's clock but never later than ours.
      const readAt = new Date(Math.min(m.read.lastOpened, Date.now()));
      await tx
        .insert(readingStates)
        .values({
          libraryId,
          bookId: m.bookId,
          position: m.read.pos ?? null,
          progress: m.read.progress,
          line: m.read.line,
          words: m.read.words ?? null,
          wordsRead: m.read.wordsRead ?? 0,
          mark: m.read.mark ?? null,
          readAt,
          rev,
        })
        .onConflictDoUpdate({
          target: [readingStates.libraryId, readingStates.bookId],
          set: {
            position: sql`excluded.position`,
            progress: sql`excluded.progress`,
            line: sql`excluded.line`,
            words: sql`coalesce(excluded.words, ${readingStates.words})`,
            readAt: sql`excluded.read_at`,
            rev,
          },
          setWhere: sql`${readingStates.readAt} <= excluded.read_at`,
        });
      // Words read only grow, whichever device's session is newer.
      if (m.read.wordsRead) {
        await tx
          .update(readingStates)
          .set({ wordsRead: m.read.wordsRead, rev })
          .where(and(eq(readingStates.libraryId, libraryId), eq(readingStates.bookId, m.bookId), sql`${readingStates.wordsRead} < ${m.read.wordsRead}`));
      }
      // So does the mark: a later reading of the book, or further into this one (shared/src/marks.ts).
      if (m.read.mark) {
        const mark = sql`${JSON.stringify(m.read.mark)}::jsonb`;
        await tx
          .update(readingStates)
          .set({ mark: m.read.mark, rev })
          .where(
            and(
              eq(readingStates.libraryId, libraryId),
              eq(readingStates.bookId, m.bookId),
              sql`mark_later(${mark}, ${readingStates.mark}, ${isSeries(libraryId, m.bookId)})`,
            ),
          );
      }
      return;
    }

    case 'time.put': {
      // A device's count only grows, so an older count arriving late changes nothing.
      await tx
        .insert(readingTime)
        .values({ libraryId, bookId: m.bookId, day: m.day, device: m.device, seconds: m.seconds, rev })
        .onConflictDoUpdate({
          target: [readingTime.libraryId, readingTime.bookId, readingTime.day, readingTime.device],
          set: { seconds: sql`greatest(${readingTime.seconds}, excluded.seconds)`, rev },
          setWhere: sql`${readingTime.seconds} < excluded.seconds`,
        });
      return;
    }

    case 'voice.put': {
      const v = m.voice;
      const [cur] = await tx.select({ libraryId: voices.libraryId }).from(voices).where(eq(voices.id, v.id)).for('update');
      if (cur && cur.libraryId !== libraryId) throw new ApiError(403, 'not_yours', 'That voice belongs to someone else.');
      // Its model never changes once it's made: readers who keep it keep that one.
      if (!cur) {
        await checkOwnFile(tx, libraryId, v.fileId, 'voice', v.engine === 'kokoro' ? KOKORO_PACK_BYTES : undefined);
        if ((v.engine === 'piper') !== !!v.configId) throw new ApiError(400, 'bad_voice', 'Piper voices need their .onnx.json; Kokoro packs have none.');
        if (v.configId) await checkOwnFile(tx, libraryId, v.configId, 'voice');
      }
      if (v.sampleId) await checkOwnFile(tx, libraryId, v.sampleId, 'sample');
      await tx
        .insert(voices)
        .values({
          id: v.id,
          libraryId,
          name: v.name,
          engine: v.engine,
          lang: v.lang.toLowerCase(),
          fileId: v.fileId,
          configId: v.configId ?? null,
          sampleId: v.sampleId ?? null,
          isPublic: v.public,
          gender: v.gender ?? null,
        })
        .onConflictDoUpdate({
          target: voices.id,
          set: {
            name: sql`excluded.name`,
            lang: sql`excluded.lang`,
            sampleId: sql`coalesce(excluded.sample_id, ${voices.sampleId})`,
            isPublic: sql`excluded.is_public`,
            gender: sql`coalesce(excluded.gender, ${voices.gender})`,
            updatedAt: sql`now()`,
          },
        });
      return;
    }

    case 'voice.remove': {
      const done = await tx
        .update(voices)
        .set({ removedAt: sql`coalesce(${voices.removedAt}, now())`, updatedAt: sql`now()` })
        .where(and(eq(voices.id, m.voiceId), eq(voices.libraryId, libraryId)))
        .returning({ id: voices.id });
      if (!done.length) throw voiceGone();
      return;
    }

    case 'voice.use': {
      const open = await tx.execute(sql`SELECT 1 FROM voices v WHERE v.id = ${m.voiceId} AND ${usable(libraryId)}`);
      if (!open.rows.length) throw voiceGone();
      // Counts only grow, so a late or repeated count changes nothing.
      await tx
        .insert(voiceUses)
        .values({ libraryId, voiceId: m.voiceId, words: m.words })
        .onConflictDoUpdate({
          target: [voiceUses.libraryId, voiceUses.voiceId],
          set: { words: sql`excluded.words`, usedAt: sql`now()` },
          setWhere: sql`${voiceUses.words} < excluded.words`,
        });
      return;
    }

    case 'tracker.put': {
      await saveSeries(tx, libraryId, m.series);
      return;
    }

    case 'tracker.checked': {
      await checkSeries(tx, libraryId, { bookId: m.bookId, keep: m.keep, to: m.to }, false);
      return;
    }

    case 'settings.put': {
      await tx
        .insert(librarySettings)
        .values({ libraryId, prefs: m.prefs, rev })
        .onConflictDoUpdate({ target: librarySettings.libraryId, set: { prefs: sql`${librarySettings.prefs} || excluded.prefs`, rev } });
      if ('sharedLibraries' in m.prefs) forgetSaves();
      return;
    }
  }
}
