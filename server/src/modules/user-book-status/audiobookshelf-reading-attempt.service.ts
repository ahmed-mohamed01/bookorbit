import { Injectable } from '@nestjs/common';
import type { ReadStatus } from '@bookorbit/types';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { AchievementEventsService, ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED } from '../achievement/achievement-events.service';
import { ReadingAttemptEventsService } from './reading-attempt-events.service';
import * as history from './reading-attempt-history.queries';
import { isRecentFinish, repeatsLatestFinish } from './reading-attempt-reopen';
import { ReadingAttemptRepository } from './reading-attempt.repository';
import { dateToUtcDate, ReadingAttemptService } from './reading-attempt.service';
import { UserBookStatusService } from './user-book-status.service';

@Injectable()
export class AudiobookshelfReadingAttemptService {
  constructor(
    private readonly repo: ReadingAttemptRepository,
    private readonly events: ReadingAttemptEventsService,
    private readonly attempts: ReadingAttemptService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly statusService: UserBookStatusService,
    private readonly bookChanges: BookChangesService,
  ) {}

  /**
   * ABS imports never touch external_provider/external_id: that slot is Hardcover's link target
   * (see hardcover.repository.ts linkReadingAttempt), and stamping it from ABS made every
   * ABS-touched book fail Hardcover sync with a read_link_conflict. Provenance comes from `origin`
   * alone; dedupe keys on origin + endedOn instead of an external id, including soft-deleted rows
   * so a user-deleted import stays deleted instead of resurrecting on the next sync.
   */
  async importUnlinkedRead(
    userId: number,
    bookId: number,
    input: { origin: 'audiobookshelf'; startedOn: string | null; endedOn: string | null; occurredOn?: string; timeZone?: string; undoneAt?: number },
  ): Promise<'imported' | 'repeat' | 'reopened'> {
    this.attempts.validateDates(input.startedOn, input.endedOn);
    let changed = false;
    const result = await this.repo.bookTransaction(userId, bookId, async (tx): Promise<'imported' | 'repeat' | 'reopened'> => {
      if (input.endedOn === null) {
        const active = await this.repo.findActive(tx, userId, bookId);
        if (active) return 'imported';
        const deletedActive = await history.findDeletedActiveByOrigin(tx, userId, bookId, input.origin);
        // A read taken away with its sessions does not stand in the way of listening done since.
        if (deletedActive?.deletedAt && deletedActive.deletedAt.getTime() > (input.undoneAt ?? 0)) return 'imported';
        // Audiobookshelf un-finishes a book whenever a position short of the end reaches it, keeping the
        // original start, so a finished book that bounces off its end reads as in progress again.
        if (input.occurredOn && (await repeatsLatestFinish(history, tx, userId, bookId, input.occurredOn))) return 'repeat';
        const latest = await this.repo.findLatest(tx, userId, bookId);
        if ((await this.repo.hasCompleted(tx, userId, bookId)) && isRecentFinish(latest, new Date(), input.timeZone)) {
          const reopened = await this.repo.update(tx, userId, bookId, latest.id, { endedOn: null, outcome: null });
          await this.repo.project(tx, userId, bookId, {
            status: (await this.repo.hasCompleted(tx, userId, bookId)) ? 'rereading' : 'reading',
            source: 'auto',
            startedAt: dateToUtcDate(reopened.startedOn),
            finishedAt: null,
          });
          return 'reopened';
        }
        changed = true;
        await this.repo.createActive(tx, {
          userId,
          bookId,
          startedOn: input.startedOn,
          origin: input.origin,
        });
        return 'imported';
      }

      const existing = await history.findByOriginAndEndedOn(tx, userId, bookId, input.origin, input.endedOn);
      // A finish taken back does not stand in the way of a later one on the same day.
      if (existing && (existing.deletedAt === null || existing.deletedAt.getTime() > (input.undoneAt ?? 0))) {
        if (existing.deletedAt) return 'imported';
        if (existing.startedOn === null && input.startedOn !== null) {
          changed = true;
          await this.repo.update(tx, userId, bookId, existing.id, { startedOn: input.startedOn });
        }
        return 'imported';
      }

      // A newer-than-the-finish active attempt belongs to a later read; leave it running and record
      // the ABS finish as a separate completed attempt instead of force-closing it with an earlier
      // date, which used to violate reading_attempts_end_after_start_chk.
      const active = await this.repo.findActive(tx, userId, bookId);
      if (active && (active.startedOn === null || active.startedOn <= input.endedOn)) {
        changed = true;
        await this.repo.update(tx, userId, bookId, active.id, {
          ...(active.startedOn === null && input.startedOn !== null ? { startedOn: input.startedOn } : {}),
          endedOn: input.endedOn,
          outcome: 'completed',
        });
        return 'imported';
      }

      if (await repeatsLatestFinish(history, tx, userId, bookId, input.endedOn, true)) return 'repeat';

      changed = true;
      await this.repo.create(tx, {
        userId,
        bookId,
        startedOn: input.startedOn,
        endedOn: input.endedOn,
        outcome: 'completed',
        origin: input.origin,
      });
      return 'imported';
    });
    if (result === 'reopened') this.events.notifyChanged(userId);
    else if (changed) this.bookChanges.notify({ userId });
    return result;
  }

  /**
   * What a status change through updateManual tells others (achievements and integrations, Kobo), for
   * an Audiobookshelf import that reopened a recent read and so changed the status without it.
   */
  async notifyAutoStatusChanged(userId: number, bookId: number, status: ReadStatus, previousStatus: ReadStatus | null): Promise<void> {
    if (status === previousStatus) return;
    this.achievementEvents.emit(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
      userId,
      bookId,
      newStatus: status,
      previousStatus,
    });
    await this.statusService.projectToKobo(userId, [bookId], status);
  }
}
