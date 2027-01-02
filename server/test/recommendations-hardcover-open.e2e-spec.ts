import { getTableName, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPostgresClientConfig } from '../src/db/postgres-connection-config';
import { DAY_MS } from '../src/modules/recommendations/discover.constants';
import { DiscoverStoreRepository } from '../src/modules/recommendations/discover-store.repository';
import { HardcoverRequestError } from '../src/modules/metadata-fetch/providers/hardcover/hardcover.errors';
import {
  aiReviews,
  HARDCOVER_DUE,
  HARDCOVER_REVIEWS,
  SAVED_REVIEWS_VERSION,
  type ReaderReview,
  type SavedReviews,
} from '../src/modules/recommendations/feel/reader-reviews';
import { RecordSourcesService } from '../src/modules/recommendations/feel/record-sources.service';
import type { OpinionBook } from '../src/modules/recommendations/opinions/opinion-sources';
import { workKey } from '../src/modules/recommendations/pipeline/work-identity';
import { HardcoverOpenService } from '../src/modules/recommendations/reviews/hardcover-open.service';
import { SavedReviewsService } from '../src/modules/recommendations/reviews/saved-reviews.service';
import { DiscoverSchemaBootstrap } from '../src/modules/recommendations/schema/discover-schema-bootstrap';
import { discoverProviderCache as cache } from '../src/modules/recommendations/schema/discover.schema';

const book: OpinionBook = { title: 'The Glass Orchard', author: 'Ira Vell' };
const oldReview: ReaderReview = { id: 'old', text: 'An opinion saved before this version kept short reviews.', rating: 3, likes: 1 };
const fresh: ReaderReview[] = [
  { id: '1', text: 'A long and thoughtful opinion about the people, the place and the long slow middle of this book.', rating: 4, likes: 3 },
];
const key = workKey({ title: book.title, authors: [book.author] });

