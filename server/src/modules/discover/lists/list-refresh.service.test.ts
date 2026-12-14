import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unmatchedItem } from '../awards/award-matcher.service';
import type { ListBook, ParsedList } from './list-book';
import { ListRefreshService, LOOKUPS_PER_TICK, TICK_BUDGET_MS } from './list-refresh.service';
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

const GOOGLE = 'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1';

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
  const covers = { verdict: vi.fn() };
  let service: ListRefreshService;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.resetAllMocks();
    store.goodreadsEnabled.mockResolvedValue(false);
    store.claim.mockResolvedValue(null);
    store.saved.mockResolvedValue([]);
    providers.getConfig.mockResolvedValue({ audible: { enabled: true, domain: 'com' } });
    titles.readerTitles.mockResolvedValue(new Map());
    covers.verdict.mockResolvedValue('real');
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
      covers as never,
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

  it("looks up a tick's share of books while nothing is due, and asks for none twice", async () => {
    const books = Array.from({ length: LOOKUPS_PER_TICK + 2 }, (_, index) => book(`Book ${index}`));
    let list: StoredList = { ...parsed(books), details: [matchedItem('Book 0'), ...books.slice(1).map(() => null)], refreshedAt: NOW };
    store.nextUnmatched.mockImplementation(() => Promise.resolve(list.details.includes(null) ? list : undefined));
    store.saveDetails.mockImplementation((saved: StoredList) => {
      list = saved;
      return Promise.resolve();
    });

    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(
      books.slice(1, LOOKUPS_PER_TICK + 1).map(({ title }) => title),
    );
    await service.tick();
    await service.tick();
    expect(matcher.matchTitle).toHaveBeenCalledTimes(LOOKUPS_PER_TICK + 1);
    expect(list.details.map((item) => item?.title)).toEqual(books.map(({ title }) => title));
  });

  it('stops a tick once its time is used, so one slow provider cannot hold it', async () => {
    const books = Array.from({ length: 4 }, (_, index) => book(`Book ${index}`));
    const list: StoredList = { ...parsed(books), details: books.map(() => null), refreshedAt: NOW };
    store.nextUnmatched.mockResolvedValue(list);
    matcher.matchTitle.mockImplementation(({ title }: ListBook) => {
      vi.advanceTimersByTime(TICK_BUDGET_MS / 2);
      return Promise.resolve({ item: matchedItem(title), matched: true, failed: false });
    });

    await service.tick();
    expect(matcher.matchTitle).toHaveBeenCalledTimes(2);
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
    const books = Array.from({ length: LOOKUPS_PER_TICK + 2 }, (_, index) => book(`Book ${index}`));
    const first: StoredList = { ...parsed(books), details: books.map(() => null), refreshedAt: NOW };
    const older: StoredList = { ...parsed([book('Older')]), listId: 'npr:2025:sff', year: 2025, details: [null], refreshedAt: NOW };
    store.nextUnmatched.mockImplementation((skip: string[] = []) => Promise.resolve([first, older].find(({ listId }) => !skip.includes(listId))));
    const failing = new Set(books.slice(0, LOOKUPS_PER_TICK).map(({ title }) => title));
    matcher.matchTitle.mockImplementation(({ title }: ListBook) =>
      Promise.resolve(
        failing.has(title) ? { item: matchedItem(title), matched: false, failed: true } : { item: matchedItem(title), matched: true, failed: false },
      ),
    );

    await service.tick();
    vi.advanceTimersByTime(60 * MINUTE);
    await service.tick();
    expect(matcher.matchTitle.mock.calls.slice(LOOKUPS_PER_TICK).map(([{ title }]) => title as string)).toEqual(
      books.slice(LOOKUPS_PER_TICK).map(({ title }) => title),
    );
    expect(store.saveDetails.mock.calls[0][0]).toMatchObject({ listId: 'npr:2026:sff' });

    first.details = store.saveDetails.mock.calls[0][0].details as StoredList['details'];
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(['Older']);

    vi.advanceTimersByTime(24 * 60 * MINUTE);
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(books.slice(0, LOOKUPS_PER_TICK).map(({ title }) => title));
  });
  describe('saved Google Books covers', () => {
    const withGoogle = (extra = {}) => ({ ...matchedItem('Old'), coverUrl: GOOGLE, ...extra });
    const listWith = (detail: ReturnType<typeof withGoogle>): StoredList => ({ ...parsed([book('Old')]), details: [detail], refreshedAt: NOW });

    it('drops a placeholder and looks the book up again, without bringing the placeholder back', async () => {
      store.nextUnmatched.mockResolvedValue(listWith(withGoogle()));
      covers.verdict.mockResolvedValue('placeholder');
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: null, coverChecked: 2 });
      expect(matcher.matchTitle).not.toHaveBeenCalled();

      // The lookup that follows finds no cover, and the dropped one stays dropped.
      const dropped = store.saveDetails.mock.calls[0][0] as StoredList;
      vi.advanceTimersByTime(MINUTE);
      store.nextUnmatched.mockResolvedValue(dropped);
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
      expect(store.saveDetails.mock.calls[1][0].details[0]).toMatchObject({ coverUrl: null });
    });

    it('does not bring an unjudged Google cover back when a lookup finds none', async () => {
      store.nextUnmatched.mockResolvedValue(listWith(withGoogle({ retryAt: NOW.toISOString() })));
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: null });
    });

    it('keeps a real cover and marks it judged', async () => {
      store.nextUnmatched.mockResolvedValue(listWith(withGoogle()));
      await service.tick();
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE);
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: GOOGLE, coverChecked: 2 });
    });

    it('keeps the cover and asks again a day later when the check is indefinite', async () => {
      store.nextUnmatched.mockResolvedValue(listWith(withGoogle()));
      covers.verdict.mockResolvedValue('unknown');
      await service.tick();
      const [saved] = store.saveDetails.mock.calls[0][0].details;
      expect(saved).toMatchObject({ coverUrl: GOOGLE, coverRetryAt: new Date(NOW.getTime() + 24 * 60 * MINUTE).toISOString() });
      expect(saved).not.toHaveProperty('coverChecked');
      expect(matcher.matchTitle).not.toHaveBeenCalled();
    });

    it('looks a coverless book up once and saves the cover it finds', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      store.nextUnmatched.mockResolvedValueOnce(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({
        item: { ...matchedItem('Old'), coverUrl: 'https://example.org/new.jpg' },
        matched: true,
        failed: false,
      });
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: 'https://example.org/new.jpg' });
    });

    it('marks a coverless book no provider has a cover for, and leaves it alone afterwards', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      store.nextUnmatched.mockResolvedValueOnce(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      const saved = store.saveDetails.mock.calls[0][0] as StoredList;
      expect(saved.details[0]).toMatchObject({ coverUrl: null, coverSought: true });
      vi.advanceTimersByTime(MINUTE);
      store.nextUnmatched.mockResolvedValueOnce(saved);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
    });

    it('does not ask again at once for a coverless book matched while a provider failed', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      store.nextUnmatched.mockResolvedValueOnce(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: coverless, matched: true, failed: true });
      await service.tick();
      const saved = store.saveDetails.mock.calls[0][0] as StoredList;
      expect(saved.details[0]).toMatchObject({ coverUrl: null, retryAt: expect.any(String) });
      vi.advanceTimersByTime(MINUTE);
      store.nextUnmatched.mockResolvedValueOnce(saved);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
    });

    it('saves a cover the matcher judged real as judged', async () => {
      store.nextUnmatched.mockResolvedValueOnce({ ...parsed([book('New')]), details: [null], refreshedAt: NOW });
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('New'), coverUrl: GOOGLE }, matched: true, failed: false, coverChecked: 2 });
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: GOOGLE, coverChecked: 2 });
      expect(covers.verdict).not.toHaveBeenCalled();
    });

    it('keeps a coverless book and retries when the lookup fails', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      store.nextUnmatched.mockResolvedValue(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: coverless, matched: false, failed: true });
      await service.tick();
      expect(store.saveDetails).not.toHaveBeenCalled();
      vi.advanceTimersByTime(25 * 60 * MINUTE);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledTimes(2);
    });

    it('judges a cover that was judged before the text-page check once more', async () => {
      store.nextUnmatched.mockResolvedValue(listWith(withGoogle({ coverChecked: true })));
      await service.tick();
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE);
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverChecked: 2 });
    });

    it('does not judge a cover twice', async () => {
      store.nextUnmatched.mockResolvedValueOnce(listWith(withGoogle({ coverChecked: 2 })));
      await service.tick();
      expect(covers.verdict).not.toHaveBeenCalled();
      expect(store.saveDetails).not.toHaveBeenCalled();
    });
  });
});
