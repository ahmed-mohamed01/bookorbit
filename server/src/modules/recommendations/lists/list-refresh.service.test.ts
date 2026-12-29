import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { unmatchedItem } from '../awards/award-matcher.service';
import type { GoodreadsProvider } from '../../metadata-fetch/providers/goodreads/goodreads.provider';
import { DiscoverSourceError } from '../providers/discover-source';
import { GoodreadsBudget, type GoodreadsBudgetState } from './goodreads-budget';
import { GoodreadsPagesClient } from './goodreads-pages.client';
import { GoodreadsRobots } from './goodreads-robots';
import type { ListBook, ParsedList } from './list-book';
import { COVER_CHECKS_PER_TICK, ListRefreshService, LOOKUPS_PER_TICK, TICK_BUDGET_MS, withSourceCover } from './list-refresh.service';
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
  const goodreads = { group: vi.fn() };
  const threads = { clubsEnabled: false, clubPicks: vi.fn() };
  const matcher = { matchTitle: vi.fn() };
  const titles = { readerTitles: vi.fn() };
  const providers = { getConfig: vi.fn() };
  const covers = { verdict: vi.fn() };
  let service: ListRefreshService;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.resetAllMocks();
    threads.clubsEnabled = false;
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
      goodreads as never,
      { enabled: false } as never,
      matcher as never,
      titles as never,
      providers as never,
      { nodeEnv: 'production' },
      covers as never,
      undefined,
      threads as never,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Serves [lists] as the real store does: the first not passed over this tick, with saved details written back. */
  const serve = (...lists: StoredList[]) => {
    store.nextUnmatched.mockImplementation((passed: string[] = []) => Promise.resolve(lists.find(({ listId }) => !passed.includes(listId))));
    store.saveDetails.mockImplementation((saved: StoredList) => {
      const at = lists.findIndex(({ listId }) => listId === saved.listId);
      if (at >= 0) lists[at] = saved;
      return Promise.resolve();
    });
    return lists;
  };

  it('offers all three Goodreads groups, stores monthly and shelf picks, and reschedules them a week later', async () => {
    store.goodreadsEnabled.mockResolvedValue(true);
    store.claim.mockResolvedValue({ listId: 'refresh:club:4170', source: 'book_clubs', at: NOW });
    goodreads.group.mockResolvedValue({ current: [book('December pick')], past: [book('Shelf pick')] });
    await service.tick();
    expect(
      store.claim.mock.calls[0][0].filter(({ source }: { source: string }) => source === 'book_clubs').map(({ id }: { id: string }) => id),
    ).toEqual(['refresh:club:4170', 'refresh:club:1865', 'refresh:club:106876']);
    expect(goodreads.group).toHaveBeenCalledExactlyOnceWith('4170');
    expect(store.finish).toHaveBeenCalledWith(
      expect.anything(),
      [
        expect.objectContaining({ listId: 'club:4170:2026-12', title: 'Sword & Laser', books: [book('December pick')] }),
        expect.objectContaining({ listId: 'club:4170:shelf', books: [book('Shelf pick')] }),
      ],
      [],
      new Date('2026-12-20T10:00:00Z'),
    );
    expect(threads.clubPicks).not.toHaveBeenCalled();
  });

  it('schedules the paid club first and independently of the Goodreads pause', async () => {
    threads.clubsEnabled = true;
    threads.clubPicks.mockResolvedValue(null);
    store.claim.mockResolvedValue({ listId: 'refresh:club:fantasy', source: 'book_clubs', at: NOW });
    await service.tick();
    expect(store.claim.mock.calls[0][0][0]).toMatchObject({ id: 'refresh:club:fantasy' });
    expect(store.claim.mock.calls[0][0].filter(({ source }: { source: string }) => source === 'book_clubs')).toHaveLength(1);
    expect(threads.clubPicks).toHaveBeenCalledExactlyOnceWith(NOW);
    expect(goodreads.group).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledWith(expect.anything(), [], [], new Date('2026-12-20T10:00:00Z'));
  });

  it.each(['current', 'past'] as const)('updates only the nonempty Goodreads group list (%s)', async (part) => {
    store.goodreadsEnabled.mockResolvedValue(true);
    const claim = { listId: 'refresh:club:4170', source: 'book_clubs', at: NOW };
    store.claim.mockResolvedValue(claim);
    const picks = [book('Group pick')];
    goodreads.group.mockResolvedValue({ current: [], past: [], [part]: picks });
    await service.tick();

    const listId = part === 'current' ? 'club:4170:2026-12' : 'club:4170:shelf';
    expect(store.saved).toHaveBeenCalledExactlyOnceWith([listId]);
    expect(store.finish).toHaveBeenCalledExactlyOnceWith(
      claim,
      [expect.objectContaining({ listId, books: picks })],
      [],
      new Date('2026-12-20T10:00:00Z'),
    );
  });

  it('fails an empty Goodreads group refresh and keeps both saved lists', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store.goodreadsEnabled.mockResolvedValue(true);
    const claim = { listId: 'refresh:club:4170', source: 'book_clubs', at: NOW };
    store.claim.mockResolvedValue(claim);
    goodreads.group.mockResolvedValue({ current: [], past: [] });
    await service.tick();

    expect(store.saved).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledExactlyOnceWith(claim, [], [], new Date('2026-12-20T10:00:00Z'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Goodreads group has no book picks'));
  });

  it.each(['stoppedUntil', 'disabledUntil'] as const)(
    'fails three already selected group jobs immediately when %s blocks the budget',
    async (field) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const fetchHtml = vi.fn();
      let saved: GoodreadsBudgetState = {
        sentAt: [],
        stoppedUntil: 0,
        nextAt: NOW.getTime() + MINUTE,
        [field]: NOW.getTime() + 24 * 60 * MINUTE,
      };
      const budget = new GoodreadsBudget(undefined, undefined, {
        withBudget: (update) =>
          Promise.resolve().then(() => {
            const next = update(saved);
            saved = next.state;
            return next.result;
          }),
      });
      const client = new GoodreadsPagesClient({ fetchHtml } as unknown as GoodreadsProvider, budget, new GoodreadsRobots(budget));
      goodreads.group.mockImplementation((id: string) => client.group(id));
      store.goodreadsEnabled.mockResolvedValue(true);

      for (const id of ['4170', '1865', '106876']) {
        const claim = { listId: `refresh:club:${id}`, source: 'book_clubs', at: new Date(NOW.getTime() - 8_233) };
        store.claim.mockResolvedValueOnce(claim);
        const tick = service.tick();
        await vi.advanceTimersByTimeAsync(0);
        expect(store.finish).toHaveBeenLastCalledWith(claim, [], [], new Date(claim.at.getTime() + 7 * 24 * 60 * MINUTE));
        await tick;
      }

      expect(warn).toHaveBeenCalledTimes(3);
      for (const id of ['4170', '1865', '106876']) {
        expect(warn).toHaveBeenCalledWith(
          `[discover.book_clubs] [fail] source=book_clubs job=refresh:club:${id} durationMs=0 errorClass="DiscoverSourceError" error="Goodreads is paused after it refused a request" - list refresh failed`,
        );
      }
      expect(Date.now()).toBe(NOW.getTime());
      expect(fetch).not.toHaveBeenCalled();
      expect(fetchHtml).not.toHaveBeenCalled();
    },
    1_000,
  );

  it('asks for the Reddit clubs again the next day when the AI was down, and logs why', async () => {
    const claim = { listId: 'refresh:club:fantasy', source: 'book_clubs', at: NOW };
    threads.clubsEnabled = true;
    threads.clubPicks.mockRejectedValue(new AiError('provider-auth', 'The provider rejected the key'));
    store.claim.mockResolvedValue(claim);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await service.tick();

    expect(store.finish).toHaveBeenCalledWith(claim, [], [], new Date(NOW.getTime() + 24 * 60 * MINUTE));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('errorClass="AiError" error="The provider rejected the key"'));
  });

  it('keeps the picks it found but asks again the next day when the club post went unread', async () => {
    const claim = { listId: 'refresh:club:fantasy', source: 'book_clubs', at: NOW };
    threads.clubsEnabled = true;
    threads.clubPicks.mockResolvedValue({ partial: true, books: new Map([['2026-12', [book('December pick')]]]) });
    store.claim.mockResolvedValue(claim);

    await service.tick();

    const saved = [expect.objectContaining({ listId: 'club:fantasy:2026-12' })];
    expect(store.finish).toHaveBeenCalledWith(claim, saved, [], new Date(NOW.getTime() + 24 * 60 * MINUTE));
  });

  it('stores each Reddit club pick under its scheduled month', async () => {
    threads.clubsEnabled = true;
    store.claim.mockResolvedValue({ listId: 'refresh:club:fantasy', source: 'book_clubs', at: NOW });
    threads.clubPicks.mockResolvedValue({
      partial: false,
      books: new Map([
        ['2026-12', [book('December pick')]],
        ['2027-01', [book('January pick')]],
      ]),
    });

    await service.tick();

    expect(store.finish.mock.calls[0][1]).toEqual([
      expect.objectContaining({ listId: 'club:fantasy:2026-12', books: [book('December pick')] }),
      expect.objectContaining({ listId: 'club:fantasy:2027-01', books: [book('January pick')] }),
    ]);
  });

  it('logs refresh duration from when the job starts and keeps unexpected error details private', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store.claim.mockResolvedValue({ listId: 'refresh:npr:2026', source: 'npr', at: new Date(NOW.getTime() - 8_233) });
    npr.year
      .mockImplementationOnce(() => {
        vi.advanceTimersByTime(25);
        return Promise.resolve([]);
      })
      .mockImplementationOnce(() => {
        vi.advanceTimersByTime(30);
        return Promise.reject(new Error('Private page content'));
      });

    await service.tick();
    await service.tick();

    expect(debug).toHaveBeenCalledWith(
      '[discover.list_refresh] [end] source=npr job=refresh:npr:2026 durationMs=25 lists=0 - list refresh completed',
    );
    expect(warn).toHaveBeenCalledWith(
      '[discover.list_refresh] [fail] source=npr job=refresh:npr:2026 durationMs=30 errorClass="Error" error="Could not refresh list" - list refresh failed',
    );
  });

  it('sanitizes a book club source error before logging it', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    store.goodreadsEnabled.mockResolvedValue(true);
    store.claim.mockResolvedValue({ listId: 'refresh:club:4170', source: 'book_clubs', at: NOW });
    goodreads.group.mockRejectedValue(new DiscoverSourceError('Budget "paused"\nTry later', 'source'));

    await service.tick();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining(String.raw`error="Budget \"paused\" Try later"`));
  });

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
    store.nextUnmatched.mockImplementation((passed: string[] = []) =>
      Promise.resolve(list.details.includes(null) && !passed.includes(list.listId) ? list : undefined),
    );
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
    serve(list);
    matcher.matchTitle.mockImplementation(({ title }: ListBook) => {
      vi.advanceTimersByTime(TICK_BUDGET_MS / 2);
      return Promise.resolve({ item: matchedItem(title), matched: true, failed: false });
    });

    await service.tick();
    expect(matcher.matchTitle).toHaveBeenCalledTimes(2);
  });

  const failing = (...titles: string[]) =>
    matcher.matchTitle.mockImplementation(({ title }: ListBook) =>
      Promise.resolve({ item: matchedItem(title), matched: !titles.includes(title), failed: titles.includes(title) }),
    );
  const looked = () => matcher.matchTitle.mock.calls.map(([{ title }]) => title as string);
  const listOf = (listId: string, ...titles: string[]): StoredList => ({
    ...parsed(titles.map(book)),
    listId,
    details: titles.map(() => null),
    refreshedAt: NOW,
  });

  it('sets a failed book aside for a day and keeps going with the rest', async () => {
    const [list] = serve(listOf('npr:2026:sff', 'Bad', 'Good'));
    failing('Bad');
    await service.tick();
    expect(store.saveDetails.mock.calls[0][0]).toMatchObject({ details: [null, { title: 'Good' }] });

    // One failed book is no outage: the next minute runs, passing over it until a day has gone by.
    matcher.matchTitle.mockClear();
    vi.advanceTimersByTime(MINUTE);
    await service.tick();
    expect(looked()).toEqual([]);
    expect(store.nextUnmatched.mock.calls.length).toBeGreaterThan(1);
    vi.advanceTimersByTime(24 * 60 * MINUTE);
    await service.tick();
    expect(looked()).toEqual(['Bad']);
    expect(list.details[0]).toBeNull();
  });

  it('does not pause for a lone failed lookup', async () => {
    serve(listOf('npr:2026:sff', 'Lone'), listOf('npr:2025:sff', 'Next'));
    failing('Lone', 'Next');
    await service.tick();
    expect(looked()).toEqual(['Lone', 'Next']);
    serve(listOf('npr:2024:sff', 'Later'));
    vi.advanceTimersByTime(MINUTE);
    await service.tick();
    expect(looked()).toContain('Later');
  });

  it('pauses an hour when several lookups fail and none succeed', async () => {
    serve(listOf('npr:2026:sff', 'A', 'B', 'C'));
    failing('A', 'B', 'C');
    await service.tick();
    const asked = store.nextUnmatched.mock.calls.length;
    vi.advanceTimersByTime(59 * MINUTE);
    await service.tick();
    expect(store.nextUnmatched).toHaveBeenCalledTimes(asked);
    vi.advanceTimersByTime(MINUTE);
    await service.tick();
    expect(store.nextUnmatched.mock.calls.length).toBeGreaterThan(asked);
  });

  it('works through several lists in one tick', async () => {
    const lists = serve(listOf('npr:2026:sff', 'One', 'Two'), listOf('npr:2025:sff', 'Three'), listOf('npr:2024:sff', 'Four'));
    await service.tick();
    expect(looked()).toEqual(['One', 'Two', 'Three', 'Four']);
    expect(store.saveDetails).toHaveBeenCalledTimes(3);
    expect(lists.every(({ details }) => details.every(Boolean))).toBe(true);
  });

  it('carries the lookup allowance from list to list, then asks only for lists with covers to judge', async () => {
    const titles = Array.from({ length: LOOKUPS_PER_TICK - 1 }, (_, index) => `Book ${index}`);
    const google = { ...matchedItem('Old'), coverUrl: GOOGLE, coverSought: true as const };
    serve(listOf('npr:2026:sff', ...titles), listOf('npr:2025:sff', 'Last', 'Over'), {
      ...parsed([book('Old')]),
      listId: 'npr:2024:sff',
      details: [google],
      refreshedAt: NOW,
    });
    await service.tick();
    expect(looked()).toEqual([...titles, 'Last']);
    expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE);
    const asks = store.nextUnmatched.mock.calls.map(([, , want]) => want as { lookups: boolean; covers: boolean });
    expect(asks.at(-1)).toEqual({ lookups: false, covers: true });
  });

  it('carries the cover allowance from list to list and stops asking once both are spent', async () => {
    const googleList = (listId: string, count: number): StoredList => ({
      ...parsed(Array.from({ length: count }, (_, index) => book(`${listId} ${index}`))),
      listId,
      details: Array.from({ length: count }, () => ({ ...matchedItem('Old'), coverUrl: GOOGLE, coverSought: true as const })),
      refreshedAt: NOW,
    });
    serve(googleList('npr:2026:sff', 20), googleList('npr:2025:sff', 20));
    await service.tick();
    expect(covers.verdict).toHaveBeenCalledTimes(COVER_CHECKS_PER_TICK);
    expect(store.saveDetails.mock.calls[1][0].details.filter((item: { coverChecked?: number }) => item?.coverChecked === 3)).toHaveLength(
      COVER_CHECKS_PER_TICK - 20,
    );
    // With covers spent and no lookups due, nothing more is read this tick.
    const asks = store.nextUnmatched.mock.calls.map(([, , want]) => want as { lookups: boolean; covers: boolean });
    expect(asks.at(-1)).toEqual({ lookups: true, covers: false });
  });

  it('does not count cover checks towards a pause', async () => {
    serve({ ...parsed([book('Old')]), details: [{ ...matchedItem('Old'), coverUrl: GOOGLE, coverSought: true as const }], refreshedAt: NOW });
    covers.verdict.mockResolvedValue('unknown');
    await service.tick();
    const asked = store.nextUnmatched.mock.calls.length;
    serve(listOf('npr:2025:sff', 'Next'));
    vi.advanceTimersByTime(MINUTE);
    await service.tick();
    expect(store.nextUnmatched.mock.calls.length).toBeGreaterThan(asked);
    expect(looked()).toEqual(['Next']);
  });

  it('treats a cover check that throws as indefinite and keeps going', async () => {
    const google = { ...matchedItem('Old'), coverUrl: GOOGLE, coverSought: true as const };
    serve({ ...parsed([book('Old'), book('New')]), details: [google, null], refreshedAt: NOW });
    covers.verdict.mockRejectedValue(new Error('probe failed'));
    await service.tick();
    const saved = store.saveDetails.mock.calls[0][0].details;
    expect(saved[0]).toMatchObject({ coverUrl: GOOGLE, coverRetryAt: expect.any(String) });
    expect(saved[1]).toMatchObject({ title: 'New' });
  });

  it('saves what it found when catalog titles cannot be read', async () => {
    serve(listOf('npr:2026:sff', 'Found'));
    titles.readerTitles.mockRejectedValue(new Error('catalog down'));
    matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Found'), audibleId: 'B01' }, matched: true, failed: false });
    await service.tick();
    expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ title: 'Found' });
  });

  it('looks again at a book matched during an outage after a week, and at one no provider knew after 30 days', async () => {
    const DAY = 24 * 60 * MINUTE;
    let list: StoredList = { ...parsed([book('Partial'), book('Unknown'), book('Full')]), details: [null, null, null], refreshedAt: NOW };
    const due = (item: StoredList['details'][number]) => !item || (!!item.retryAt && Date.parse(item.retryAt) <= Date.now());
    store.nextUnmatched.mockImplementation((passed: string[] = []) =>
      Promise.resolve(list.details.some(due) && !passed.includes(list.listId) ? list : undefined),
    );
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
    expect(ids).toContain('refresh:goodreads-choice:2011:fantasy');
    expect(ids.indexOf('refresh:npr:2026')).toBeLessThan(ids.indexOf('refresh:npr:2013'));
    expect(store.prune).toHaveBeenCalledWith(2013, 2011);
  });

  it('schedules no Goodreads jobs while its requests are blocked, so they stay due', async () => {
    store.goodreadsEnabled.mockImplementation((_now: Date, forVotes?: boolean) => Promise.resolve(!forVotes));
    await service.tick();
    const ids = (store.claim.mock.calls[0][0] as { id: string }[]).map(({ id }) => id);
    expect(ids.some((id) => id.includes('goodreads'))).toBe(false);
    expect(ids).toContain('refresh:npr:2025');
  });

  describe('Hardcover', () => {
    const hardcover = { enabled: vi.fn(), trending: vi.fn() };
    const withHardcover = () =>
      new ListRefreshService(
        store as never,
        npr as never,
        {} as never,
        { enabled: false } as never,
        matcher as never,
        titles as never,
        providers as never,
        { nodeEnv: 'production' },
        covers as never,
        hardcover as never,
      );
    const jobs = async (refresh: ListRefreshService) => {
      await refresh.tick();
      return store.claim.mock.calls[0][0] as { id: string; source: string; interval: number; targets: string[] }[];
    };

    it('schedules only trending, every three days, while Hardcover is on', async () => {
      hardcover.enabled.mockResolvedValue(true);
      const scheduled = (await jobs(withHardcover())).filter(({ source }) => source === 'hardcover');
      expect(scheduled.map(({ id, interval, targets }) => [id, interval / (24 * 60 * MINUTE), targets])).toEqual([
        ['refresh:hardcover:trending', 3, ['hardcover:trending']],
      ]);
    });

    it('schedules nothing from Hardcover while it is off', async () => {
      hardcover.enabled.mockResolvedValue(false);
      expect((await jobs(withHardcover())).some(({ source }) => source === 'hardcover')).toBe(false);
    });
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
    // Every lookup of the first tick failed, so it paused; the next one finishes the list, then takes the older one.
    expect(matcher.matchTitle.mock.calls.slice(LOOKUPS_PER_TICK).map(([{ title }]) => title as string)).toEqual([
      ...books.slice(LOOKUPS_PER_TICK).map(({ title }) => title),
      'Older',
    ]);
    expect(store.saveDetails.mock.calls[0][0]).toMatchObject({ listId: 'npr:2026:sff' });
    expect(store.saveDetails.mock.calls[1][0]).toMatchObject({ listId: 'npr:2025:sff' });

    first.details = store.saveDetails.mock.calls[0][0].details as StoredList['details'];
    older.details = store.saveDetails.mock.calls[1][0].details as StoredList['details'];
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle).not.toHaveBeenCalled();

    vi.advanceTimersByTime(24 * 60 * MINUTE);
    matcher.matchTitle.mockClear();
    await service.tick();
    expect(matcher.matchTitle.mock.calls.map(([{ title }]) => title as string)).toEqual(books.slice(0, LOOKUPS_PER_TICK).map(({ title }) => title));
  });
  describe('covers from Google and from the list itself', () => {
    const NPR_COVER = 'https://apps.npr.org/best-books/assets/synced/covers/2016/0143128485.jpg';
    const google = { ...matchedItem('Old'), coverUrl: GOOGLE };

    it("looks a book with a Google cover up once more, and keeps another provider's cover", async () => {
      const lists = serve({ ...parsed([book('Old')]), details: [google], refreshedAt: NOW });
      matcher.matchTitle.mockResolvedValue({
        item: { ...matchedItem('Old'), coverUrl: 'https://audible.example/old.jpg' },
        matched: true,
        failed: false,
      });
      await service.tick();
      expect(lists[0].details[0]).toMatchObject({ coverUrl: 'https://audible.example/old.jpg' });
      expect(lists[0].details[0]).not.toHaveProperty('coverSought');
      matcher.matchTitle.mockClear();
      vi.advanceTimersByTime(MINUTE);
      await service.tick();
      expect(matcher.matchTitle).not.toHaveBeenCalled();
    });

    it('keeps the Google cover when no other provider has one, and asks no more', async () => {
      const lists = serve({ ...parsed([book('Old')]), details: [google], refreshedAt: NOW });
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: GOOGLE }, matched: true, failed: false, coverChecked: 3 });
      await service.tick();
      expect(lists[0].details[0]).toMatchObject({ coverUrl: GOOGLE, coverChecked: 3, coverSought: true });
      matcher.matchTitle.mockClear();
      vi.advanceTimersByTime(MINUTE);
      await service.tick();
      expect(matcher.matchTitle).not.toHaveBeenCalled();
      expect(covers.verdict).not.toHaveBeenCalled();
    });

    it("asks the matcher with the list's own cover, so it is tried first", async () => {
      serve({ ...parsed([{ ...book('New'), coverUrl: NPR_COVER }]), details: [null], refreshedAt: NOW });
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('New'), coverUrl: NPR_COVER }, matched: true, failed: false, coverChecked: 3 });
      await service.tick();
      expect(matcher.matchTitle.mock.calls[0][1]).toMatchObject({ coverUrl: NPR_COVER });
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: NPR_COVER, coverChecked: 3 });
    });

    it("puts the list's own cover on books already saved when the list is refreshed", () => {
      const unjudged = { ...google, coverChecked: 2 as const, coverRetryAt: NOW.toISOString() };
      const saved = withSourceCover(unjudged, { ...book('Old'), coverUrl: NPR_COVER });
      expect(saved).toMatchObject({ coverUrl: NPR_COVER, title: 'Old' });
      expect(saved).not.toHaveProperty('coverChecked');
      expect(saved).not.toHaveProperty('coverRetryAt');
      expect(withSourceCover(unjudged, book('Old'))).toBe(unjudged);
      // A judged cover was picked after the list's own was found too small, so it stays.
      const judged = { ...google, coverChecked: 3 as const };
      expect(withSourceCover(judged, { ...book('Old'), coverUrl: NPR_COVER })).toBe(judged);
    });
  });

  describe('saved Google Books covers', () => {
    const withGoogle = (extra = {}) => ({ ...matchedItem('Old'), coverUrl: GOOGLE, coverSought: true as const, ...extra });
    const listWith = (detail: ReturnType<typeof withGoogle>): StoredList => ({ ...parsed([book('Old')]), details: [detail], refreshedAt: NOW });

    it('drops a placeholder and looks the book up again, without bringing the placeholder back', async () => {
      serve(listWith(withGoogle()));
      covers.verdict.mockResolvedValue('placeholder');
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: null, coverChecked: 3 });
      expect(matcher.matchTitle).not.toHaveBeenCalled();

      // The lookup that follows finds no cover, and the dropped one stays dropped.
      const dropped = store.saveDetails.mock.calls[0][0] as StoredList;
      vi.advanceTimersByTime(MINUTE);
      serve(dropped);
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
      expect(store.saveDetails.mock.calls[1][0].details[0]).toMatchObject({ coverUrl: null });
    });

    it('does not bring an unjudged Google cover back when a lookup finds none', async () => {
      serve(listWith(withGoogle({ retryAt: NOW.toISOString() })));
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: null });
    });

    it('keeps a real cover and marks it judged', async () => {
      serve(listWith(withGoogle()));
      await service.tick();
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE);
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: GOOGLE, coverChecked: 3 });
    });

    it('keeps the cover and asks again a day later when the check is indefinite', async () => {
      serve(listWith(withGoogle()));
      covers.verdict.mockResolvedValue('unknown');
      await service.tick();
      const [saved] = store.saveDetails.mock.calls[0][0].details;
      expect(saved).toMatchObject({ coverUrl: GOOGLE, coverRetryAt: new Date(NOW.getTime() + 24 * 60 * MINUTE).toISOString() });
      expect(saved).not.toHaveProperty('coverChecked');
      expect(matcher.matchTitle).not.toHaveBeenCalled();
    });

    it('looks a coverless book up once and saves the cover it finds', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      serve(listWith(coverless as never));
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
      serve(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('Old'), coverUrl: null }, matched: true, failed: false });
      await service.tick();
      const saved = store.saveDetails.mock.calls[0][0] as StoredList;
      expect(saved.details[0]).toMatchObject({ coverUrl: null, coverSought: true });
      vi.advanceTimersByTime(MINUTE);
      serve(saved);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
    });

    it('does not ask again at once for a coverless book matched while a provider failed', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      serve(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: coverless, matched: true, failed: true });
      await service.tick();
      const saved = store.saveDetails.mock.calls[0][0] as StoredList;
      expect(saved.details[0]).toMatchObject({ coverUrl: null, retryAt: expect.any(String) });
      vi.advanceTimersByTime(MINUTE);
      serve(saved);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledOnce();
    });

    it('saves a cover the matcher judged real as judged', async () => {
      serve({ ...parsed([book('New')]), details: [null], refreshedAt: NOW });
      matcher.matchTitle.mockResolvedValue({ item: { ...matchedItem('New'), coverUrl: GOOGLE }, matched: true, failed: false, coverChecked: 3 });
      await service.tick();
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverUrl: GOOGLE, coverChecked: 3 });
      expect(covers.verdict).not.toHaveBeenCalled();
    });

    it('keeps a coverless book and retries when the lookup fails', async () => {
      const coverless = { ...matchedItem('Old'), coverUrl: null };
      serve(listWith(coverless as never));
      matcher.matchTitle.mockResolvedValue({ item: coverless, matched: false, failed: true });
      await service.tick();
      expect(store.saveDetails).not.toHaveBeenCalled();
      vi.advanceTimersByTime(25 * 60 * MINUTE);
      await service.tick();
      expect(matcher.matchTitle).toHaveBeenCalledTimes(2);
    });

    it('judges a cover that was judged before the text-page check once more', async () => {
      serve(listWith(withGoogle({ coverChecked: true })));
      await service.tick();
      expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(GOOGLE);
      expect(store.saveDetails.mock.calls[0][0].details[0]).toMatchObject({ coverChecked: 3 });
    });

    it('does not judge a cover twice', async () => {
      serve(listWith(withGoogle({ coverChecked: 3 })));
      await service.tick();
      expect(covers.verdict).not.toHaveBeenCalled();
      expect(store.saveDetails).not.toHaveBeenCalled();
    });
  });
});
