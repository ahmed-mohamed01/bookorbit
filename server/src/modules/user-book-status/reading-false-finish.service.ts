import { Injectable, Logger } from '@nestjs/common';
import type { ReadStatus } from '@bookorbit/types';

import { hasReachedProgressThreshold } from '../../common/utils/progress-threshold.utils';
import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import type { ReadingAttemptRow } from '../../db/schema';
import {
  AchievementEventsService,
  ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
} from '../achievement/achievement-events.service';
import { findLatestCompleted } from './reading-attempt-history.queries';
import { mergeEarlierRead } from './reading-attempt-merge';
import { ReadingAttemptRepository, type AttemptTransaction } from './reading-attempt.repository';
import { dateToUtcDate } from './reading-attempt.service';
import * as queries from './reading-false-finish.queries';
import type { ReaderChangedSession } from './reading-session-relink.service';
import { UserBookStatusService } from './user-book-status.service';

/** Told, inside the reader's own transaction, that a finish or a read of the book no longer stands. */
export interface ReadUndoParticipant {
  readUndone(tx: AttemptTransaction, userId: number, bookId: number, at: Date): Promise<void>;
}

export interface UndoneRead {
  status: ReadStatus;
  previousStatus: ReadStatus;
  audioMoved: boolean;
}

type Scope = { userId: number; bookId: number; timeZone: string };
type EarlierSession = ReaderChangedSession & { before: NonNullable<ReaderChangedSession['before']> };

/** Entered by hand in the reading log, so no player reached the end with it. */
const MANUAL_SESSION_PREFIX = 'manual:';
const DAY_MS = 24 * 60 * 60 * 1000;
const DERIVED_ORIGINS: ReadonlySet<string> = new Set(['bookorbit', 'kobo', 'koreader', 'audiobookshelf']);

/** Whether BookOrbit made the read from activity: not one entered by hand, imported, or tied to Hardcover. */
function isDerived(read: ReadingAttemptRow): boolean {
  return DERIVED_ORIGINS.has(read.origin) && read.externalId === null;
}

/** The read before the open one in the order the apps number them, or the one that ended last. */
function finishedReadToCheck(reads: ReadingAttemptRow[], active: ReadingAttemptRow | undefined): ReadingAttemptRow | undefined {
  const day = (read: ReadingAttemptRow) => (active ? (read.startedOn ?? read.endedOn) : (read.endedOn ?? read.startedOn)) ?? '';
  const before = (a: ReadingAttemptRow, b: ReadingAttemptRow) => day(a).localeCompare(day(b)) || a.id - b.id;
  return reads
    .filter((read) => read !== active && (!active || before(read, active) < 0))
    .sort(before)
    .at(-1);
}

/**
 * Takes back a finish nobody made: a player left running finishes the book, and its reader later deletes or
 * shortens the sessions that did it. A finish is only taken back when one of those sessions reached the end
 * around the day the read finished and nothing left in the read does.
 */
@Injectable()
export class ReadingFalseFinishService {
  private readonly logger = new Logger(ReadingFalseFinishService.name);
  private readonly participants: ReadUndoParticipant[] = [];

  constructor(
    private readonly repo: ReadingAttemptRepository,
    private readonly achievementEvents: AchievementEventsService,
    private readonly statusService: UserBookStatusService,
  ) {}

  register(participant: ReadUndoParticipant): void {
    this.participants.push(participant);
  }

  /** Runs under the book's read lock, after the changed sessions were filed under their reads. */
  async undo(tx: AttemptTransaction, scope: Scope, sessions: ReaderChangedSession[]): Promise<UndoneRead | null> {
    const { userId, bookId, timeZone } = scope;
    const lowered = sessions.filter(
      (session): session is EarlierSession =>
        session.before !== null && (session.after === null || session.after.endProgress !== session.before.endProgress),
    );
    if (lowered.length === 0) return null;
    // Reads before status, the order `ReadingAttemptService` locks them in when it rebuilds a book's status.
    let reads = await queries.findReads(tx, userId, bookId);
    const current = await this.repo.findStatus(tx, userId, bookId);
    if (!current) return null;
    let active = reads.find((read) => read.outcome === null);
    // Any other status, such as on hold, is one the reader chose.
    if (active ? current.status !== 'reading' && current.status !== 'rereading' : current.status !== 'read') return null;
    if (active && !isDerived(active)) return null;
    const libraryId = await queries.findLibraryId(tx, bookId);
    if (libraryId === null) return null;
    const threshold = await this.repo.finishThreshold(tx, libraryId);

    const now = new Date();
    let finishing = lowered.filter(
      ({ sessionId, before }) =>
        !sessionId.startsWith(MANUAL_SESSION_PREFIX) && before.endProgress != null && hasReachedProgressThreshold(before.endProgress, threshold),
    );
    const since = finishing.length > 0 ? new Date(Math.min(...finishing.map(({ before }) => before.startedAt.getTime()))) : null;
    let undone = 0;
    let removed = 0;
    let restored = false;
    // Left running long enough, a player finishes the same book more than once.
    for (let read = finishedReadToCheck(reads, active); read; read = finishedReadToCheck(reads, active)) {
      const evidence = this.sessionThatFinished(read, active, finishing, timeZone);
      if (!evidence) break;
      const left = await queries.summarizeSessions(tx, read, threshold, timeZone, active);
      if (left.finished) break;
      // One of the two ratings would go with the read that is folded in.
      if (active && active.rating !== null && read.rating !== null) break;
      if (left.total === 0 && read.rating === null) {
        await queries.removeRead(tx, read, now);
        removed += 1;
      } else if (active) {
        await this.repo.absorb(tx, userId, active.id, read.id, mergeEarlierRead(active, read));
        restored = true;
      } else if (left.total > 0) {
        await this.repo.update(tx, userId, bookId, read.id, { endedOn: null, outcome: null });
        restored = true;
      } else break;
      undone += 1;
      // One session makes one finish, but a player bouncing off the end leaves empty reads behind that it made too.
      if (left.total > 0 || evidence.attemptId === read.id) finishing = finishing.filter((session) => session !== evidence);
      reads = await queries.findReads(tx, userId, bookId);
      active = reads.find((candidate) => candidate.outcome === null);
    }
    if (active && restored) await this.repo.linkSessionsToRead(tx, userId, bookId, active.id, timeZone);

    if (active && !restored && this.wasOpenedBy(active, reads, lowered, timeZone) && active.rating === null) {
      const left = await queries.summarizeSessions(tx, active, threshold, timeZone);
      if (left.total === 0) {
        await queries.removeRead(tx, active, now);
        active = undefined;
        removed += 1;
      }
    }
    const changed = undone > 0 || removed > 0;
    const status = changed ? await this.project(tx, userId, bookId, active) : current.status;
    const place = active ? await queries.findLastPlace(tx, active, timeZone) : null;
    const audioMoved =
      place !== null &&
      !hasReachedProgressThreshold(place, threshold) &&
      (await queries.movePositionsBack(tx, {
        userId,
        bookId,
        threshold,
        percentage: place,
        since: undone > 0 ? since : null,
        now,
      }));
    if (!changed && !audioMoved) return null;
    if (changed) for (const participant of this.participants) await participant.readUndone(tx, userId, bookId, now);
    this.logger.log(
      `[reading_attempt.undo_finish] [end] userId=${userId} bookId=${bookId} finishesUndone=${undone} readsRemoved=${removed} status=${status} audioMoved=${audioMoved} - finish taken back after its sessions changed`,
    );
    return { status, previousStatus: current.status, audioMoved };
  }

