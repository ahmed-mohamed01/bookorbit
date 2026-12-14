import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unmatchedItem } from '../awards/award-matcher.service';
import type { ListBook, ParsedList } from './list-book';
import { ListRefreshService } from './list-refresh.service';
import type { StoredList } from './list-store.repository';

const NOW = new Date('2026-12-13T10:00:00Z');
const MINUTE = 60_000;
const book = (title: string): ListBook => ({ title, authors: [`Author of ${title}`], seriesName: null, seriesIndex: null });
const matchedItem = (title: string) => ({
  ...unmatchedItem(book(title), { kind: 'list', listTitle: 'NPR', otherListCount: 0 }),
  coverUrl: `https://example.org/${title}.jpg`,
});
const parsed = (books: ListBook[]): ParsedList => ({
  listId: 'npr:2026:sff',
  source: 'npr',
  title: 'NPR Books We Love 2026: Sci-fi & fantasy',
  lane: null,
  year: 2026,
  publishedAt: null,
  url: 'https://apps.npr.org/best-books/',
  books,
});

describe('ListRefreshService', () => {
  const store = {
    prune: vi.fn(),
    goodreadsEnabled: vi.fn(),
    claim: vi.fn(),
    saved: vi.fn(),
    finish: vi.fn(),
    nextUnmatched: vi.fn(),
    saveDetails: vi.fn(),
  };
  const npr = { year: vi.fn() };
  const matcher = { matchTitle: vi.fn() };
  const titles = { readerTitles: vi.fn() };
  const providers = { getConfig: vi.fn() };
  let service: ListRefreshService;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.resetAllMocks();
    store.goodreadsEnabled.mockResolvedValue(false);
    store.claim.mockResolvedValue(null);
    store.saved.mockResolvedValue([]);
    providers.getConfig.mockResolvedValue({ audible: { enabled: true, domain: 'com' } });
    titles.readerTitles.mockResolvedValue(new Map());
    matcher.matchTitle.mockImplementation(({ title }: ListBook) => Promise.resolve({ item: matchedItem(title), matched: true, failed: false }));
    service = new ListRefreshService(
      store as never,
      npr as never,
      {} as never,
      { enabled: false } as never,
      matcher as never,
      titles as never,
      providers as never,
      { nodeEnv: 'production' },
    );
  });
  afterEach(() => vi.useRealTimers());

  it('saves a refreshed list at once and keeps what earlier lookups found, wherever the book now stands', async () => {
    const known = matchedItem('Known');
    store.claim.mockResolvedValue({ listId: 'refresh:npr:2026', source: 'npr', at: NOW });
    store.saved.mockResolvedValue([{ ...parsed([book('Known')]), details: [known], refreshedAt: NOW }]);
    npr.year.mockResolvedValue([parsed([book('New'), book('Known')])]);

    await service.tick();
    expect(store.finish.mock.calls[0][1]).toMatchObject([{ listId: 'npr:2026:sff', details: [null, known] }]);
    expect(matcher.matchTitle).not.toHaveBeenCalled();
  });

  it('keeps the last good list when its source fails, and tries again a day later', async () => {
    store.claim.mockResolvedValue({ listId: 'refresh:npr:2026', source: 'npr', at: NOW });
    npr.year.mockRejectedValue(new Error('Down'));

    await service.tick();
    const [, lists, expected, dueAt] = store.finish.mock.calls[0];
    expect(lists).toEqual([]);
    expect(expected).toEqual(['npr:2026:sff', 'npr:2026:nonfiction']);
    expect(dueAt).toEqual(new Date('2026-12-14T10:00:00Z'));
  });

  it('retries a failed past year after a week, not a day', async () => {
    store.claim.mockResolvedValue({ listId: 'refresh:npr:2013', source: 'npr', at: NOW });
    npr.year.mockRejectedValue(new Error('Gone'));
    await service.tick();
    expect(store.finish.mock.calls[0][3]).toEqual(new Date('2026-12-20T10:00:00Z'));
  });

  it('looks up six books a minute while nothing is due, and asks for none twice', async () => {
    const books = Array.from({ length: 8 }, (_, index) => book(`Book ${index}`));
    let list: StoredList = { ...parsed(books), details: [matchedItem('Book 0'), ...books.slice(1).map(() => null)], refreshedAt: NOW };
    store.nextUnmatched.mockImplementation(() => Promise.resolve(list.details.includes(null) ? list : undefined));
    store.saveDetails.mockImplementation((saved: StoredList) => {
      list = saved;
      return Promise.resolve();
    });

    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(books.slice(1, 7).map(({ title }) => title));
    await service.tick();
    await service.tick();
    expect(matcher.matchTitle).toHaveBeenCalledTimes(7);
    expect(list.details.map((item) => item?.title)).toEqual(books.map(({ title }) => title));
  });

  it('keeps what it found and waits an hour after a failed lookup', async () => {
    const list: StoredList = { ...parsed([book('Bad'), book('Good')]), details: [null, null], refreshedAt: NOW };
    store.nextUnmatched.mockResolvedValue(list);
    matcher.matchTitle.mockImplementationOnce(() => Promise.resolve({ item: matchedItem('Bad'), matched: false, failed: true }));

    await service.tick();
    expect(store.saveDetails.mock.calls[0][0]).toMatchObject({ details: [null, { title: 'Good' }] });
    vi.advanceTimersByTime(59 * MINUTE);
    await service.tick();
    expect(store.nextUnmatched).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MINUTE);
    await service.tick();
    expect(store.nextUnmatched).toHaveBeenCalledTimes(2);
  });

  it('looks again at a book matched during an outage after a week, and at one no provider knew after 30 days', async () => {
    const DAY = 24 * 60 * MINUTE;
    let list: StoredList = { ...parsed([book('Partial'), book('Unknown'), book('Full')]), details: [null, null, null], refreshedAt: NOW };
    const due = (item: StoredList['details'][number]) => !item || (!!item.retryAt && Date.parse(item.retryAt) <= Date.now());
    store.nextUnmatched.mockImplementation(() => Promise.resolve(list.details.some(due) ? list : undefined));
    store.saveDetails.mockImplementation((saved: StoredList) => {
      list = saved;
      return Promise.resolve();
    });
    const answers: Record<string, { matched: boolean; failed: boolean }> = {
      Partial: { matched: true, failed: true },
      Unknown: { matched: false, failed: false },
      Full: { matched: true, failed: false },
    };
    matcher.matchTitle.mockImplementation(({ title }: ListBook) => Promise.resolve({ item: matchedItem(title), ...answers[title] }));

    await service.tick();
    expect(list.details.map((item) => item?.retryAt ?? null)).toEqual([
      new Date(NOW.getTime() + 7 * DAY).toISOString(),
      new Date(NOW.getTime() + 30 * DAY).toISOString(),
      null,
    ]);
    vi.advanceTimersByTime(6 * DAY);
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle).not.toHaveBeenCalled();

    vi.advanceTimersByTime(DAY);
    answers.Partial = { matched: true, failed: false };
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(['Partial']);
    expect(list.details[0]).toMatchObject({ title: 'Partial' });
    expect(list.details[0]).not.toHaveProperty('retryAt');

    vi.advanceTimersByTime(23 * DAY);
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(['Unknown']);
  });

  it("waits for November before asking for this year's lists", async () => {
    store.goodreadsEnabled.mockResolvedValue(true);
    const scheduled = async (now: string) => {
      vi.setSystemTime(new Date(now));
      store.claim.mockClear();
      await service.tick();
      return (store.claim.mock.calls[0][0] as { id: string }[]).map(({ id }) => id);
    };

    const spring = await scheduled('2026-03-01T10:00:00Z');
    expect(spring.filter((id) => id.includes(':2026'))).toEqual([]);
    expect(spring).toContain('refresh:npr:2025');
    expect(spring).toContain('refresh:goodreads-choice:2025:fantasy');

    const autumn = await scheduled('2026-11-01T10:00:00Z');
    expect(autumn).toContain('refresh:npr:2026');
    expect(autumn).toContain('refresh:goodreads-choice:2026:fantasy');
  });

  it('keeps every year back to the first NPR and Choice years, and prunes to them', async () => {
    store.goodreadsEnabled.mockResolvedValue(true);
    await service.tick();
    const ids = (store.claim.mock.calls[0][0] as { id: string }[]).map(({ id }) => id);
    expect(ids).toContain('refresh:npr:2013');
    expect(ids).toContain('refresh:goodreads-choice:2009:fantasy');
    expect(ids.indexOf('refresh:npr:2026')).toBeLessThan(ids.indexOf('refresh:npr:2013'));
    expect(store.prune).toHaveBeenCalledWith(2013, 2009);
  });

  it('passes over books that failed today, then over a list with only those left', async () => {
    const books = Array.from({ length: 8 }, (_, index) => book(`Book ${index}`));
    const first: StoredList = { ...parsed(books), details: books.map(() => null), refreshedAt: NOW };
    const older: StoredList = { ...parsed([book('Older')]), listId: 'npr:2025:sff', year: 2025, details: [null], refreshedAt: NOW };
    store.nextUnmatched.mockImplementation((skip: string[] = []) => Promise.resolve([first, older].find(({ listId }) => !skip.includes(listId))));
    const failing = new Set(books.slice(0, 6).map(({ title }) => title));
    matcher.matchTitle.mockImplementation(({ title }: ListBook) =>
      Promise.resolve(
        failing.has(title) ? { item: matchedItem(title), matched: false, failed: true } : { item: matchedItem(title), matched: true, failed: false },
      ),
    );

    await service.tick();
    vi.advanceTimersByTime(60 * MINUTE);
    await service.tick();
    expect(matcher.matchTitle.mock.calls.slice(6).map(([{ title }]) => title as string)).toEqual(['Book 6', 'Book 7']);
    expect(store.saveDetails.mock.calls[0][0]).toMatchObject({ listId: 'npr:2026:sff' });

    first.details = store.saveDetails.mock.calls[0][0].details as StoredList['details'];
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(['Older']);

    vi.advanceTimersByTime(24 * 60 * MINUTE);
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(books.slice(0, 6).map(({ title }) => title));
  });
});