describe('Hardcover reviews on an open (e2e)', { timeout: 60_000 }, () => {
  let client: Client;
  let db: NodePgDatabase;
  let store: DiscoverStoreRepository;
  let savedReviews: SavedReviewsService;
  let hardcover: { apiKey: ReturnType<typeof vi.fn>; reviewsRestingUntil: ReturnType<typeof vi.fn>; reviewsForOpen: ReturnType<typeof vi.fn> };
  let open: HardcoverOpenService;

  beforeAll(async () => {
    client = new Client(createPostgresClientConfig(process.env.DATABASE_URL!));
    await client.connect();
    db = drizzle(client);
    await new DiscoverSchemaBootstrap(db).onApplicationBootstrap();
  });

  beforeEach(async () => {
    await client.query('begin');
    const name = sql.identifier(getTableName(cache));
    await db.execute(sql`create temporary table ${name} (like public.${name} including all) on commit drop`);
    store = new DiscoverStoreRepository(db);
    savedReviews = new SavedReviewsService(store, {} as never, {} as never, {} as never, {} as never);
    hardcover = {
      apiKey: vi.fn(() => Promise.resolve('key')),
      reviewsRestingUntil: vi.fn(() => Promise.resolve(0)),
      reviewsForOpen: vi.fn(),
    };
    const sources = new RecordSourcesService(store, { forBook: () => Promise.resolve([]) } as never);
    open = new HardcoverOpenService(store, hardcover as never, sources);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client.query('rollback');
  });

  afterAll(async () => {
    await client?.end();
  });

  it('saves what a first open finds, and a saved-reviews read finds it', async () => {
    hardcover.reviewsForOpen.mockResolvedValue(fresh);
    expect(await open.open(book)).toBeUndefined();
    expect((await savedReviews.forBook(book, null, 'off')).hardcover).toEqual(fresh);
    expect(await store.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)).toEqual({
      savedAt: expect.any(Number),
      reviews: fresh,
      version: SAVED_REVIEWS_VERSION,
    });
  });

  it('keeps an opened book waiting until Hardcover has answered, the oldest due first', async () => {
    const waiting = { book: { title: book.title, authors: [book.author] } };
    const inAnHour = new Date(Date.now() + 3_600_000);
    hardcover.reviewsRestingUntil.mockResolvedValue(inAnHour.getTime());
    expect(await open.open(book)).toBe('queued');
    await store.addDue('feel', HARDCOVER_DUE, key, { book: 'not written over' }, new Date(0));
    expect(await store.nextDue('feel', HARDCOVER_DUE, new Date())).toBeUndefined();
    expect(await store.nextDue('feel', HARDCOVER_DUE, inAnHour)).toEqual({ key, value: waiting });
    await store.putOffDue('feel', HARDCOVER_DUE, key, { ...waiting, failures: 1 }, new Date(2));
    await store.addDue('feel', HARDCOVER_DUE, 'older', waiting, new Date(1));
    expect(await store.nextDue('feel', HARDCOVER_DUE, new Date())).toMatchObject({ key: 'older' });
    await store.removeDue('feel', HARDCOVER_DUE, 'older');
    expect(await store.nextDue('feel', HARDCOVER_DUE, new Date())).toEqual({ key, value: { ...waiting, failures: 1 } });
    await store.putOffDue('feel', HARDCOVER_DUE, 'older', waiting, new Date(0));
    expect(await store.countKeys('feel', HARDCOVER_DUE)).toBe(1);
  });

  it('saves an answer with no reviews, and does not ask again within 7 days', async () => {
    hardcover.reviewsForOpen.mockResolvedValue([]);
    expect(await open.open(book)).toBeUndefined();
    expect(await store.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)).toEqual({
      savedAt: expect.any(Number),
      reviews: [],
      version: SAVED_REVIEWS_VERSION,
    });
    expect(await open.open(book)).toBeUndefined();
    expect(hardcover.reviewsForOpen).toHaveBeenCalledTimes(1);
  });

  it('finds only the requested keys with an AI-length review, counting spaces and UTF-16 code units', async () => {
    const review = (text: string): ReaderReview => ({ ...oldReview, text });
    const rows = new Map<string, ReaderReview[]>([
      ['long', [oldReview, review('x'.repeat(80))]],
      ['short', [review('x'.repeat(79)), oldReview]],
      ['empty', []],
      ['padded', [review(`Loved it.${' '.repeat(71)}`)]],
      ['supplementary', [review('📚'.repeat(40))]],
      ['supplementary-short', [review(`x${'📚'.repeat(39)}`)]],
    ]);
    for (const [work, reviews] of rows) await store.set('feel', HARDCOVER_REVIEWS, work, { savedAt: Date.now(), reviews });
    await store.set('feel', 'other-reviews', 'wrong-domain', { savedAt: Date.now(), reviews: fresh });
    const keys = [...rows.keys(), 'absent', 'wrong-domain'];
    const field = { list: 'reviews', field: 'text', minLength: 80 };
    const first = await store.keysWithLongText('feel', HARDCOVER_REVIEWS, keys, field);
    expect(first).toEqual(new Set(['long', 'padded', 'supplementary']));
    expect(first).toEqual(new Set([...rows].filter(([, reviews]) => aiReviews(reviews).length).map(([work]) => work)));
    expect(
      await store.keysWithLongText(
        'feel',
        HARDCOVER_REVIEWS,
        keys.filter((work) => work !== 'long'),
        field,
      ),
    ).toEqual(new Set(['padded', 'supplementary']));
    expect(await store.keysWithLongText('feel', HARDCOVER_REVIEWS, keys, { ...field, minLength: 81 })).toEqual(new Set());
  });

  it.each([
    ['with', [oldReview]],
    ['without', []],
  ] as const)('saves a missing book %s prior reviews', async (_label, reviews) => {
    const oldTime = Date.now() - 40 * DAY_MS;
    if (reviews.length) {
      await store.set('feel', HARDCOVER_REVIEWS, key, { savedAt: oldTime, reviews, version: SAVED_REVIEWS_VERSION });
    }
    hardcover.reviewsForOpen.mockResolvedValue(null);
    const startedAt = Date.now();

    expect(await open.open(book)).toBeUndefined();
    await vi.waitFor(async () => {
      const row = await store.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key);
      expect(row).toEqual({ savedAt: expect.any(Number), reviews, version: SAVED_REVIEWS_VERSION });
      expect(row!.savedAt).toBeGreaterThanOrEqual(startedAt);
    });
    expect((await savedReviews.forBook(book, null, 'off')).hardcover).toEqual(reviews);
    expect(hardcover.reviewsForOpen).toHaveBeenCalledOnce();
  });

  it('replaces a row saved before short reviews were kept', async () => {
    await store.set('feel', HARDCOVER_REVIEWS, key, { savedAt: Date.now(), reviews: [oldReview] });
    hardcover.reviewsForOpen.mockResolvedValue(fresh);
    expect(await open.open(book)).toBeUndefined();
    await vi.waitFor(async () => {
      expect(await store.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)).toEqual({
        savedAt: expect.any(Number),
        reviews: fresh,
        version: SAVED_REVIEWS_VERSION,
      });
    });
  });

  it('keeps the saved row when the lookup fails', async () => {
    const saved: SavedReviews = { savedAt: Date.now() - 40 * DAY_MS, reviews: [oldReview], version: SAVED_REVIEWS_VERSION };
    await store.set('feel', HARDCOVER_REVIEWS, key, saved);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    hardcover.reviewsForOpen.mockRejectedValue(new HardcoverRequestError('discover-reader-reviews', 503));
    expect(await open.open(book)).toBeUndefined();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.hardcover_open] [fail]')));
    expect(await store.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)).toEqual(saved);
  });
});
