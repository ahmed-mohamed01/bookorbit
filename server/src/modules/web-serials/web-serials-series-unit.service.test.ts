import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SeriesMembershipRef } from '../../common/services/series-membership.service';
import { WebSerialsSeriesUnitService } from './web-serials-series-unit.service';

vi.mock('./web-serials.repository', () => ({ WebSerialsRepository: class {} }));
vi.mock('./web-serials-schema-bootstrap.service', () => ({ WebSerialsSchemaBootstrapService: class {} }));

function ref(overrides: Partial<SeriesMembershipRef>): SeriesMembershipRef {
  return {
    seriesId: 1,
    seriesName: 'Saga',
    seriesIndex: '1',
    unit: null,
    volumeIndex: null,
    displayOrder: 0,
    expectedBookCount: null,
    ...overrides,
  };
}

function setup() {
  const repo = { findChapterUnitBackfillBookIds: vi.fn().mockResolvedValue([]) };
  const bootstrap = { ready: Promise.resolve({}) };
  const memberships = {
    findByBookId: vi.fn().mockResolvedValue([]),
    findByBookIds: vi.fn().mockResolvedValue(new Map()),
    replaceForBook: vi.fn().mockResolvedValue([]),
  };
  const identity = { normalizeName: vi.fn((name: string) => name.trim().toLowerCase() || null) };
  const service = new WebSerialsSeriesUnitService(repo as never, bootstrap as never, memberships as never, identity as never);
  return { service, repo, memberships };
}

describe('WebSerialsSeriesUnitService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  describe('markChapter', () => {
    it('marks the matching series a chapter and re-sends every other membership unchanged', async () => {
      const { service, memberships } = setup();
      memberships.findByBookId.mockResolvedValue([
        ref({ seriesId: 1, seriesName: 'Saga', seriesIndex: '5' }),
        ref({ seriesId: 2, seriesName: 'Saga Universe', seriesIndex: '12', unit: 'volume', displayOrder: 1 }),
      ]);

      await expect(service.markChapter(40, ' SAGA ')).resolves.toBe(true);

      expect(memberships.replaceForBook).toHaveBeenCalledWith(40, [
        { seriesName: 'Saga', seriesIndex: '5', unit: 'chapter', volumeIndex: null },
        { seriesName: 'Saga Universe', seriesIndex: '12', unit: 'volume', volumeIndex: null },
      ]);
    });

    it('writes nothing when no membership matches or it is already a chapter', async () => {
      const { service, memberships } = setup();
      memberships.findByBookId.mockResolvedValueOnce([ref({ seriesName: 'Other' })]);
      memberships.findByBookId.mockResolvedValueOnce([ref({ unit: 'chapter' })]);

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);
      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);

      expect(memberships.replaceForBook).not.toHaveBeenCalled();
    });

    it('logs and swallows a failed write, since the book is already filed', async () => {
      const { service, memberships } = setup();
      memberships.findByBookId.mockResolvedValue([ref({})]);
      memberships.replaceForBook.mockRejectedValue(new Error('db down'));

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[web_serials\.mark_chapter\] \[fail\] bookId=40 durationMs=\d+ /));
    });
  });

  describe('backfill', () => {
    it('does nothing and logs nothing once no chapter EPUB is left unclassified', async () => {
      const { service, repo, memberships } = setup();

      await expect(service.backfill()).resolves.toBe('nothing_to_do');

      expect(repo.findChapterUnitBackfillBookIds).toHaveBeenCalledTimes(1);
      expect(memberships.replaceForBook).not.toHaveBeenCalled();
      expect(Logger.prototype.log).not.toHaveBeenCalled();
    });

    it('walks keyset batches and marks each book primary series a chapter', async () => {
      const { service, repo, memberships } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValueOnce([3, 7]).mockResolvedValueOnce([9]).mockResolvedValueOnce([]);
      memberships.findByBookIds.mockImplementation((ids: number[]) =>
        Promise.resolve(new Map(ids.map((id) => [id, [ref({ seriesId: id, seriesName: `S${id}` })]]))),
      );

      await expect(service.backfill()).resolves.toBe('done');

      expect(repo.findChapterUnitBackfillBookIds.mock.calls).toEqual([
        [0, 200],
        [7, 200],
        [9, 200],
      ]);
      expect(memberships.findByBookIds).toHaveBeenCalledTimes(2);
      expect(memberships.replaceForBook).toHaveBeenCalledTimes(3);
      expect(memberships.replaceForBook).toHaveBeenCalledWith(9, [{ seriesName: 'S9', seriesIndex: '1', unit: 'chapter', volumeIndex: null }]);
      expect(Logger.prototype.log).toHaveBeenCalledWith(expect.stringContaining('booksChecked=3 booksUpdated=3 completed=true'));
    });

    it('reports a failure with a fail log instead of throwing', async () => {
      const { service, repo } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValueOnce([3]).mockRejectedValueOnce(new Error('db down'));

      await expect(service.backfill()).resolves.toBe('failed');
      expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('[web_serials.chapter_unit_backfill] [fail]'));
    });

    it('stops between batches on shutdown, leaving the rest for the next boot', async () => {
      const { service, repo } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValue([3]);
      service.onModuleDestroy();

      await expect(service.backfill()).resolves.toBe('interrupted');
      expect(repo.findChapterUnitBackfillBookIds).toHaveBeenCalledTimes(1);
    });
  });
});
