import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { workKey } from '../pipeline/work-identity';
import { HardcoverFeelClient } from './hardcover-feel.client';

const book = { title: 'Chrysalis', authors: ['RinoZ'] };

function client(post: ReturnType<typeof vi.fn>) {
  const hardcover = { post, searchBooks: vi.fn(() => Promise.resolve([])) };
  const providers = { getConfig: vi.fn(() => Promise.resolve({ hardcover: { enabled: true, apiKey: 'key' } })) };
  return { feel: new HardcoverFeelClient(hardcover as never, providers as never), hardcover };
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

  it('returns liked then disliked reviews long enough to use', async () => {
    const liked = [row(1, 4.5, `<b>${long('Liked')}</b>`, 9), row(2, 5, 'Loved it.')];
    const disliked = [row(3, 2, long('Disliked'), null)];
    const { feel, post } = reviewClient(() => Promise.resolve({ data: { liked, disliked } }));
    expect((await feel.feel(book, 'key'))?.reviews).toEqual([
      { id: '1', text: long('Liked'), rating: 4.5, likes: 9 },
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

  it('drops rows without a numeric id, a rating or text', async () => {
    const liked = [row('1', 5), row(null, 5), row(2, '5'), row(3, 5, null), null, row(4, 5)];
    const { feel } = reviewClient(() => Promise.resolve({ data: { liked, disliked: [row(5, 0), row(6, null)] } }));
    expect((await feel.feel(book, 'key'))?.reviews?.map(({ id }) => id)).toEqual(['4']);
  });

  it('returns an empty list when no review is usable', async () => {
    const { feel } = reviewClient(() => Promise.resolve({ data: { liked: [], disliked: [] } }));
    expect((await feel.feel(book, 'key'))?.reviews).toEqual([]);
  });

  it.each([
    ['is refused', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 200)), 'HardcoverRequestError'],
    ['is throttled', () => Promise.reject(new ProviderThrottleError(60)), 'ProviderThrottleError'],
    ['lacks a list', () => Promise.resolve({ data: { liked: [] } }), 'DiscoverSourceError'],
  ])('keeps moods, tags and rating when the review query %s', async (_, reviews, errorClass) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel } = reviewClient(reviews);
    const answer = await feel.feel(book, 'key');
    expect(answer).toMatchObject({ rating: { rating: 4.2, count: 30 }, tags: ['lighthearted'] });
    expect(answer?.feel).toBeDefined();
    expect(answer).not.toHaveProperty('reviews');
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(new RegExp(`^\\[discover\\.hardcover_reviews\\] \\[fail\\] workKey=${workKey(book)} .*errorClass=${errorClass} `)),
    );
  });

  it.each([200, 401, 403])('rests review queries for an hour after a refusal with status %i, then asks again', async (status) => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      const { feel, asked } = reviewClient(() => Promise.reject(new HardcoverRequestError('discover-reader-reviews', status)));
      await feel.feel(book, 'key');
      vi.advanceTimersByTime(60 * 60 * 1000 - 1);
      const second = await feel.feel(book, 'key');
      expect(asked()).toBe(1);
      expect(second).toMatchObject({ tags: ['lighthearted'] });
      expect(second).not.toHaveProperty('reviews');

      vi.advanceTimersByTime(1);
      await feel.feel(book, 'key');
      expect(asked()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a timeout', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', null))],
    ['a server error', () => Promise.reject(new HardcoverRequestError('discover-reader-reviews', 503))],
    ['a throttle', () => Promise.reject(new ProviderThrottleError(60))],
    ['an answer without lists', () => Promise.resolve({ data: {} })],
  ])('asks again at the next book after %s', async (_, reviews) => {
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
});
