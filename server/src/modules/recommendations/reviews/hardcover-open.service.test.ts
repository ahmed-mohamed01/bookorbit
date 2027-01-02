import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { MemoryDiscoverCache } from '../discover-cache';
import { HardcoverFeelClient } from '../feel/hardcover-feel.client';
import { REFUSED_REST_MS } from '../feel/hardcover-rest';
import { HARDCOVER_DUE, HARDCOVER_REVIEWS, SAVED_REVIEWS_VERSION, type ReaderReview, type SavedReviews } from '../feel/reader-reviews';
import { RecordSourcesService } from '../feel/record-sources.service';
import type { OpinionBook } from '../opinions/opinion-sources';
import { workKey } from '../pipeline/work-identity';
import { HardcoverOpenService } from './hardcover-open.service';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-30T12:00:00Z').getTime();
const book: OpinionBook = { title: 'The Glass Orchard', author: 'Ira Vell' };
const other: OpinionBook = { title: 'A Lantern for the Silt Road', author: 'Mara Quill' };
const reviews: ReaderReview[] = [
  { id: '1', text: 'A long and thoughtful opinion about the people and the place of this book.', rating: 5, likes: 4 },
];
const keyOf = (value: OpinionBook) => workKey({ title: value.title, authors: [value.author] });
const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

