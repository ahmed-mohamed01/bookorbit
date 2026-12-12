import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DiscoverSourceError } from '../providers/discover-source';
import { unmatchedAwardItem, type AwardMatcherService } from './award-matcher.service';
import type { AwardBook } from './award-parser';
import { AwardRefreshService } from './award-refresh.service';
import type { AwardItem, AwardStoreRepository, StoredAward } from './award-store.repository';
import type { AwardId } from './award.config';
import type { WikipediaClient } from './wikipedia.client';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const now = new Date('2026-12-12T12:00:00Z');

const winner: AwardBook = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' };
const second: AwardBook = { title: 'The Raven Scholar', authors: ['Antonia Hodgson'], result: 'nominee' };
const third: AwardBook = { title: 'Shroud', authors: ['Adrian Tchaikovsky'], result: 'nominee' };
const books = [winner, second, third];

function page(year = 2026, entries = books): string {
  const rows = entries.map(({ title, authors, result }) => `|-\n| ${year}\n| ${authors[0]}${result === 'winner' ? '*' : ''}\n| ${title}`);
  return `{| class="wikitable"\n! Year !! Author !! Novel\n${rows.join('\n')}\n|}`;
}

function matchedItem(book: AwardBook): AwardItem {
  return { item: { ...unmatchedAwardItem(book), coverUrl: `https://covers.test/${encodeURIComponent(book.title)}` }, matched: true };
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
    find: vi.fn<AwardStoreRepository['find']>().mockResolvedValue(saved),
    save: vi.fn<AwardStoreRepository['save']>().mockResolvedValue(undefined),
    recordFailure: vi.fn<AwardStoreRepository['recordFailure']>().mockResolvedValue(undefined),
  };
  const wikipedia = { wikitext: vi.fn<WikipediaClient['wikitext']>().mockResolvedValue(page()) };
  const matcher = {
    match: vi.fn<AwardMatcherService['match']>().mockImplementation((book) => Promise.resolve({ ...matchedItem(book), failed: false })),
  };
  const service = new AwardRefreshService(
    store as unknown as AwardStoreRepository,
    wikipedia as unknown as WikipediaClient,
    matcher as unknown as AwardMatcherService,
    { nodeEnv },
  );
  return { service, store, wikipedia, matcher };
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
    const completed = { item: { ...bare(second).item, coverUrl }, matched: true };
    expect(store.save.mock.calls[0][0].items).toEqual([bare(winner), completed, matchedItem(third)]);
  });

  it('keeps the IDs of an earlier match that a new one lacks', async () => {
    const earlier = { item: { ...unmatchedAwardItem(winner), isbn13: '9781250799081', audibleId: 'B0F1DPWVHS' }, matched: true };
    const { service, store } = setup({ saved: stored({ items: [earlier, matchedItem(second), matchedItem(third)] }) });
    await service.tick();
    const { coverUrl } = matchedItem(winner).item;
    expect(store.save.mock.calls[0][0].items[0]).toEqual({ item: { ...earlier.item, coverUrl }, matched: true });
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
    expect(award.items).toEqual([{ item: unmatchedAwardItem(winner), matched: false }, matchedItem(second), matchedItem(third)]);
    expect(dueAt).toEqual(new Date(now.getTime() + DAY));
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  it.each([
    ['no table', 'The page was replaced.'],
    ['no winner', page(2026, [second, third, { ...winner, result: 'nominee' }])],
    ['two books', page(2026, [winner, second])],
    ['a result older than the saved one', page(2025)],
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
