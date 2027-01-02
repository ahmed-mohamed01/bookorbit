import { Logger } from '@nestjs/common';
import { MetadataProviderKey } from '@bookorbit/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { ProviderThrottleTracker } from '../../metadata-fetch/provider-throttle.tracker';
import { MemoryDiscoverCache } from '../discover-cache';
import { workKey } from '../pipeline/work-identity';
import { HardcoverFeelClient } from './hardcover-feel.client';
import { HARDCOVER_DOWN_REST_MS, HARDCOVER_THROTTLE_REST_SECONDS, HardcoverRestingError, REFUSED_REST_MS } from './hardcover-rest';

const book = { title: 'Chrysalis', authors: ['RinoZ'] };

function client(post: ReturnType<typeof vi.fn>, cache = new MemoryDiscoverCache()) {
  const hardcover = { post, searchBooks: vi.fn(() => Promise.resolve([])) };
  const providers = { getConfig: vi.fn(() => Promise.resolve({ hardcover: { enabled: true, apiKey: 'key' } })) };
  return { feel: new HardcoverFeelClient(hardcover as never, providers as never, cache as never), hardcover, cache };
}

afterEach(() => vi.restoreAllMocks());

describe('HardcoverFeelClient', () => {
  it('throws when the search fails, so the failure is never saved as a missing book', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, hardcover } = client(vi.fn(() => Promise.reject(new HardcoverRequestError('discover-feel-search', 401))));
    await expect(feel.feel(book, 'key')).rejects.toBeInstanceOf(HardcoverRequestError);
    expect(hardcover.searchBooks).not.toHaveBeenCalled();
    expect(hardcover.post).toHaveBeenCalledWith(
      'discover-feel-search',
      expect.stringContaining('query_type: "Book"'),
      { q: 'Chrysalis RinoZ', limit: 5 },
      'key',
      undefined,
      expect.objectContaining({ surfaceFailures: true }),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.hardcover_feel] [fail] workKey=${workKey(book)} `));
  });

  it('throws on a search answer without hits', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel } = client(vi.fn(() => Promise.resolve({ data: {} })));
    await expect(feel.feel(book, 'key')).rejects.toThrow('without search hits');
  });

  it('reads the matched book and its rating, and gives null when no hit is the same work', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const hit = { document: { id: '7', title: 'Chrysalis', author_names: ['RinoZ'], rating: 4.2, ratings_count: 30 } };
    const post = vi
      .fn()
      .mockResolvedValueOnce({ data: { search: { results: { hits: [hit] } } } })
      .mockResolvedValueOnce({ data: { search: { results: { hits: [{ document: { id: '8', title: 'Other', author_names: ['X'] } }] } } } });
    const { feel } = client(post);
    expect(await feel.feel(book, 'key', false)).toEqual({ feel: undefined, rating: { rating: 4.2, count: 30 }, tags: [] });
    expect(await feel.feel(book, 'key', false)).toBeNull();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining(`[discover.hardcover_feel] [end] workKey=${workKey(book)} `));
  });

  it('returns the matched book’s genre, mood and reader tags', async () => {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const hit = { document: { id: '7', title: 'Chrysalis', author_names: ['RinoZ'] } };
    const cachedTags = {
      Genre: [
        { tag: 'Fantasy', count: 40 },
        { tag: 'Xianxia', count: 2 },
      ],
      Mood: [{ tag: 'Lighthearted', count: 12 }],
      Tag: [
        { tag: 'Found Family', count: 12 },
        { tag: 'farming', count: 3 },
      ],
      'Content Warning': [{ tag: 'Violence', count: 30 }],
    };
    const post = vi
      .fn()
      .mockResolvedValueOnce({ data: { search: { results: { hits: [hit] } } } })
      .mockResolvedValueOnce({ data: { books: [{ id: 7, cached_tags: cachedTags }] } });
    const { feel } = client(post);
    expect(await feel.feel(book, 'key')).toMatchObject({ tags: ['fantasy', 'found family', 'lighthearted', 'farming'] });
  });
});

describe('HardcoverFeelClient reader reviews', () => {
  const hit = { document: { id: '7', title: 'Chrysalis', author_names: ['RinoZ'], rating: 4.2, ratings_count: 30 } };
  const moods = { Mood: [{ tag: 'Lighthearted', count: 12 }] };
  const long = (name: string) => `${name} ${'words about the book '.repeat(6)}`.trim();
  const row = (id: unknown, rating: unknown, text: unknown = long(`Review ${String(id)}`), likes: unknown = 2) => ({
    id,
    rating,
    likes_count: likes,
    review_raw: text,
  });

  function reviewClient(reviews: () => Promise<unknown>) {
    const post = vi.fn((op: string): Promise<unknown> => {
      if (op === 'discover-feel-search') return Promise.resolve({ data: { search: { results: { hits: [hit] } } } });
      if (op === 'discover-feel-tags') return Promise.resolve({ data: { books: [{ id: 7, cached_tags: moods }] } });
      return reviews();
    });
    const asked = () => post.mock.calls.filter(([op]) => op === 'discover-reader-reviews').length;
    return { ...client(post as never), post, asked };
  }

  it('returns liked then disliked reviews, short ones included', async () => {
    const liked = [row(1, 4.5, `<b>${long('Liked')}</b>`, 9), row(2, 5, 'Loved it.')];
    const disliked = [row(3, 2, long('Disliked'), null)];
    const { feel, post } = reviewClient(() => Promise.resolve({ data: { liked, disliked } }));
    expect((await feel.feel(book, 'key'))?.reviews).toEqual([
      { id: '1', text: long('Liked'), rating: 4.5, likes: 9 },
      { id: '2', text: 'Loved it.', rating: 5, likes: 2 },
      { id: '3', text: long('Disliked'), rating: 2, likes: 0 },
    ]);
    expect(post).toHaveBeenLastCalledWith(
      'discover-reader-reviews',
      expect.stringContaining('privacy_setting_id: { _eq: 1 }'),
      { id: 7 },
      'key',
      undefined,
      expect.objectContaining({ surfaceFailures: true }),
    );
  });

  it('asks for no reader names', async () => {
    const { feel, post } = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
    await feel.feel(book, 'key');
    const query = (post.mock.calls.at(-1) as unknown[])[1];
    expect(query).not.toMatch(/\b(user|user_id|username|name)\b/);
  });

  it('drops rows without a numeric id, a rating or text, and those that are only a rating', async () => {
    const liked = [row('1', 5), row(null, 5), row(2, '5'), row(3, 5, null), null, row(4, 5), row(7, 5, '10/10'), row(8, 5, '4.5 out of 5')];
    const { feel } = reviewClient(() => Promise.resolve({ data: { liked, disliked: [row(5, 0), row(6, null)] } }));
    expect((await feel.feel(book, 'key'))?.reviews?.map(({ id }) => id)).toEqual(['4']);
  });

  it('asks only for reviews without spoilers', async () => {
    const { feel, post } = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
    await feel.feel(book, 'key');
    const query = (post.mock.calls.find(([op]) => op === 'discover-reader-reviews') as unknown[])[1];
    expect(query).toMatch(/review_has_spoilers: \{ _eq: false \}/);
  });

  it('returns an empty list when no review is usable', async () => {
    const { feel } = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
    expect((await feel.feel(book, 'key'))?.reviews).toEqual([]);
  });

  it.each([
    ['fails for this book', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 200)), 'HardcoverRequestError'],
    ['is refused', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 401)), 'HardcoverRequestError'],
    ['lacks a list', () => Promise.resolve({ data: { liked: [] } }), 'DiscoverSourceError'],
  ])('keeps moods, tags and rating when the review query %s', async (label, reviews, errorClass) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel } = reviewClient(reviews);
    const answer = await feel.feel(book, 'key');
    expect(answer).toMatchObject({ rating: { rating: 4.2, count: 30 }, tags: ['lighthearted'] });
    expect(answer?.feel).toBeDefined();
    expect(answer).not.toHaveProperty('reviews');
    expect(answer?.reviewsDue).toBe(7);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(new RegExp(`^\\[discover\\.hardcover_reviews\\] \\[fail\\] workKey=${workKey(book)} .*errorClass=${errorClass} `)),
    );
  });

  it.each([
    ['an error for that book', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 200, { cause: [{ message: 'boom' }] }))],
    ['an answer without lists', () => Promise.resolve({ data: {} })],
  ])('asks again at the next book after %s of the review query', async (_, reviews) => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, asked } = reviewClient(reviews);
    await feel.feel(book, 'key');
    await feel.feel(book, 'key');
    expect(asked()).toBe(2);
  });

  it('makes no review query without tags, or for a book Hardcover does not have', async () => {
    const { feel, asked } = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
    expect(await feel.feel(book, 'key', false)).not.toHaveProperty('reviews');
    expect(await feel.feel({ title: 'Other', authors: ['X'] }, 'key')).toBeNull();
    expect(asked()).toBe(0);
  });

  describe('reviewsForOpen', () => {
    it('makes one search and one review query, without tags', async () => {
      const { feel, post } = reviewClient(() => Promise.resolve({ data: { liked: [row(1, 5)], disliked: [] } }));
      expect(await feel.reviewsForOpen(book, 'key')).toEqual([{ id: '1', text: long('Review 1'), rating: 5, likes: 2 }]);
      expect(post.mock.calls.map(([op]) => op)).toEqual(['discover-feel-search', 'discover-reader-reviews']);
      expect((post.mock.calls[1] as unknown[])[1]).toMatch(/review_has_spoilers: \{ _eq: false \}/);
    });

    it('tells a book with no reviews, one Hardcover does not have and a failed read apart', async () => {
      const found = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
      expect(await found.feel.reviewsForOpen(book, 'key')).toEqual([]);
      const missing = client(vi.fn(() => Promise.resolve({ data: { search: { results: { hits: [] } } } })) as never);
      expect(await missing.feel.reviewsForOpen(book, 'key')).toBeNull();
      const failed = client(vi.fn(() => Promise.reject(new HardcoverRequestError('discover-feel-search', 401))) as never);
      await expect(failed.feel.reviewsForOpen(book, 'key')).rejects.toBeInstanceOf(HardcoverRequestError);
    });

    it('asks no review query when the review rest began after its search', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const other = { title: 'Hollow Tide', authors: ['Pell'] };
      const hits = (target: { title: string; authors: string[] }) => ({
        data: {
          search: {
            results: { hits: [{ document: { id: target === other ? '9' : '7', title: target.title, author_names: target.authors } }] },
          },
        },
      });
      const self = {} as { feel: HardcoverFeelClient };
      const post = vi.fn(async (op: string, _query: string, vars: { q?: string; id?: number }) => {
        if (op === 'discover-feel-search') {
          if (vars.q?.startsWith(book.title)) await self.feel.reviewsForOpen(other, 'key').catch(() => undefined);
          return hits(vars.q?.startsWith(other.title) ? other : book);
        }
        throw new HardcoverRequestError('discover-reader-reviews', 401);
      });
      self.feel = client(post as never).feel;
      expect(await self.feel.reviewsForOpen(book, 'key')).toBeUndefined();
      const askedIds = post.mock.calls.filter(([op]) => op === 'discover-reader-reviews').map(([, , vars]) => (vars as { id: number }).id);
      expect(askedIds).toEqual([9]);
    });

    it('logs no failure of its own, where the background read does', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { feel } = reviewClient(() => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 200)));
      await expect(feel.reviewsForOpen(book, 'key')).rejects.toBeInstanceOf(HardcoverRequestError);
      expect(warn).not.toHaveBeenCalled();

      await feel.feel(book, 'key');
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.hardcover_reviews] [fail]'));
    });
  });
});

describe('HardcoverFeelClient rest', () => {
  const hit = { document: { id: '7', title: 'Chrysalis', author_names: ['RinoZ'] } };
  const found = (op: string) =>
    op === 'discover-feel-search'
      ? { data: { search: { results: { hits: [hit] } } } }
      : op === 'discover-feel-tags'
        ? { data: { books: [{ id: 7, cached_tags: {} }] } }
        : { data: { liked: [], disliked: [] } };
  const graphql = (message: string, code?: string) =>
    new HardcoverRequestError('op', 200, { cause: [{ message, ...(code ? { extensions: { code } } : {}) }] });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => void vi.useRealTimers());

  /** Fails the next request with each error given, then answers. */
  function failing(cache?: MemoryDiscoverCache) {
    const errors: unknown[] = [];
    const post = vi.fn((op: string) => (errors.length ? Promise.reject(errors.shift() as Error) : Promise.resolve(found(op))));
    return { ...client(post as never, cache), post, errors };
  }
  const restOf = async (feel: HardcoverFeelClient) => Math.max(0, (await feel.restingUntil()) - Date.now());

  it.each([
    ['a throttle that names its wait', new ProviderThrottleError(30), 30_000],
    ['a throttle that names a longer wait', new ProviderThrottleError(7200), 7_200_000],
    ['a throttle that names more than a day', new ProviderThrottleError(40 * 86_400), 86_400_000],
    ['a throttle without one', new ProviderThrottleError(), 120_000],
    ['a 503', new HardcoverRequestError('op', 503), 120_000],
    ['a 401', new HardcoverRequestError('op', 401), REFUSED_REST_MS],
    ['a 403', new HardcoverRequestError('op', 403), REFUSED_REST_MS],
    ['a 500', new HardcoverRequestError('op', 500), HARDCOVER_DOWN_REST_MS],
    ['a timeout', new HardcoverRequestError('op', null), HARDCOVER_DOWN_REST_MS],
    ['a permission error in a 200', graphql('no', 'access-denied'), REFUSED_REST_MS],
    ['a field the key may not read', graphql("field 'user_books' not found in type: 'query_root'", 'validation-failed'), REFUSED_REST_MS],
    ['a rate-limit error in a 200', graphql('Rate limit exceeded'), 120_000],
    ["one book's error in a 200", graphql('unexpected null', 'data-exception'), 0],
    ['a 200 with errors of an unknown shape', new HardcoverRequestError('op', 200, { cause: [null, 'x'] }), 0],
    ['a bad request', new HardcoverRequestError('op', 400), 0],
  ])('rests the fill and the opens together after %s', async (_, error, rest) => {
    for (const first of ['fill', 'open'] as const) {
      const { feel, post, errors } = failing();
      errors.push(error);
      await expect(first === 'fill' ? feel.feel(book, 'key') : feel.reviewsForOpen(book, 'key')).rejects.toBe(error);
      expect(await restOf(feel)).toBe(rest);
      if (!rest) continue;

      vi.advanceTimersByTime(rest - 1);
      await expect(feel.feel(book, 'key')).rejects.toBeInstanceOf(HardcoverRestingError);
      expect(await feel.reviewsForOpen(book, 'key')).toBeUndefined();
      expect(post).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      expect(await feel.reviewsForOpen(book, 'key')).toEqual([]);
      expect(await feel.feel(book, 'key')).not.toBeNull();
    }
  });

  it.each([
    ['throttled', new ProviderThrottleError(45)],
    ['answered with a 503', new HardcoverRequestError('op', 503)],
  ])('gives no answer for a book whose review query is %s, so that it is asked about again whole', async (_, error) => {
    const { feel, post } = failing();
    post.mockImplementation((op) => (op === 'discover-reader-reviews' ? Promise.reject(error) : Promise.resolve(found(op))));
    await expect(feel.feel(book, 'key')).rejects.toBeInstanceOf(HardcoverRestingError);
  });

  it('gives no answer either when an open begins a rest just before the review query', async () => {
    const { feel, post } = failing();
    post.mockImplementation(async (op) => {
      if (op === 'discover-feel-tags') {
        post.mockRejectedValueOnce(new ProviderThrottleError(45));
        await feel.reviewsForOpen(book, 'key').catch(() => undefined);
      }
      return found(op);
    });
    await expect(feel.feel(book, 'key')).rejects.toBeInstanceOf(HardcoverRestingError);
    expect(post.mock.calls.map(([op]) => op)).not.toContain('discover-reader-reviews');
  });

  it.each([
    ['everything', 'discover-feel-search'],
    ['reviews alone', 'discover-reader-reviews'],
  ])('ends a rest of %s for a new key, also after a restart, and saves no key', async (_, refused) => {
    const keys: string[] = [];
    const post = vi.fn((op: string, _query: string, _variables: unknown, key: string) => {
      keys.push(key);
      return key === 'old-key' && op === refused ? Promise.reject(new HardcoverRequestError('op', 401)) : Promise.resolve(found(op));
    });
    const { feel, cache } = client(post as never);
    const set = vi.spyOn(cache, 'set');
    await expect(feel.reviewsForOpen(book, 'old-key')).rejects.toThrow();
    expect(await feel.reviewsForOpen(book, 'old-key')).toBeUndefined();
    const restarted = client(post as never, cache).feel;
    expect(await restarted.reviewsForOpen(book, 'old-key')).toBeUndefined();
    expect(JSON.stringify(set.mock.calls)).not.toContain('old-key');

    expect(await feel.reviewsForOpen(book, 'new-key')).toEqual([]);
    expect(await restarted.reviewsForOpen(book, 'new-key')).toEqual([]);
    expect(await restarted.reviewsRestingUntil('new-key')).toBe(0);
  });

  it('asks for the reviews of a known book with one request, and for none while they rest', async () => {
    const { feel, post, errors } = failing();
    expect(await feel.reviewsForOpen(book, 'key', 7)).toEqual([]);
    expect(post.mock.calls.map(([op]) => op)).toEqual(['discover-reader-reviews']);
    errors.push(new HardcoverRequestError('op', 403));
    await expect(feel.reviewsForOpen(book, 'key', 7)).rejects.toBeInstanceOf(HardcoverRequestError);
    expect(await feel.reviewsForOpen(book, 'key', 7)).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(2);
    expect(await feel.restingUntil('key')).toBe(0);
  });

  it.each(['discover-feel-search', 'discover-reader-reviews'])('does not rest a new key for a late refusal of the old one (%s)', async (held) => {
    let refuse!: (error: unknown) => void;
    const { feel, post } = failing();
    let holding = true;
    post.mockImplementation((op) => {
      if (!holding || op !== held) return Promise.resolve(found(op));
      holding = false;
      return new Promise((_resolve, reject) => (refuse = reject));
    });
    const late = feel.reviewsForOpen(book, 'old-key');
    await vi.advanceTimersByTimeAsync(0);
    expect(await feel.reviewsForOpen(book, 'new-key')).toEqual([]);
    refuse(new HardcoverRequestError('op', 401));
    await expect(late).rejects.toThrow();
    expect(await feel.reviewsRestingUntil('new-key')).toBe(0);
  });

  it('rests the opens too after a throttle of the fill’s review query', async () => {
    const { feel, post } = failing();
    post.mockImplementation((op) => (op === 'discover-reader-reviews' ? Promise.reject(new ProviderThrottleError(45)) : Promise.resolve(found(op))));
    await feel.feel(book, 'key').catch(() => undefined);
    expect(await restOf(feel)).toBe(45_000);
  });

  describe('of the review query alone', () => {
    /** The review query fails with the error while it is set; everything else answers. */
    function withoutReviews(error: unknown, cache?: MemoryDiscoverCache) {
      const made = failing(cache);
      const state = { error };
      made.post.mockImplementation((op) =>
        op === 'discover-reader-reviews' && state.error ? Promise.reject(state.error as Error) : Promise.resolve(found(op)),
      );
      const asked = () => made.post.mock.calls.filter(([op]) => op === 'discover-reader-reviews').length;
      return { ...made, state, asked };
    }

    it.each([
      ['a 401', new HardcoverRequestError('op', 401)],
      ['a 403', new HardcoverRequestError('op', 403)],
      ['a permission error in a 200', graphql('no', 'access-denied')],
    ])('asks for no reviews for an hour after %s, in the fill or an open, and goes on with everything else', async (_, error) => {
      for (const first of ['fill', 'open'] as const) {
        const { feel, post, asked, state } = withoutReviews(error);
        if (first === 'fill') expect(await feel.feel(book, 'key')).toMatchObject({ tags: [] });
        else await expect(feel.reviewsForOpen(book, 'key')).rejects.toBe(error);
        expect(await restOf(feel)).toBe(0);
        expect(await feel.reviewsRestingUntil()).toBe(Date.now() + REFUSED_REST_MS);

        vi.advanceTimersByTime(REFUSED_REST_MS - 1);
        const before = post.mock.calls.length;
        expect(await feel.reviewsForOpen(book, 'key')).toBeUndefined();
        expect(post.mock.calls.length).toBe(before);
        const answer = await feel.feel(book, 'key');
        expect(answer).toMatchObject({ tags: [] });
        expect(answer).not.toHaveProperty('reviews');
        expect(answer).toHaveProperty('reviewsDue', 7);
        expect(asked()).toBe(1);

        state.error = undefined;
        vi.advanceTimersByTime(1);
        expect(await feel.reviewsForOpen(book, 'key')).toEqual([]);
      }
    });

    it.each([
      ['a 500', new HardcoverRequestError('op', 500)],
      ['a timeout', new HardcoverRequestError('op', null)],
    ])('asks for no reviews for 5 minutes after %s, and goes on with everything else', async (_, error) => {
      for (const first of ['fill', 'open'] as const) {
        const { feel, asked } = withoutReviews(error);
        if (first === 'fill') expect(await feel.feel(book, 'key')).toMatchObject({ reviewsDue: 7 });
        else await expect(feel.reviewsForOpen(book, 'key')).rejects.toBe(error);
        expect(await restOf(feel)).toBe(0);
        expect(await feel.reviewsRestingUntil()).toBe(Date.now() + HARDCOVER_DOWN_REST_MS);
        expect(await feel.feel(book, 'key')).toMatchObject({ tags: [], reviewsDue: 7 });
        expect(asked()).toBe(1);
      }
    });

    it('does not shorten an hour of rest for an outage noticed meanwhile', async () => {
      const { feel, post } = failing();
      let drop!: (error: unknown) => void;
      let calls = 0;
      post.mockImplementation((op) => {
        if (op !== 'discover-reader-reviews') return Promise.resolve(found(op));
        calls += 1;
        return calls === 1 ? new Promise((_resolve, reject) => (drop = reject)) : Promise.reject(new HardcoverRequestError('op', 403));
      });
      const slow = feel.reviewsForOpen(book, 'key', 7);
      await vi.advanceTimersByTimeAsync(0);
      await expect(feel.reviewsForOpen({ ...book, title: 'Second' }, 'key', 8)).rejects.toThrow();
      drop(new HardcoverRequestError('op', null));
      await expect(slow).rejects.toThrow();
      expect(await feel.reviewsRestingUntil()).toBe(Date.now() + REFUSED_REST_MS);
    });

    it('asks once for a book that an open and the background want at the same time', async () => {
      const { feel, asked } = withoutReviews(undefined);
      expect(await Promise.all([feel.reviewsForOpen(book, 'key'), feel.reviewsForOpen(book, 'key', 7)])).toEqual([[], []]);
      expect(asked()).toBe(1);
      await feel.reviewsForOpen(book, 'key');
      expect(asked()).toBe(2);
    });

    it('is kept over a restart, and through a throttle and its end', async () => {
      const before = withoutReviews(new HardcoverRequestError('op', 403));
      await before.feel.feel(book, 'key');
      const until = Date.now() + REFUSED_REST_MS;

      const after = failing(before.cache);
      expect(await after.feel.reviewsForOpen(book, 'key')).toBeUndefined();
      expect(after.post).not.toHaveBeenCalled();
      after.errors.push(new ProviderThrottleError(30));
      await expect(after.feel.feel(book, 'key')).rejects.toThrow();
      expect(await restOf(after.feel)).toBe(30_000);
      expect(await after.feel.reviewsRestingUntil()).toBe(until);
      vi.advanceTimersByTime(30_000);
      await after.feel.feel(book, 'key');
      expect(await after.feel.reviewsRestingUntil()).toBe(until);
    });

    it.each([
      ['a throttle', new ProviderThrottleError(45), 45_000],
      ['a 503', new HardcoverRequestError('op', 503), 120_000],
    ])('is a rest of everything after %s', async (_, error, rest) => {
      const { feel } = withoutReviews(error);
      await feel.feel(book, 'key').catch(() => undefined);
      expect(await restOf(feel)).toBe(rest);
      expect(await feel.reviewsRestingUntil()).toBe(Date.now() + rest);
    });
  });

  it('waits as long as the metadata fetch does after one throttle on another, and starts over after an answer', async () => {
    const tracker = new ProviderThrottleTracker();
    const key = MetadataProviderKey.HARDCOVER;
    const { feel, errors } = failing();
    for (const seconds of [...HARDCOVER_THROTTLE_REST_SECONDS, HARDCOVER_THROTTLE_REST_SECONDS.at(-1)!]) {
      tracker.record(key);
      expect(tracker.snapshot([key]).providers[0].remainingSeconds).toBe(seconds);
    }
    for (const seconds of [...HARDCOVER_THROTTLE_REST_SECONDS, HARDCOVER_THROTTLE_REST_SECONDS.at(-1)!]) {
      errors.push(new ProviderThrottleError());
      await expect(feel.reviewsForOpen(book, 'key')).rejects.toThrow();
      expect(await restOf(feel)).toBe(seconds * 1000);
      vi.advanceTimersByTime(seconds * 1000);
    }
    await feel.reviewsForOpen(book, 'key');
    errors.push(new ProviderThrottleError());
    await expect(feel.reviewsForOpen(book, 'key')).rejects.toThrow();
    expect(await restOf(feel)).toBe(120_000);
  });

  it('counts requests refused together as one throttle', async () => {
    const { feel, errors } = failing();
    errors.push(new ProviderThrottleError(), new ProviderThrottleError());
    await Promise.allSettled([feel.reviewsForOpen(book, 'key'), feel.feel(book, 'key')]);
    expect(await restOf(feel)).toBe(120_000);
    vi.advanceTimersByTime(120_000);
    errors.push(new ProviderThrottleError());
    await expect(feel.reviewsForOpen(book, 'key')).rejects.toThrow();
    expect(await restOf(feel)).toBe(300_000);
  });

  it('keeps the rest and its step over a restart', async () => {
    const before = failing();
    before.errors.push(new ProviderThrottleError());
    await expect(before.feel.reviewsForOpen(book, 'key')).rejects.toThrow();

    const after = failing(before.cache);
    expect(await after.feel.reviewsForOpen(book, 'key')).toBeUndefined();
    expect(after.post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(120_000);
    after.errors.push(new ProviderThrottleError());
    await expect(after.feel.reviewsForOpen(book, 'key')).rejects.toThrow();
    expect(await restOf(after.feel)).toBe(300_000);
  });

  it('still rests when the rest can be neither saved nor read', async () => {
    const { feel, errors, cache, post } = failing();
    vi.spyOn(cache, 'get').mockRejectedValue(new Error('down'));
    vi.spyOn(cache, 'set').mockRejectedValue(new Error('down'));
    const error = new ProviderThrottleError();
    errors.push(error);
    await expect(feel.reviewsForOpen(book, 'key')).rejects.toBe(error);
    expect(await feel.reviewsForOpen(book, 'key')).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
  });
});
