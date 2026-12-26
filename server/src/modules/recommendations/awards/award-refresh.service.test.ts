import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DiscoverCoverCheck } from '../pipeline/cover-check';
import { DiscoverSourceError } from '../providers/discover-source';
import { unmatchedAwardItem, type AwardMatcherService } from './award-matcher.service';
import type { AwardBook } from './award-parser';
import { AwardRefreshService, HISTORY_TICK_BUDGET_MS, LOOKUP_SPACING_MS, LOOKUPS_AT_ONCE, OUTAGE_IN_A_ROW } from './award-refresh.service';
import type { AwardItem, AwardStoreRepository, ClaimedAwardYear, StoredAward } from './award-store.repository';
import { bookDetail, bookDue, nextAttempt, yearFromLatest } from './award-year';
import type { AwardId } from './award.config';
import type { WikipediaClient } from './wikipedia.client';

const pause = vi.hoisted(() => vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve()));
vi.mock('node:timers/promises', () => ({ setTimeout: pause }));

// Captured before the timers are faked.
const realSetImmediate = setImmediate;
const nextTurn = () => new Promise<void>((resolve) => realSetImmediate(resolve));

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const now = new Date('2026-12-12T12:00:00Z');

const winner: AwardBook = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' };
const second: AwardBook = { title: 'The Raven Scholar', authors: ['Antonia Hodgson'], result: 'nominee' };
const third: AwardBook = { title: 'Shroud', authors: ['Adrian Tchaikovsky'], result: 'nominee' };
const books = [winner, second, third];
const PLACEHOLDER = 'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1';

function page(year = 2026, entries = books): string {
  const rows = entries.map(({ title, authors, result }) => `|-\n| ${year}\n| ${authors[0]}${result === 'winner' ? '*' : ''}\n| ${title}`);
  return `{| class="wikitable"\n! Year !! Author !! Novel\n${rows.join('\n')}\n|}`;
}

function matchedItem(book: AwardBook): AwardItem {
  return { item: { ...unmatchedAwardItem(book), coverUrl: `https://covers.test/${encodeURIComponent(book.title)}` }, matched: true, coverChecked: 3 };
}

function stored(overrides: Partial<StoredAward> = {}): StoredAward {
  return { awardId: 'hugo', year: 2026, items: books.map(matchedItem), refreshedAt: new Date(now.getTime() - 7 * DAY), ...overrides };
}

/** The claim two instances share. The statement that makes it atomic is tested with the store and in the e2e suite. */
function sharedClaims(ids: AwardId[]) {
  const due = [...ids];
  return () => Promise.resolve(due.shift() ?? null);
}

function setup({ saved = null as StoredAward | null, claims = sharedClaims(['hugo']), nodeEnv = 'production' } = {}) {
  const store = {
    takeDue: vi.fn<AwardStoreRepository['takeDue']>().mockImplementation(claims),
    takeHistoryDue: vi.fn<AwardStoreRepository['takeHistoryDue']>().mockResolvedValue(null),
    saveHistoryProgress: vi.fn<AwardStoreRepository['saveHistoryProgress']>().mockResolvedValue(true),
    releaseHistory: vi.fn<AwardStoreRepository['releaseHistory']>().mockResolvedValue(undefined),
    latestCatalog: vi.fn<AwardStoreRepository['latestCatalog']>().mockResolvedValue([]),
    historyCatalog: vi.fn<AwardStoreRepository['historyCatalog']>().mockResolvedValue([]),
    history: vi.fn<AwardStoreRepository['history']>().mockResolvedValue([]),
    find: vi.fn<AwardStoreRepository['find']>().mockResolvedValue(saved),
    save: vi.fn<AwardStoreRepository['save']>().mockResolvedValue(undefined),
    recordFailure: vi.fn<AwardStoreRepository['recordFailure']>().mockResolvedValue(undefined),
    scheduleCoverChecks: vi.fn<AwardStoreRepository['scheduleCoverChecks']>().mockResolvedValue(undefined),
  };
  const covers = { verdict: vi.fn<DiscoverCoverCheck['verdict']>().mockResolvedValue('real') };
  const wikipedia = { wikitext: vi.fn<WikipediaClient['wikitext']>().mockResolvedValue(page()) };
  const matcher = {
    match: vi.fn<AwardMatcherService['match']>().mockImplementation((book) => Promise.resolve({ ...matchedItem(book), failed: false })),
  };
  const service = new AwardRefreshService(
    store as unknown as AwardStoreRepository,
    wikipedia as unknown as WikipediaClient,
    matcher as unknown as AwardMatcherService,
    { nodeEnv },
    covers,
  );
  return { service, store, wikipedia, matcher, covers };
}

