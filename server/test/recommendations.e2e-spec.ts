import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DiscoverAwardsResponse, DiscoverAwardYearsResponse, RecommendationsResponse } from '@bookorbit/types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { findMissingTables } from '../src/common/utils/schema-bootstrap.utils';
import * as schema from '../src/db/schema';
import { unmatchedAwardItem } from '../src/modules/recommendations/awards/award-matcher.service';
import { AwardMentionsService } from '../src/modules/recommendations/awards/award-mentions.service';
import { AwardStoreRepository, HISTORY_RECLAIM_MS, type StoredAward } from '../src/modules/recommendations/awards/award-store.repository';
import { bookDetail, yearFromLatest, yearItems } from '../src/modules/recommendations/awards/award-year';
import { AWARDS } from '../src/modules/recommendations/awards/award.config';
import { DiscoverLearningRepository } from '../src/modules/recommendations/discover-learning.repository';
import { DiscoverRefreshService } from '../src/modules/recommendations/discover-refresh.service';
import { DiscoverStoreRepository } from '../src/modules/recommendations/discover-store.repository';
import { DISCOVER_LIKE_BUILD_DELAY_MS, REVIEWS_WAITING_BUILD_DELAY_MS } from '../src/modules/recommendations/discover.constants';
import { ListStoreRepository } from '../src/modules/recommendations/lists/list-store.repository';
import { MyReviewsRepository } from '../src/modules/recommendations/my-reviews/my-reviews.repository';
import { OpinionWarmRepository } from '../src/modules/recommendations/opinions/opinion-warm.repository';
import type { DiscoverTitle } from '../src/modules/recommendations/providers/audible-similar.client';
import { DiscoverSchemaBootstrap } from '../src/modules/recommendations/schema/discover-schema-bootstrap';
import {
  discoverAwards,
  discoverAwardYears,
  discoverDismissals,
  discoverExposures,
  discoverLists,
  discoverMyReviews,
  discoverUserState,
} from '../src/modules/recommendations/schema/discover.schema';
import { ProviderConfigService } from '../src/modules/metadata-preferences/provider-config.service';
import { closeE2EContext, createE2EContext, seedLibrary, waitForCondition, type E2EContext } from './e2e/app-harness';

const audible = vi.hoisted(() => ({ search: vi.fn(), products: vi.fn(), similar: vi.fn(), seriesBooks: vi.fn() }));
vi.mock('../src/modules/recommendations/providers/audible-similar.client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/recommendations/providers/audible-similar.client')>()),
  AudibleSimilarClient: class {
    search = audible.search;
    products = audible.products;
    similar = audible.similar;
    seriesBooks = audible.seriesBooks;
  },
}));

type Library = Awaited<ReturnType<typeof seedLibrary>>;
const root = `/tmp/bookorbit-discover-${randomUUID()}`;
const route = '/api/v1/recommendations';
const day = 24 * 60 * 60 * 1000;
const fantasy = [['Science Fiction & Fantasy', 'Fantasy']];

