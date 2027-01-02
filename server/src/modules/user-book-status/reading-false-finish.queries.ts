import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, not, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { isAudioFormat } from '@bookorbit/types';

import { audiobookLayout } from '../../common/utils/audiobook-chapters.utils';
import { absoluteSecondsToFilePosition, buildAudioTimeline } from '../../common/utils/audio-timeline.utils';
import { minimumProgressAtThreshold } from '../../common/utils/progress-threshold.utils';
import { postgresTimeZone } from '../../db/postgres-timezone';
import {
  audiobookProgress,
  bookFiles,
  books,
  readingAttempts,
  readingProgress,
  readingSessionDeletions,
  readingSessions,
  type ReadingAttemptRow,
} from '../../db/schema';
import type { AttemptTransaction } from './reading-attempt.repository';

export async function findLibraryId(tx: AttemptTransaction, bookId: number): Promise<number | null> {
  const [row] = await tx.select({ libraryId: books.libraryId }).from(books).where(eq(books.id, bookId));
  return row?.libraryId ?? null;
}

// Held without the key, as `ReadingAttemptRepository.findActive` is.
export function findReads(tx: AttemptTransaction, userId: number, bookId: number): Promise<ReadingAttemptRow[]> {
  return tx
    .select()
    .from(readingAttempts)
    .where(and(eq(readingAttempts.userId, userId), eq(readingAttempts.bookId, bookId), isNull(readingAttempts.deletedAt)))
    .orderBy(asc(readingAttempts.id))
    .for('no key update');
}

/**
 * The read's own sessions and those with no read that its dates could cover, which two reads that share a
 * day leave behind. A finish can be dated a day off its session, so the day after it counts too. When the
 * read was restarted on the day it finished, its last sessions can be filed under `restart`: those began
 * before that one was opened.
 */
function sessionsOf(read: ReadingAttemptRow, readerTimeZone: string, restart?: ReadingAttemptRow) {
  const timeZone = postgresTimeZone(readerTimeZone);
  const filedUnderRestart = restart
    ? sql`or (${readingSessions.attemptId} = ${restart.id} and ${readingSessions.startedAt} < ${restart.createdAt}
      and (${readingSessions.startedAt} at time zone ${timeZone})::date <= ${read.endedOn}::date + 1)`
    : sql``;
  return and(
    eq(readingSessions.userId, read.userId),
    eq(readingSessions.bookId, read.bookId!),
    sql`(${readingSessions.attemptId} = ${read.id} or (${readingSessions.attemptId} is null
      and (${read.startedOn}::date is null or (${readingSessions.endedAt} at time zone ${timeZone})::date >= ${read.startedOn}::date)
      and (${read.endedOn}::date is null or (${readingSessions.startedAt} at time zone ${timeZone})::date <= ${read.endedOn}::date + 1)) ${filedUnderRestart})`,
  );
}

export async function summarizeSessions(
  tx: AttemptTransaction,
  read: ReadingAttemptRow,
  threshold: number,
  timeZone: string,
  restart?: ReadingAttemptRow,
): Promise<{ total: number; finished: boolean }> {
  const [row] = await tx
    .select({
      total: sql<number>`count(*)::int`,
      finished: sql<boolean>`coalesce(bool_or(${readingSessions.endProgress} >= ${minimumProgressAtThreshold(threshold)}), false)`,
    })
    .from(readingSessions)
    .where(sessionsOf(read, timeZone, restart));
  return row!;
}

/** Where the last session of the read that knows its place ended, in percent. */
export async function findLastPlace(tx: AttemptTransaction, read: ReadingAttemptRow, timeZone: string): Promise<number | null> {
  const [row] = await tx
    .select({ endProgress: readingSessions.endProgress })
    .from(readingSessions)
    .where(and(sessionsOf(read, timeZone), isNotNull(readingSessions.endProgress)))
    .orderBy(desc(readingSessions.endedAt), desc(readingSessions.id))
    .limit(1);
  return row?.endProgress ?? null;
}

/**
 * Where the last session of the book that knows its place ended, whichever read it is filed under, and when
 * the newest of all its sessions did, with a place or not.
 */