describe('AwardRefreshService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now });
    for (const level of ['log', 'warn', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('saves a first result, due again in a week', async () => {
    const { service, store, wikipedia } = setup();
    await service.tick();
    expect(wikipedia.wikitext).toHaveBeenCalledExactlyOnceWith('Hugo Award for Best Novel');
    expect(store.save).toHaveBeenCalledExactlyOnceWith(
      { awardId: 'hugo', year: 2026, items: books.map(matchedItem), refreshedAt: now },
      new Date(now.getTime() + 7 * DAY),
      [],
    );
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  it('calls nobody when no award is due', async () => {
    const { service, wikipedia, matcher } = setup({ claims: sharedClaims([]) });
    await service.tick();
    expect(wikipedia.wikitext).not.toHaveBeenCalled();
    expect(matcher.match).not.toHaveBeenCalled();
  });

  it('refreshes one award a minute and never overlaps itself', async () => {
    const { service, store, wikipedia } = setup({ claims: sharedClaims(['hugo', 'nebula']) });
    let answer!: (wikitext: string) => void;
    wikipedia.wikitext.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const run = service.tick();
    await service.tick();
    answer(page());
    await run;
    expect(store.takeDue).toHaveBeenCalledExactlyOnceWith(now);
    wikipedia.wikitext.mockResolvedValue(page(2025));
    await service.tick();
    expect(store.save.mock.calls.map(([{ awardId, year }]) => [awardId, year])).toEqual([
      ['hugo', 2026],
      ['nebula', 2026],
    ]);
  });

  it('refreshes an award once when two instances claim together', async () => {
    const claims = sharedClaims(['hugo']);
    const first = setup({ claims });
    const other = setup({ claims });
    await Promise.all([first.service.tick(), other.service.tick()]);
    expect(first.wikipedia.wikitext.mock.calls.length + other.wikipedia.wikitext.mock.calls.length).toBe(1);
  });

  it('comes back in a day while a book is unmatched', async () => {
    const { service, store, matcher } = setup();
    matcher.match.mockResolvedValueOnce({ item: unmatchedAwardItem(winner), matched: false, failed: false });
    await service.tick();
    const [award, dueAt] = store.save.mock.calls[0];
    expect(award.items.map(({ matched }) => matched)).toEqual([false, true, true]);
    expect(dueAt).toEqual(new Date(now.getTime() + DAY));
  });

  it('keeps matched books and searches only new and unmatched ones', async () => {
    const saved = stored({ items: [matchedItem(winner), { item: unmatchedAwardItem(second), matched: false }] });
    const { service, store, matcher } = setup({ saved });
    await service.tick();
    expect(matcher.match.mock.calls.map(([book]) => book.title)).toEqual([second.title, third.title]);
    expect(store.save.mock.calls[0][0].items).toEqual(books.map(matchedItem));
  });

  it('searches again for a matched book without a cover, and keeps its match when that finds nothing', async () => {
    const bare = (book: AwardBook): AwardItem => ({ item: { ...unmatchedAwardItem(book), isbn13: '9781250799081' }, matched: true });
    const { service, store, matcher } = setup({ saved: stored({ items: [bare(winner), bare(second), matchedItem(third)] }) });
    matcher.match.mockResolvedValueOnce({ item: unmatchedAwardItem(winner), matched: false, failed: true });
    await service.tick();
    expect(matcher.match.mock.calls.map(([book]) => book.title)).toEqual([winner.title, second.title]);
    const { coverUrl } = matchedItem(second).item;
    const completed = { item: { ...bare(second).item, coverUrl }, matched: true, coverChecked: 3 };
    expect(store.save.mock.calls[0][0].items).toEqual([{ ...bare(winner), failed: true }, completed, matchedItem(third)]);
  });

  it('keeps the IDs of an earlier match that a new one lacks', async () => {
    const earlier = { item: { ...unmatchedAwardItem(winner), isbn13: '9781250799081', audibleId: 'B0F1DPWVHS' }, matched: true };
    const { service, store } = setup({ saved: stored({ items: [earlier, matchedItem(second), matchedItem(third)] }) });
    await service.tick();
    const { coverUrl } = matchedItem(winner).item;
    expect(store.save.mock.calls[0][0].items[0]).toEqual({ item: { ...earlier.item, coverUrl }, matched: true, coverChecked: 3 });
  });

  it('updates the result of a kept book that has since won', async () => {
    const saved = stored({ items: books.map((book) => matchedItem({ ...book, result: 'nominee' })) });
    const { service, store, matcher } = setup({ saved });
    await service.tick();
    expect(matcher.match).not.toHaveBeenCalled();
    expect(store.save.mock.calls[0][0].items).toEqual(books.map(matchedItem));
  });

  it('shows a book without a cover when matching it throws', async () => {
    const { service, store, matcher } = setup();
    matcher.match.mockRejectedValueOnce(new Error('Unexpected'));
    await service.tick();
    const [award, dueAt] = store.save.mock.calls[0];
    expect(award.items).toEqual([{ item: unmatchedAwardItem(winner), matched: false, failed: true }, matchedItem(second), matchedItem(third)]);
    expect(dueAt).toEqual(new Date(now.getTime() + DAY));
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  it('searches a match again every day until no provider fails, keeping what it found', async () => {
    const partial: AwardItem = { item: { ...matchedItem(winner).item, audibleId: 'B0F1DPWVHS' }, matched: true, failed: true };
    const first = setup();
    first.matcher.match.mockResolvedValueOnce({ item: partial.item, matched: true, failed: true });
    await first.service.tick();
    expect(first.store.save).toHaveBeenCalledExactlyOnceWith(
      { awardId: 'hugo', year: 2026, items: [partial, matchedItem(second), matchedItem(third)], refreshedAt: now },
      new Date(now.getTime() + DAY),
      [],
    );

    const again = setup({ saved: first.store.save.mock.calls[0][0] });
    again.matcher.match.mockResolvedValueOnce({ item: unmatchedAwardItem(winner), matched: false, failed: true });
    await again.service.tick();
    expect(again.matcher.match.mock.calls.map(([book]) => book.title)).toEqual([winner.title]);
    expect(again.store.save.mock.calls[0][0].items[0]).toEqual(partial);
    expect(again.store.save.mock.calls[0][1]).toEqual(new Date(now.getTime() + DAY));

    const last = setup({ saved: again.store.save.mock.calls[0][0] });
    await last.service.tick();
    expect(last.matcher.match).toHaveBeenCalledOnce();
    expect(last.store.save.mock.calls[0][0].items[0]).toEqual({ item: partial.item, matched: true, coverChecked: 3 });
    expect(last.store.save.mock.calls[0][1]).toEqual(new Date(now.getTime() + 7 * DAY));
  });

  it('logs a book that could not be matched apart from the refresh, which succeeds', async () => {
    const { service, matcher } = setup();
    matcher.match.mockRejectedValueOnce(new Error('Unexpected'));
    await service.tick();
    const warnings = vi.mocked(Logger.prototype.warn).mock.calls.map(([message]) => String(message));
    expect(warnings).toEqual([expect.stringMatching(/^\[discover\.award_match\] \[fail\] awardId=hugo durationMs=\d+ errorClass=Error error="/)]);
  });

  describe('when the page goes back to an older year', () => {
    const since = (days: number) => ({ year: 2025, since: new Date(now.getTime() - days * DAY).toISOString() });
    const retryAt = new Date(now.getTime() + 6 * HOUR);

    it('keeps the saved year on the first read and notes the older one', async () => {
      const saved = stored();
      const { service, store, wikipedia, matcher } = setup({ saved });
      wikipedia.wikitext.mockResolvedValue(page(2025));
      await service.tick();
      expect(store.save).toHaveBeenCalledExactlyOnceWith({ ...saved, older: since(0) }, retryAt);
      expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith('hugo', retryAt);
      expect(matcher.match).not.toHaveBeenCalled();
    });

    it('goes on waiting within seven days', async () => {
      const { service, store, wikipedia } = setup({ saved: stored({ older: since(6.9) }) });
      wikipedia.wikitext.mockResolvedValue(page(2025));
      await service.tick();
      expect(store.save).not.toHaveBeenCalled();
      expect(store.recordFailure).toHaveBeenCalledOnce();
    });

    it('takes the older year once it has been the answer for seven days', async () => {
      const { service, store, wikipedia } = setup({ saved: stored({ older: since(7) }) });
      wikipedia.wikitext.mockResolvedValue(page(2025));
      await service.tick();
      expect(store.save).toHaveBeenCalledExactlyOnceWith(
        { awardId: 'hugo', year: 2025, items: books.map(matchedItem), refreshedAt: now },
        new Date(now.getTime() + 7 * DAY),
        [],
      );
    });

    it.each([
      ['another older year', page(2024), { year: 2024, since: now.toISOString() }],
      ['no usable result', 'The page was replaced.', undefined],
    ])('starts the wait again after %s', async (_name, wikitext, older) => {
      const saved = stored({ older: since(8) });
      const { service, store, wikipedia } = setup({ saved });
      wikipedia.wikitext.mockResolvedValue(wikitext);
      await service.tick();
      expect(store.save).toHaveBeenCalledExactlyOnceWith({ ...saved, older }, retryAt);
    });

    it('forgets the older year when the saved one is back', async () => {
      const { service, store } = setup({ saved: stored({ older: since(8) }) });
      await service.tick();
      expect(store.save.mock.calls[0][0]).toEqual({ awardId: 'hugo', year: 2026, items: books.map(matchedItem), refreshedAt: now });
    });

    it('leaves the wait alone when Wikipedia cannot be reached', async () => {
      const { service, store, wikipedia } = setup({ saved: stored({ older: since(8) }) });
      wikipedia.wikitext.mockRejectedValue(new DiscoverSourceError('Unavailable', 'source'));
      await service.tick();
      expect(store.save).not.toHaveBeenCalled();
    });
  });

  describe('when the page has a newer year', () => {
    const newer = [4, 5, 6].map((n): AwardBook => ({ title: `Book ${n}`, authors: [`Author ${n}`], result: n === 4 ? 'winner' : 'nominee' }));

    it.each([
      ['the next year', 2025, page(2026, newer)],
      ['the next year, above the saved one', 2025, `${page(2026, newer)}\n${page(2025)}`],
      ['a year after one that was skipped', 2024, `${page(2026, newer)}\n${page(2024)}`],
    ])('saves %s', async (_name, year, wikitext) => {
      const { service, store, wikipedia } = setup({ saved: stored({ year }) });
      wikipedia.wikitext.mockResolvedValue(wikitext);
      await service.tick();
      expect(store.save.mock.calls.map(([award]) => award.year)).toEqual([2026]);
    });

    it.each([
      ['jumps two years', 2024, page(2026, newer)],
      ['jumps two years and has another winner in the saved one', 2024, `${page(2026, newer)}\n${page(2024, newer)}`],
      ['has the saved books under the next year', 2025, page(2026)],
      ['has the saved books under a year between', 2024, `${page(2026, newer)}\n${page(2025)}`],
    ])('keeps the saved year when the page %s', async (_name, year, wikitext) => {
      const { service, store, wikipedia } = setup({ saved: stored({ year }) });
      wikipedia.wikitext.mockResolvedValue(wikitext);
      await service.tick();
      expect(store.save).not.toHaveBeenCalled();
      expect(store.history).not.toHaveBeenCalled();
      expect(store.recordFailure).toHaveBeenCalledOnce();
    });

    it('moves the saved newest year with its details even when it is missing from the new page', async () => {
      const saved = stored({ year: 2025 });
      const { service, store, wikipedia } = setup({ saved });
      wikipedia.wikitext.mockResolvedValue(page(2026, newer));
      await service.tick();
      expect(store.save.mock.calls[0][2]).toEqual([yearFromLatest(saved)]);
    });

    it('uses the page for older years and keeps only details that still describe the listed work', async () => {
      const saved = stored({ year: 2025 });
      const { service, store, wikipedia } = setup({ saved });
      const corrected = { ...second, title: `${second.title}: The Corrected Title` };
      const changedAuthor = { ...third, authors: ['Corrected Author'] };
      const historical = yearFromLatest(stored({ year: 2023 }));
      store.history.mockResolvedValue([{ awardId: 'hugo', ...historical }]);
      wikipedia.wikitext.mockResolvedValue([page(2026, newer), page(2025, [winner, corrected, changedAuthor]), page(2024)].join('\n'));
      await service.tick();
      expect(store.save.mock.calls[0][2]).toEqual([
        { year: 2025, books: [winner, corrected, changedAuthor], details: [bookDetail(matchedItem(winner), saved.refreshedAt), null, null] },
        { year: 2024, books, details: [null, null, null] },
      ]);
    });
  });

  describe('historical book lookups', () => {
    function claim(overrides: Partial<ClaimedAwardYear> = {}): ClaimedAwardYear {
      return { awardId: 'hugo', year: 2025, books, details: [null, null, null], leaseUntil: new Date(now.getTime() + HOUR), ...overrides };
    }

    it('gives a newest-year refresh the entire tick', async () => {
      const { service, store } = setup();
      store.takeHistoryDue.mockResolvedValue(claim());
      await service.tick();
      expect(store.takeHistoryDue).not.toHaveBeenCalled();
      expect(store.save).toHaveBeenCalledOnce();
    });

    it('attempts one year and saves each book on its own', async () => {
      const { service, store } = setup({ claims: sharedClaims([]) });
      const year = claim();
      store.takeHistoryDue.mockResolvedValueOnce(year);
      await service.tick();
      expect(store.takeHistoryDue).toHaveBeenNthCalledWith(1, now);
      expect(store.saveHistoryProgress).toHaveBeenCalledTimes(3);
      expect(year.details).toEqual(books.map((book) => bookDetail(matchedItem(book), now)));
      expect(store.releaseHistory).toHaveBeenCalledExactlyOnceWith(year, now);
    });

    it('gives the year back on shutdown after the save in progress, then stops', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const year = claim({ books: [winner, ...Array(8).fill(second)], details: Array(9).fill(null) });
      store.takeHistoryDue.mockResolvedValue(year);
      let finishSave!: (saved: boolean) => void;
      store.saveHistoryProgress.mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)));
      const run = service.tick();
      await vi.waitFor(() => expect(store.saveHistoryProgress).toHaveBeenCalledOnce());
      const stopped = service.onModuleDestroy();
      await Promise.resolve();
      expect(store.releaseHistory).not.toHaveBeenCalled();
      finishSave(true);
      let released = false;
      store.releaseHistory.mockImplementationOnce(async () => {
        await nextTurn();
        released = true;
      });
      await stopped;
      expect(released).toBe(true);
      await run;
      expect(store.releaseHistory).toHaveBeenCalledExactlyOnceWith(year, expect.any(Date));
      expect(store.saveHistoryProgress).toHaveBeenCalledOnce();
      expect(matcher.match.mock.calls.length).toBeLessThan(9);
      await service.tick();
      expect(store.takeHistoryDue).toHaveBeenCalledOnce();
    });

    it('releases on shutdown without waiting for a provider, and saves nothing after it', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      store.takeHistoryDue.mockResolvedValue(claim({ books: [winner], details: [null] }));
      let answer!: () => void;
      matcher.match.mockImplementationOnce((book) => new Promise((resolve) => (answer = () => resolve({ ...matchedItem(book), failed: false }))));
      const run = service.tick();
      await vi.waitFor(() => expect(matcher.match).toHaveBeenCalledOnce());
      await service.onModuleDestroy();
      expect(store.releaseHistory).toHaveBeenCalledOnce();
      answer();
      await run;
      expect(store.saveHistoryProgress).not.toHaveBeenCalled();
      expect(store.releaseHistory).toHaveBeenCalledOnce();
    });

    it('gives back a year claimed while shutting down', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      let give!: (year: ClaimedAwardYear) => void;
      store.takeHistoryDue.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
      const run = service.tick();
      await vi.waitFor(() => expect(store.takeHistoryDue).toHaveBeenCalledOnce());
      const stopped = service.onModuleDestroy();
      give(claim());
      await stopped;
      expect(store.releaseHistory).toHaveBeenCalledOnce();
      await run;
      expect(matcher.match).not.toHaveBeenCalled();
      expect(store.releaseHistory).toHaveBeenCalledOnce();
    });

    it('keeps nothing of finished claims and saves', async () => {
      const { service, store } = setup({ claims: sharedClaims([]) });
      store.takeHistoryDue.mockResolvedValueOnce(claim());
      await service.tick();
      await expect((service as unknown as { writes: Promise<unknown> }).writes).resolves.toBeUndefined();
    });

    it('gives back a newest award claimed while shutting down, without refreshing it', async () => {
      const { service, store, wikipedia } = setup();
      let give!: (id: AwardId) => void;
      store.takeDue.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
      const run = service.tick();
      await vi.waitFor(() => expect(store.takeDue).toHaveBeenCalledOnce());
      const stopped = service.onModuleDestroy();
      give('hugo');
      await Promise.all([stopped, run]);
      expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith('hugo', expect.any(Date));
      expect(wikipedia.wikitext).not.toHaveBeenCalled();
      expect(store.takeHistoryDue).not.toHaveBeenCalled();
    });

    it('makes an award refresh cut off by shutdown due again at once', async () => {
      const { service, store, wikipedia } = setup();
      wikipedia.wikitext.mockReturnValueOnce(new Promise(() => undefined));
      void service.tick();
      await vi.waitFor(() => expect(wikipedia.wikitext).toHaveBeenCalledOnce());
      await service.onModuleDestroy();
      expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith('hugo', new Date());
      expect(store.releaseHistory).not.toHaveBeenCalled();
    });

    it('looks up a few books at once and saves them one at a time', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const listed = Array.from({ length: 7 }, (_, n) => ({ ...winner, title: `Book ${n}` }));
      store.takeHistoryDue.mockResolvedValueOnce(claim({ books: listed, details: listed.map(() => null) }));
      const running = { lookups: 0, mostLookups: 0, saves: 0, mostSaves: 0 };
      matcher.match.mockImplementation(async (book) => {
        running.mostLookups = Math.max(running.mostLookups, ++running.lookups);
        await nextTurn();
        running.lookups--;
        return { ...matchedItem(book), failed: false };
      });
      store.saveHistoryProgress.mockImplementation(async () => {
        running.mostSaves = Math.max(running.mostSaves, ++running.saves);
        await Promise.resolve();
        running.saves--;
        return true;
      });
      await service.tick();
      expect(running).toEqual({ lookups: 0, mostLookups: LOOKUPS_AT_ONCE, saves: 0, mostSaves: 1 });
      expect(store.saveHistoryProgress).toHaveBeenCalledTimes(7);
    });

    it('starts no more lookups and releases the year when a save fails', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const listed = Array.from({ length: 9 }, (_, n) => ({ ...winner, title: `Book ${n}` }));
      store.takeHistoryDue.mockResolvedValueOnce(claim({ books: listed, details: listed.map(() => null) }));
      store.saveHistoryProgress.mockRejectedValue(new Error('Database gone'));
      await service.tick();
      expect(store.saveHistoryProgress).toHaveBeenCalledOnce();
      expect(matcher.match).toHaveBeenCalledTimes(LOOKUPS_AT_ONCE);
      expect(store.releaseHistory).toHaveBeenCalledOnce();
    });

    it('starts provider lookups no closer together than Hardcover allows, and does not wait for a reused match', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const reused = matchedItem(second);
      store.latestCatalog.mockResolvedValue([{ awardId: 'nebula', year: 2026, books: [second] }]);
      store.find.mockResolvedValue(stored({ awardId: 'nebula', items: [reused] }));
      store.takeHistoryDue.mockResolvedValueOnce(claim());
      const startedAt: number[] = [];
      matcher.match.mockImplementation((book) => {
        startedAt.push(Date.now());
        return Promise.resolve({ ...matchedItem(book), failed: false });
      });
      pause.mockClear().mockImplementationOnce((ms) => Promise.resolve(void vi.advanceTimersByTime(ms)));
      await service.tick();
      expect(startedAt).toEqual([now.getTime(), now.getTime() + LOOKUP_SPACING_MS]);
      expect(pause).toHaveBeenCalledExactlyOnceWith(LOOKUP_SPACING_MS, undefined, { ref: false });
    });

    it('takes further older years in the same tick until its time is used', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const first = claim();
      const second = claim({ year: 2024 });
      const third = claim({ year: 2023 });
      store.takeHistoryDue.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
      await service.tick();
      expect(store.releaseHistory.mock.calls.map(([year]) => year.year)).toEqual([2025, 2024, 2023]);
      expect(store.takeHistoryDue).toHaveBeenCalledTimes(4);

      matcher.match.mockClear();
      store.releaseHistory.mockClear();
      store.takeHistoryDue.mockReset().mockResolvedValue(claim({ year: 2022 }));
      matcher.match.mockImplementation((book: AwardBook) => {
        vi.advanceTimersByTime(HISTORY_TICK_BUDGET_MS / 2);
        return Promise.resolve({ ...matchedItem(book), failed: false });
      });
      await service.tick();
      // Three books at half the budget each: the first year runs over, so no second one starts.
      expect(store.takeHistoryDue).toHaveBeenCalledOnce();
    });

    describe('saved Google Books covers', () => {
      const googleDetail = (book: AwardBook, extra = {}) => ({
        ...bookDetail({ item: { ...matchedItem(book).item, coverUrl: PLACEHOLDER }, matched: true }, now),
        coverSought: true,
        ...extra,
      });
      const year = (extra = {}) =>
        claim({ details: [googleDetail(winner, extra), bookDetail(matchedItem(second), now), bookDetail(matchedItem(third), now)] });

      it('drops a placeholder and looks the book up again, without bringing the placeholder back', async () => {
        const { service, store, matcher, covers } = setup({ claims: sharedClaims([]) });
        const claimed = year();
        store.takeHistoryDue.mockResolvedValueOnce(claimed);
        covers.verdict.mockResolvedValue('placeholder');
        matcher.match.mockImplementation((book) => Promise.resolve({ item: unmatchedAwardItem(book), matched: true, failed: false }));
        await service.tick();
        expect(matcher.match).toHaveBeenCalledExactlyOnceWith(winner, [PLACEHOLDER]);
        expect(claimed.details[0]?.metadata?.coverUrl).toBeNull();
        expect(claimed.details[0]).toMatchObject({ retryAt: null, rejectedCovers: [PLACEHOLDER] });
      });

      it('keeps a real cover and marks it judged', async () => {
        const { service, store, matcher, covers } = setup({ claims: sharedClaims([]) });
        const claimed = year();
        store.takeHistoryDue.mockResolvedValueOnce(claimed);
        await service.tick();
        expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(PLACEHOLDER);
        expect(matcher.match).not.toHaveBeenCalled();
        expect(claimed.details[0]).toMatchObject({ coverChecked: 3, metadata: { coverUrl: PLACEHOLDER } });
      });

      it('keeps the cover and asks again a day later when the check is indefinite', async () => {
        const { service, store, matcher, covers } = setup({ claims: sharedClaims([]) });
        const claimed = year();
        store.takeHistoryDue.mockResolvedValueOnce(claimed);
        covers.verdict.mockResolvedValue('unknown');
        await service.tick();
        expect(matcher.match).not.toHaveBeenCalled();
        expect(claimed.details[0]).toMatchObject({ coverRetryAt: new Date(now.getTime() + DAY).toISOString(), metadata: { coverUrl: PLACEHOLDER } });
        expect(claimed.details[0]).not.toHaveProperty('coverChecked');
        expect(bookDue(claimed.details[0], now)).toBe(false);
        expect(bookDue(claimed.details[0], new Date(now.getTime() + DAY))).toBe(true);
      });

      it('judges a cover that was judged before the text-page check once more', async () => {
        const { service, store, covers } = setup({ claims: sharedClaims([]) });
        const claimed = year({ coverChecked: true });
        store.takeHistoryDue.mockResolvedValueOnce(claimed);
        await service.tick();
        expect(covers.verdict).toHaveBeenCalledExactlyOnceWith(PLACEHOLDER);
        expect(claimed.details[0]).toMatchObject({ coverChecked: 3 });
      });

      it('does not judge a cover twice', async () => {
        const { service, store, covers } = setup({ claims: sharedClaims([]) });
        store.takeHistoryDue.mockResolvedValueOnce(year({ coverChecked: 3 }));
        await service.tick();
        expect(covers.verdict).not.toHaveBeenCalled();
      });

      describe('books saved without a cover', () => {
        const coverless = (book: AwardBook, extra = {}) => ({
          ...bookDetail({ ...matchedItem(book), item: unmatchedAwardItem(book) }, now),
          ...extra,
        });
        const withCover = (book: AwardBook) => bookDetail(matchedItem(book), now);
        const find = (cover: string | null) => (book: AwardBook) =>
          Promise.resolve({ item: { ...unmatchedAwardItem(book), coverUrl: cover }, matched: true, failed: false });

        it('looks a coverless book up once and saves the cover it finds', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          const claimed = claim({ details: [coverless(winner), withCover(second), withCover(third)] });
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          matcher.match.mockImplementation(find('https://covers.test/new'));
          await service.tick();
          expect(matcher.match).toHaveBeenCalledExactlyOnceWith(winner);
          expect(claimed.details[0]?.metadata?.coverUrl).toBe('https://covers.test/new');
        });

        it('marks a book no provider has a cover for, and does not look it up again', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          const claimed = claim({ details: [coverless(winner), withCover(second), withCover(third)] });
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          matcher.match.mockImplementation(find(null));
          await service.tick();
          expect(claimed.details[0]).toMatchObject({ coverSought: true, metadata: { coverUrl: null } });
          expect(bookDue(claimed.details[0], now)).toBe(false);
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          await service.tick();
          expect(matcher.match).toHaveBeenCalledOnce();
        });

        it('does not claim a year again at once for a coverless book matched while a provider failed', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          const claimed = claim({ details: [coverless(winner), withCover(second), withCover(third)] });
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          matcher.match.mockResolvedValue({ item: unmatchedAwardItem(winner), matched: true, failed: true });
          await service.tick();
          expect(claimed.details[0]).toMatchObject({ retryAt: expect.any(String) });
          expect(bookDue(claimed.details[0], now)).toBe(false);
          expect(nextAttempt(claimed, now)?.getTime()).toBeGreaterThan(now.getTime());
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          await service.tick();
          expect(matcher.match).toHaveBeenCalledOnce();
        });

        it('marks a coverless book as sought only when it was looked up, not when another award had it', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          const claimed = claim({ details: [coverless(winner), withCover(second), withCover(third)] });
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          store.latestCatalog.mockResolvedValue([{ awardId: 'nebula', year: 2025, books: [winner] }]);
          store.find.mockResolvedValue({ ...stored({ awardId: 'nebula' }), items: [{ item: unmatchedAwardItem(winner), matched: true }] });
          await service.tick();
          expect(matcher.match).toHaveBeenCalledExactlyOnceWith(winner);
        });

        it('does not look up a book that was already sought', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          store.takeHistoryDue.mockResolvedValueOnce(
            claim({ details: [coverless(winner, { coverSought: true }), withCover(second), withCover(third)] }),
          );
          await service.tick();
          expect(matcher.match).not.toHaveBeenCalled();
        });

        it('keeps the book and retries later when the lookup fails', async () => {
          const { service, store, matcher } = setup({ claims: sharedClaims([]) });
          const claimed = claim({ details: [coverless(winner), withCover(second), withCover(third)] });
          store.takeHistoryDue.mockResolvedValueOnce(claimed);
          matcher.match.mockResolvedValue({ item: unmatchedAwardItem(winner), matched: false, failed: true });
          await service.tick();
          expect(claimed.details[0]).not.toHaveProperty('coverSought');
          expect(claimed.details[0]?.metadata).not.toBeNull();
          expect(claimed.details[0]?.retryAt).not.toBeNull();
          expect(bookDue(claimed.details[0], new Date(now.getTime() + 8 * DAY))).toBe(true);
        });
      });

      it('makes the saved years due once per process', async () => {
        const { service, store } = setup({ claims: sharedClaims([]) });
        await service.tick();
        await service.tick();
        expect(store.scheduleCoverChecks).toHaveBeenCalledExactlyOnceWith(now);
      });
    });

    describe('a cover judged too small that another award still holds', () => {
      const SMALL = 'https://covers.test/small';
      const saved = (state: object, coverUrl: string | null = SMALL) => {
        const { metadata } = bookDetail(matchedItem(winner), now);
        return { metadata: { ...metadata!, coverUrl }, retryAt: null, ...state };
      };

      /** The claims a store would give: the newest year with something due, as long as one is. */
      function archive(details: object) {
        const context = setup({ claims: sharedClaims([]) });
        const { store, covers, matcher } = context;
        const newest = claim({ awardId: 'nebula', year: 2022, books: [winner], details: [details as never] });
        const older = claim({ awardId: 'nebula', year: 2010, books: [second], details: [null] });
        const other = {
          awardId: 'hugo' as const,
          year: 2022,
          books: [winner],
          details: [saved({ coverRetryAt: new Date(now.getTime() + DAY).toISOString() })],
        };
        const claims: number[] = [];
        store.takeHistoryDue.mockImplementation((at) => {
          const due = [newest, older].find((entry) => {
            const next = nextAttempt(entry, at);
            return !!next && next <= at;
          });
          if (!due || claims.length >= 10) return Promise.resolve(null);
          claims.push(due.year);
          return Promise.resolve(due);
        });
        store.historyCatalog.mockResolvedValue([{ awardId: 'hugo', year: 2022, books: [winner] }]);
        store.history.mockResolvedValue([other]);
        covers.verdict.mockImplementation((url) => Promise.resolve(url === SMALL ? 'placeholder' : 'real'));
        matcher.match.mockImplementation((book) => Promise.resolve({ ...matchedItem(book), failed: false }));
        return { ...context, newest, older, claims };
      }

      it.each([
        ['still unjudged', saved({})],
        ['already dropped, with nothing remembered', saved({ coverChecked: 3, retryAt: now.toISOString() }, null)],
      ])('stays away, and older years get their turn, from a saved book %s', async (_name, details) => {
        const { service, newest, older, claims, matcher } = archive(details);
        await service.tick();
        expect(claims.length).toBeLessThan(5);
        expect(claims).toContain(2010);
        expect(older.details[0]?.metadata).not.toBeNull();
        expect(newest.details[0]?.metadata?.coverUrl).toBe(matchedItem(winner).item.coverUrl);
        expect(matcher.match.mock.calls.map(([book]) => book.title)).toEqual([winner.title, second.title]);
      });
    });

    it('resumes unfinished work and retries a true miss 30 days after its attempt', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const miss = { matched: false, item: unmatchedAwardItem(second) };
      const year = claim({ details: [bookDetail(matchedItem(winner), now), bookDetail(miss, now), null] });
      store.takeHistoryDue.mockResolvedValueOnce(year);
      await service.tick();
      expect(matcher.match).toHaveBeenCalledExactlyOnceWith(third);
      expect(year.details[1]?.retryAt).toBe(new Date(now.getTime() + 30 * DAY).toISOString());

      const again = setup({ claims: sharedClaims([]) });
      vi.setSystemTime(new Date(now.getTime() + 30 * DAY));
      again.store.takeHistoryDue.mockResolvedValueOnce(claim({ details: year.details, leaseUntil: new Date(Date.now() + HOUR) }));
      await again.service.tick();
      expect(again.matcher.match).toHaveBeenCalledExactlyOnceWith(second);
    });

    it('pauses for a day once several lookups in a tick fail with none found', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const year = claim();
      const next = claim({ year: 2024 });
      store.takeHistoryDue.mockResolvedValueOnce(year).mockResolvedValueOnce(next);
      matcher.match.mockRejectedValue(new Error('Providers unavailable'));
      await service.tick();
      const tomorrow = new Date(now.getTime() + DAY);
      expect(matcher.match).toHaveBeenCalledTimes(3);
      expect(year.details).toEqual(Array(3).fill({ metadata: null, retryAt: tomorrow.toISOString(), failed: true }));
      expect(store.saveHistoryProgress.mock.calls.map(([, , outageUntil]) => outageUntil)).toEqual([undefined, undefined, tomorrow]);
      expect(store.takeHistoryDue).toHaveBeenCalledOnce();
      expect(store.releaseHistory).toHaveBeenCalledOnce();
    });

    it('reaches an older year although two newer ones cause a pause every time', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const failed = { metadata: null, retryAt: now.toISOString(), failed: true as const };
      const unfindable = (year: number) => [1, 2, 3].map((n) => ({ ...winner, title: `Unfindable ${year} ${n}` }));
      const years = [2022, 2021, 2010].map((year) => {
        const listed = year === 2010 ? [winner] : unfindable(year);
        return { ...claim({ year, books: listed, details: listed.map(() => ({ ...failed })) }), next: now };
      });
      let pausedUntil = now;
      const claims: number[] = [];
      // The store's order for years with every book tried: the longest wait first, then the newest.
      store.takeHistoryDue.mockImplementation((at) => {
        const due = years.filter(({ next }) => next <= at).sort((a, b) => a.next.getTime() - b.next.getTime() || b.year - a.year);
        if (at < pausedUntil || !due.length) return Promise.resolve(null);
        claims.push(due[0].year);
        return Promise.resolve({ ...due[0], details: due[0].details, leaseUntil: new Date(at.getTime() + HOUR) });
      });
      store.saveHistoryProgress.mockImplementation((saved, at, outageUntil) => {
        const entry = years.find(({ year }) => year === saved.year)!;
        entry.next = outageUntil ? new Date(outageUntil.getTime() + DAY) : (nextAttempt(saved, at) ?? new Date(8.64e15));
        if (outageUntil) pausedUntil = outageUntil;
        return Promise.resolve(true);
      });
      matcher.match.mockImplementation((book) =>
        book.title === winner.title ? Promise.resolve({ ...matchedItem(book), failed: false }) : Promise.reject(new Error('Not found')),
      );
      for (let day = 0; day < 6; day++) {
        vi.setSystemTime(new Date(now.getTime() + day * DAY));
        await service.tick();
      }
      expect(claims.slice(0, 3)).toEqual([2022, 2021, 2010]);
    });

    it('looks up books never tried before those that failed, so failures do not use up every turn', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const failed = { metadata: null, retryAt: now.toISOString(), failed: true as const };
      store.takeHistoryDue.mockResolvedValueOnce(claim({ details: [failed, failed, null] }));
      await service.tick();
      expect(matcher.match.mock.calls.map(([{ title }]) => title)).toEqual([third.title, winner.title, second.title]);
    });

    it('pauses when the providers go down partway through a run', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const listed = Array.from({ length: 40 }, (_, n) => ({ ...winner, title: `Book ${n}` }));
      store.takeHistoryDue.mockResolvedValueOnce(claim({ books: listed, details: listed.map(() => null) }));
      matcher.match.mockRejectedValue(new Error('Providers unavailable')).mockResolvedValueOnce({ ...matchedItem(winner), failed: false });
      await service.tick();
      expect(store.saveHistoryProgress).toHaveBeenCalledTimes(1 + OUTAGE_IN_A_ROW);
      expect(store.saveHistoryProgress.mock.calls.at(-1)![2]).toEqual(new Date(now.getTime() + DAY));
      expect(store.takeHistoryDue).toHaveBeenCalledOnce();
    });

    it('carries on past one failed lookup when another book is found', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const year = claim();
      store.takeHistoryDue.mockResolvedValueOnce(year);
      matcher.match.mockRejectedValueOnce(new Error('Provider timeout'));
      await service.tick();
      expect(matcher.match).toHaveBeenCalledTimes(3);
      expect(store.saveHistoryProgress.mock.calls.every(([, , outageUntil]) => outageUntil === undefined)).toBe(true);
    });

    it('moves the next attempt forward when a claimed year has nothing due yet', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const later = new Date(now.getTime() + DAY).toISOString();
      const waiting = { ...bookDetail(matchedItem(winner), now), coverRetryAt: later };
      const year = claim({ books: [winner], details: [waiting] });
      store.takeHistoryDue.mockResolvedValueOnce(year);
      await service.tick();
      expect(matcher.match).not.toHaveBeenCalled();
      expect(store.saveHistoryProgress).toHaveBeenCalledExactlyOnceWith(year, now);
      expect(store.takeHistoryDue).toHaveBeenCalledTimes(2);
    });

    it('waits a week before searching a match again when a provider failed', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const year = claim({ books: [winner], details: [null] });
      store.takeHistoryDue.mockResolvedValueOnce(year);
      matcher.match.mockResolvedValueOnce({ ...matchedItem(winner), failed: true });
      await service.tick();
      expect(year.details[0]).toMatchObject({ retryAt: new Date(now.getTime() + 7 * DAY).toISOString(), failed: true });
      expect(store.saveHistoryProgress).toHaveBeenCalledExactlyOnceWith(year, now, undefined);
    });

    it('reuses a complete match from another award without calling the providers', async () => {
      const { service, store, matcher } = setup({ claims: sharedClaims([]) });
      const title = `${winner.title}: A Novel`;
      const authors = ['A Pen Name', winner.authors[0]];
      const otherAward = stored({ awardId: 'nebula', items: [matchedItem({ ...winner, title, authors })] });
      store.latestCatalog.mockResolvedValueOnce([{ awardId: 'nebula', year: otherAward.year, books: [{ ...winner, title, authors }] }]);
      store.find.mockResolvedValueOnce(otherAward);
      const year = claim({ books: [winner], details: [null] });
      store.takeHistoryDue.mockResolvedValueOnce(year);
      await service.tick();
      expect(matcher.match).not.toHaveBeenCalled();
      expect(year.details[0]?.metadata?.coverUrl).toBe(otherAward.items[0].item.coverUrl);
      expect(year.details[0]?.retryAt).toBeNull();
    });
  });

  it.each([
    ['no table', 'The page was replaced.'],
    ['no winner', page(2026, [second, third, { ...winner, result: 'nominee' }])],
    ['two books', page(2026, [winner, second])],
    ['a result dated after this year', page(2027)],
  ])('keeps the saved row when the page has %s', async (_name, wikitext) => {
    const { service, store, wikipedia, matcher } = setup({ saved: stored() });
    wikipedia.wikitext.mockResolvedValue(wikitext);
    await service.tick();
    expect(store.save).not.toHaveBeenCalled();
    expect(matcher.match).not.toHaveBeenCalled();
    expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith('hugo', new Date(now.getTime() + 6 * HOUR));
  });

  it('tries a failed award again in six hours and goes on to the next one', async () => {
    const { service, store, wikipedia } = setup({ claims: sharedClaims(['hugo', 'clarke']) });
    wikipedia.wikitext.mockRejectedValueOnce(new DiscoverSourceError('Unavailable', 'source'));
    store.recordFailure.mockRejectedValueOnce(new Error('Database unavailable'));
    await service.tick();
    expect(store.recordFailure).toHaveBeenCalledExactlyOnceWith('hugo', new Date(now.getTime() + 6 * HOUR));
    await service.tick();
    expect(store.save.mock.calls.map(([{ awardId }]) => awardId)).toEqual(['clarke']);
  });

  it('survives a failed claim', async () => {
    const { service, store } = setup();
    store.takeDue.mockRejectedValueOnce(new Error('Database unavailable'));
    await service.tick();
    expect(store.recordFailure).not.toHaveBeenCalled();
    await service.tick();
    expect(store.save).toHaveBeenCalledOnce();
  });

  it('does nothing on schedule in test mode', async () => {
    const { service, store } = setup({ nodeEnv: 'test' });
    await service.tick();
    expect(store.takeDue).not.toHaveBeenCalled();
  });
});
