import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SeriesMembershipRef } from '../../common/services/series-membership.service';
import { NameRuleSet } from '../name-rules/name-rule-set';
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

function setup(rules = new NameRuleSet([], new Set())) {
  const tx = {};
  const repo = {
    transaction: vi.fn((run: (executor: typeof tx) => Promise<boolean>) => run(tx)),
    lockChapterMetadata: vi.fn().mockResolvedValue(undefined),
    isChapterUnitBackfillDone: vi.fn().mockResolvedValue(false),
    markChapterUnitBackfillDone: vi.fn().mockResolvedValue(undefined),
    clearChapterUnitBackfillDone: vi.fn().mockResolvedValue(undefined),
    findChapterUnitBackfillBookIds: vi.fn().mockResolvedValue([]),
  };
  const bootstrap = { ready: Promise.resolve({}) };
  const memberships = {
    findByBookId: vi.fn().mockResolvedValue([]),
    replaceForBook: vi.fn().mockResolvedValue([]),
  };
  const identity = { normalizeName: vi.fn((name: string) => name.trim().toLowerCase() || null) };
  const service = new WebSerialsSeriesUnitService(
    repo as never,
    bootstrap as never,
    memberships as never,
    identity as never,
    { notify: vi.fn() } as never,
    { current: vi.fn(() => Promise.resolve(rules)) } as never,
  );
  return { service, repo, bootstrap, memberships, tx };
}

