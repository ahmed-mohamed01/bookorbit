import { getTableName, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { safeFetch } from '../src/common/utils/safe-fetch';
import { createPostgresClientConfig } from '../src/db/postgres-connection-config';
import type { AiRequest } from '../src/modules/ai/ai-client.types';
import { DiscoverStoreRepository } from '../src/modules/recommendations/discover-store.repository';
import { utcDay } from '../src/modules/recommendations/feel/feel-ai.service';
import { REVIEW_FETCH_DEFAULTS } from '../src/modules/recommendations/reviews/review-fetch-settings.service';
import { DiscoverSchemaBootstrap } from '../src/modules/recommendations/schema/discover-schema-bootstrap';
import { discoverProviderCache, discoverRedditReads } from '../src/modules/recommendations/schema/discover.schema';
import { RedditBookReviewsService } from '../src/modules/recommendations/threads/reddit-book-reviews.service';
import { redditReadMonth, RedditReadsRepository } from '../src/modules/recommendations/threads/reddit-reads.repository';
import { reviewKey } from '../src/modules/recommendations/threads/reddit-review-book';
import type { SavedAnswer } from '../src/modules/recommendations/threads/reddit-review-lookup';
import { RedditClient } from '../src/modules/recommendations/threads/reddit.client';

vi.mock('../src/common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

const book = { title: 'Silt Lamps of Nevrin', author: 'Veya Dornsilt' };
const key = reviewKey(book);
const posts = Array.from({ length: 6 }, (_, index) => ({
  id: `t${index}`,
  title: `${book.title} by ${book.author} review`,
  text: '',
  subreddit: 'Fantasy',
  upvotes: 10,
  num_comments: 30 - index,
}));

describe('Reddit threads on an open (e2e)', { timeout: 60_000 }, () => {
  let client: Client;
  let db: NodePgDatabase;

  beforeAll(async () => {
    client = new Client(createPostgresClientConfig(process.env.DATABASE_URL!));
    await client.connect();
    db = drizzle(client);
    await new DiscoverSchemaBootstrap(db).onApplicationBootstrap();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  afterAll(async () => {
    await client?.end();
  });

  it('tops up two saved threads once and enforces the shared six-read work cap', async () => {
    await db.transaction(async (tx) => {
      for (const table of [discoverProviderCache, discoverRedditReads]) {
        const name = sql.identifier(getTableName(table));
        await tx.execute(sql`create temporary table ${name} (like public.${name} including all) on commit drop`);
      }
      const store = new DiscoverStoreRepository(tx);
      const reads = new RedditReadsRepository(tx);
      const settings = { read: () => Promise.resolve({ ...REVIEW_FETCH_DEFAULTS, redditBooksPerDay: 25 }) };
      const reddit = new RedditClient({ redditApisKey: 'fake-key', redditMonthlyReads: 1000 }, reads, settings as never);
      const feel = {
        serverChoice: () => Promise.resolve({ model: 'fake', connectionId: 1 }),
        underCap: () => Promise.resolve(true),
        charge: () => Promise.resolve(true),
      };
      const complete = vi.fn(async ({ beforeSend, user }: AiRequest) => {
        await beforeSend?.();
        const input = JSON.parse(user.split('\n')[1]) as { comments: { id: string }[] };
        return { text: JSON.stringify({ comments: input.comments.map(({ id }) => ({ id, kind: 'opinion', about: 'book', says: 'recommend' })) }) };
      });
      const service = new RedditBookReviewsService(
        store,
        reddit,
        settings as never,
        feel as never,
        { complete } as never,
        { getRow: () => Promise.resolve({ timeoutMs: 120_000 }) } as never,
        reads,
        {} as never,
        {} as never,
        {} as never,
      );
      const fetch = vi.mocked(safeFetch);
      fetch.mockImplementation((url) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/search')) return Promise.resolve(Response.json({ posts }));
        const post = posts.find(({ id }) => path.endsWith(`/${id}/comments`));
        if (!post) throw new Error('Unexpected Reddit route');
        return Promise.resolve(
          Response.json({
            post,
            comments: [{ kind: 't1', data: { id: `c${post.id}`, body: 'The difficult friendship made this book memorable.', score: 5 } }],
          }),
        );
      });

      const month = redditReadMonth();
      const dailyKey = `books:${utcDay(Date.now())}`;
      const workRow = `review-book:${key}`;
      const answer = () => store.get<SavedAnswer>('feel', 'reddit-book-reviews', key);

      expect(await service.lookup(book, false)).toBe('done');
      expect(await answer()).toMatchObject({ threads: ['t0', 't1'], comments: 2, next: ['t2', 't3', 't4', 't5'] });
      const retryAt = (await answer())?.retryAt;
      expect(await reads.get(workRow)).toMatchObject({ reads: 3 });

      expect(await service.lookup(book, true)).toBe('done');
      expect(await answer()).toMatchObject({
        retryAt,
        full: true,
        threads: ['t0', 't1', 't2', 't3', 't4'],
        comments: 5,
        next: ['t5'],
        commentIds: ['ct0', 'ct1', 'ct2', 'ct3', 'ct4'],
      });
      expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/search'))).toHaveLength(1);

      expect(await service.lookup(book, true)).toBe('not due');
      expect(complete).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenCalledTimes(6);
      expect(await reads.reserveReview(month, 1000, 700, { key: dailyKey, cap: 25 }, { key, cap: 6, started: new Date() })).toBe('work');
      expect(await reads.get(workRow)).toMatchObject({ reads: 6 });
      expect(await reads.get(month)).toMatchObject({ reads: 6 });
      expect(await reads.get(`reviews:${month}`)).toMatchObject({ reads: 6 });
      expect(await reads.get(dailyKey)).toMatchObject({ reads: 1 });
    });
  });
});
