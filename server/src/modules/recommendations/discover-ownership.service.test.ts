import { Logger } from '@nestjs/common';
import { EMPTY_CONTENT_FILTER_RULES, Permission, type BookRequestAvailability, type BookRequestAvailabilityQuery } from '@bookorbit/types';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { PermissionService } from '../../common/services/permission.service';
import type { RequestUser } from '../../common/types/request-user';
import { DiscoverOwnershipRepository } from './discover-ownership.repository';
import { DiscoverOwnershipService } from './discover-ownership.service';
import type { BuiltItem } from './pipeline/pick-scoring';

const unowned = { ownedBookId: null, requestId: null, requestStatus: null };
const unavailable = { ownedBookId: null, existingRequestId: null, existingRequestStatus: null, alreadySubscribed: false };

const viewer = {
  id: 42,
  isSuperuser: false,
  permissions: [Permission.BookRequestAccess],
  contentFilters: EMPTY_CONTENT_FILTER_RULES,
} as RequestUser;

const item: BuiltItem = {
  workKey: 'legion',
  title: 'We Are Legion',
  subtitle: null,
  authors: ['Dennis E. Taylor'],
  audibleId: 'B012345678',
  isbn13: null,
  seriesName: null,
  seriesIndex: null,
  coverUrl: null,
  year: null,
  description: null,
  language: null,
  reason: { kind: 'seeds', seedTitle: 'Seed', otherSeedCount: 0 },
};

const owned = { bookId: 7, title: 'Another edition', subtitle: null, isbn13: null, authors: [], audibleId: ' b012345678 ', formats: ['epub', 'm4b'] };

function setup(rows: unknown[] = []) {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows });
  const findAccessibleLibraryIds = vi.fn<(user: RequestUser) => Promise<number[]>>().mockResolvedValue([17, 23]);
  const checkAvailability = vi
    .fn<(items: BookRequestAvailabilityQuery[], user: RequestUser) => Promise<BookRequestAvailability[]>>()
    .mockImplementation((items) => Promise.resolve(items.map(() => unavailable)));
  const repository = new DiscoverOwnershipRepository(drizzle({ client: { query } as never }));
  const service = new DiscoverOwnershipService(repository, { findAccessibleLibraryIds }, { checkAvailability }, new PermissionService());
  return { service, query, findAccessibleLibraryIds, checkAvailability };
}