function harness(initial?: SavedReviews) {
  const rows = new Map<string, unknown>();
  if (initial) rows.set(keyOf(book), initial);
  const waiting = new MemoryDiscoverCache();
  const cache = {
    addDue: vi.fn(waiting.addDue.bind(waiting)),
    removeDue: vi.fn(waiting.removeDue.bind(waiting)),
    get: vi.fn((kind: string, domain: string, key: string) => {
      expect([kind, domain]).toEqual(['feel', HARDCOVER_REVIEWS]);
      return Promise.resolve(rows.get(key));
    }),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      rows.set(key, value);
      return Promise.resolve();
    }),
  };
  const npr = { forBook: vi.fn(() => Promise.resolve([])) };
  const sources = new RecordSourcesService({ ...cache, getMany: vi.fn() } as never, npr as never);
  const hardcover = {
    apiKey: vi.fn(() => Promise.resolve<string | null>('key')),
    restUntil: 0,
    reviewsRestingUntil: vi.fn(() => Promise.resolve(hardcover.restUntil > Date.now() ? hardcover.restUntil : 0)),
    reviewsForOpen: vi.fn(),
  };
  const service = new HardcoverOpenService(cache as never, hardcover as never, sources);
  /** Fails the next lookup as the client does: a refusal begins its rest first. */
  const fail = (error: unknown, restMs = 0) =>
    hardcover.reviewsForOpen.mockImplementationOnce(() => {
      hardcover.restUntil = Date.now() + restMs;
      return Promise.reject(error as Error);
    });
  const marked = (at = Date.now() + DAY) => waiting.nextDue('feel', HARDCOVER_DUE, new Date(at));
  return { service, cache, hardcover, sources, rows, fail, marked };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HardcoverOpenService', () => {
  it.each([
    ['found', reviews, 1],
    ['found', [], 0],
    ['missing', null, 0],
    ['resting', undefined, 0],
  ])('logs a lookup start and a %s outcome for %j', async (outcome, result, count) => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { service, hardcover } = harness();
    hardcover.reviewsForOpen.mockImplementation(() => {
      expect(debug).toHaveBeenCalledWith(`[discover.hardcover_open] [start] workKey=${keyOf(book)} - reading Hardcover reviews for an open book`);
      vi.advanceTimersByTime(35);
      return Promise.resolve(result);
    });

    expect(await service.open(book)).toBe(outcome === 'resting' ? 'queued' : undefined);
    expect(debug.mock.calls).toEqual([
      [`[discover.hardcover_open] [start] workKey=${keyOf(book)} - reading Hardcover reviews for an open book`],
      [
        `[discover.hardcover_open] [end] workKey=${keyOf(book)} durationMs=35 outcome=${outcome} reviews=${count} - read Hardcover reviews for an open book`,
      ],
    ]);
  });

  it.each(['open', 'lookup'])('logs a cache read failure once during %s without its message', async (phase) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, cache } = harness();
    const apiKey = 'fixture-token-for-hardcover';
    hardcover.apiKey.mockResolvedValue(apiKey);
    hardcover.reviewsForOpen.mockResolvedValue(null);
    if (phase === 'lookup') cache.get.mockResolvedValueOnce(undefined);
    cache.get.mockImplementationOnce(() => {
      vi.advanceTimersByTime(17);
      return Promise.reject(new SyntaxError(`Unexpected token in "${reviews[0].text}" ${apiKey}`));
    });

    expect(await service.open(book)).toBe(phase === 'lookup' ? 'queued' : undefined);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(phase === 'lookup' ? 1 : 0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.hardcover_open] [fail] workKey=${keyOf(book)} durationMs=17 errorClass=SyntaxError error="read failed" - could not read saved Hardcover reviews`,
    );
    expect(warn.mock.calls[0][0]).not.toContain(reviews[0].text);
    expect(warn.mock.calls[0][0]).not.toContain(apiKey);
  });

  it('logs a failed cache write once, through the source save', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, cache } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    cache.set.mockImplementationOnce(() => {
      vi.advanceTimersByTime(23);
      return Promise.reject(new Error('write failed'));
    });

    expect(await service.open(book)).toBe('queued');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.record_source_save] [fail] workKey=${keyOf(book)} source=hardcover reviews=1 durationMs=23 errorClass=Error error="write failed" - could not save reviews for the book record`,
    );
  });

  it('keeps looking up and saving reviews when the logger throws', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {
      throw new Error('logger unavailable');
    });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
      throw new Error('logger unavailable');
    });
    const { service, hardcover, rows, fail } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    fail(new HardcoverRequestError('open', 401), REFUSED_REST_MS);

    await expect(service.open(book)).resolves.toBe('queued');
    expect(warn).toHaveBeenCalledOnce();
    await expect(service.open(other)).resolves.toBe('queued');
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(REFUSED_REST_MS);
    await expect(service.open(other)).resolves.toBeUndefined();
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
    expect(rows.get(keyOf(other))).toMatchObject({ reviews });
    expect(debug).toHaveBeenCalledTimes(5);
  });

  it('asks nothing without a key or with the provider off', async () => {
    const { service, hardcover } = harness();
    hardcover.apiKey.mockResolvedValue(null);
    expect(await service.open(book)).toBeUndefined();
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
  });

  it('asks nothing while Hardcover rests, says queued, and looks the book up once the rest ends', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { service, hardcover, rows } = harness();
    hardcover.restUntil = NOW + 2 * 60_000;
    hardcover.reviewsForOpen.mockResolvedValue(reviews);

    expect(await service.open(book)).toBe('queued');
    expect(await service.open(book)).toBe('queued');
    await vi.advanceTimersByTimeAsync(2 * 60_000 - 1);
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
    expect(await service.open(book)).toBeUndefined();
  });

  it('waits out a rest of several hours', async () => {
    const { service, hardcover } = harness();
    hardcover.restUntil = NOW + 5 * HOUR;
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    expect(await service.open(book)).toBe('queued');
    await vi.advanceTimersByTimeAsync(5 * HOUR - 1);
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();
  });

  it('does not ask again about a waiting book that the background fill saved meanwhile', async () => {
    const { service, hardcover, rows } = harness();
    hardcover.restUntil = NOW + HOUR;
    expect(await service.open(book)).toBe('queued');
    rows.set(keyOf(book), { savedAt: NOW, reviews, version: SAVED_REVIEWS_VERSION });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgets the waiting books once the provider is off', async () => {
    const { service, hardcover } = harness();
    hardcover.restUntil = NOW + HOUR;
    expect(await service.open(book)).toBe('queued');
    hardcover.apiKey.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['saved by this version and younger than 7 days', { savedAt: NOW - 7 * DAY + 1, reviews, version: SAVED_REVIEWS_VERSION }],
    ['this version, empty, and younger than 7 days', { savedAt: NOW - 6 * DAY, reviews: [], version: SAVED_REVIEWS_VERSION }],
  ])('asks nothing for a row %s', async (_, saved) => {
    const { service, hardcover } = harness(saved);
    expect(await service.open(book)).toBeUndefined();
    expect(hardcover.reviewsForOpen).not.toHaveBeenCalled();
  });

  it.each([
    ['reviews 7 days old', { savedAt: NOW - 7 * DAY, reviews, version: SAVED_REVIEWS_VERSION }],
    ['an empty row older than 7 days', { savedAt: NOW - 8 * DAY, reviews: [], version: SAVED_REVIEWS_VERSION }],
    ['a row saved before short reviews were kept', { savedAt: NOW - DAY, reviews }],
  ])('replaces %s without holding the page', async (_, saved) => {
    const { service, hardcover, rows } = harness(saved);
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledWith({ title: book.title, authors: [book.author] }, 'key');
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews, version: SAVED_REVIEWS_VERSION });
  });

  it('saves what a first open finds and answers once it is saved', async () => {
    const { service, hardcover, rows } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    expect(await service.open(book)).toBeUndefined();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews, version: SAVED_REVIEWS_VERSION });
  });

  it('saves an empty answer, and does not ask again within 7 days', async () => {
    const { service, hardcover, rows } = harness();
    hardcover.reviewsForOpen.mockResolvedValue([]);
    expect(await service.open(book)).toBeUndefined();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews: [], version: SAVED_REVIEWS_VERSION });
    vi.advanceTimersByTime(6 * DAY);
    expect(await service.open(book)).toBeUndefined();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
  });

  it('saves an empty row for a book Hardcover does not have when nothing is saved', async () => {
    const { service, hardcover, rows } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(null);
    expect(await service.open(book)).toBeUndefined();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews: [], version: SAVED_REVIEWS_VERSION });
  });

  it('keeps the saved reviews of a book Hardcover does not have, saved again', async () => {
    const saved = { savedAt: NOW - 40 * DAY, reviews, version: SAVED_REVIEWS_VERSION };
    const { service, hardcover, rows } = harness(saved);
    hardcover.reviewsForOpen.mockResolvedValue(null);
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews, version: SAVED_REVIEWS_VERSION });
  });

  it('leaves the book alone for 10 minutes when Hardcover has no match and its saved reviews cannot be read', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const saved = { savedAt: NOW - 40 * DAY, reviews, version: SAVED_REVIEWS_VERSION };
    const { service, hardcover, cache, rows } = harness(saved);
    hardcover.reviewsForOpen.mockResolvedValue(null);
    cache.get.mockResolvedValueOnce(saved).mockRejectedValueOnce(new Error('read failed'));
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(rows.get(keyOf(book))).toEqual(saved);
    expect(cache.set).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(2);
    expect(rows.get(keyOf(book))).toEqual({ ...saved, savedAt: Date.now() });
  });

  it('replaces the saved reviews when the book is found without any', async () => {
    const saved = { savedAt: NOW - 40 * DAY, reviews, version: SAVED_REVIEWS_VERSION };
    const { service, hardcover, rows } = harness(saved);
    hardcover.reviewsForOpen.mockResolvedValue([]);
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: NOW, reviews: [], version: SAVED_REVIEWS_VERSION });
  });

  it('says queued after 3 seconds and keeps looking in the background', async () => {
    const { service, hardcover, rows } = harness();
    let finish!: (value: ReaderReview[] | undefined) => void;
    hardcover.reviewsForOpen.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const opening = service.open(book);
    await flush();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await opening).toBe('queued');

    finish(reviews);
    await flush();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: Date.now(), reviews, version: SAVED_REVIEWS_VERSION });
  });

  it('shares one lookup between opens of the same book', async () => {
    const { service, hardcover } = harness();
    hardcover.reviewsForOpen.mockReturnValue(new Promise(() => undefined));
    const first = service.open(book);
    const second = service.open(book);
    await flush();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await Promise.all([first, second])).toEqual(['queued', 'queued']);
  });

  const volumes = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ title: `The Rain Ledger, Volume ${index + 1}`, author: 'Ira Vell' }));

  it('runs one lookup at a time, and says queued for every waiting book, also past 20, until each is answered', async () => {
    const { service, hardcover, rows } = harness();
    const resolvers: ((value: ReaderReview[]) => void)[] = [];
    hardcover.reviewsForOpen.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    const books = volumes(30);
    const openings = books.map((value) => service.open(value));
    await flush();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await Promise.all(openings)).every((answer) => answer === 'queued')).toBe(true);
    for (let index = 0; index < books.length; index++) {
      expect(resolvers).toHaveLength(index + 1);
      resolvers[index]([]);
      await flush();
    }
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(30);
    for (const value of books) {
      expect(rows.has(keyOf(value))).toBe(true);
      expect(await service.open(value)).toBeUndefined();
    }
  });

  it('looks up books with nothing saved before it refreshes saved reviews, and holds at most 20 refreshes', async () => {
    const { service, hardcover, rows } = harness();
    const asked: string[] = [];
    hardcover.restUntil = NOW + HOUR;
    hardcover.reviewsForOpen.mockImplementation(({ title }: { title: string }) => {
      asked.push(title);
      return Promise.resolve(reviews);
    });
    const old = volumes(25);
    for (const value of old) {
      rows.set(keyOf(value), { savedAt: NOW - 8 * DAY, reviews, version: SAVED_REVIEWS_VERSION });
      expect(await service.open(value)).toBeUndefined();
    }
    expect(await service.open(book)).toBe('queued');
    expect(await service.open(other)).toBe('queued');
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(asked).toEqual([book.title, other.title, ...old.slice(5).map(({ title }) => title)]);
  });

  it('puts every waiting lookup off when a refusal rests Hardcover, without a failure of their own', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, rows, fail } = harness();
    hardcover.reviewsForOpen.mockResolvedValue([]);
    fail(new HardcoverRequestError('open', 401), HOUR);
    const first = service.open(book);
    const second = service.open(other);
    expect(await first).toBe('queued');
    expect(await second).toBe('queued');
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledExactlyOnceWith(
      `[discover.hardcover_open] [start] workKey=${keyOf(book)} - reading Hardcover reviews for an open book`,
    );
    expect(warn).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(HOUR);
    expect([...rows.keys()]).toEqual([keyOf(other), keyOf(book)]);
  });

  it('leaves the book alone for 10 minutes when its reviews could not be saved', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, cache, rows } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    cache.set.mockRejectedValueOnce(new Error('write failed'));
    expect(await service.open(book)).toBe('queued');
    expect(await service.open(book)).toBe('queued');
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(2);
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
  });

  it('waits for the answer of an old-format row without reviews, saying queued', async () => {
    const { service, hardcover, rows } = harness({ savedAt: NOW - DAY, reviews: [] });
    let finish!: (value: ReaderReview[]) => void;
    hardcover.reviewsForOpen.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const opening = service.open(book);
    await flush();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await opening).toBe('queued');
    finish(reviews);
    await flush();
    expect(rows.get(keyOf(book))).toEqual({ savedAt: Date.now(), reviews, version: SAVED_REVIEWS_VERSION });
  });

  it('shows an old-format row with reviews while its replacement is fetched', async () => {
    const { service, hardcover } = harness({ savedAt: NOW - DAY, reviews });
    hardcover.reviewsForOpen.mockReturnValue(new Promise(() => undefined));
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
  });

  it('does not save reviews that could not be read, and never replaces saved ones', async () => {
    const saved = { savedAt: NOW - 40 * DAY, reviews, version: SAVED_REVIEWS_VERSION };
    const { service, hardcover, rows } = harness(saved);
    hardcover.reviewsForOpen.mockResolvedValue(undefined);
    expect(await service.open(book)).toBeUndefined();
    await flush();
    expect(rows.get(keyOf(book))).toEqual(saved);
  });

  it('keeps the saved reviews after a failure, and logs without their text or the key', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const saved = { savedAt: NOW - 40 * DAY, reviews, version: SAVED_REVIEWS_VERSION };
    const { service, hardcover, rows, fail } = harness(saved);
    const apiKey = 'fixture-token-for-hardcover';
    hardcover.apiKey.mockResolvedValue(apiKey);
    fail(new Error(`down (${apiKey})`));
    await service.open(book);
    await flush();
    expect(rows.get(keyOf(book))).toEqual(saved);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `[discover.hardcover_open] [fail] workKey=${keyOf(book)} durationMs=0 reason=book errorClass=Error error="down ([REDACTED])" - could not read Hardcover reviews for an open book`,
    );
  });

  it("retries one book's GraphQL error after 10 minutes, then an hour later, without holding up the others", async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, rows, fail } = harness();
    const error = new HardcoverRequestError('discover-reader-reviews', 200, { cause: [{ message: 'unexpected null' }] });
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    fail(error);
    expect(await service.open(book)).toBe('queued');
    expect(await service.open(other)).toBeUndefined();
    expect(await service.open(book)).toBe('queued');
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(2);

    fail(error);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
    expect(await service.open(book)).toBeUndefined();
  });

  it.each([
    ['an outage', new HardcoverRequestError('open', null)],
    ["the book's own failure", new Error('boom')],
  ])('asks again 10 minutes after %s, then every hour, however often it fails', async (_, error) => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover } = harness();
    hardcover.reviewsForOpen.mockRejectedValue(error);
    expect(await service.open(book)).toBe('queued');
    for (const [index, wait] of [10 * 60_000, ...Array<number>(30).fill(HOUR)].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(index + 2);
      expect(await service.open(book)).toBe('queued');
    }
  });

  it('takes a book up again after a restart, when the open page asks again or the next open does', async () => {
    const before = harness();
    before.hardcover.restUntil = NOW + HOUR;
    expect(await before.service.open(book)).toBe('queued');

    const after = new HardcoverOpenService(before.cache as never, before.hardcover as never, before.sources);
    expect(await after.open(book)).toBe('queued');
    before.hardcover.reviewsForOpen.mockResolvedValue(reviews);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(before.rows.get(keyOf(book))).toMatchObject({ reviews });
    expect(await after.open(book)).toBeUndefined();
  });

  it('saves an opened book as waiting until Hardcover has answered, so that a restart without a new open loses nothing', async () => {
    const { service, hardcover, marked } = harness();
    hardcover.restUntil = NOW + HOUR;
    hardcover.reviewsForOpen.mockResolvedValue([]);
    expect(await service.open(book)).toBe('queued');
    expect(await marked()).toEqual({ key: keyOf(book), value: { book: { title: book.title, authors: [book.author] } } });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();
    expect(await marked()).toBeUndefined();
  });

  it('leaves a book just opened to its open for 10 minutes', async () => {
    const { service, hardcover, marked } = harness();
    hardcover.reviewsForOpen.mockReturnValue(new Promise(() => undefined));
    void service.open(book);
    await vi.advanceTimersByTimeAsync(0);
    expect(await marked(NOW + 10 * 60_000 - 1)).toBeUndefined();
    expect(await marked(NOW + 10 * 60_000)).toBeDefined();
  });

  it('looks an opened book up also when it cannot be saved as waiting', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, cache, rows } = harness();
    cache.addDue.mockRejectedValueOnce(new Error('full'));
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    expect(await service.open(book)).toBeUndefined();
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
  });

  it('saves as waiting also a book there is no room for in memory', async () => {
    const { service, hardcover, cache } = harness();
    hardcover.restUntil = NOW + HOUR;
    for (const value of volumes(5_001)) expect(await service.open(value)).toBe('queued');
    expect(cache.addDue).toHaveBeenCalledTimes(5_001);
  });

  it('asks with a new key within a minute, for the refused book too, though the old key still rests', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, hardcover, rows, fail } = harness();
    hardcover.reviewsForOpen.mockResolvedValue(reviews);
    fail(new HardcoverRequestError('open', 401), HOUR);
    expect(await service.open(book)).toBe('queued');
    // What the client answers for a key that no rest was made with.
    hardcover.restUntil = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rows.get(keyOf(book))).toMatchObject({ reviews });
  });

  it('shares one saved rest with the background fill, through the real client', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const hit = { document: { id: '7', title: book.title, author_names: [book.author] } };
    const answer = { data: { search: { results: { hits: [hit] } }, liked: [], disliked: [] } };
    const post = vi.fn(() => Promise.resolve<unknown>(answer));
    const store = new MemoryDiscoverCache();
    const providers = { getConfig: () => Promise.resolve({ hardcover: { enabled: true, apiKey: 'key' } }) };
    const client = new HardcoverFeelClient({ post } as never, providers as never, store as never);
    const sources = new RecordSourcesService(store as never, { forBook: vi.fn() } as never);
    const service = new HardcoverOpenService(store as never, client, sources);

    post.mockRejectedValueOnce(new ProviderThrottleError(30));
    await expect(client.feel({ title: other.title, authors: [other.author] }, 'key')).rejects.toThrow();
    expect(await service.open(book)).toBe('queued');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(post).toHaveBeenCalledTimes(3);
    expect(await service.open(book)).toBeUndefined();
  });
});
