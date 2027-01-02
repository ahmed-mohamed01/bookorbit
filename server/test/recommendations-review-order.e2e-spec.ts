import { randomUUID } from 'node:crypto';

import { and, eq, getTableName, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createPostgresClientConfig } from '../src/db/postgres-connection-config';
import * as schema from '../src/db/schema';
import { DAY_MS } from '../src/modules/recommendations/discover.constants';
import { DiscoverStoreRepository } from '../src/modules/recommendations/discover-store.repository';
import { GOODREADS_PAGES } from '../src/modules/recommendations/providers/goodreads-book-page';
import { ReviewWantedRepository, type WantedBook } from '../src/modules/recommendations/reviews/review-wanted.repository';
import { DiscoverSchemaBootstrap } from '../src/modules/recommendations/schema/discover-schema-bootstrap';
import { discoverProviderCache as cache, discoverRedditReads } from '../src/modules/recommendations/schema/discover.schema';
import {
  REDDIT_RESERVED_PROGRESS_PREFIX,
  REDDIT_REVIEW_PROGRESS,
  RedditReadsRepository,
} from '../src/modules/recommendations/threads/reddit-reads.repository';

const now = new Date('2026-12-30T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);
const order = (books: Pick<WantedBook, 'bookId' | 'group'>[]) => books.map(({ bookId, group }) => [bookId, group]);

type BookFixture = {
  id: number;
  title: string;
  goodreadsId?: string | null;
  addedAt?: Date;
  status?: 'missing';
  libraryId?: number;
};

describe('Discover review order (e2e)', { timeout: 60_000 }, () => {
  let client: Client;
  let db: NodePgDatabase;
  let wanted: ReviewWantedRepository;

  beforeAll(async () => {
    client = new Client(createPostgresClientConfig(process.env.DATABASE_URL!));
    await client.connect();
    db = drizzle(client);
    await new DiscoverSchemaBootstrap(db).onApplicationBootstrap();
  });

  beforeEach(async () => {
    await client.query('begin');
    // The repository ranks and counts the whole library, so isolate the rows while retaining the PostgreSQL table definitions.
    for (const table of [
      schema.libraries,
      schema.libraryFolders,
      schema.users,
      schema.userLibraryAccess,
      schema.books,
      schema.bookMetadata,
      schema.bookFiles,
      schema.authors,
      schema.bookAuthors,
      schema.genres,
      schema.bookGenres,
      schema.readingProgress,
      schema.audiobookProgress,
      schema.readingSessions,
      schema.userBookStatus,
      schema.userBookRatings,
      schema.userBookNotes,
      schema.bookMetadataFetchQueue,
      schema.appSettings,
      cache,
    ]) {
      const name = sql.identifier(getTableName(table));
      await db.execute(sql`create temporary table ${name} (like public.${name} including all) on commit drop`);
    }
    wanted = new ReviewWantedRepository(db);
  });

  afterEach(async () => {
    await client.query('rollback');
  });

  afterAll(async () => {
    await client?.end();
  });

  async function seedBooks(books: BookFixture[]) {
    const libraries = [...new Set(books.map(({ libraryId = 1 }) => libraryId))];
    await db.insert(schema.libraries).values(libraries.map((id) => ({ id, name: `Rain Lantern Library ${id}` })));
    await db.insert(schema.libraryFolders).values(libraries.map((id) => ({ id, libraryId: id, path: `/rain-lantern/${id}` })));
    await db.insert(schema.books).values(
      books.map(({ id, addedAt = daysAgo(100), status = 'present', libraryId = 1 }) => ({
        id,
        libraryId,
        libraryFolderId: libraryId,
        folderPath: `/rain-lantern/${id}`,
        addedAt,
        status,
      })),
    );
    await db.insert(schema.bookMetadata).values(
      books.map(({ id, title, goodreadsId = String(id) }) => ({
        bookId: id,
        title,
        goodreadsId,
      })),
    );
  }

  it('pages critic works by reader turn, with recent finishes before additions', async () => {
    await seedBooks([
      { id: 1, title: 'Fixture Reading One' },
      { id: 2, title: 'Fixture Reading Two' },
      { id: 3, title: 'Fixture Rated' },
      { id: 4, title: 'Fixture Finished', addedAt: daysAgo(1) },
      { id: 5, title: 'Fixture Added', addedAt: daysAgo(2), libraryId: 2 },
      { id: 6, title: 'Fixture Recent Among Old', addedAt: daysAgo(92) },
      { id: 7, title: 'Fixture Oldest', addedAt: daysAgo(200) },
      { id: 8, title: 'Fixture Serial Chapter 12', addedAt: daysAgo(1) },
      { id: 9, title: 'Fixture Missing', status: 'missing' },
      { id: 10, title: 'Fixture Authorless', addedAt: daysAgo(1) },
      { id: 11, title: 'Fixture Reading Three' },
    ]);
    await db.insert(schema.authors).values({ id: 1, name: 'A. Fixture' });
    await db.insert(schema.bookAuthors).values([1, 2, 3, 4, 5, 6, 7, 8, 9, 11].map((bookId) => ({ bookId, authorId: 1 })));
    await db.insert(schema.users).values([
      { id: 1, username: 'fixture-one', name: 'Fixture Reader One', passwordHash: 'not-used' },
      { id: 2, username: 'fixture-two', name: 'Fixture Reader Two', passwordHash: 'not-used' },
    ]);
    await db.insert(schema.userBookStatus).values([
      { bookId: 1, userId: 1, status: 'reading', updatedAt: daysAgo(1) },
      { bookId: 11, userId: 1, status: 'reading', updatedAt: daysAgo(2) },
      { bookId: 2, userId: 2, status: 'reading', updatedAt: daysAgo(3) },
      { bookId: 4, userId: 1, status: 'read', finishedAt: daysAgo(89) },
      { bookId: 6, userId: 1, status: 'read', finishedAt: daysAgo(90) },
    ]);
    await db.insert(schema.userBookRatings).values({ bookId: 3, userId: 2, rating: 4 });

    expect(order(await wanted.criticPage(3, new Set(), now))).toEqual([
      [1, 2],
      [2, 2],
      [11, 2],
    ]);
    expect(order(await wanted.criticPage(3, new Set([1, 2, 11]), now))).toEqual([
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
    expect(order(await wanted.criticPage(3, new Set([1, 2, 11, 3, 4, 5]), now))).toEqual([
      [6, 6],
      [7, 6],
    ]);
    expect(order(await wanted.redditPage(20, 0, now))).toContainEqual([4, 4]);
  });

  it('gives a critic book its new place when it is added, rated, started or finished during a walk', async () => {
    const ids = Array.from({ length: 12 }, (_, index) => index + 1);
    await seedBooks(ids.map((id) => ({ id, title: `Fixture Walk ${id}`, addedAt: daysAgo(100 + id) })));
    await db.insert(schema.authors).values({ id: 1, name: 'A. Fixture' });
    await db.insert(schema.bookAuthors).values(ids.map((bookId) => ({ bookId, authorId: 1 })));
    await db.insert(schema.users).values({ id: 1, username: 'fixture-one', name: 'Fixture Reader One', passwordHash: 'not-used' });
    const seen = new Set([1, 2, 3]);
    expect(order(await wanted.criticPage(2, seen, now))).toEqual([
      [4, 6],
      [5, 6],
    ]);

    await db
      .update(schema.books)
      .set({ addedAt: daysAgo(0) })
      .where(eq(schema.books.id, 9));
    await db.insert(schema.userBookRatings).values({ bookId: 10, userId: 1, rating: 4 });
    await db.insert(schema.userBookStatus).values([
      { bookId: 11, userId: 1, status: 'reading', updatedAt: now },
      { bookId: 12, userId: 1, status: 'read', finishedAt: now },
    ]);
    // An answered book that moves to the front, and one that leaves, shift nothing.
    await db
      .update(schema.books)
      .set({ addedAt: daysAgo(0) })
      .where(eq(schema.books.id, 2));
    await db.update(schema.books).set({ status: 'missing' }).where(eq(schema.books.id, 1));
    expect(order(await wanted.criticPage(20, seen, now))).toEqual([
      [11, 2],
      [10, 3],
      [12, 4],
      [9, 5],
      [4, 6],
      [5, 6],
      [6, 6],
      [7, 6],
      [8, 6],
    ]);
  });

  it('ranks each book once, rotates readers, enforces the 90-day cutoffs and fills Goodreads from the remaining library', async () => {
    await seedBooks([
      { id: 1, title: 'Compass of Salt Moss', addedAt: daysAgo(1) },
      { id: 2, title: 'Map of the Glass Dunes' },
      { id: 3, title: 'The Violet Jetty' },
      { id: 4, title: 'Orchard of Clockwork Rain' },
      { id: 5, title: 'The Windmill Archivist' },
      { id: 6, title: 'The Amber Sluice' },
      { id: 7, title: 'A Ledger of Ash Seeds' },
      { id: 8, title: 'The Saffron Causeway', addedAt: daysAgo(89) },
      { id: 9, title: 'The Nickel Plover', addedAt: daysAgo(10) },
      { id: 10, title: 'Atlas of the Moon Fens' },
      { id: 11, title: 'The Thistle Kiln' },
      { id: 12, title: 'Songs for the Ice Orchard', addedAt: daysAgo(90) },
      { id: 13, title: 'A Lantern for the Silt Road' },
      { id: 14, title: 'Echoes in Chalk', goodreadsId: null },
      { id: 15, title: 'The Cinder Spindle' },
      { id: 16, title: 'A Semaphore for Snow' },
    ]);
    await db.insert(schema.users).values([
      { id: 1, username: 'rain-reader', name: 'Rain Reader', passwordHash: 'not-used' },
      { id: 2, username: 'fog-reader', name: 'Fog Reader', passwordHash: 'not-used' },
    ]);
    await db.insert(schema.userBookStatus).values([
      { userId: 1, bookId: 1, status: 'reading', updatedAt: daysAgo(3) },
      { userId: 1, bookId: 3, status: 'reading', updatedAt: daysAgo(4) },
      { userId: 1, bookId: 5, status: 'reading', updatedAt: daysAgo(5) },
      { userId: 2, bookId: 2, status: 'rereading', updatedAt: daysAgo(1) },
      { userId: 2, bookId: 4, status: 'reading', updatedAt: daysAgo(2) },
      { userId: 2, bookId: 14, status: 'reading', updatedAt: daysAgo(6) },
      { userId: 2, bookId: 15, status: 'reading', updatedAt: daysAgo(7) },
      { userId: 2, bookId: 16, status: 'reading', updatedAt: daysAgo(8) },
      { userId: 1, bookId: 10, status: 'read', finishedAt: daysAgo(89), updatedAt: now },
      { userId: 1, bookId: 11, status: 'read', updatedAt: daysAgo(20) },
      { userId: 1, bookId: 13, status: 'read', finishedAt: daysAgo(90), updatedAt: now },
    ]);
    await db.insert(schema.userBookRatings).values([
      { userId: 1, bookId: 1, rating: 5, updatedAt: daysAgo(20) },
      { userId: 1, bookId: 6, rating: 4, updatedAt: daysAgo(4) },
    ]);
    await db.insert(schema.userBookNotes).values({ userId: 1, bookId: 7, note: 'Invented reading note', updatedAt: daysAgo(2) });
    await db.insert(cache).values([
      { kind: 'feel', domain: GOODREADS_PAGES, key: '15', payload: '{}', fetchedAt: now },
      { kind: 'feel', domain: 'goodreads-page-failed', key: '16', payload: JSON.stringify({ until: now.getTime() + 1 }), fetchedAt: now },
      { kind: 'feel', domain: 'goodreads-page-failed', key: '5', payload: JSON.stringify({ until: now.getTime() - 1 }), fetchedAt: now },
    ]);

    expect(order(await wanted.history(30, 0, now))).toEqual([
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [5, 2],
      [14, 2],
      [15, 2],
      [16, 2],
      [7, 3],
      [6, 3],
      [9, 4],
      [8, 4],
      [11, 5],
      [10, 5],
    ]);
    expect(order(await wanted.history(3, 1, now))).toEqual([
      [2, 2],
      [3, 2],
      [4, 2],
    ]);

    const next = [
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [7, 3],
      [6, 3],
      [9, 4],
      [8, 4],
      [11, 5],
      [10, 5],
      [12, 6],
      [13, 6],
      [5, 2],
    ];
    expect(order(await wanted.goodreadsNext(30, now))).toEqual(next);
    expect(order(await wanted.goodreadsNext(12, now))).toEqual(next.slice(0, 12));
    expect(order(await wanted.goodreadsNext(3, now))).toEqual(next.slice(0, 3));
  });

  it('rotates readers and libraries in the Reddit groups and keeps Goodreads additions in date order', async () => {
    const titles = Array.from({ length: 26 }, (_, index) => ({
      id: index + 1,
      title: `The Basalt Kite, Volume ${index + 1}`,
      libraryId: 2,
    }));
    await seedBooks(
      titles.map((book): BookFixture => {
        if (book.id === 22) return { ...book, title: 'The Nickel Vines Ch. 5' };
        if (book.id === 25) return { ...book, status: 'missing', addedAt: now };
        if (book.id === 24) return { ...book, addedAt: daysAgo(90) };
        if (book.id === 12 || book.id === 26) return { ...book, libraryId: 1, addedAt: daysAgo(book.id === 12 ? 12 : 13) };
        if (book.id >= 9 && book.id <= 11) return { ...book, addedAt: daysAgo(book.id === 10 ? 1 : book.id) };
        return book;
      }),
    );
    await db.insert(schema.users).values([
      { id: 1, username: 'ink-reader', name: 'Ink Reader', passwordHash: 'test-fixture' },
      { id: 2, username: 'reed-reader', name: 'Reed Reader', passwordHash: 'test-fixture' },
    ]);
    await db.insert(schema.userLibraryAccess).values([
      { userId: 1, libraryId: 2 },
      { userId: 2, libraryId: 2 },
    ]);
    await db.insert(schema.authors).values({ id: 1, name: 'Dara Flint' });
    await db.insert(schema.bookAuthors).values(titles.filter(({ id }) => id !== 23).map(({ id }) => ({ bookId: id, authorId: 1 })));
    await db.insert(schema.userBookStatus).values([
      { userId: 1, bookId: 1, status: 'reading', updatedAt: daysAgo(100) },
      { userId: 2, bookId: 2, status: 'rereading', updatedAt: daysAgo(100) },
      { userId: 1, bookId: 3, status: 'reading', updatedAt: daysAgo(5) },
      { userId: 2, bookId: 4, status: 'reading', updatedAt: new Date(daysAgo(90).getTime() + 1) },
      { userId: 1, bookId: 13, status: 'read', finishedAt: daysAgo(15), updatedAt: now },
      { userId: 2, bookId: 14, status: 'read', finishedAt: daysAgo(1), updatedAt: now },
      { userId: 1, bookId: 15, status: 'read', finishedAt: daysAgo(89), updatedAt: now },
      { userId: 2, bookId: 16, status: 'read', finishedAt: daysAgo(2), updatedAt: now },
      { userId: 1, bookId: 17, status: 'reading', updatedAt: daysAgo(90) },
      { userId: 2, bookId: 18, status: 'rereading', updatedAt: daysAgo(91) },
      { userId: 1, bookId: 19, status: 'rereading', updatedAt: daysAgo(120) },
      { userId: 2, bookId: 20, status: 'reading', updatedAt: daysAgo(92) },
      { userId: 1, bookId: 22, status: 'reading', updatedAt: now },
      { userId: 2, bookId: 23, status: 'reading', updatedAt: now },
      { userId: 1, bookId: 24, status: 'read', finishedAt: daysAgo(90), updatedAt: now },
    ]);
    await db.insert(schema.readingSessions).values({
      userId: 1,
      bookId: 1,
      sessionId: 'basalt-kite-fixture',
      startedAt: daysAgo(3),
      endedAt: daysAgo(2),
      durationSeconds: 60,
    });
    await db.insert(schema.bookFiles).values({
      id: 2,
      bookId: 2,
      libraryFolderId: 2,
      absolutePath: '/rain-lantern/2/volume.epub',
      ino: 2n,
      format: 'epub',
    });
    await db.insert(schema.readingProgress).values({ userId: 2, bookFileId: 2, lastReadAt: daysAgo(1), percentage: 5 });
    await db.insert(schema.userBookRatings).values([
      { userId: 2, bookId: 1, rating: 5, updatedAt: now },
      { userId: 1, bookId: 5, rating: 4, updatedAt: daysAgo(4) },
      { userId: 1, bookId: 7, rating: 4, updatedAt: daysAgo(5) },
      { userId: 2, bookId: 8, rating: 4, updatedAt: daysAgo(3) },
    ]);
    await db.insert(schema.userBookNotes).values({ userId: 2, bookId: 6, note: 'Invented reading note', updatedAt: daysAgo(1) });

    const reddit = [
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [5, 3],
      [6, 3],
      [7, 3],
      [8, 3],
      [10, 4],
      [12, 4],
      [9, 4],
      [26, 4],
      [11, 4],
      [13, 5],
      [14, 5],
      [15, 5],
      [16, 5],
      [17, 6],
      [18, 6],
      [19, 6],
      [20, 6],
    ];
    expect(order(await wanted.redditPage(200, 0, now))).toEqual(reddit);
    expect(order(await wanted.redditPage(6, 3, now))).toEqual(reddit.slice(3, 9));
    // Only what changed since then; book 1 was also rated, but keeps its best group and that group's date.
    expect(order(await wanted.redditPage(200, 0, now, daysAgo(1.5)))).toEqual([
      [2, 2],
      [6, 3],
      [10, 4],
      [14, 5],
    ]);
    expect(order(await wanted.goodreadsNext(30, now))).toEqual([
      [22, 2],
      [23, 2],
      [1, 2],
      [4, 2],
      [3, 2],
      [18, 2],
      [17, 2],
      [20, 2],
      [19, 2],
      [2, 2],
      [5, 3],
      [7, 3],
      [6, 3],
      [8, 3],
      [10, 4],
      [9, 4],
      [11, 4],
      [12, 4],
      [26, 4],
      [13, 5],
      [14, 5],
      [15, 5],
      [16, 5],
      [24, 6],
      [21, 6],
    ]);
  });

  it('pages every older present book for Reddit, newest first, without skipping any of one import', async () => {
    const imported = new Date('2026-03-01T10:00:00.000Z');
    const ids = Array.from({ length: 450 }, (_, index) => index + 1);
    await seedBooks(
      ids.map((id): BookFixture => {
        const book = { id, title: `The Basalt Kite, Volume ${id}`, addedAt: imported };
        if (id === 449) return { ...book, addedAt: daysAgo(90) };
        if (id === 3) return { ...book, status: 'missing' };
        if (id === 4) return { ...book, title: 'The Nickel Vines Ch. 5' };
        if (id === 450) return { ...book, addedAt: daysAgo(1) };
        return book;
      }),
    );
    await db.insert(schema.authors).values({ id: 1, name: 'Dara Flint' });
    await db.insert(schema.bookAuthors).values(ids.filter((id) => id !== 5).map((id) => ({ bookId: id, authorId: 1 })));
    // JavaScript dates drop the microseconds, and a place without them would skip or repeat books.
    await db.execute(sql`update books set added_at = added_at + interval '123 microseconds' where id < 449`);

    const found: number[] = [];
    let after: Awaited<ReturnType<typeof wanted.redditLibraryPage>>['next'];
    let pages = 0;
    do {
      const page = await wanted.redditLibraryPage(200, now, after);
      found.push(...page.books.map(({ bookId }) => bookId));
      after = page.next;
      pages++;
    } while (after);
    expect(pages).toBe(3);
    expect(found).toEqual([449, ...ids.slice(0, 448).filter((id) => ![3, 4, 5].includes(id))]);
  });

  it('atomically leaves the final 100 review reads available to opens across connections', async () => {
    const pool = new Pool({ ...createPostgresClientConfig(process.env.DATABASE_URL!), max: 2 });
    const counters = drizzle(pool);
    const month = `review-test-${randomUUID()}`;
    const reviewMonth = `reviews:${month}`;
    try {
      await counters.insert(discoverRedditReads).values([
        { month, reads: 899 },
        { month: reviewMonth, reads: 599 },
      ]);
      const reserveBackground = () => new RedditReadsRepository(counters).reserveReview(month, 1_000, 700, undefined, undefined, 600);
      const results = await Promise.all([reserveBackground(), reserveBackground()]);
      expect(results.sort()).toEqual(['background', 'reserved']);
      const reads = new RedditReadsRepository(counters);
      expect(await reads.get(month)).toMatchObject({ reads: 900 });
      expect(await reads.get(reviewMonth)).toMatchObject({ reads: 600 });
      expect(await reads.reserveReview(month, 1_000, 700)).toBe('reserved');
      expect(await reads.get(month)).toMatchObject({ reads: 901 });
      expect(await reads.get(reviewMonth)).toMatchObject({ reads: 601 });
    } finally {
      try {
        await counters.delete(discoverRedditReads).where(inArray(discoverRedditReads.month, [month, reviewMonth]));
      } finally {
        await pool.end();
      }
    }
  });

  it('prunes expired Reddit progress even when a text payload contains a lone surrogate', async () => {
    const store = new DiscoverStoreRepository(db);
    const keys = {
      bad: 'old-lantern',
      old: 'old-orchard',
      fresh: 'fresh-compass',
      reserved: `${REDDIT_RESERVED_PROGRESS_PREFIX}kept-calendar`,
      expiredReserve: `${REDDIT_RESERVED_PROGRESS_PREFIX}old-beacon`,
    };
    const badProgress = { at: now.getTime(), title: 'A Map of Lanterns\ud83d' };
    await store.setMany(
      'feel',
      REDDIT_REVIEW_PROGRESS,
      new Map([
        [keys.bad, badProgress],
        [keys.old, { at: now.getTime(), title: 'The Quartz Orchard' }],
        [keys.fresh, { at: daysAgo(8).getTime(), title: 'The Brass Compass' }],
        [keys.reserved, { at: daysAgo(30).getTime(), title: 'The Copper Calendar' }],
        [keys.expiredReserve, { at: daysAgo(38).getTime(), title: 'The Pewter Beacon' }],
      ]),
    );
    await db
      .update(cache)
      .set({ fetchedAt: daysAgo(7) })
      .where(and(eq(cache.domain, REDDIT_REVIEW_PROGRESS), inArray(cache.key, [keys.bad, keys.old])));
    await db
      .update(cache)
      .set({ fetchedAt: daysAgo(6) })
      .where(and(eq(cache.domain, REDDIT_REVIEW_PROGRESS), eq(cache.key, keys.fresh)));
    for (const [key, days] of [
      [keys.reserved, 30],
      [keys.expiredReserve, 38],
    ] as const) {
      await db
        .update(cache)
        .set({ fetchedAt: daysAgo(days) })
        .where(and(eq(cache.domain, REDDIT_REVIEW_PROGRESS), eq(cache.key, key)));
    }
    const [badRow] = await db.select({ payload: cache.payload }).from(cache).where(eq(cache.key, keys.bad));
    expect(badRow.payload).toBe(JSON.stringify(badProgress));

    await new RedditReadsRepository(db).pruneReviewProgress(daysAgo(7), daysAgo(38));

    expect(await store.keysAfter('feel', REDDIT_REVIEW_PROGRESS, '', 10)).toEqual([keys.fresh, keys.reserved]);
  });

  it('counts queued metadata work only when unpaused and processing work in either state', async () => {
    await seedBooks([
      { id: 1, title: 'The Pewter Keel' },
      { id: 2, title: 'The Juniper Astrolabe' },
    ]);
    expect(await wanted.metadataBusy()).toBe(false);

    await db.insert(schema.bookMetadataFetchQueue).values({ bookId: 1, status: 'queued' });
    expect(await wanted.metadataBusy()).toBe(true);
    await db.insert(schema.appSettings).values({ id: 1, key: 'book_metadata_fetch_paused', value: 'true' });
    expect(await wanted.metadataBusy()).toBe(false);

    await db.insert(schema.bookMetadataFetchQueue).values({ bookId: 2, status: 'processing' });
    expect(await wanted.metadataBusy()).toBe(true);
    await db.delete(schema.bookMetadataFetchQueue).where(sql`${schema.bookMetadataFetchQueue.bookId} = 1`);
    expect(await wanted.metadataBusy()).toBe(true);
    await db.delete(schema.appSettings);
    expect(await wanted.metadataBusy()).toBe(true);
  });

  it('backfills legacy pages over multiple calls and agrees with the full review count', async () => {
    const pages = Array.from({ length: 205 }, (_, index) => ({
      key: String(1000 + index),
      payload: JSON.stringify({ reviews: index === 0 || index === 100 ? [] : [{ text: 'Invented review' }] }),
    }));
    await seedBooks(
      pages.slice(0, -1).map(({ key }, index) => ({
        id: index + 1,
        title: `The Tin Oar Almanac, Volume ${index + 1}`,
        goodreadsId: key,
        status: index === 101 ? 'missing' : undefined,
      })),
    );
    await db.insert(cache).values(pages.map((page) => ({ ...page, kind: 'feel' as const, domain: GOODREADS_PAGES, fetchedAt: now })));

    expect(await wanted.booksWithReviews()).toBe(99);
    expect(await wanted.booksWithReviews()).toBe(197);
    const actual = await wanted.booksWithReviews();
    const {
      rows: [full],
    } = await db.execute<{ count: number }>(sql`
      select count(*)::integer as count
      from books join book_metadata on book_metadata.book_id = books.id
      join discover_provider_cache as page on page.key = book_metadata.goodreads_id
      where books.status = 'present' and page.kind = 'feel' and page.domain = ${GOODREADS_PAGES}
        and jsonb_array_length(page.payload::jsonb->'reviews') > 0
    `);
    expect(actual).toBe(201);
    expect(actual).toBe(full.count);
    expect(await wanted.booksWithReviews()).toBe(actual);
  });

  it('keeps the newest metadata page timestamp across repository instances', async () => {
    const older = daysAgo(1).getTime();
    await wanted.recordMetadataPage(older);
    expect((await new ReviewWantedRepository(db).lastMetadataPage()).at).toBe(older);
    await wanted.recordMetadataPage(now.getTime());
    await new ReviewWantedRepository(db).recordMetadataPage(older);
    expect((await new ReviewWantedRepository(db).lastMetadataPage()).at).toBe(now.getTime());
  });
});