  /** What the undo tells others once it is committed. */
  async announce(userId: number, bookId: number, { status, previousStatus, audioMoved }: UndoneRead): Promise<void> {
    if (audioMoved) {
      this.achievementEvents.emit(AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId, bookId });
      this.achievementEvents.emit(ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED, { userId, bookId });
    }
    if (status === previousStatus) return;
    // A book that falls back to an earlier finish was not finished now, and achievements would count it as if it were.
    if (status === 'reading' || status === 'rereading' || status === 'unread') {
      this.achievementEvents.emit(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, { userId, bookId, newStatus: status, previousStatus });
    }
    await this.statusService.projectToKobo(userId, [bookId], status);
  }

  /** The latest of these sessions that can have finished the read, or none. */
  private sessionThatFinished(
    read: ReadingAttemptRow,
    restart: ReadingAttemptRow | undefined,
    finishing: EarlierSession[],
    timeZone: string,
  ): EarlierSession | undefined {
    if (read.outcome !== 'completed' || read.endedOn === null || !isDerived(read)) return undefined;
    const endedOn = Date.parse(read.endedOn);
    const day = (at: Date) => Date.parse(toDateKeyInTimeZone(at, timeZone));
    const matching = finishing.filter(
      ({ attemptId, before }) =>
        // A book restarted on the day it finished leaves the finishing session filed under the restart, which was
        // opened only after that session began.
        (attemptId === null || attemptId === read.id || (attemptId === restart?.id && before.startedAt < restart.createdAt)) &&
        // Audiobookshelf can date a finish a day off the session that made it.
        day(before.startedAt) - DAY_MS <= endedOn &&
        endedOn <= day(before.endedAt) + DAY_MS &&
        // Closed before the session began, so something else finished it, such as the reader.
        read.updatedAt >= before.startedAt,
    );
    return matching.sort((a, b) => a.before.startedAt.getTime() - b.before.startedAt.getTime()).at(-1);
  }

  /** Whether a deleted session belonged to this open read, by its link or, with none, by date alone. */
  private wasOpenedBy(active: ReadingAttemptRow, reads: ReadingAttemptRow[], lowered: EarlierSession[], timeZone: string): boolean {
    const day = (at: Date) => toDateKeyInTimeZone(at, timeZone);
    const covers = (read: ReadingAttemptRow, { startedAt, endedAt }: EarlierSession['before']) =>
      (read.startedOn === null || read.startedOn <= day(endedAt)) &&
      (read.endedOn === null || (read.endedOn >= day(startedAt) && startedAt <= read.updatedAt));
    return lowered.some(
      ({ attemptId, before, after }) =>
        after === null &&
        (attemptId === active.id || (attemptId === null && covers(active, before) && !reads.some((read) => read !== active && covers(read, before)))),
    );
  }

  /** Shows the open read, else the finish that ended last, else the book as unread. */
  private async project(tx: AttemptTransaction, userId: number, bookId: number, active: ReadingAttemptRow | undefined): Promise<ReadStatus> {
    const shown = active ?? (await findLatestCompleted(tx, userId, bookId));
    let status: ReadStatus = shown ? 'read' : 'unread';
    if (active) status = (await this.repo.hasCompleted(tx, userId, bookId)) ? 'rereading' : 'reading';
    await this.repo.project(tx, userId, bookId, {
      status,
      source: 'auto',
      startedAt: dateToUtcDate(shown?.startedOn ?? null),
      finishedAt: dateToUtcDate(shown?.endedOn ?? null),
    });
    return status;
  }
}
