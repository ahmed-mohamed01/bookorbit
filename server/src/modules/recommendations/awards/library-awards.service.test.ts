import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES, type ContentFilterRules } from '@bookorbit/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import type { DiscoverOwnershipRepository, OwnershipCandidate } from '../discover-ownership.repository';
import { indexAwardMentions, type AwardMentionsService } from './award-mentions.service';
import { LibraryAwardsService } from './library-awards.service';

const reader = { id: 7, isSuperuser: false, permissions: [], contentFilters: EMPTY_CONTENT_FILTER_RULES } as unknown as RequestUser;

function candidate(bookId: number, title: string, authors: string[], subtitle: string | null = null): OwnershipCandidate {
  return { bookId, title, subtitle, authors, audibleId: null, isbn13: null, formats: ['m4b'] };
}

describe('LibraryAwardsService', () => {
  const lookup = indexAwardMentions([
    {
      awardId: 'hugo',
      year: 2026,
      books: [
        { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' },
        { title: 'Other Book', authors: ['Someone Else'], result: 'nominee' },
      ],
    },
    { awardId: 'world_fantasy', year: 2026, books: [{ title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'nominee' }] },
  ]);
  const mentions = { lookup: vi.fn<AwardMentionsService['lookup']>() };
  const repository = { candidates: vi.fn<DiscoverOwnershipRepository['candidates']>() };
  const libraries = { findAccessibleLibraryIds: vi.fn<(user: RequestUser) => Promise<number[]>>() };
  let service: LibraryAwardsService;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    mentions.lookup.mockResolvedValue(lookup);
    libraries.findAccessibleLibraryIds.mockResolvedValue([3, 1]);
    repository.candidates.mockResolvedValue([
      candidate(10, 'The Everlasting', ['Alix E Harrow']),
      candidate(11, 'The Everlasting (Dramatized Adaptation)', ['Alix E. Harrow']),
      candidate(12, 'A Different Book', ['Alix E. Harrow']),
    ]);
    service = new LibraryAwardsService(mentions as unknown as AwardMentionsService, repository as unknown as DiscoverOwnershipRepository, libraries);
  });

  afterEach(() => vi.restoreAllMocks());

  it("answers each visible award book with Discover's mentions, winners first, and leaves out other editions and books with none", async () => {
    expect(await service.get(reader)).toEqual({
      books: {
        10: [
          { awardId: 'hugo', title: 'Hugo Award', category: 'Best Novel', year: 2026, result: 'winner' },
          expect.objectContaining({ awardId: 'world_fantasy', year: 2026, result: 'nominee' }),
        ],
      },
    });
    expect(repository.candidates).toHaveBeenCalledWith(
      [
        { title: '', authors: ['Alix E. Harrow'], audibleId: null },
        { title: '', authors: ['Someone Else'], audibleId: null },
      ],
      [1, 3],
      EMPTY_CONTENT_FILTER_RULES,
    );
  });

  it('looks up award authors in bounded batches', async () => {
    const many = Array.from({ length: 1_001 }, (_, index) => ({ title: `Book ${index}`, authors: [`Author ${index}`], result: 'winner' as const }));
    mentions.lookup.mockResolvedValue(indexAwardMentions([{ awardId: 'hugo', year: 2020, books: many }]));
    repository.candidates.mockResolvedValue([]);
    await service.get(reader);
    expect(repository.candidates.mock.calls.map(([works]) => works.length)).toEqual([500, 500, 1]);
  });

  it('asks nothing of the library when the reader can open no library', async () => {
    libraries.findAccessibleLibraryIds.mockResolvedValue([]);
    expect(await service.get(reader)).toEqual({ books: {} });
    expect(repository.candidates).not.toHaveBeenCalled();
  });

  it('reuses an answer for the same reader, libraries and filters, and looks again when the filters change', async () => {
    await service.get(reader);
    await service.get(reader);
    expect(mentions.lookup).toHaveBeenCalledOnce();
    const filtered: ContentFilterRules = { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [5] };
    await service.get({ ...reader, contentFilters: filtered } as RequestUser);
    expect(mentions.lookup).toHaveBeenCalledTimes(2);
    expect(repository.candidates).toHaveBeenLastCalledWith(expect.any(Array), [1, 3], filtered);
  });

  it('reports a failed lookup as unavailable and does not keep it', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    repository.candidates.mockRejectedValueOnce(new Error('connection reset'));
    await expect(service.get(reader)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.library_awards] [fail] userId=7'));
    expect(await service.get(reader)).toMatchObject({ books: { 10: expect.any(Array) } });
  });

  it('reports a failure to read the reader’s libraries as unavailable too', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    libraries.findAccessibleLibraryIds.mockRejectedValueOnce(new Error('connection reset'));
    await expect(service.get(reader)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.library_awards] [fail] userId=7'));
  });
});