export async function findLastSessionPlace(
  tx: AttemptTransaction,
  userId: number,
  bookId: number,
): Promise<{ endProgress: number; endedAt: Date; newestEndedAt: Date } | null> {
  const ofBook = and(eq(readingSessions.userId, userId), eq(readingSessions.bookId, bookId));
  const [row] = await tx
    .select({
      endProgress: readingSessions.endProgress,
      endedAt: readingSessions.endedAt,
      newestEndedAt: sql`(select max(${readingSessions.endedAt}) from ${readingSessions} where ${ofBook})`.mapWith(readingSessions.endedAt),
    })
    .from(readingSessions)
    .where(and(ofBook, isNotNull(readingSessions.endProgress)))
    .orderBy(desc(readingSessions.endedAt), desc(readingSessions.id))
    .limit(1);
  return row && row.endProgress !== null ? { ...row, endProgress: row.endProgress } : null;
}

export async function removeRead(tx: AttemptTransaction, read: ReadingAttemptRow, now: Date): Promise<void> {
  await tx
    .update(readingAttempts)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(eq(readingAttempts.id, read.id), eq(readingAttempts.userId, read.userId)));
}

type PositionMove = {
  userId: number;
  bookId: number;
  threshold: number;
  percentage: number;
  /** When the undone finish began; null when this change undid none and only a position moved before may move on. */
  since: Date | null;
  /**
   * Set when the sessions since then are gone: a position saved since moves from wherever it stands, not only
   * from the end. One saved after `until` and not before `settledBefore` stays, as a player is at it now,
   * unless a session deleted earlier, which ended no sooner than `after`, was running within `graceSeconds`.
   */
  tail?: { until: Date; settledBefore: Date; after: Date; graceSeconds: number };
  now: Date;
};

/**
 * Names the revision it was written with, so any later save, which moves the revision on, ends it. It has no
 * UUID version, so no player can send it: `PutAudiobookPlaybackStateDto` refuses it.
 */
const undoMark = (revision: SQL) => sql`('00000000-0000-0000-0001-' || lpad((${revision})::text, 12, '0'))::uuid`;

/**
 * Whether a position with this percentage, saved at `at`, is one this move takes back. Without `settled`, one
 * saved after the deleted sessions stays however old it is.
 */
function taken(
  { userId, bookId, threshold, since, tail }: PositionMove,
  percentage: SQL | AnyColumn,
  at: SQL | AnyColumn,
  settled = true,
): SQL | undefined {
  if (!since) return undefined;
  if (!tail) return and(sql`${percentage} >= ${minimumProgressAtThreshold(threshold)}`, sql`${at} >= ${since}`);
  // A delete that could move nothing, as the session then left stood at the end, leaves its place behind.
  const leftByDeleted = sql`exists (select 1 from ${readingSessionDeletions}
    where ${readingSessionDeletions.userId} = ${userId} and ${readingSessionDeletions.bookId} = ${bookId}
      and ${readingSessionDeletions.endedAt} >= ${tail.after} and ${at} >= ${readingSessionDeletions.startedAt}
      and ${at} <= ${readingSessionDeletions.endedAt} + make_interval(secs => ${tail.graceSeconds}))`;
  return and(sql`${at} >= ${since}`, or(sql`${at} <= ${tail.until}`, settled ? sql`${at} < ${tail.settledBefore}` : undefined, leftByDeleted));
}

/**
 * Takes saved positions that still stand at the end, and were put there since the undone finish began, back
 * to `percentage`; with `tail`, the positions the deleted sessions left. A position an earlier undo moved, and
 * nothing has saved since, follows along. Returns whether the audio position moved.
 */
export async function movePositionsBack(tx: AttemptTransaction, move: PositionMove): Promise<boolean> {
  const files = await tx
    .select({
      id: bookFiles.id,
      absolutePath: bookFiles.absolutePath,
      format: bookFiles.format,
      durationSeconds: bookFiles.durationSeconds,
      sortOrder: bookFiles.sortOrder,
    })
    .from(bookFiles)
    .where(eq(bookFiles.bookId, move.bookId));
  const ebookIds = files.filter((file) => file.format !== null && !isAudioFormat(file.format)).map((file) => file.id);
  const [audio] = await tx
    .select({ percentage: audiobookProgress.percentage })
    .from(audiobookProgress)
    .where(and(eq(audiobookProgress.userId, move.userId), eq(audiobookProgress.bookId, move.bookId)));
  const audioMoved = await moveAudioPosition(tx, move, files);
  if (ebookIds.length > 0) await moveEbookPositions(tx, move, ebookIds, audioMoved ? audio!.percentage : null);
  return audioMoved;
}