describe('DiscoverOwnershipService', () => {
  const work = { title: 'We Are Legion', authors: ['Dennis E. Taylor'], audibleId: null };
  const copy = { ...owned, title: work.title, authors: work.authors, audibleId: null, formats: [null] };

  it.each([
    ['hides a book whose only copies this reader may not open', [[], [copy]], true],
    ['does not hide a book in no library', [[], []], false],
    ['does not hide a book this reader may open', [[copy]], false],
  ])('%s', async (_, answers, hidden) => {
    const { service, query } = setup();
    for (const rows of answers) query.mockResolvedValueOnce({ rows });
    expect(await service.hiddenWorks([work], viewer)).toEqual(hidden ? [work] : []);
    expect(query).toHaveBeenCalledTimes(answers.length);
    const [permitted, everywhere] = query.mock.calls.map(([{ text }]) => text);
    expect(permitted).toContain('"books"."library_id" in');
    expect(permitted).not.toContain('"books"."status"');
    if (everywhere) expect(everywhere).not.toContain('"books"."library_id" in');
  });

  it('matches an owned book by Audible ID in another case', async () => {
    const { service, query } = setup([owned]);
    const [pick] = await service.annotate([item], viewer);
    expect(pick.ebook.ownedBookId).toBe(7);
    expect(pick.audiobook.ownedBookId).toBe(7);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0].text).toContain('upper(trim("book_metadata"."audible_id"))');
    expect(query.mock.calls[0][1]).toContain('B012345678');
  });

  it('matches We Are Legion against We Are Legion (We Are Bob) by a shared author', async () => {
    const { service, query } = setup([
      { ...owned, bookId: 3, title: 'We Are Legion (We Are Bob)', authors: ['Someone Else'], audibleId: null },
      { ...owned, title: 'We Are Legion (We Are Bob)', authors: ['Dennis E Taylor'], audibleId: null },
    ]);
    const [pick] = await service.annotate([item], viewer);
    expect(pick.ebook.ownedBookId).toBe(7);
    expect(query.mock.calls[0][1]).toContain('Dennis E. Taylor');
  });

  it('folds the wanted author names and the stored ones with the same SQL, so any script agrees', async () => {
    const { service, query } = setup([{ ...owned, title: 'गोदान', authors: ['प्रेमचंद'], audibleId: null }]);
    const [pick] = await service.annotate([{ ...item, title: 'गोदान', authors: ['प्रेमचंद', '?'], audibleId: null }], viewer);
    expect(pick.ebook.ownedBookId).toBe(7);
    const [{ text }, params] = query.mock.calls[0];
    const fold = (value: string) => `regexp_replace(lower(normalize(${value}, NFKD)), '[^[:alnum:]]', '', 'g')`;
    const position = params.indexOf('प्रेमचंद') + 1;
    expect(position).toBeGreaterThan(0);
    expect(text).toContain(`${fold('"authors"."name"')} in (${fold(`$${position}::text`)})`);
    expect(params).not.toContain('?');
  });

  it.each([
    { title: 'We Are Legion (Dramatized Adaptation)' },
    { title: 'We Are Legion (Part 1 of 2)' },
    { title: 'We Are Legion: The Graphic Novel' },
    { title: 'We Are Legion', subtitle: 'Study Guide' },
  ])('does not take $title $subtitle for the book, unless that is what was picked', async (edition) => {
    const { service } = setup([{ ...owned, authors: item.authors, audibleId: null, ...edition }]);
    const [pick, same] = await service.annotate([item, { ...item, ...edition }], viewer);
    expect(pick).toMatchObject({ ebook: unowned, audiobook: unowned });
    expect(same.ebook.ownedBookId).toBe(7);
  });

  it('does not take another numbered volume for the book', async () => {
    const { service } = setup([{ ...owned, title: 'Saga (Volume 1)', authors: item.authors, audibleId: null }]);
    const picks = await service.annotate(
      ['Saga (Volume 2)', 'Saga (Volume 1)'].map((title) => ({ ...item, title })),
      viewer,
    );
    expect(picks.map(({ ebook }) => ebook.ownedBookId)).toEqual([null, 7]);
  });

  it('opens a list entry named after a series at the first book of it the reader has, by series and author', async () => {
    const book = (bookId: number, title: string, seriesIndex: string, author = 'Will Wight') => ({
      bookId,
      title,
      subtitle: null,
      seriesName: 'Cradle',
      seriesIndex,
      isbn13: null,
      authors: [author],
      audibleId: null,
      formats: ['m4b'],
    });
    const cradle = { ...item, workKey: 'cradle', title: 'Cradle', authors: ['Will Wight'], audibleId: null, seriesName: 'Cradle', seriesIndex: '1' };
    const { service } = setup([
      book(32, 'Blackflame', '3'),
      book(29, 'Unsouled', '1'),
      book(30, 'Soulsmith', '2'),
      book(40, 'Cradle Song', '1', 'Someone Else'),
    ]);
    const select = vi.fn((items) => Promise.resolve(items));
    const [entry] = await service.annotate([cradle], viewer, select);
    expect(entry.audiobook.ownedBookId).toBe(29);
    expect(select.mock.calls[0][0][0].seriesBookIds).toEqual([29, 30, 32]);
    expect(entry).not.toHaveProperty('seriesBookIds');
  });

  it('keeps a series-named entry requestable when the reader only has a later volume, and still checks it for read', async () => {
    const later = {
      bookId: 30,
      title: 'Dune Messiah',
      subtitle: null,
      seriesName: 'Dune',
      seriesIndex: '2',
      isbn13: null,
      authors: ['Frank Herbert'],
      audibleId: null,
      formats: ['m4b'],
    };
    const { service } = setup([later]);
    const dune = { ...item, workKey: 'dune', title: 'Dune', authors: ['Frank Herbert'], audibleId: null, seriesName: 'Dune', seriesIndex: '1' };
    const select = vi.fn((items) => Promise.resolve(items));
    const [entry] = await service.annotate([dune], viewer, select);
    expect(entry.audiobook.ownedBookId).toBeNull();
    expect(select.mock.calls[0][0][0].seriesBookIds).toEqual([30]);
  });

  it('opens volume 1 past an owned prequel, and does not take the prequel alone for the first book', async () => {
    const volume = (bookId: number, title: string, seriesIndex: string) => ({
      bookId,
      title,
      subtitle: null,
      seriesName: 'The Hunger Games',
      seriesIndex,
      isbn13: null,
      authors: ['Suzanne Collins'],
      audibleId: null,
      formats: ['m4b'],
    });
    const prequel = volume(40, 'Sunrise on the Reaping', '0.5');
    const entry = { ...item, workKey: 'thg', title: 'The Hunger Games', authors: ['Suzanne Collins'], audibleId: null };
    const alone = await setup([prequel]).service.annotate([entry], viewer);
    expect(alone[0].audiobook.ownedBookId).toBeNull();
    const both = await setup([prequel, volume(41, 'Hunger Games Book One', '1')]).service.annotate([entry], viewer);
    expect(both[0].audiobook.ownedBookId).toBe(41);
  });

  it("does not own an untouched first book through the reader's later volumes", async () => {
    const later = {
      bookId: 31,
      title: 'Reaper',
      subtitle: null,
      seriesName: 'Cradle',
      seriesIndex: '10',
      isbn13: null,
      authors: ['Will Wight'],
      audibleId: null,
      formats: ['m4b'],
    };
    const { service } = setup([later]);
    const unsouled = {
      ...item,
      workKey: 'unsouled',
      title: 'Unsouled',
      authors: ['Will Wight'],
      audibleId: null,
      seriesName: 'Cradle',
      seriesIndex: '1',
    };
    const select = vi.fn((items) => Promise.resolve(items));
    const [entry] = await service.annotate([unsouled], viewer, select);
    expect(entry.audiobook.ownedBookId).toBeNull();
    expect(select.mock.calls[0][0][0].seriesBookIds).toEqual([31]);
  });

  it('matches an owned book by ISBN-13 however it is written', async () => {
    const { service, query } = setup([{ ...owned, title: 'Translated title', audibleId: null, isbn13: '9780306406157' }]);
    const [pick, other] = await service.annotate(
      [
        { ...item, audibleId: null, isbn13: '978-0-306-40615-7' },
        { ...item, audibleId: null, isbn13: '9780306406158' },
      ],
      viewer,
    );
    expect(pick).toMatchObject({ ebook: { ownedBookId: 7 }, audiobook: { ownedBookId: 7 } });
    expect(other.ebook.ownedBookId).toBeNull();
    const [{ text }, params] = query.mock.calls[0];
    expect(text).toContain(`regexp_replace("book_metadata"."isbn13", '[^0-9]', '', 'g') in (`);
    expect(params).toContain('9780306406157');
    expect(params).not.toContain('9780306406158');
  });

  it('names the works a reader can see now, under the same library and content filters', async () => {
    const user = { ...viewer, contentFilters: { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [81] } };
    const { service, query, checkAvailability } = setup([owned]);
    const seen = { title: 'Seen', authors: ['A. Writer'], audibleId: item.audibleId };
    const hidden = { title: 'Hidden', authors: ['A. Writer'], audibleId: null };
    await expect(service.visibleWorks([hidden, seen], user)).resolves.toEqual([seen]);
    expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining([17, 23, 81]));
    expect(checkAvailability).not.toHaveBeenCalled();
    await expect(service.visibleWorks([], user)).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('marks only the format that is owned', async () => {
    const { service, query } = setup([{ ...owned, formats: ['m4b'] }]);
    const [pick] = await service.annotate([item], viewer);
    expect(pick.ebook).toEqual(unowned);
    expect(pick.audiobook.ownedBookId).toBe(7);
    expect(query.mock.calls[0][0].text).toContain('"books"."status" =');
    expect(query.mock.calls[0][0].text).toContain('"book_files"."role" =');
    expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining(['content', 'present', 'm4b']));
  });

  it('makes a book in a library the user cannot see indistinguishable from an absent book in both formats', async () => {
    const missing = setup();
    const hidden = setup();
    hidden.checkAvailability.mockImplementation((queries) => Promise.resolve(queries.map(() => ({ ...unavailable, ownedBookId: 90 }))));
    const picks = await hidden.service.annotate([item], viewer);
    expect(picks).toEqual(await missing.service.annotate([item], viewer));
    expect(picks[0]).toMatchObject({ ebook: unowned, audiobook: unowned });
    expect(hidden.findAccessibleLibraryIds).toHaveBeenCalledWith(viewer);
    expect(hidden.query.mock.calls[0][0].text).toContain('"books"."library_id" in');
    expect(hidden.query.mock.calls[0][1]).toEqual(expect.arrayContaining([17, 23]));
  });

  it('returns the same active request fields with an absent book or an inaccessible copy', async () => {
    const missing = setup();
    const hidden = setup();
    const requested = {
      ...unavailable,
      existingRequestId: 34,
      existingRequestStatus: 'approved',
      alreadySubscribed: true,
    } satisfies BookRequestAvailability;
    missing.checkAvailability.mockResolvedValueOnce([requested, requested]);
    hidden.checkAvailability.mockResolvedValueOnce([
      { ...requested, ownedBookId: 11 },
      { ...requested, ownedBookId: 12 },
    ]);
    const picks = await hidden.service.annotate([item], viewer);
    expect(picks).toEqual(await missing.service.annotate([item], viewer));
    expect(picks[0]).toMatchObject({
      ebook: { ownedBookId: null, requestId: 34, requestStatus: 'approved' },
      audiobook: { ownedBookId: null, requestId: 34, requestStatus: 'approved' },
    });
  });

  it('applies the content filter and ignores upstream ownership in both formats', async () => {
    const user = { ...viewer, contentFilters: { ...EMPTY_CONTENT_FILTER_RULES, includeTagIds: [91], excludeGenreIds: [92] } };
    const { service, query, checkAvailability } = setup();
    checkAvailability.mockImplementation((queries) => Promise.resolve(queries.map(() => ({ ...unavailable, ownedBookId: 90 }))));
    expect(await service.annotate([item], user)).toEqual([]);
    expect(checkAvailability).not.toHaveBeenCalled();
    expect(query.mock.calls[0][0].text).toContain('from "book_tags"');
    expect(query.mock.calls[0][0].text).toContain('not exists (select 1 from "book_genres"');
    expect(query.mock.calls[0][1]).toEqual(expect.arrayContaining([91, 92]));
  });

  it('shows a restricted user owned and allowed books only', async () => {
    const user = { ...viewer, contentFilters: { ...EMPTY_CONTENT_FILTER_RULES, excludeTagIds: [81] } };
    const { service, checkAvailability } = setup([owned]);
    const picks = await service.annotate([{ ...item, audibleId: null, title: 'Other Work' }, item], user);
    expect(service.isRestricted(user)).toBe(true);
    expect(service.isRestricted(viewer)).toBe(false);
    expect(picks.map(({ title }) => title)).toEqual([item.title]);
    expect(checkAvailability.mock.calls[0][0]).toHaveLength(2);
  });

  it('splits 60 items into calls of 50 or fewer with stable item and format order', async () => {
    const { service, query, checkAvailability } = setup();
    const page = Array.from({ length: 60 }, (_, index) => ({ ...item, title: `Title ${index}` }));
    await service.annotate(page, viewer);
    expect(query).toHaveBeenCalledTimes(1);
    expect(checkAvailability.mock.calls.map(([batch]) => batch.length)).toEqual([50, 50, 20]);
    expect(checkAvailability.mock.calls.flatMap(([batch]) => batch).map(({ title, mediaKind }) => [title, mediaKind])).toEqual(
      page.flatMap(({ title }) => [
        [title, 'ebook'],
        [title, 'audiobook'],
      ]),
    );
  });

  it('carries the request ID and status for the matching format without using availability ownership', async () => {
    const { service, checkAvailability } = setup();
    checkAvailability.mockResolvedValueOnce([
      unavailable,
      { ...unavailable, ownedBookId: 77, existingRequestId: 91, existingRequestStatus: 'pending', alreadySubscribed: true },
    ]);
    const [pick] = await service.annotate([item], viewer);
    expect(pick.ebook).toEqual(unowned);
    expect(pick.audiobook).toEqual({ ownedBookId: null, requestId: 91, requestStatus: 'pending' });
    expect(checkAvailability).toHaveBeenCalledExactlyOnceWith(
      [
        { title: item.title, author: item.authors[0], isbn13: null, mediaKind: 'ebook', providerKey: 'audible', providerId: item.audibleId },
        { title: item.title, author: item.authors[0], isbn13: null, mediaKind: 'audiobook', providerKey: 'audible', providerId: item.audibleId },
      ],
      viewer,
    );
  });

  it("sends another reader's request as no request", async () => {
    const { service, checkAvailability } = setup();
    const theirs = { ...unavailable, existingRequestId: 91, existingRequestStatus: 'pending' as const };
    checkAvailability.mockResolvedValueOnce([theirs, { ...theirs, alreadySubscribed: true }]);
    const [pick] = await service.annotate([item], viewer);
    expect(pick.ebook).toEqual(unowned);
    expect(pick.audiobook).toEqual({ ownedBookId: null, requestId: 91, requestStatus: 'pending' });
  });

  it('keeps ownership and empty request fields when a later availability batch fails', async () => {
    const { service, checkAvailability } = setup([owned]);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    checkAvailability
      .mockResolvedValueOnce(Array.from({ length: 50 }, () => ({ ...unavailable, existingRequestId: 34, existingRequestStatus: 'approved' })))
      .mockRejectedValueOnce(new Error('request lookup failed'));
    try {
      const picks = await service.annotate(
        Array.from({ length: 26 }, () => item),
        viewer,
      );
      expect(picks).toHaveLength(26);
      expect(picks[0].ebook).toEqual({ ...unowned, ownedBookId: 7 });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.request_availability] [fail] userId=42'));
    } finally {
      warn.mockRestore();
    }
  });

  it('does not call availability without the request search permission', async () => {
    const { service, checkAvailability } = setup();
    const [pick] = await service.annotate([item], { ...viewer, permissions: [] });
    expect(pick).toMatchObject({ ebook: unowned, audiobook: unowned });
    expect(checkAvailability).not.toHaveBeenCalled();
  });
});

describe('DiscoverOwnershipRepository.savedSiteData', () => {
  it('reads the ids and site ratings of the given books only, in one query', async () => {
    const query = vi
      .fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>()
      .mockResolvedValue({ rows: [[7, 'Legion', null, '55', 'B012345678', 'goodreads', 4.1, 12]] });
    const repository = new DiscoverOwnershipRepository(drizzle({ client: { query } as never }));
    expect(await repository.savedSiteData([])).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(await repository.savedSiteData([7, 9])).toEqual([
      { bookId: 7, title: 'Legion', audibleId: null, goodreadsId: '55', amazonId: 'B012345678', provider: 'goodreads', rating: 4.1, count: 12 },
    ]);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0][0].text).toContain('where "book_metadata"."book_id" in ($4, $5)');
    expect(query.mock.calls[0][1]).toEqual(['hardcover', 'goodreads', 'amazon', 7, 9]);
  });
});
