import { BadRequestException, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeAttemptHistory } from '../../../test/helpers/audiobookshelf-reading-attempt.fake';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { AchievementEventsService, ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED } from '../achievement/achievement-events.service';
import { AudiobookshelfReadingAttemptService } from './audiobookshelf-reading-attempt.service';
import { ReadingAttemptEventsService } from './reading-attempt-events.service';
import { ReadingAttemptRepository } from './reading-attempt.repository';
import { ReadingAttemptService } from './reading-attempt.service';
import { KoboStatusProjectionRepository } from './kobo-status-projection.repository';
import { UserBookStatusRepository } from './user-book-status.repository';
import { UserBookStatusService } from './user-book-status.service';

vi.mock('./reading-attempt-history.queries');

const attemptMetadata = {
  rating: null,
  bookTitleSnapshot: null,
  bookAuthorsSnapshot: null,
  bookFormatSnapshot: null,
  bookPageCountSnapshot: null,
  bookLibraryIdSnapshot: null,
  bookRemovedAt: null,
};

describe('AudiobookshelfReadingAttemptService', () => {
  let fake: ReturnType<typeof makeFakeAttemptHistory>;
  let service: AudiobookshelfReadingAttemptService;
  let readingAttempts: ReadingAttemptService;
  const emit = vi.fn();
  const notify = vi.fn();
  const projectKoboStatus = vi.fn();

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    fake = makeFakeAttemptHistory();
    emit.mockReset();
    notify.mockReset();
    projectKoboStatus.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        AudiobookshelfReadingAttemptService,
        ReadingAttemptService,
        ReadingAttemptEventsService,
        { provide: BookChangesService, useValue: { notify } },
        { provide: ReadingAttemptRepository, useValue: fake.repo },
        { provide: AchievementEventsService, useValue: { emit } },
        UserBookStatusService,
        { provide: UserBookStatusRepository, useValue: {} },
        { provide: KoboStatusProjectionRepository, useValue: { isEnabled: vi.fn().mockResolvedValue(true), project: projectKoboStatus } },
      ],
    }).compile();
    service = module.get(AudiobookshelfReadingAttemptService);
    readingAttempts = module.get(ReadingAttemptService);
  });

  describe('importUnlinkedRead', () => {
    it('adopts an existing active attempt silently for an in-progress import', async () => {
      const active = await fake.repo.createActive({}, { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2026-01-01', origin: 'kobo' });

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-05', endedOn: null });

      expect(fake.rows).toHaveLength(1);
      expect(active).toMatchObject({ startedOn: '2026-01-01', origin: 'kobo', outcome: null });
      expect(notify).not.toHaveBeenCalled();
    });

    it('opens a new active attempt with no external identity when none exists', async () => {
      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-05', endedOn: null });

      expect(fake.rows).toHaveLength(1);
      expect(notify).toHaveBeenCalledExactlyOnceWith({ userId: 1 });
      expect(fake.rows[0]).toMatchObject({
        startedOn: '2026-01-05',
        endedOn: null,
        outcome: null,
        origin: 'audiobookshelf',
        externalProvider: null,
        externalId: null,
      });
    });

    it('does not resurrect a soft-deleted in-progress ABS import', async () => {
      const row = await fake.repo.create(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2026-01-01', endedOn: null, outcome: null, origin: 'audiobookshelf' },
      );
      row.deletedAt = new Date();

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-05', endedOn: null });

      expect(fake.rows).toHaveLength(1);
      expect(row.deletedAt).not.toBeNull();
    });

    it('dedupes a finished import already recorded for this origin and finish date', async () => {
      await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-01',
          endedOn: '2026-01-10',
          outcome: 'completed',
          origin: 'audiobookshelf',
        },
      );

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-05', endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-01', endedOn: '2026-01-10' });
    });

    it('does not resurrect a soft-deleted finished ABS tombstone with the same finish date', async () => {
      const row = await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-01',
          endedOn: '2026-01-10',
          outcome: 'completed',
          origin: 'audiobookshelf',
        },
      );
      row.deletedAt = new Date();

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-01', endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(row.deletedAt).not.toBeNull();
    });

    it('backfills a missing startedOn on a deduped finished import', async () => {
      await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: null,
          endedOn: '2026-01-10',
          outcome: 'completed',
          origin: 'audiobookshelf',
        },
      );

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-02', endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ startedOn: '2026-01-02', endedOn: '2026-01-10' });
    });

    it('closes an active attempt whose start date is on or before the ABS finish date', async () => {
      const active = await fake.repo.createActive(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2026-01-01', origin: 'audiobookshelf' },
      );

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: null, endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(active).toMatchObject({ startedOn: '2026-01-01', endedOn: '2026-01-10', outcome: 'completed' });
    });

    it('keeps a Hardcover-stamped active attempt identity when closing it from an ABS finish', async () => {
      const active = await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: '2026-01-01',
          endedOn: null,
          outcome: null,
          origin: 'hardcover',
          externalProvider: 'hardcover',
          externalId: '99',
        },
      );

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: null, endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(active).toMatchObject({
        endedOn: '2026-01-10',
        outcome: 'completed',
        externalProvider: 'hardcover',
        externalId: '99',
      });
    });

    it('creates a separate completed attempt when the active attempt started after the ABS finish date', async () => {
      const active = await fake.repo.createActive(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2026-02-01', origin: 'audiobookshelf' },
      );

      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-01', endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(2);
      expect(active).toMatchObject({ startedOn: '2026-02-01', endedOn: null, outcome: null });
      expect(fake.rows[1]).toMatchObject({
        startedOn: '2026-01-01',
        endedOn: '2026-01-10',
        outcome: 'completed',
        origin: 'audiobookshelf',
        externalProvider: null,
        externalId: null,
      });
    });

    it('creates a completed attempt with no external identity when no active attempt exists', async () => {
      await service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-01', endedOn: '2026-01-10' });

      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({
        startedOn: '2026-01-01',
        endedOn: '2026-01-10',
        outcome: 'completed',
        origin: 'audiobookshelf',
        externalProvider: null,
        externalId: null,
      });
    });
  });

  describe('recent finish catch-up', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-13T18:00:00Z'));
    });
    const today = () => new Date().toISOString().slice(0, 10);
    async function finish(hours = 2, endedOn = today()) {
      const row = await fake.repo.create(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2023-01-01', endedOn, outcome: 'completed', origin: 'audiobookshelf' },
      );
      row.updatedAt = new Date(Date.now() - hours * 3600000);
      fake.sessionStarts.push({ userId: 1, bookId: 10, startedAt: new Date() });
      return row;
    }
    it('reopens an ABS in-progress import and projects reading', async () => {
      const row = await finish();
      await expect(
        service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: today(), endedOn: null, occurredOn: today() }),
      ).resolves.toBe('reopened');
      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ id: row.id, outcome: null });
      expect(fake.projections.at(-1)).toMatchObject({ status: 'reading', source: 'auto', finishedAt: null });
    });
    it('uses the reader timezone for the recent finish date cutoff', async () => {
      vi.setSystemTime(new Date('2026-11-13T01:00:00Z'));
      const row = await finish(2, '2026-11-11');
      await expect(
        service.importUnlinkedRead(1, 10, {
          origin: 'audiobookshelf',
          startedOn: null,
          endedOn: null,
          occurredOn: today(),
          timeZone: 'America/Los_Angeles',
        }),
      ).resolves.toBe('reopened');
      expect(fake.rows).toHaveLength(1);
      expect(fake.rows[0]).toMatchObject({ id: row.id, outcome: null });
    });
  });

  describe('a finish heard again', () => {
    // The fake stamps every row it writes at 2026-07-12T12:00Z, so that is when this read closed.
    const finishedRead = () =>
      fake.repo.create(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: '2025-05-29', endedOn: '2026-07-12', outcome: 'completed', origin: 'audiobookshelf' },
      );
    const push = (progress: number, strongRereadEvidence: boolean, occurredOn = '2026-07-12') =>
      readingAttempts.recordActivity({
        userId: 1,
        bookId: 10,
        occurredOn,
        origin: 'bookorbit',
        progress,
        readingThreshold: 5,
        finishThreshold: 98,
        strongRereadEvidence,
        meaningfulActivity: false,
      });
    const absInProgress = (occurredOn = '2026-07-12') =>
      service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2025-05-29', endedOn: null, occurredOn });

    it('opens no read when Audiobookshelf un-finishes the book the day it finished', async () => {
      await finishedRead();

      for (let i = 0; i < 5; i++) {
        await expect(absInProgress()).resolves.toBe('repeat');
        await push(100, false);
      }

      expect(fake.rows).toHaveLength(1);
    });

    it('reopens the same read once something was read after the finish', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-12T18:00:00Z'));
      await finishedRead();
      fake.sessionStarts.push({ userId: 1, bookId: 10, startedAt: new Date('2026-07-12T15:00:00.000Z') });

      await expect(push(5, true)).resolves.toMatchObject({ status: 'reading' });
      await expect(absInProgress()).resolves.toBe('imported');
      expect(fake.rows).toHaveLength(1);
    });

    it('imports an older Audiobookshelf finish before a later BookOrbit read', async () => {
      await fake.repo.create(
        {},
        { ...attemptMetadata, userId: 1, bookId: 10, startedOn: null, endedOn: '2025-06-10', outcome: 'completed', origin: 'bookorbit' },
      );
      await expect(service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: null, endedOn: '2023-03-01' })).resolves.toBe('imported');
      expect(fake.rows).toHaveLength(2);
      expect(fake.rows[1]).toMatchObject({ endedOn: '2023-03-01', outcome: 'completed', origin: 'audiobookshelf' });
    });

    it('ignores an Audiobookshelf finish already recorded by BookOrbit on the same day', async () => {
      await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: '2026-07-01',
          endedOn: '2026-07-12',
          outcome: 'completed',
          origin: 'bookorbit',
        },
      );

      await expect(service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: null, endedOn: '2026-07-12' })).resolves.toBe('repeat');
      expect(fake.rows).toHaveLength(1);
    });

    it('imports an Audiobookshelf finish on a later day than the BookOrbit finish', async () => {
      await fake.repo.create(
        {},
        {
          ...attemptMetadata,
          userId: 1,
          bookId: 10,
          startedOn: '2026-07-01',
          endedOn: '2026-07-12',
          outcome: 'completed',
          origin: 'bookorbit',
        },
      );

      await expect(service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: null, endedOn: '2026-07-13' })).resolves.toBe('imported');
      expect(fake.rows).toHaveLength(2);
    });
  });

  it('validates dates before taking the book lock', async () => {
    await expect(
      service.importUnlinkedRead(1, 10, { origin: 'audiobookshelf', startedOn: '2026-01-05', endedOn: '2026-01-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fake.repo.bookTransaction).not.toHaveBeenCalled();
  });

  describe('notifyAutoStatusChanged', () => {
    it('emits the status change and projects it to Kobo', async () => {
      await service.notifyAutoStatusChanged(1, 10, 'rereading', 'read');

      expect(emit).toHaveBeenCalledExactlyOnceWith(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
        userId: 1,
        bookId: 10,
        newStatus: 'rereading',
        previousStatus: 'read',
      });
      expect(projectKoboStatus).toHaveBeenCalledExactlyOnceWith(1, [10], 'rereading');
    });

    it('warns and resolves when Kobo projection fails', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      projectKoboStatus.mockRejectedValueOnce(new Error('deadlock'));

      await expect(service.notifyAutoStatusChanged(1, 10, 'reading', 'read')).resolves.toBeUndefined();

      expect(emit).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
          /\[user_book_status\.kobo_projection\] \[fail\] userId=1 count=1 status=reading durationMs=\d+ errorClass=Error error="deadlock" - kobo status projection failed/,
        ),
      );
    });

    it('does nothing when the status is unchanged', async () => {
      await service.notifyAutoStatusChanged(1, 10, 'reading', 'reading');

      expect(emit).not.toHaveBeenCalled();
      expect(projectKoboStatus).not.toHaveBeenCalled();
    });
  });
});