async function moveAudioPosition(
  tx: AttemptTransaction,
  move: PositionMove,
  files: { id: number; absolutePath: string; format: string | null; durationSeconds: number | null; sortOrder: number | null }[],
): Promise<boolean> {
  const { userId, bookId, percentage, now } = move;
  const timeline = buildAudioTimeline(audiobookLayout(files).tracks.map((file) => ({ fileId: file.id, durationSeconds: file.durationSeconds })));
  if (timeline.incomplete || timeline.totalSeconds <= 0) return false;
  const place = absoluteSecondsToFilePosition(timeline, (timeline.totalSeconds * percentage) / 100);
  const moved = await tx
    .update(audiobookProgress)
    .set({
      percentage,
      currentFileId: place.fileId,
      positionSeconds: place.positionSeconds,
      // A player that still holds the old revision is refused, and reads this place instead.
      revision: sql`${audiobookProgress.revision} + 1`,
      capturedAt: now,
      updatedAt: now,
      operationId: undoMark(sql`${audiobookProgress.revision} + 1`),
      manifestRevision: null,
      clientKind: null,
    })
    .where(
      and(
        eq(audiobookProgress.userId, userId),
        eq(audiobookProgress.bookId, bookId),
        sql`${audiobookProgress.percentage} <> ${percentage}::real`,
        or(
          taken(move, audiobookProgress.percentage, audiobookProgress.capturedAt),
          sql`${audiobookProgress.operationId} = ${undoMark(sql`${audiobookProgress.revision}`)}`,
        ),
      ),
    )
    .returning({ bookId: audiobookProgress.bookId });
  return moved.length > 0;
}

const NO_NARRATION = {
  positionSeconds: null,
  mediaOverlayFragment: null,
  mediaOverlaySectionIndex: null,
  narrationPercentage: null,
  narrationUpdatedAt: null,
};

async function moveEbookPositions(tx: AttemptTransaction, move: PositionMove, fileIds: number[], previousAudio: number | null): Promise<void> {
  const { userId, percentage, since, now } = move;
  const own = and(eq(readingProgress.userId, userId), inArray(readingProgress.bookFileId, fileIds));
  const unread = { updatedAt: sql`${readingProgress}."updated_at"`, lastReadAt: sql`${readingProgress}."last_read_at"` };
  // The reading alignment writes a percentage onto the ebook while the audio plays and leaves its place and
  // reading times alone, so a projection newer than the last read owns the percentage, as in
  // `isProjectedEbookProgress`. Its column is a fork one that may be absent, hence the row as JSON.
  const projectedAt = sql`(to_jsonb(${readingProgress}) ->> 'alignment_projected_at')::timestamptz`;
  const projected = sql`coalesce(${projectedAt} >= ${readingProgress.lastReadAt}, false)`;
  // What the first update below leaves behind, and no save does: a real one brings a place or a reading time.
  const movedBefore = and(
    isNull(readingProgress.cfi),
    isNull(readingProgress.pageNumber),
    isNull(readingProgress.koreaderProgress),
    isNull(readingProgress.koboLocationValue),
    isNull(readingProgress.narrationUpdatedAt),
    eq(readingProgress.textUpdatedAt, readingProgress.updatedAt),
    lt(readingProgress.lastReadAt, readingProgress.updatedAt),
  );
  // Only a percentage is known, so every exact place goes: each reader opens at the percentage instead.
  await tx
    .update(readingProgress)
    .set({
      ...NO_NARRATION,
      percentage,
      cfi: null,
      pageNumber: null,
      koboLocationSource: null,
      koboLocationType: null,
      koboLocationValue: null,
      koboContentSourceProgressPercent: null,
      koreaderProgress: null,
      savedFrom: null,
      textUpdatedAt: now,
      updatedAt: now,
      lastReadAt: unread.lastReadAt,
    })
    .where(
      and(
        own,
        not(projected),
        sql`${readingProgress.percentage} <> ${percentage}::real`,
        // Some readers log no session, so a place saved after the deleted ones is someone's own reading.
        or(taken(move, readingProgress.percentage, sql`greatest(${readingProgress.updatedAt}, ${readingProgress.lastReadAt})`, false), movedBefore),
      ),
    );
  if (!since && previousAudio === null) return;
  // Only the percentage is the projection's, so the reader's place stays. It follows the audio later too.
  await tx
    .update(readingProgress)
    .set({ percentage, ...unread })
    .where(
      and(
        own,
        projected,
        or(
          taken(move, readingProgress.percentage, projectedAt),
          previousAudio === null ? undefined : sql`${readingProgress.percentage} = ${previousAudio}::real`,
        ),
      ),
    );
  if (!since) return;
  await tx
    .update(readingProgress)
    .set({ ...NO_NARRATION, ...unread })
    .where(and(own, taken(move, readingProgress.narrationPercentage, readingProgress.narrationUpdatedAt)));
}