function catalogTitle(number: number, title: string, author: string): DiscoverTitle {
  return {
    asin: `B${String(number).padStart(9, '0')}`,
    title,
    authors: [author],
    subtitle: null,
    language: 'english',
    series: [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 1000,
    rating: 5,
    genres: [['Literature & Fiction']],
  };
}

const seed = catalogTitle(1, 'A Discover Seed', 'Seed Author');
const suggestions = [
  catalogTitle(2, 'Wandering Stars', 'Pick Author 1'),
  catalogTitle(3, 'The Blue Road', 'Pick Author 1'),
  catalogTitle(4, 'Mountain Town', 'Pick Author 2'),
  catalogTitle(5, 'Beyond the Bay', 'Pick Author 3'),
  catalogTitle(6, 'The Long Way Home', 'Pick Author 1'),
];
const pick = suggestions[0];
const replacement = suggestions[4];

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const findPick = (response: RecommendationsResponse) =>
  [response.today?.item, ...response.sections.flatMap(({ items }) => items)].find((item) => item?.title === pick.title);

describe('Discover (e2e)', { timeout: 60_000 }, () => {
  let ctx: E2EContext;
  let store: DiscoverStoreRepository;
  let refresh: DiscoverRefreshService;
  let config: ProviderConfigService;

  async function createReader(libraries: Library[]) {
    const username = `discover-${randomUUID()}`;
    const password = 'DiscoverReader123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({ username, name: 'Discover Reader', passwordHash: await hash(password, 4), isDefaultPassword: false, provisioningMethod: 'local' })
      .returning({ id: schema.users.id });
    await ctx.db
      .insert(schema.userLibraryAccess)
      .values(
        libraries.map<typeof schema.userLibraryAccess.$inferInsert>(({ libraryId }) => ({ userId: user.id, libraryId, accessLevel: 'viewer' })),
      );
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(login.statusCode, login.body).toBe(200);
    return { id: user.id, headers: auth(login.json<{ accessToken: string }>().accessToken) };
  }

  async function createBook(library: Library, title: string, authorName: string, isbn13?: string) {
    const slug = randomUUID();
    const folderPath = `${root}/${slug}`;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ ...library, folderPath, status: 'present' })
      .returning({ id: schema.books.id });
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId: book.id,
        libraryFolderId: library.libraryFolderId,
        absolutePath: `${folderPath}/book.epub`,
        relPath: `${slug}/book.epub`,
        ino: BigInt(book.id),
        sizeBytes: 1024,
        format: 'epub',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file.id }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title, isbn13 });
    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name: authorName })
      .onConflictDoUpdate({ target: schema.authors.name, set: { name: authorName } })
      .returning({ id: schema.authors.id });
    await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: author.id });
    return book.id;
  }

  async function getPicks(headers: ReturnType<typeof auth>): Promise<RecommendationsResponse> {
    const response = await ctx.app.inject({ method: 'GET', url: route, headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RecommendationsResponse>();
  }

  beforeAll(async () => {
    audible.search.mockImplementation((title: string) => Promise.resolve(title === seed.title ? [seed] : []));
    audible.similar.mockImplementation((asin: string) => Promise.resolve(asin === seed.asin ? suggestions : []));
    audible.products.mockImplementation((ids: string[]) => Promise.resolve([seed].filter(({ asin }) => ids.includes(asin))));
    audible.seriesBooks.mockResolvedValue([]);
    ctx = await createE2EContext({ isolateAppData: true });
    // The e2e database outlives a run: start every run from empty Discover tables so a second run sees what the first did.
    await ctx.db.execute(sql`DO $$ DECLARE t record; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'discover\_%' LOOP
        EXECUTE 'TRUNCATE ' || quote_ident(t.tablename) || ' CASCADE';
      END LOOP; END $$`);
    store = ctx.app.get(DiscoverStoreRepository);
    refresh = ctx.app.get(DiscoverRefreshService);
    config = ctx.app.get(ProviderConfigService);
    await config.updateConfig({ audible: { enabled: true, domain: 'com' } });
  });

  afterAll(async () => {
    if (ctx) await closeE2EContext(ctx);
  });

  it('bootstraps the Discover tables on startup and can bootstrap again', async () => {
    const tables = [
      'discover_user_state',
      'discover_dismissals',
      'discover_provider_cache',
      'discover_awards',
      'discover_award_years',
      'discover_lists',
      'discover_list_budget',
      'discover_exposures',
    ];
    await expect(findMissingTables(ctx.db, tables)).resolves.toEqual([]);
    await expect(ctx.app.get(DiscoverSchemaBootstrap).onApplicationBootstrap()).resolves.toBeUndefined();
    await expect(findMissingTables(ctx.db, tables)).resolves.toEqual([]);
    const listId = 'web:article-schema';
    const [legacy] = await ctx.db
      .insert(discoverLists)
      .values({
        listId,
        source: 'web',
        title: 'Article schema',
        url: 'https://example.org/',
        books: [],
        details: [],
        refreshedAt: new Date(),
        dueAt: new Date(),
      })
      .returning({ article: discoverLists.webArticle });
    expect(legacy.article).toBeNull();
    const lists = ctx.app.get(ListStoreRepository);
    expect(await lists.saved([listId])).toEqual([]);
    expect(await lists.savedWebListForRead(listId)).toMatchObject({ listId, webArticle: null });
    const article = {
      count: 1,
      entries: [{ title: 'An article-only book', author: '', series: null, retryAt: new Date().toISOString(), misses: 0 }],
    };
    const [updated] = await ctx.db
      .update(discoverLists)
      .set({ webArticle: article })
      .where(eq(discoverLists.listId, listId))
      .returning({ article: discoverLists.webArticle, books: discoverLists.books, details: discoverLists.details });
    expect(updated).toEqual({ article, books: [], details: [] });
    await ctx.db.delete(discoverLists).where(eq(discoverLists.listId, listId));
  });

  it('takes an interrupted reread up again when due and counts the tries that got nowhere', async () => {
    const listId = 'web:unfinished-reread';
    const now = new Date();
    const due = new Date(now.getTime() - 60_000);
    await ctx.db.insert(discoverLists).values({
      listId,
      source: 'web',
      title: 'Unfinished reread',
      url: 'https://example.org/unfinished',
      books: [],
      details: [],
      refreshedAt: now,
      attemptedAt: now,
      dueAt: due,
      webArticle: { count: null, entries: [], unfinished: 1 },
    });
    const lists = ctx.app.get(ListStoreRepository);
    const selected = async (at: Date) => (await lists.legacyWebLists(at, 50)).some((list) => list.listId === listId);
    expect(await selected(now)).toBe(true);
    const later = new Date(now.getTime() + 86_400_000);
    await lists.deferLegacyWebList(listId, now, later);
    expect(await selected(now)).toBe(false);
    await lists.deferLegacyWebList(listId, now, later, true);
    expect((await lists.savedWebListForRead(listId))?.webArticle).toMatchObject({ unfinished: 2 });
    expect(await selected(later)).toBe(true);
    await ctx.db
      .update(discoverLists)
      .set({ webArticle: { count: 0, entries: [] } })
      .where(eq(discoverLists.listId, listId));
    expect(await selected(later)).toBe(false);
    await ctx.db.delete(discoverLists).where(eq(discoverLists.listId, listId));
  });

  it('schedules rebuilds when a note change removes review evidence and allows user deletion', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/review-trigger`, mode: 'book_per_folder' });
    const bookId = await createBook(library, 'Review trigger book', 'Review author');
    const { id: userId } = await createReader([library]);
    const notes = schema.userBookNotes;
    const note = and(eq(notes.userId, userId), eq(notes.bookId, bookId));
    const state = eq(discoverUserState.userId, userId);
    const user = eq(schema.users.id, userId);
    const evidence = eq(discoverMyReviews.userId, userId);
    const saveEvidence = () =>
      ctx.db.insert(discoverMyReviews).values({ userId, bookId, workKey: 'review-work', reviewHash: 'review', recordHash: 'record' });
    const databaseTime = async () => {
      const { rows } = await ctx.db.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
      return Date.parse(rows[0].at);
    };
    const changeNote = (text: string) => ctx.db.update(notes).set({ note: text }).where(note);
    const due = async () => (await ctx.db.select({ at: discoverUserState.dueAt }).from(discoverUserState).where(state))[0]?.at;
    const expectDueAfter = async (change: () => PromiseLike<unknown>, delay: number) => {
      const before = await databaseTime();
      await change();
      const after = await databaseTime();
      const dueAt = (await due())?.getTime();
      expect(dueAt).toBeGreaterThanOrEqual(before + delay);
      expect(dueAt).toBeLessThanOrEqual(after + delay);
      expect(await ctx.db.select().from(discoverMyReviews).where(evidence)).toEqual([]);
    };

    try {
      await ctx.db.insert(discoverUserState).values({ userId, state: 'ready' });
      await ctx.db.insert(notes).values({ userId, bookId, note: 'A review without saved evidence yet.' });
      await changeNote('Another note without saved evidence.');
      expect(await due()).toBeNull();

      await saveEvidence();
      await expectDueAfter(() => changeNote('Brief edit'), REVIEWS_WAITING_BUILD_DELAY_MS);

      await saveEvidence();
      await expectDueAfter(() => changeNote(' \t\n '), DISCOVER_LIKE_BUILD_DELAY_MS);

      const earlier = new Date('2000-01-01T00:00:00Z');
      await ctx.db.update(discoverUserState).set({ dueAt: earlier }).where(state);
      await saveEvidence();
      await changeNote('This edit should keep the earlier due time.');
      expect(await due()).toEqual(earlier);
      expect(await ctx.db.select().from(discoverMyReviews).where(evidence)).toEqual([]);

      await ctx.db.update(discoverUserState).set({ dueAt: null }).where(state);
      await saveEvidence();
      await expectDueAfter(() => ctx.db.delete(notes).where(note), DISCOVER_LIKE_BUILD_DELAY_MS);
      expect(await ctx.db.select().from(notes).where(note)).toEqual([]);

      await ctx.db.insert(notes).values({ userId, bookId, note: 'A review removed by user deletion.' });
      await saveEvidence();
      expect(await ctx.db.delete(schema.users).where(user).returning({ id: schema.users.id })).toEqual([{ id: userId }]);
      expect(await ctx.db.select().from(notes).where(note)).toEqual([]);
      expect(await ctx.db.select().from(discoverMyReviews).where(evidence)).toEqual([]);
      expect(await due()).toBeUndefined();
    } finally {
      await ctx.db.delete(schema.users).where(user);
      await ctx.db.delete(schema.libraries).where(eq(schema.libraries.id, library.libraryId));
    }
  });

  it('scans unread reviews newest first and returns an edited review after its evidence is removed', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/unread-reviews`, mode: 'book_per_folder' });
    const older = await createBook(library, 'Older review', 'Review author');
    const newer = await createBook(library, 'Newer review', 'Review author');
    const { id: userId } = await createReader([library]);
    const notes = schema.userBookNotes;
    const repository = ctx.app.get(MyReviewsRepository);
    const unread = async () => (await repository.scanUnread(100)).filter((row) => row.userId === userId).map((row) => row.bookId);

    try {
      await ctx.db.insert(notes).values([
        { userId, bookId: older, note: 'This was the older note.', updatedAt: new Date('2026-01-01') },
        { userId, bookId: newer, note: 'This was the newer note.', updatedAt: new Date('2026-01-02') },
      ]);
      expect(await unread()).toEqual([]);
      await repository.markShown(userId);
      expect(await unread()).toEqual([]);
      await ctx.db.execute(sql`update discover_my_review_settings set shown_at = now() - interval '1 hour' where user_id = ${userId}`);
      expect(await unread()).toEqual([newer, older]);

      await ctx.db.insert(discoverMyReviews).values({ userId, bookId: older, workKey: 'review-work', reviewHash: 'review', recordHash: 'record' });
      expect(await unread()).toEqual([newer]);

      await ctx.db
        .update(notes)
        .set({ note: 'This is the edited note.', updatedAt: new Date('2026-01-03') })
        .where(and(eq(notes.userId, userId), eq(notes.bookId, older)));
      expect(await unread()).toEqual([older, newer]);
    } finally {
      await ctx.db.delete(schema.users).where(eq(schema.users.id, userId));
      await ctx.db.delete(schema.libraries).where(eq(schema.libraries.id, library.libraryId));
    }
  });

  it('projects only opinion fields from saved pages and keeps reader, section and item order', async () => {
    const passwordHash = await hash(randomUUID(), 4);
    const [latest, invalid, earlier, outside] = await ctx.db
      .insert(schema.users)
      .values(Array.from({ length: 4 }, () => ({ username: `warm-${randomUUID()}`, name: 'Warm reader', passwordHash })))
      .returning({ id: schema.users.id });
    const books = [
      { title: 'Second book', authors: ['One author', 'Another author'], audibleId: 'B012345678' },
      { title: 'First book', authors: ['The author'], audibleId: null },
    ];
    const sections = [
      { kind: 'list', items: books.map((book) => ({ ...book, reason: { kind: 'list' }, description: 'A full description' })) },
      { kind: 'for_you', items: [], title: 'For you' },
    ];
    const viewedAt = (offset: number) => new Date(Date.UTC(2090, 0, 1, 0, offset));
    try {
      await ctx.db.insert(discoverUserState).values([
        { userId: earlier.id, state: 'ready', lastViewedAt: viewedAt(1), sections: '[]' },
        { userId: invalid.id, state: 'ready', lastViewedAt: viewedAt(2), sections: '{broken' },
        { userId: latest.id, state: 'ready', lastViewedAt: viewedAt(3), sections: JSON.stringify(sections) },
        { userId: outside.id, state: 'ready', lastViewedAt: viewedAt(0), sections: '[]' },
      ]);
      const repository = ctx.app.get(OpinionWarmRepository);
      const latestPage = [
        { kind: 'list', items: books },
        { kind: 'for_you', items: [] },
      ];
      await expect(repository.savedPages(viewedAt(0), 2)).resolves.toEqual([latestPage]);
      await expect(repository.savedPages(viewedAt(0), 5)).resolves.toEqual([latestPage, []]);
    } finally {
      await ctx.db.delete(schema.users).where(inArray(schema.users.id, [latest.id, invalid.id, earlier.id, outside.id]));
    }
  });

  it('requires a signed-in user for all Discover routes', async () => {
    const responses = await Promise.all([
      ctx.app.inject({ method: 'GET', url: route }),
      ctx.app.inject({ method: 'GET', url: `${route}/awards` }),
      ctx.app.inject({ method: 'GET', url: `${route}/lists` }),
      ctx.app.inject({ method: 'GET', url: `${route}/awards/hugo/years` }),
      ctx.app.inject({ method: 'POST', url: `${route}/dismissals`, payload: { title: pick.title, authors: pick.authors } }),
      ctx.app.inject({ method: 'DELETE', url: `${route}/dismissals/${'a'.repeat(32)}` }),
      ctx.app.inject({ method: 'POST', url: `${route}/rate-skips`, payload: { bookId: 1 } }),
      ctx.app.inject({
        method: 'GET',
        url: `${route}/opinions?title=${encodeURIComponent(pick.title)}&author=${encodeURIComponent(pick.authors[0])}`,
      }),
    ]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual(Array.from({ length: 8 }, () => 401));
  });

  it('serves, hides, restores and refreshes personal picks with user-scoped state', async () => {
    const shared = await seedLibrary(ctx.db, { rootPath: `${root}/shared`, mode: 'book_per_folder' });
    const privateLibrary = await seedLibrary(ctx.db, { rootPath: `${root}/private`, mode: 'book_per_folder' });
    const readerA = await createReader([shared, privateLibrary]);
    const readerB = await createReader([shared]);
    const seedBookId = await createBook(shared, seed.title, seed.authors[0]);
    const ownedBookId = await createBook(privateLibrary, pick.title, pick.authors[0]);
    const seedReads = [readerA, readerB].map<typeof schema.userBookStatus.$inferInsert>(({ id }) => ({
      userId: id,
      bookId: seedBookId,
      status: 'read',
      source: 'manual',
      finishedAt: new Date(),
    }));
    await ctx.db.insert(schema.userBookStatus).values(seedReads);

    const building = { personal: 'building', restricted: false, sections: [], generatedAt: null };
    expect(await getPicks(readerA.headers)).toMatchObject(building);
    expect(await getPicks(readerB.headers)).toMatchObject(building);
    await refresh.tick();
    expect(await getPicks(readerA.headers)).toMatchObject(building);
    expect(audible.similar).not.toHaveBeenCalled();
    await refresh.refreshDue();

    const first = await getPicks(readerA.headers);
    expect(first.personal).toBe('ready');
    expect(first.generatedAt).toEqual(expect.any(String));
    expect(findPick(first)).toMatchObject({ ebook: { ownedBookId }, reason: { kind: 'seeds', seedTitle: seed.title, otherSeedCount: 0 } });
    expect(first.sections.find(({ kind }) => kind === 'for_you')?.items.map(({ title }) => title)).not.toContain(replacement.title);
    expect(findPick(await getPicks(readerB.headers))).toMatchObject({ ebook: { ownedBookId: null } });

    const dismiss = () =>
      ctx.app.inject({ method: 'POST', url: `${route}/dismissals`, headers: readerA.headers, payload: { title: pick.title, authors: pick.authors } });
    const dismissedAt = Date.now();
    const dismissed = await dismiss();
    expect(dismissed.statusCode, dismissed.body).toBe(201);
    const { workKey } = dismissed.json<{ workKey: string }>();
    expect(workKey).toBe(findPick(first)?.workKey);
    expect(findPick(await getPicks(readerA.headers))).toBeUndefined();
    // The next build is brought forward to about two minutes away, not run at once.
    const dueAt = (await store.getState(readerA.id))?.dueAt?.getTime();
    expect(dueAt).toBeGreaterThanOrEqual(dismissedAt + 119_000);
    expect(dueAt).toBeLessThanOrEqual(Date.now() + 121_000);
    await refresh.refreshDue();
    const hidden = await getPicks(readerA.headers);
    expect(hidden.personal).toBe('ready');
    expect(hidden.generatedAt).toBe(first.generatedAt);
    expect(findPick(hidden)).toBeUndefined();
    expect(findPick(await getPicks(readerB.headers))?.workKey).toBe(workKey);
    const undo = () => ctx.app.inject({ method: 'DELETE', url: `${route}/dismissals/${workKey}`, headers: readerA.headers });
    expect((await undo()).statusCode).toBe(204);
    expect(findPick(await getPicks(readerA.headers))?.workKey).toBe(workKey);
    await refresh.refreshDue();

    expect((await dismiss()).statusCode).toBe(201);
    await ctx.db
      .update(discoverDismissals)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(discoverDismissals.userId, readerA.id));
    await store.markDue(readerA.id, new Date());
    await refresh.refreshDue();
    const refilled = await getPicks(readerA.headers);
    expect(findPick(refilled)).toBeUndefined();
    expect(refilled.sections.find(({ kind }) => kind === 'for_you')).toBeUndefined();
    expect(findPick(await getPicks(readerB.headers))?.workKey).toBe(workKey);
    expect((await undo()).statusCode).toBe(204);
    expect(findPick(await getPicks(readerA.headers))).toBeUndefined();
    await refresh.refreshDue();
    const restored = await getPicks(readerA.headers);
    expect(findPick(restored)?.workKey).toBe(workKey);

    await store.markDue(readerA.id, new Date());
    await config.updateConfig({ audible: { enabled: false } });
    expect(await getPicks(readerA.headers)).toMatchObject({
      personal: 'source_off',
      restricted: false,
      sections: [],
      generatedAt: restored.generatedAt,
    });
    const savedSections = (await store.getState(readerA.id))?.sections;
    await refresh.refreshDue();
    expect(await store.getState(readerA.id)).toMatchObject({ state: 'source_off', sections: savedSections });
    await config.updateConfig({ audible: { enabled: true } });
    expect(await getPicks(readerA.headers)).toEqual(restored);
    await refresh.refreshDue();

    const beforeFinish = Date.now();
    const finished = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${ownedBookId}/status`,
      headers: readerA.headers,
      payload: { status: 'read' },
    });
    expect(finished.statusCode, finished.body).toBe(200);
    const afterFinish = Date.now();
    await waitForCondition(async () => {
      const dueAt = (await store.getState(readerA.id))?.dueAt?.getTime();
      expect(dueAt).toBeGreaterThanOrEqual(beforeFinish + 120_000);
      expect(dueAt).toBeLessThanOrEqual(afterFinish + 120_000 + 1_000);
    });

    const now = new Date();
    await Promise.all([store.markDue(readerA.id, now), store.markDue(readerB.id, now)]);
    const claims = await Promise.all([store.takeDue(now, 5), store.takeDue(now, 5)]);
    expect(claims.flat().sort((a, b) => a - b)).toEqual([readerA.id, readerB.id].sort((a, b) => a - b));

    expect((await dismiss()).statusCode).toBe(201);
    expect(await store.dismissals(readerA.id)).toHaveLength(1);
    const removed = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/users/${readerA.id}`, headers: auth(ctx.adminToken) });
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await store.getState(readerA.id)).toBeNull();
    expect(await store.dismissals(readerA.id)).toEqual([]);
    expect(findPick(await getPicks(readerB.headers))?.workKey).toBe(workKey);
  });

  it('detects reader opinion changes after the cutoff and ignores automatic status updates', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/opinion-changes`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const other = await createReader([library]);
    const bookId = await createBook(library, 'An Opinion Change', 'Opinion Change Author');
    const since = new Date('2026-12-13T12:00:00Z');
    const later = new Date(since.getTime() + 1);
    const learning = ctx.app.get(DiscoverLearningRepository);
    const changed = () => learning.opinionsChangedSince(reader.id, since);
    const work = { userId: reader.id, bookId };

    await ctx.db.insert(schema.userBookRatings).values([
      { ...work, rating: 4, updatedAt: since },
      { userId: other.id, bookId, rating: 5, updatedAt: later },
    ]);
    await ctx.db.insert(schema.userBookStatus).values({ ...work, status: 'reading', source: 'auto', updatedAt: later });
    expect(await changed()).toBe(false);

    const [attempt] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ ...work, origin: 'manual', createdAt: later, updatedAt: since })
      .returning({ id: schema.readingAttempts.id });
    expect(await changed()).toBe(true);
    const attemptRow = eq(schema.readingAttempts.id, attempt.id);
    await ctx.db.update(schema.readingAttempts).set({ createdAt: since, updatedAt: later }).where(attemptRow);
    expect(await changed()).toBe(true);
    await ctx.db.delete(schema.readingAttempts).where(attemptRow);

    await ctx.db.update(schema.userBookStatus).set({ source: 'manual', updatedAt: later }).where(eq(schema.userBookStatus.userId, reader.id));
    expect(await changed()).toBe(true);
    await ctx.db.update(schema.userBookStatus).set({ updatedAt: since }).where(eq(schema.userBookStatus.userId, reader.id));
    expect(await changed()).toBe(false);
    await ctx.db.update(schema.userBookRatings).set({ updatedAt: later }).where(eq(schema.userBookRatings.userId, reader.id));
    expect(await changed()).toBe(true);
  });

  it('offers recent unrated finishes once per work and scopes rating skips to the reader', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/rate-strip`, mode: 'book_per_folder' });
    const privateLibrary = await seedLibrary(ctx.db, { rootPath: `${root}/rate-strip-private`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const other = await createReader([library]);
    const latest = await createBook(library, 'A Novel in Two Formats', 'Rate Strip Author');
    const edition = await createBook(library, 'A Novel in Two Formats', 'Rate Strip Author');
    const next = await createBook(library, 'Another Finish', 'Another Rate Strip Author');
    const third = await createBook(library, 'A Third Finish', 'Third Rate Strip Author');
    const fourth = await createBook(library, 'A Fourth Finish', 'Fourth Rate Strip Author');
    const old = await createBook(library, 'An Old Finish', 'Old Rate Strip Author');
    const unavailable = await createBook(privateLibrary, 'An Inaccessible Finish', 'Hidden Rate Strip Author');
    const hidden = await createBook(library, 'A Content Filtered Finish', 'Filtered Rate Strip Author');
    const [tag] = await ctx.db
      .insert(schema.tags)
      .values({ name: `discover-${randomUUID()}` })
      .returning({ id: schema.tags.id });
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.id, filterType: 'exclude', tagId: tag.id });
    await ctx.db.insert(schema.bookTags).values({ bookId: hidden, tagId: tag.id });
    const now = Date.now();
    const finish = (userId: number, bookId: number, age: number): typeof schema.userBookStatus.$inferInsert => ({
      userId,
      bookId,
      status: 'read',
      source: 'manual',
      finishedAt: new Date(now - age * day),
    });
    await ctx.db
      .insert(schema.userBookStatus)
      .values([
        finish(reader.id, unavailable, 0),
        finish(reader.id, hidden, 0),
        finish(reader.id, latest, 1),
        finish(reader.id, edition, 2),
        finish(reader.id, next, 3),
        finish(reader.id, third, 4),
        finish(reader.id, fourth, 5),
        finish(reader.id, old, 61),
        finish(other.id, latest, 1),
      ]);

    const strip = async (headers = reader.headers) => (await getPicks(headers)).rateNext?.map(({ bookId }) => bookId);
    expect(await strip()).toEqual([latest, next, third]);
    const skip = (payload: { bookId: number; extra?: boolean }) =>
      ctx.app.inject({ method: 'POST', url: `${route}/rate-skips`, headers: reader.headers, payload });
    const invalid = await skip({ bookId: latest, extra: true });
    expect(invalid.statusCode, invalid.body).toBe(400);
    const skipped = await skip({ bookId: latest });
    expect(skipped.statusCode, skipped.body).toBe(204);
    expect((await skip({ bookId: latest })).statusCode).toBe(204);
    expect(await strip()).toEqual([next, third, fourth]);
    expect(await strip(other.headers)).toEqual([latest]);

    await refresh.refreshDue();
    const beforeRating = Date.now();
    const rated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${next}/personal-rating`,
      headers: reader.headers,
      payload: { rating: 4 },
    });
    expect(rated.statusCode, rated.body).toBe(200);
    const afterRating = Date.now();
    expect(await strip()).toEqual([third, fourth]);
    await waitForCondition(async () => {
      const dueAt = (await store.getState(reader.id))?.dueAt?.getTime();
      expect(dueAt).toBeGreaterThanOrEqual(beforeRating + 120_000);
      expect(dueAt).toBeLessThanOrEqual(afterRating + 121_000);
    });
  });

  it('builds Next after before the fiction lane and records the daily pick once per day', async () => {
    const readerSeed = { ...catalogTitle(101, 'A Finished Fantasy', 'Fantasy Reader Author'), genres: fantasy };
    const secondSeed = { ...catalogTitle(151, 'An Earlier Fantasy', 'Second Fantasy Reader Author'), genres: fantasy };
    const exclusive = Array.from({ length: 10 }, (_, index) => ({
      ...catalogTitle(102 + index, `An Unread Pick ${index}`, `An Unread Author ${index}`),
      rating: null,
      ratingCount: 0,
      genres: [],
    }));
    const shared = Array.from({ length: 30 }, (_, index) => ({
      ...catalogTitle(120 + index, `An Unread Fantasy ${index}`, `An Unread Fantasy Author ${index}`),
      genres: fantasy,
    }));
    const search = audible.search.getMockImplementation();
    const similar = audible.similar.getMockImplementation();
    audible.search.mockImplementation((title: string, ...args: unknown[]) =>
      title === readerSeed.title
        ? Promise.resolve([readerSeed])
        : title === secondSeed.title
          ? Promise.resolve([secondSeed])
          : search?.(title, ...args),
    );
    audible.similar.mockImplementation((asin: string, ...args: unknown[]) =>
      asin === readerSeed.asin
        ? Promise.resolve([...exclusive, ...shared])
        : asin === secondSeed.asin
          ? Promise.resolve(shared)
          : similar?.(asin, ...args),
    );

    try {
      const library = await seedLibrary(ctx.db, { rootPath: `${root}/genres`, mode: 'book_per_folder' });
      const reader = await createReader([library]);
      const bookId = await createBook(library, readerSeed.title, readerSeed.authors[0]);
      const secondId = await createBook(library, secondSeed.title, secondSeed.authors[0]);
      await ctx.db.insert(schema.userBookStatus).values([
        { userId: reader.id, bookId, status: 'read', source: 'manual', finishedAt: new Date() },
        { userId: reader.id, bookId: secondId, status: 'read', source: 'manual', finishedAt: new Date(Date.now() - day) },
      ]);
      await getPicks(reader.headers);
      await refresh.refreshDue();

      const { sections, learned, today } = await getPicks(reader.headers);
      expect(sections.slice(0, 3)).toMatchObject([
        { kind: 'for_you', title: 'Picked for you' },
        { kind: 'because_you_read', title: `Next after ${readerSeed.title}`, seed: { title: readerSeed.title } },
        { kind: 'genre', lane: 'fantasy', title: 'Fantasy' },
      ]);
      expect(sections.filter(({ kind }) => kind === 'because_you_read')).toHaveLength(1);
      expect(learned).toContainEqual({ kind: 'finished', title: readerSeed.title });
      expect(today).toMatchObject({ sectionId: 'for_you' });
      const firstPick = today!.item;
      expect(sections.find(({ id }) => id === today!.sectionId)?.items).toContainEqual(expect.objectContaining({ workKey: firstPick.workKey }));
      await getPicks(reader.headers);
      const exposures = await ctx.db.select().from(discoverExposures).where(eq(discoverExposures.userId, reader.id));
      expect(exposures.find(({ workKey }) => workKey === firstPick.workKey)).toMatchObject({ shownDays: 1 });
    } finally {
      audible.search.mockImplementation(search!);
      audible.similar.mockImplementation(similar!);
    }
  });

  it('uses only the newest curated year, filters list rows and restores a dismissed series on undo', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/lists`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const listBooks = Array.from({ length: 7 }, (_, index) => ({
      title: `An NPR List Book ${index}`,
      authors: [`NPR List Author ${index}`],
      seriesName: index === 0 ? 'An NPR Series' : null,
      seriesIndex: index === 0 ? '1' : null,
    }));
    const libraryIds: number[] = [];
    for (const book of listBooks.slice(0, 6)) libraryIds.push(await createBook(library, book.title, book.authors[0]));
    const [tag] = await ctx.db
      .insert(schema.tags)
      .values({ name: `discover-${randomUUID()}` })
      .returning({ id: schema.tags.id });
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.id, filterType: 'exclude', tagId: tag.id });
    await ctx.db.insert(schema.bookTags).values({ bookId: libraryIds[5], tagId: tag.id });
    // A finished book stays in its list row, marked read, and counts toward the row's minimum.
    await ctx.db
      .insert(schema.userBookStatus)
      .values({ userId: reader.id, bookId: libraryIds[1], status: 'read', source: 'manual', finishedAt: new Date() });
    const now = new Date();
    const url = 'https://apps.npr.org/best-books/#view=covers&year=2025';
    const title = 'NPR Books We Love 2025: Nonfiction';
    const current = {
      listId: 'npr:2025:nonfiction',
      source: 'npr',
      lane: 'nonfiction',
      title,
      url,
      year: 2025,
      refreshedAt: now,
      dueAt: new Date(now.getTime() + day),
      books: listBooks,
      details: listBooks.map(({ seriesName, seriesIndex, ...book }) => ({
        ...unmatchedAwardItem({ ...book, result: 'nominee' }),
        seriesName,
        seriesIndex,
        reason: { kind: 'list' as const, listTitle: title, otherListCount: 0 },
      })),
    } satisfies typeof discoverLists.$inferInsert;
    await ctx.db
      .insert(discoverLists)
      .values([current, { ...current, listId: 'npr:2024:nonfiction', year: 2024, title: 'NPR Books We Love 2024: Nonfiction' }]);
    try {
      const listRows = async () => (await getPicks(reader.headers)).sections.filter(({ kind }) => kind === 'list');
      const first = await listRows();
      expect(first).toMatchObject([{ title, sourceUrl: url }]);
      expect(first[0].items.map(({ title, read }) => [title, read ?? false])).toEqual(
        listBooks.slice(0, 5).map(({ title }, index) => [title, index === 1]),
      );

      const dismiss = (seriesName: string) =>
        ctx.app.inject({
          method: 'POST',
          url: `${route}/dismissals`,
          headers: reader.headers,
          payload: { title: 'The Next NPR Book', authors: listBooks[0].authors, seriesName },
        });
      expect((await dismiss('s'.repeat(501))).statusCode).toBe(400);
      const dismissed = await dismiss(listBooks[0].seriesName!);
      expect(dismissed.statusCode, dismissed.body).toBe(201);
      const after = await listRows();
      expect(after[0].id).toBe(first[0].id);
      expect(after[0].items.map(({ title }) => title)).toEqual(listBooks.slice(1, 5).map(({ title }) => title));
      const { workKey } = dismissed.json<{ workKey: string }>();
      expect((await ctx.app.inject({ method: 'DELETE', url: `${route}/dismissals/${workKey}`, headers: reader.headers })).statusCode).toBe(204);
      expect(await listRows()).toEqual(first);
    } finally {
      await ctx.db.delete(discoverLists);
    }
  });

  it('serves award rows with Audible off, with no history, and after a dismissal', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/awards`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const winner = { title: 'An Award Winner', authors: ['Award Author'], result: 'winner' as const };
    const nominee = { title: 'An Award Nominee', authors: ['Other Author'], result: 'nominee' as const };
    const ownedBookId = await createBook(library, winner.title, winner.authors[0]);
    const refreshedAt = new Date();
    const items = [winner, nominee].map((book) => ({ item: unmatchedAwardItem(book), matched: true }));
    const save = (award: Pick<StoredAward, 'awardId' | 'year'> & Partial<StoredAward>) =>
      awards.save({ items, refreshedAt, ...award }, new Date(refreshedAt.getTime() + 60 * 60 * 1000));
    await save({ awardId: 'clarke', year: 2026 });
    await save({ awardId: 'hugo', year: 2026 });
    await save({ awardId: 'booker', year: 2026, refreshedAt: new Date(refreshedAt.getTime() - 31 * 24 * 60 * 60 * 1000) });

    const getAwards = async () => {
      const { personal, sections } = await getPicks(reader.headers);
      return { personal, rows: sections.filter(({ kind }) => kind === 'award') };
    };
    const first = await getAwards();
    expect(first.personal).toBe('building');
    expect(first.rows.map(({ id, title, subtitle }) => [id, title, subtitle])).toEqual([
      ['award:hugo', 'Hugo Award 2026', 'Best Novel'],
      ['award:clarke', 'Arthur C. Clarke Award 2026', undefined],
    ]);
    expect(first.rows[0].items).toMatchObject([
      { title: winner.title, ebook: { ownedBookId }, reason: { kind: 'award', result: 'winner' } },
      { title: nominee.title, ebook: { ownedBookId: null }, reason: { kind: 'award', result: 'nominee' } },
    ]);
    expect(first.rows[0].items[0]).not.toHaveProperty('matched');

    await refresh.refreshDue();
    expect(await getAwards()).toEqual({ personal: 'needs_seeds', rows: first.rows });

    const { title, authors } = nominee;
    const dismissed = await ctx.app.inject({ method: 'POST', url: `${route}/dismissals`, headers: reader.headers, payload: { title, authors } });
    expect(dismissed.statusCode, dismissed.body).toBe(201);
    // Only the dismissed nominee leaves; the winner the reader owns stays.
    const withoutNominee = first.rows.map((row) => ({ ...row, items: row.items.filter((item) => item.title !== nominee.title) }));
    expect((await getAwards()).rows).toEqual(withoutNominee);

    await config.updateConfig({ audible: { enabled: false } });
    expect(await getAwards()).toEqual({ personal: 'source_off', rows: withoutNominee });
    await config.updateConfig({ audible: { enabled: true } });
  });

  it('keeps hidden and unowned books, and the titles of hidden seeds, from a reader with an excluded tag', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/filtered`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const open = await createReader([library]);
    const seedBookId = await createBook(library, seed.title, seed.authors[0]);
    const pickIds: number[] = [];
    for (const { title, authors } of suggestions.slice(0, 5)) pickIds.push(await createBook(library, title, authors[0]));
    const [hiddenPick, unownedPick] = suggestions;
    await ctx.db.insert(schema.userBookStatus).values(
      [reader, open].map<typeof schema.userBookStatus.$inferInsert>(({ id }) => ({
        userId: id,
        bookId: seedBookId,
        status: 'read',
        source: 'manual',
        finishedAt: new Date(),
      })),
    );
    const [tag] = await ctx.db
      .insert(schema.tags)
      .values({ name: `discover-${randomUUID()}` })
      .returning({ id: schema.tags.id });
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.id, filterType: 'exclude', tagId: tag.id });

    const books = suggestions.map(({ title, authors }, index) => ({ title, authors, result: index ? ('nominee' as const) : ('winner' as const) }));
    const refreshedAt = new Date();
    await ctx.db.delete(discoverAwards);
    await awards.save(
      { awardId: 'hugo', year: 2026, items: books.map((book) => ({ item: unmatchedAwardItem(book), matched: true })), refreshedAt },
      new Date(refreshedAt.getTime() + 60 * 60 * 1000),
    );
    const read = async ({ headers }: typeof reader) => {
      const { personal, restricted, sections, today } = await getPicks(headers);
      const items = (kind: string) => sections.filter((section) => section.kind === kind).flatMap(({ items }) => items);
      return {
        personal,
        restricted,
        sections,
        today,
        forYou: items('for_you')
          .map(({ title }) => title)
          .sort(),
        awards: items('award')
          .map(({ title }) => title)
          .sort(),
      };
    };
    const hide = (bookId: number) => ctx.db.insert(schema.bookTags).values({ bookId, tagId: tag.id });

    await read(reader);
    await read(open);
    await refresh.refreshDue();
    const before = await read(reader);
    expect(before).toMatchObject({ personal: 'ready', restricted: true });
    expect(before.forYou).toEqual(
      suggestions
        .slice(0, 4)
        .map(({ title }) => title)
        .sort(),
    );
    expect(before.sections[0].items[0].reason).toMatchObject({ kind: 'seeds', seedTitle: seed.title });
    expect((await read(open)).restricted).toBe(false);

    await hide(seedBookId);
    const unnamed = await read(reader);
    expect(unnamed.forYou).toEqual(before.forYou);
    expect(unnamed.today?.item.reason).toBeNull();
    expect(unnamed.sections.filter(({ kind }) => kind === 'for_you').flatMap(({ items }) => items.map(({ reason }) => reason))).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(JSON.stringify(unnamed.sections)).not.toContain(seed.title);
    const hiddenSeed = await getPicks(reader.headers);
    expect(JSON.stringify(hiddenSeed.learned ?? [])).not.toContain(seed.title);
    expect(hiddenSeed.rateNext ?? []).toEqual([]);

    await hide(pickIds[0]);
    await ctx.db.update(schema.books).set({ status: 'missing' }).where(eq(schema.books.id, pickIds[1]));
    const after = await read(reader);
    expect(after.forYou).toEqual([]);
    expect(after.awards).toEqual(
      suggestions
        .slice(2)
        .map(({ title }) => title)
        .sort(),
    );
    expect(JSON.stringify(after.sections)).not.toContain(hiddenPick.title);
    expect(JSON.stringify(after.sections)).not.toContain(unownedPick.title);
    const unfiltered = await read(open);
    expect(unfiltered.forYou).toContain(hiddenPick.title);
    expect(unfiltered.awards).toContain(unownedPick.title);
  });

  it('finds an owned book by ISBN-13 and by an accented or non-Latin author, but not its graphic novel', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/matches`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const byIsbn = await createBook(library, 'Ein anderer Titel', 'Someone Else', '9780306406157');
    const byAccent = await createBook(library, 'Kokoro', 'Natsume Soseki');
    const byScript = await createBook(library, 'गोदान', 'प्रेमचंद');
    await createBook(library, 'The Road: The Graphic Novel', 'Road Author');
    const wanted = [
      { title: 'A Different Title', authors: ['An Author'], isbn13: '9780306406157', bookId: byIsbn },
      { title: 'Kokoro', authors: ['Natsume Sōseki'], isbn13: null, bookId: byAccent },
      { title: 'गोदान', authors: ['प्रेमचंद'], isbn13: null, bookId: byScript },
      { title: 'The Road', authors: ['Road Author'], isbn13: null, bookId: null },
    ];
    const items = wanted.map(({ title, authors, isbn13 }) => ({
      item: { ...unmatchedAwardItem({ title, authors, result: 'nominee' }), isbn13 },
      matched: true,
    }));
    const refreshedAt = new Date();
    await ctx.db.delete(discoverAwards);
    await awards.save({ awardId: 'hugo', year: 2026, items, refreshedAt }, new Date(refreshedAt.getTime() + 60 * 60 * 1000));

    const { sections } = await getPicks(reader.headers);
    expect(sections.flatMap(({ items }) => items.map(({ title, ebook }) => [title, ebook.ownedBookId]))).toEqual(
      wanted.map(({ title, bookId }) => [title, bookId]),
    );
  });

  it('schedules a waiting reader without cutting short a claim or a failure, and keeps picks when Audible has no answers', async () => {
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/waiting`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const dueAt = async () => (await store.getState(reader.id))?.dueAt?.getTime();
    const set = (values: Partial<typeof discoverUserState.$inferInsert>) =>
      ctx.db.update(discoverUserState).set(values).where(eq(discoverUserState.userId, reader.id));
    const minutes = (count: number) => new Date(Date.now() + count * 60 * 1000);

    await getPicks(reader.headers);
    expect(await dueAt()).toBeLessThanOrEqual(Date.now());
    for (const wait of [60, 65]) {
      const held = minutes(wait - 1);
      await set({ attemptedAt: minutes(-1), dueAt: held });
      await getPicks(reader.headers);
      expect(await dueAt()).toBe(held.getTime());
    }
    await set({ state: 'source_off', attemptedAt: minutes(-1), dueAt: minutes(24 * 60 - 1) });
    await getPicks(reader.headers);
    expect(await dueAt()).toBeLessThanOrEqual(Date.now());

    const sections = [{ id: 'for_you', kind: 'for_you' as const, title: 'For you', items: [] }];
    const unanswered = { state: 'ready' as const, sections: [], picks: [], seeds: [], noAnswers: true };
    const day = 24 * 60;
    for (const [age, kept] of [
      [29, true],
      [31, false],
    ] as const) {
      const generatedAt = minutes(-age * day);
      await set({ state: 'ready', sections: JSON.stringify(sections), generatedAt });
      const now = new Date();
      await store.saveBuild(reader.id, unanswered, now, now);
      expect(await store.getState(reader.id)).toMatchObject(kept ? { sections, generatedAt } : { sections: [], generatedAt: now });
    }
  });

  it('claims each award once across instances, and none while nobody opens Discover', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/claims`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const now = new Date();
    await ctx.db.delete(discoverAwards);
    await ctx.db.update(discoverUserState).set({ lastViewedAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000) });
    await expect(awards.takeDue(now)).resolves.toBeNull();

    await store.markViewed(reader.id, now, false);
    const claims = await Promise.all([...AWARDS, 'one too many'].map(() => awards.takeDue(now)));
    const claimed = claims.filter((id) => id !== null);
    expect(new Set(claimed).size).toBe(claimed.length);
    while (claimed.length < AWARDS.length) {
      const id = await awards.takeDue(now);
      expect(id).not.toBeNull();
      claimed.push(id!);
    }
    expect(claimed.sort()).toEqual(AWARDS.map(({ id }) => id).sort());
    await expect(awards.takeDue(now)).resolves.toBeNull();
    await expect(awards.takeDue(new Date(now.getTime() + 60 * 60 * 1000))).resolves.not.toBeNull();
  });

  it('bootstraps the light catalog for both formats of old newest-year rows', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const now = new Date();
    const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60_000);
    const book = { title: 'A Legacy Winner', authors: ['An Author'], result: 'winner' as const };
    const items = [{ item: { ...unmatchedAwardItem(book), description: 'Stored separately' }, matched: true }];
    await ctx.db.delete(discoverAwards);
    await ctx.db.insert(discoverAwards).values([
      { awardId: 'hugo', year: 2025, items: JSON.stringify(items), refreshedAt: now, dueAt: nextWeek },
      {
        awardId: 'nebula',
        year: 2025,
        items: JSON.stringify({ items, older: { year: 2024, since: now.toISOString() } }),
        refreshedAt: now,
        dueAt: nextWeek,
      },
    ]);
    await ctx.app.get(DiscoverSchemaBootstrap).onApplicationBootstrap();
    await ctx.app.get(DiscoverSchemaBootstrap).onApplicationBootstrap();
    const expected = { ...book, audibleId: null, isbn13: null };
    expect(await awards.latestCatalog('hugo')).toEqual([{ awardId: 'hugo', year: 2025, books: [expected] }]);
    expect(await awards.latestCatalog('nebula')).toEqual([{ awardId: 'nebula', year: 2025, books: [expected] }]);
    expect((await awards.find('nebula'))?.items).toEqual(items);
    // Their older years have never been fetched, so the next refresh must not wait out the week.
    const due = await ctx.db.select({ dueAt: discoverAwards.dueAt }).from(discoverAwards);
    expect(due.every(({ dueAt }) => dueAt < nextWeek)).toBe(true);
  });

  it('reads the saved details of award books by title from the newest and the earlier years', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const now = new Date();
    const book = { title: `Saved Cover's "Book"`, authors: ['An Author'], result: 'winner' as const };
    const other = { ...book, title: 'Not Wanted' };
    const item = (listed: typeof book, coverUrl: string) => ({ item: { ...unmatchedAwardItem(listed), coverUrl }, matched: true });
    const latest = [item(book, 'https://covers.example/latest.jpg'), item(other, 'https://covers.example/other.jpg')];
    const earlier = item(book, 'https://covers.example/earlier.jpg');
    const details = [null, bookDetail(earlier, now), bookDetail({ item: unmatchedAwardItem(book), matched: false }, now)];
    await awards.save({ awardId: 'hugo', year: 2025, items: latest, refreshedAt: now }, now, [{ year: 2020, books: [other, book, book], details }]);
    const covers = (await awards.matchedItems([book.title])).map(({ item: { coverUrl } }) => coverUrl);
    expect(covers).toEqual(['https://covers.example/latest.jpg', 'https://covers.example/earlier.jpg']);
  });

  it('rolls up older results without losing absent years, and applies ownership, filters and paging on both routes', async () => {
    const awards = ctx.app.get(AwardStoreRepository);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/award-archive`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const open = await createReader([library]);
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const winner = { title: 'An Archive Winner', authors: ['Archive Author'], result: 'winner' as const };
    const hidden = { title: 'A Hidden Award Nominee', authors: ['Hidden Author'], result: 'nominee' as const };
    const unowned = { title: 'An Unowned Award Winner', authors: ['Unowned Author'], result: 'winner' as const };
    const isbn13 = '9780306406157';
    const ownedBookId = await createBook(library, 'A Differently Titled Edition', 'A Different Author', isbn13);
    const hiddenBookId = await createBook(library, hidden.title, hidden.authors[0]);
    const [tag] = await ctx.db
      .insert(schema.tags)
      .values({ name: `discover-${randomUUID()}` })
      .returning({ id: schema.tags.id });
    await ctx.db.insert(schema.userContentFilterTags).values({ userId: reader.id, filterType: 'exclude', tagId: tag.id });
    await ctx.db.insert(schema.bookTags).values({ bookId: hiddenBookId, tagId: tag.id });

    await ctx.db.delete(discoverAwardYears);
    await ctx.db.delete(discoverAwards);
    const previous: StoredAward = {
      awardId: 'hugo',
      year: 2025,
      items: [winner, hidden].map((book) => ({
        item: { ...unmatchedAwardItem(book), isbn13: book === winner ? isbn13 : null, description: book === winner ? 'Archive description' : null },
        matched: true,
      })),
      refreshedAt: now,
    };
    await awards.save(previous, tomorrow, [{ year: 2023, books: [winner], details: [bookDetail(previous.items[0], now)] }]);
    const current = { ...previous, year: 2026, items: [{ item: unmatchedAwardItem(unowned), matched: false }] };
    await awards.save(current, tomorrow, [
      yearFromLatest(previous),
      { year: 2024, books: [unowned], details: [null] },
      { year: 2026, books: [unowned], details: [null] },
    ]);
    await awards.save(current, tomorrow, [yearFromLatest(previous)]);
    await awards.save({ ...previous, awardId: 'nebula', items: [previous.items[0]] }, tomorrow);
    expect((await awards.history('hugo')).map(({ year }) => year)).toEqual([2025, 2024, 2023]);
    expect((await awards.history('hugo', [2025])).map(yearItems)).toEqual([previous.items]);
    const otherProcess = new AwardMentionsService(new AwardStoreRepository(ctx.db));
    expect(
      (await otherProcess.lookup())({ title: `${winner.title}: A Subtitle`, authors: winner.authors }).map(({ awardId, year }) => [awardId, year]),
    ).toEqual([
      ['nebula', 2025],
      ['hugo', 2025],
      ['hugo', 2023],
    ]);

    const catalog = await ctx.app.inject({ method: 'GET', url: `${route}/awards`, headers: reader.headers });
    expect(catalog.statusCode, catalog.body).toBe(200);
    const { awards: list } = catalog.json<DiscoverAwardsResponse>();
    expect(list.find(({ id }) => id === 'hugo')?.years).toEqual([
      { year: 2025, winners: 1, nominees: 0 },
      { year: 2023, winners: 1, nominees: 0 },
    ]);
    const getYears = async (headers: ReturnType<typeof auth>, query: string) => {
      const result = await ctx.app.inject({ method: 'GET', url: `${route}/awards/hugo/years${query}`, headers });
      expect(result.statusCode, result.body).toBe(200);
      return result.json<DiscoverAwardYearsResponse>().years;
    };
    const years = await getYears(reader.headers, '?from=2026&limit=2');
    expect(years.map(({ year, items }) => [year, items.length])).toEqual([
      [2025, 1],
      [2023, 1],
    ]);
    expect(years[0].items[0]).toMatchObject({ title: winner.title, description: 'Archive description', ebook: { ownedBookId } });
    expect((await getYears(open.headers, '?from=2025&limit=1'))[0].items.map(({ title }) => title)).toEqual([winner.title, hidden.title]);
    expect(await getYears(open.headers, '?from=2022&limit=8')).toEqual([]);
    const invalid = await ctx.app.inject({ method: 'GET', url: `${route}/awards/unknown/years?limit=9`, headers: open.headers });
    expect(invalid.statusCode).toBe(400);

    await awards.save(previous, tomorrow, []);
    expect((await awards.history('hugo')).map(({ year }) => year)).toEqual([2024, 2023]);
  });

  it('coordinates newest and historical jobs across connections and resumes a partially saved year after a lease expires', async () => {
    const first = ctx.app.get(AwardStoreRepository);
    const second = new AwardStoreRepository(ctx.db);
    const library = await seedLibrary(ctx.db, { rootPath: `${root}/award-history-claims`, mode: 'book_per_folder' });
    const reader = await createReader([library]);
    const now = new Date();
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const later = new Date(now.getTime() + 60 * day);
    const book = { title: 'An Award History Claim', authors: ['Claim Author'], result: 'winner' as const };
    const another = { ...book, title: 'The Other Book' };
    const matched = { item: unmatchedAwardItem(book), matched: true };
    const latest: StoredAward = { awardId: 'hugo', year: 2026, refreshedAt: now, items: [matched] };

    await ctx.db.delete(discoverAwardYears);
    await ctx.db.delete(discoverAwards);
    await ctx.db.update(discoverUserState).set({ lastViewedAt: new Date(now.getTime() - 31 * day) });
    for (const { id } of AWARDS) await first.save({ ...latest, awardId: id }, later);
    await first.save({ ...latest, awardId: 'nebula' }, later, [{ year: 2024, books: [book], details: [null] }]);
    await first.save(latest, now, [{ year: 2025, books: [book, another], details: [null, null] }]);
    await expect(first.takeHistoryDue(now)).resolves.toBeNull();
    await store.markViewed(reader.id, now, false);
    await expect(second.takeHistoryDue(now)).resolves.toBeNull();
    await expect(first.takeDue(now)).resolves.toBe('hugo');
    await expect(second.takeHistoryDue(now)).resolves.toBeNull();
    await first.recordFailure('hugo', later);

    const claims = await Promise.all([first.takeHistoryDue(now), second.takeHistoryDue(now)]);
    const active = claims.find((claim) => claim !== null)!;
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(active).toMatchObject({ awardId: 'hugo', year: 2025 });
    await first.recordFailure('hugo', now);
    await expect(second.takeDue(now)).resolves.toBeNull();
    await first.recordFailure('hugo', later);
    active.details[0] = bookDetail(matched, now);
    const claimedUntil = active.leaseUntil;
    const savedAt = new Date(now.getTime() + 60 * 1000);
    await expect(first.saveHistoryProgress(active, savedAt)).resolves.toBe(true);
    expect(active.leaseUntil.getTime() - claimedUntil.getTime()).toBe(60 * 1000);
    await expect(second.takeHistoryDue(claimedUntil)).resolves.toBeNull();

    const afterLease = new Date(now.getTime() + hour);
    const resumed = (await second.takeHistoryDue(afterLease))!;
    expect(resumed).toMatchObject({ year: 2025, details: [active.details[0], null] });
    await expect(first.saveHistoryProgress(active, now)).resolves.toBe(false);
    const tomorrow = new Date(afterLease.getTime() + day);
    resumed.details[1] = bookDetail({ item: unmatchedAwardItem(another), matched: false, failed: true }, afterLease);
    await expect(second.saveHistoryProgress(resumed, afterLease, tomorrow)).resolves.toBe(true);
    await second.releaseHistory(resumed, afterLease);
    await expect(first.takeHistoryDue(new Date(tomorrow.getTime() - 1))).resolves.toBeNull();

    // After the pause the other years get a day before the one that caused it.
    const other = (await first.takeHistoryDue(tomorrow))!;
    expect(other).toMatchObject({ awardId: 'nebula', year: 2024 });
    await first.releaseHistory(other, tomorrow);
    await expect(second.takeHistoryDue(tomorrow)).resolves.toBeNull();
    const reclaimed = (await second.takeHistoryDue(new Date(tomorrow.getTime() + hour + HISTORY_RECLAIM_MS)))!;
    expect(reclaimed).toMatchObject({ awardId: 'nebula', year: 2024 });
    reclaimed.details[0] = bookDetail({ ...matched, coverSought: true }, tomorrow);
    await second.saveHistoryProgress(reclaimed, tomorrow);
    await second.releaseHistory(reclaimed, tomorrow);

    const dayAfter = new Date(tomorrow.getTime() + day);
    await expect(first.takeHistoryDue(new Date(dayAfter.getTime() - 1))).resolves.toBeNull();
    await expect(first.takeHistoryDue(dayAfter)).resolves.toMatchObject({ awardId: 'hugo', year: 2025 });
  });
});
