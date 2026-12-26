import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { unmatchedItem } from '../src/modules/recommendations/awards/award-matcher.service';
import type { ListBook } from '../src/modules/recommendations/lists/list-book';
import { ListStoreRepository } from '../src/modules/recommendations/lists/list-store.repository';
import { discoverListBudget, discoverLists } from '../src/modules/recommendations/schema/discover.schema';
import { closeE2EContext, createE2EContext, type E2EContext } from './e2e/app-harness';

const day = 24 * 60 * 60 * 1000;
const book = (title: string): ListBook => ({ title, authors: [`Author of ${title}`], seriesName: null, seriesIndex: null });
const detail = (title: string) => unmatchedItem(book(title), { kind: 'list', listTitle: 'NPR', otherListCount: 0 });

/** The list store's own SQL, which the service tests mock. */
describe('Discover list store (e2e)', { timeout: 60_000 }, () => {
  let ctx: E2EContext;
  let store: ListStoreRepository;
  const now = new Date();

  function row(listId: string, overrides: Partial<typeof discoverLists.$inferInsert> = {}): typeof discoverLists.$inferInsert {
    const year = Number(listId.split(':')[1]) || null;
    return {
      listId,
      source: listId.startsWith('goodreads-choice') ? 'goodreads_choice' : listId.startsWith('goodreads-shelf') ? 'goodreads_shelf' : 'npr',
      title: listId,
      url: 'https://apps.npr.org/best-books/',
      year,
      refreshedAt: now,
      dueAt: new Date(now.getTime() + day),
      books: [book('One')],
      details: [detail('One')],
      ...overrides,
    };
  }

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    store = new ListStoreRepository(ctx.db);
  });

  beforeEach(async () => {
    await ctx.db.delete(discoverLists);
    await ctx.db.delete(discoverListBudget);
  });

  afterAll(async () => {
    if (!ctx) return;
    await ctx.db.delete(discoverLists);
    await ctx.db.delete(discoverListBudget);
    await closeE2EContext(ctx);
  });

  it('lets one connection claim a job, holds the lease, and reschedules on finish', async () => {
    const other = new ListStoreRepository(ctx.db);
    const jobs = [{ id: 'refresh:npr:2026', source: 'npr' as const }];

    const claim = await store.claim(jobs, now);
    expect(claim).toEqual({ listId: 'refresh:npr:2026', source: 'npr', at: now });
    await expect(other.claim(jobs, now)).resolves.toBeNull();

    const dueAt = new Date(now.getTime() + day);
    await store.finish(claim!, [], [], dueAt);
    await expect(other.claim(jobs, now)).resolves.toBeNull();
    await expect(other.claim(jobs, dueAt)).resolves.toMatchObject({ listId: 'refresh:npr:2026' });
  });

  it('marks a list the source left out as failing, and ignores a finish whose claim was taken over', async () => {
    await ctx.db.insert(discoverLists).values(row('npr:2026:sff'));
    const jobs = [{ id: 'refresh:npr:2026', source: 'npr' as const }];
    const claim = (await store.claim(jobs, now))!;
    await store.finish(claim, [], ['npr:2026:sff'], new Date(now.getTime() + day));
    const [failed] = await store.saved(['npr:2026:sff']);
    expect(failed).toBeDefined();
    const [{ failedSince }] = await ctx.db
      .select({ failedSince: discoverLists.failedSince })
      .from(discoverLists)
      .where(eq(discoverLists.listId, 'npr:2026:sff'));
    expect(failedSince).not.toBeNull();

    const stale = { ...claim, at: new Date(now.getTime() - 1) };
    await store.finish(stale, [{ ...failed, title: 'Stale' }], [], new Date(now.getTime() + day));
    expect((await store.saved(['npr:2026:sff']))[0].title).toBe('npr:2026:sff');
  });

  it('prunes only the years before each family bound', async () => {
    const ids = ['npr:2021:sff', 'refresh:npr:2021', 'npr:2022:sff', 'goodreads-choice:2023:fantasy', 'goodreads-choice:2024:fantasy'];
    await ctx.db.insert(discoverLists).values(ids.map((id) => row(id, id.startsWith('refresh:') ? { refreshedAt: null } : {})));
    await store.prune(2022, 2024);
    const left = await ctx.db.select({ listId: discoverLists.listId }).from(discoverLists);
    expect(left.map(({ listId }) => listId).sort()).toEqual(['goodreads-choice:2024:fantasy', 'npr:2022:sff']);
  });

  it('finds the newest list with a book nobody looked up, passing over shelves and the lists it is told to', async () => {
    await ctx.db.insert(discoverLists).values([
      // A book without a cover is searched for once more, so only one already searched for has nothing left to do.
      row('npr:2026:sff', { details: [{ ...detail('One'), coverSought: true }] }),
      row('npr:2025:sff', { details: [null] }),
      row('npr:2024:sff', { details: [null] }),
      row('goodreads-shelf:fantasy', { details: [null], year: 2027 }),
    ]);
    expect((await store.nextUnmatched())?.listId).toBe('npr:2025:sff');
    expect((await store.nextUnmatched(['npr:2025:sff']))?.listId).toBe('npr:2024:sff');
    await expect(store.nextUnmatched(['npr:2025:sff', 'npr:2024:sff'])).resolves.toBeUndefined();
  });

  it('shows the year before when the newest year of a family has failed for 30 days', async () => {
    await ctx.db
      .insert(discoverLists)
      .values([row('npr:2026:sff', { failedSince: new Date(now.getTime() - 31 * day) }), row('npr:2025:sff'), row('npr:2026:nonfiction')]);
    const lists = await store.current(now, 'page');
    expect(lists.map(({ listId }) => listId).sort()).toEqual(['npr:2025:sff', 'npr:2026:nonfiction']);
  });

  it('serialises two budget reservations made at once', async () => {
    const reserve = () =>
      store.withBudget((state) => {
        const sentAt = [...(state?.sentAt ?? []), Date.now()];
        return { state: { sentAt, stoppedUntil: 0 }, result: sentAt.length };
      });
    const results = await Promise.all([reserve(), reserve()]);
    expect(results.sort()).toEqual([1, 2]);
    const [{ state }] = await ctx.db.select().from(discoverListBudget);
    expect(state.sentAt).toHaveLength(2);
  });
});