describe('WebSerialsSeriesUnitService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  describe('markChapter', () => {
    it('marks the series a remembered merge filed the chapter under', async () => {
      const { service, memberships } = setup(new NameRuleSet([{ kind: 'series', fromKey: 'saga', toNames: ['The Saga'] }], new Set()));
      memberships.findByBookId.mockResolvedValue([ref({ seriesId: 1, seriesName: 'The Saga', seriesIndex: '5' })]);

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(true);
    });

    it('marks the matching series a chapter and re-sends every other membership unchanged', async () => {
      const { service, repo, memberships, tx } = setup();
      memberships.findByBookId.mockResolvedValue([
        ref({ seriesId: 1, seriesName: 'Saga', seriesIndex: '5' }),
        ref({ seriesId: 2, seriesName: 'Saga Universe', seriesIndex: '12', unit: 'volume', displayOrder: 1 }),
      ]);

      await expect(service.markChapter(40, ' SAGA ')).resolves.toBe(true);

      expect(repo.transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
      expect(repo.lockChapterMetadata).toHaveBeenCalledExactlyOnceWith(40, tx);
      expect(repo.lockChapterMetadata).toHaveBeenCalledBefore(memberships.findByBookId);
      expect(memberships.findByBookId).toHaveBeenCalledExactlyOnceWith(40, tx);
      expect(memberships.replaceForBook).toHaveBeenCalledWith(
        40,
        [
          { seriesName: 'Saga', seriesIndex: '5', unit: 'chapter', volumeIndex: null },
          { seriesName: 'Saga Universe', seriesIndex: '12', unit: 'volume', volumeIndex: null },
        ],
        tx,
      );
      expect(repo.clearChapterUnitBackfillDone).not.toHaveBeenCalled();
    });

    it('writes nothing when no membership matches or it is already a chapter', async () => {
      const { service, memberships } = setup();
      memberships.findByBookId.mockResolvedValueOnce([ref({ seriesName: 'Other' })]);
      memberships.findByBookId.mockResolvedValueOnce([ref({ unit: 'chapter' })]);

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);
      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);

      expect(memberships.replaceForBook).not.toHaveBeenCalled();
    });

    it('preserves an explicit volume unit during duplicate recovery', async () => {
      const { service, memberships } = setup();
      memberships.findByBookId.mockResolvedValue([ref({ unit: 'volume' })]);

      await expect(service.markChapter(40, 'Saga', { onlyIfUnitUnset: true })).resolves.toBe(false);
      expect(memberships.replaceForBook).not.toHaveBeenCalled();
    });

    it('retries the whole transaction when the membership write fails', async () => {
      const { service, repo, memberships, tx } = setup();
      memberships.findByBookId.mockResolvedValue([ref({})]);
      memberships.replaceForBook.mockRejectedValueOnce(new Error('deadlock detected')).mockRejectedValueOnce(new Error('deadlock detected'));

      await expect(service.markChapter(40, 'Saga', { onlyIfUnitUnset: true })).resolves.toBe(true);
      expect(repo.transaction).toHaveBeenCalledTimes(3);
      expect(repo.lockChapterMetadata.mock.calls).toEqual([
        [40, tx],
        [40, tx],
        [40, tx],
      ]);
      expect(repo.clearChapterUnitBackfillDone).not.toHaveBeenCalled();
    });

    it('logs and swallows a failed write, since the book is already filed', async () => {
      const { service, repo, memberships } = setup();
      memberships.findByBookId.mockResolvedValue([ref({})]);
      memberships.replaceForBook.mockRejectedValue(new Error('db down'));

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);
      expect(repo.transaction).toHaveBeenCalledTimes(3);
      expect(repo.clearChapterUnitBackfillDone).toHaveBeenCalledOnce();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[web_serials\.mark_chapter\] \[fail\] bookId=40 durationMs=\d+ /));
    });

    it('retries a failed backfill flag clear before the next mark and clears the pending retry on success', async () => {
      const { service, repo, memberships, tx } = setup();
      const down = new Error('db down');
      repo.transaction.mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockRejectedValueOnce(down);
      repo.clearChapterUnitBackfillDone.mockRejectedValueOnce(down);

      await expect(service.markChapter(40, 'Saga')).resolves.toBe(false);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('could not clear chapter backfill flag'));

      repo.clearChapterUnitBackfillDone.mockClear();
      memberships.findByBookId.mockResolvedValue([ref({})]);
      await expect(service.markChapter(41, 'Saga')).resolves.toBe(true);
      expect(repo.clearChapterUnitBackfillDone).toHaveBeenCalledBefore(memberships.findByBookId);
      expect(memberships.findByBookId).toHaveBeenCalledExactlyOnceWith(41, tx);
      await expect(service.markChapter(42, 'Saga')).resolves.toBe(true);
      expect(repo.clearChapterUnitBackfillDone).toHaveBeenCalledOnce();
    });
  });

  describe('backfill', () => {
    it('waits for bootstrap and skips the candidate query when the flag is set', async () => {
      const { service, repo, bootstrap } = setup();
      let releaseBootstrap!: () => void;
      bootstrap.ready = new Promise<void>((resolve) => {
        releaseBootstrap = resolve;
      });
      repo.isChapterUnitBackfillDone.mockResolvedValue(true);

      const result = service.backfill();
      expect(repo.isChapterUnitBackfillDone).not.toHaveBeenCalled();
      releaseBootstrap();

      await expect(result).resolves.toBe('nothing_to_do');
      expect(repo.isChapterUnitBackfillDone).toHaveBeenCalledOnce();
      expect(repo.findChapterUnitBackfillBookIds).not.toHaveBeenCalled();
      expect(repo.markChapterUnitBackfillDone).not.toHaveBeenCalled();
    });

    it('does nothing and logs nothing once no chapter EPUB is left unclassified', async () => {
      const { service, repo, memberships } = setup();

      await expect(service.backfill()).resolves.toBe('nothing_to_do');

      expect(repo.findChapterUnitBackfillBookIds).toHaveBeenCalledTimes(1);
      expect(repo.markChapterUnitBackfillDone).toHaveBeenCalledOnce();
      expect(memberships.replaceForBook).not.toHaveBeenCalled();
      expect(Logger.prototype.log).not.toHaveBeenCalled();
    });

    it('walks keyset batches and marks each book primary series a chapter', async () => {
      const { service, repo, memberships, tx } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValueOnce([3, 7]).mockResolvedValueOnce([9]).mockResolvedValueOnce([]);
      memberships.findByBookId.mockImplementation((id: number) => Promise.resolve([ref({ seriesId: id, seriesName: `S${id}` })]));

      await expect(service.backfill()).resolves.toBe('done');

      expect(repo.findChapterUnitBackfillBookIds.mock.calls).toEqual([
        [0, 200],
        [7, 200],
        [9, 200],
      ]);
      expect(memberships.findByBookId.mock.calls).toEqual([
        [3, tx],
        [7, tx],
        [9, tx],
      ]);
      expect(repo.markChapterUnitBackfillDone).toHaveBeenCalledOnce();
      expect(memberships.replaceForBook).toHaveBeenCalledTimes(3);
      expect(memberships.replaceForBook).toHaveBeenCalledWith(9, [{ seriesName: 'S9', seriesIndex: '1', unit: 'chapter', volumeIndex: null }], tx);
      expect(Logger.prototype.log).toHaveBeenCalledWith(expect.stringContaining('booksChecked=3 booksUpdated=3 completed=true'));
    });

    it('keeps the flag cleared if an import fails while completion is being saved', async () => {
      const { service, repo } = setup();
      repo.transaction.mockRejectedValue(new Error('mark failed'));
      repo.markChapterUnitBackfillDone.mockImplementation(async () => {
        await service.markChapter(40, 'Saga');
      });

      await expect(service.backfill()).resolves.toBe('nothing_to_do');

      expect(repo.clearChapterUnitBackfillDone).toHaveBeenCalledTimes(2);
    });

    it('reports a failure with a fail log instead of throwing', async () => {
      const { service, repo } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValueOnce([3]).mockRejectedValueOnce(new Error('db down'));

      await expect(service.backfill()).resolves.toBe('failed');
      expect(repo.markChapterUnitBackfillDone).not.toHaveBeenCalled();
      expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('[web_serials.chapter_unit_backfill] [fail]'));
    });

    it('stops on shutdown without setting the flag', async () => {
      const { service, repo, memberships } = setup();
      repo.findChapterUnitBackfillBookIds.mockResolvedValue([3, 7]);
      memberships.findByBookId.mockImplementation(() => {
        service.onModuleDestroy();
        return Promise.resolve([ref({})]);
      });

      await expect(service.backfill()).resolves.toBe('interrupted');
      expect(repo.findChapterUnitBackfillBookIds).toHaveBeenCalledTimes(1);
      expect(memberships.findByBookId).toHaveBeenCalledTimes(1);
      expect(repo.markChapterUnitBackfillDone).not.toHaveBeenCalled();
    });
  });
});
