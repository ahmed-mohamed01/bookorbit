import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { eq } from 'drizzle-orm';
import type { DiscoverResponse } from '@bookorbit/types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { findMissingTables } from '../src/common/utils/schema-bootstrap.utils';
import * as schema from '../src/db/schema';
import { unmatchedAwardItem } from '../src/modules/discover/awards/award-matcher.service';
import { AwardStoreRepository, type StoredAward } from '../src/modules/discover/awards/award-store.repository';
import { AWARDS } from '../src/modules/discover/awards/award.config';
import { DiscoverRefreshService } from '../src/modules/discover/discover-refresh.service';
import { DiscoverStoreRepository } from '../src/modules/discover/discover-store.repository';
import type { DiscoverTitle } from '../src/modules/discover/providers/audible-similar.client';
import { DiscoverSchemaBootstrap } from '../src/modules/discover/schema/discover-schema-bootstrap';
import { discoverAwards, discoverDismissals, discoverUserState } from '../src/modules/discover/schema/discover.schema';
import { ProviderConfigService } from '../src/modules/metadata-preferences/provider-config.service';
import { closeE2EContext, createE2EContext, seedLibrary, waitForCondition, type E2EContext } from './e2e/app-harness';

const audible = vi.hoisted(() => ({ search: vi.fn(), products: vi.fn(), similar: vi.fn(), seriesBooks: vi.fn() }));
vi.mock('../src/modules/discover/providers/audible-similar.client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/discover/providers/audible-similar.client')>()),
  AudibleSimilarClient: class {
    search = audible.search;
    products = audible.products;
    similar = audible.similar;
    seriesBooks = audible.seriesBooks;
  },
}));

type Library = Awaited<ReturnType<typeof seedLibrary>>;
const root = `/tmp/bookorbit-discover-${randomUUID()}`;
const route = '/api/v1/discover';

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
    ratingCount: 100,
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
const findPick = (response: DiscoverResponse) => response.sections.flatMap(({ items }) => items).find(({ title }) => title === pick.title);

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

  async function createBook(library: Library, title: string, authorName: string) {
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
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title });
    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name: authorName })
      .onConflictDoUpdate({ target: schema.authors.name, set: { name: authorName } })
      .returning({ id: schema.authors.id });
    await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: author.id });
    return book.id;
  }

  async function getPicks(headers: ReturnType<typeof auth>): Promise<DiscoverResponse> {
    const response = await ctx.app.inject({ method: 'GET', url: route, headers });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<DiscoverResponse>();
  }

  beforeAll(async () => {
    audible.search.mockImplementation((title: string) => Promise.resolve(title === seed.title ? [seed] : []));
    audible.similar.mockImplementation((asin: string) => Promise.resolve(asin === seed.asin ? suggestions : []));
    audible.products.mockResolvedValue([]);
    audible.seriesBooks.mockResolvedValue([]);
    ctx = await createE2EContext({ isolateAppData: true });
    store = ctx.app.get(DiscoverStoreRepository);
    refresh = ctx.app.get(DiscoverRefreshService);
    config = ctx.app.get(ProviderConfigService);
    await config.updateConfig({ audible: { enabled: true, domain: 'com' } });
  });

  afterAll(async () => {
    if (ctx) await closeE2EContext(ctx);
  });

  it('bootstraps all four tables on startup and can bootstrap again', async () => {
    const tables = ['discover_user_state', 'discover_dismissals', 'discover_provider_cache', 'discover_awards'];
    await expect(findMissingTables(ctx.db, tables)).resolves.toEqual([]);
    await expect(ctx.app.get(DiscoverSchemaBootstrap).onApplicationBootstrap()).resolves.toBeUndefined();
    await expect(findMissingTables(ctx.db, tables)).resolves.toEqual([]);
  });

  it('requires a signed-in user for all Discover routes', async () => {
    const responses = await Promise.all([
      ctx.app.inject({ method: 'GET', url: route }),
      ctx.app.inject({ method: 'POST', url: `${route}/dismissals`, payload: { title: pick.title, authors: pick.authors } }),
      ctx.app.inject({ method: 'DELETE', url: `${route}/dismissals/${'a'.repeat(32)}` }),
    ]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([401, 401, 401]);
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

    const building = { personal: 'building', sections: [], generatedAt: null };
    expect(await getPicks(readerA.headers)).toEqual(building);
    expect(await getPicks(readerB.headers)).toEqual(building);
    await refresh.tick();
    expect(await getPicks(readerA.headers)).toEqual(building);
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
    const dailyDueAt = (await store.getState(readerA.id))?.dueAt;
    const dismissed = await dismiss();
    expect(dismissed.statusCode, dismissed.body).toBe(201);
    const { workKey } = dismissed.json<{ workKey: string }>();
    expect(workKey).toBe(findPick(first)?.workKey);
    expect(findPick(await getPicks(readerA.headers))).toBeUndefined();
    expect((await store.getState(readerA.id))?.dueAt).toEqual(dailyDueAt);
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
    expect(refilled.sections.find(({ kind }) => kind === 'for_you')?.items.map(({ title }) => title)).toEqual(
      suggestions.slice(1).map(({ title }) => title),
    );
    expect(findPick(await getPicks(readerB.headers))?.workKey).toBe(workKey);
    expect((await undo()).statusCode).toBe(204);
    expect(findPick(await getPicks(readerA.headers))).toBeUndefined();
    await refresh.refreshDue();
    const restored = await getPicks(readerA.headers);
    expect(findPick(restored)?.workKey).toBe(workKey);

    await store.markDue(readerA.id, new Date());
    await config.updateConfig({ audible: { enabled: false } });
    expect(await getPicks(readerA.headers)).toEqual({ personal: 'source_off', sections: [], generatedAt: restored.generatedAt });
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
    expect((await getAwards()).rows).toEqual(first.rows);

    await config.updateConfig({ audible: { enabled: false } });
    expect(await getAwards()).toEqual({ personal: 'source_off', rows: first.rows });
    await config.updateConfig({ audible: { enabled: true } });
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
});
