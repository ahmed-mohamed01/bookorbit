import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import * as schema from '../../../db/schema';
import { communityListSources, savedCommunityLists } from '../browse/highly-recommended';
import { WEB_MIN_BOOKS } from '../web/web-lists.config';
import { ListStoreRepository } from './list-store.repository';

const now = new Date('2026-12-13T12:00:00Z');

function setup(hardcover?: { enabled: boolean; apiKey: string }) {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const config = hardcover && { getConfig: () => Promise.resolve({ goodreads: { enabled: true }, hardcover }) };
  const store = new ListStoreRepository(drizzle({ client: { query } as never, schema }), config as never);
  const statements = () => query.mock.calls.map(([{ text }, params]) => ({ sql: text.replace(/\s+/g, ' ').trim(), params }));
  return { store, statements, query };
}

describe('ListStoreRepository windows', () => {
  it('limits the ranking read to the last five NPR years and three Choice years', async () => {
    const { store, statements } = setup();
    await store.current(now, 'ranking');
    const read = statements().at(-1)!;
    expect(read.sql).toContain(`"source" not in ('npr', 'goodreads_choice')`);
    expect(read.sql).toMatch(/"source" = \$\d+ and "discover_lists"\."year" > \$\d+/);
    expect(read.params).toEqual(expect.arrayContaining([2021, 2023]));
  });

  it('browses every year in the window, with no year limit and no shelves', async () => {
    const { store, statements } = setup();
    await store.browse(now);
    const read = statements().at(-1)!;
    expect(read.sql).not.toContain('"year" >');
    expect(read.sql).not.toContain('goodreads_shelf');
    expect(read.params).toContain('goodreads_choice');
  });

  it('keeps the page profile on the newest year of each family', async () => {
    const { store, statements } = setup();
    await store.current(now, 'page');
    const all = statements();
    expect(all.some(({ sql }) => sql.includes('"year" >'))).toBe(false);
    expect(all.some(({ params }) => params.includes(2021) || params.includes(2023))).toBe(false);
  });

  it('finds a list with a book never looked up or one whose retry is due', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched([], now);
    const [read] = statements();
    expect(read.sql).toContain(
      `jsonb_path_exists("discover_lists"."details", '$[*] ? (@ == null || @.retryAt <= $now || (!(exists(@.coverSought)) && (!(exists(@.coverUrl)) || @.coverUrl == null || @.coverUrl like_regex "^https://books[.]google[.]com/books/content") && (!(exists(@.retryAt)) || @.retryAt <= $now)) || (!(exists(@.coverChecked ? (@ == 3))) && @.coverUrl like_regex "^https://" && (!(exists(@.coverRetryAt)) || @.coverRetryAt <= $now)))'`,
    );
    expect(read.params).toContain(JSON.stringify({ now: now.toISOString() }));
  });

  it('looks up pending web article books apart from the matched detail queue', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched([], now);
    await store.dueWebBooks(now, 40);
    await store.legacyWebLists(now, 8);
    await store.webLists(now, 40);
    const [matched, pending, legacy, shown] = statements();
    expect(matched.sql).not.toContain('web_article');
    expect(pending.sql).toContain(`jsonb_array_elements("discover_lists"."web_article"->'entries')`);
    expect(pending.sql).toContain('order by earliest');
    expect(pending.params).toEqual(['web', 'reddit:%', now.toISOString(), 40]);
    expect(legacy.sql).toContain('"web_article" is null');
    expect(legacy.sql).toContain('order by "discover_lists"."refreshed_at" asc');
    expect(legacy.params).toEqual(['web', 'reddit:%', now.toISOString(), now.toISOString(), 8]);
    expect(shown.sql).toContain('jsonb_array_length("discover_lists"."books")');
    expect(shown.params).toContain(4);
  });

  it('keeps Collider apart from the other web lists, newest published first', async () => {
    const { store, statements } = setup();
    await store.webLists(now, 40);
    await store.colliderLists(now, 100);
    const [web, collider] = statements();
    expect(web.sql).toContain('not "discover_lists"."url" ~');
    expect(collider.sql).toContain('and "discover_lists"."url" ~');
    expect(collider.sql).toContain('order by "discover_lists"."published_at" desc nulls last');
  });

  it('also picks up an unfinished reread once it is due, and counts its tries', async () => {
    const { store, statements } = setup();
    await store.legacyWebLists(now, 8);
    await store.deferLegacyWebList('web:test', now, now);
    await store.deferLegacyWebList('web:test', now, now, true);
    const [legacy, deferred, tried] = statements();
    expect(legacy.sql).toContain(`"web_article"->'unfinished' is not null and "discover_lists"."due_at" <= $`);
    expect(deferred.sql).toContain(`"web_article"->'unfinished' is not null`);
    expect(deferred.sql).not.toContain('jsonb_set');
    expect(tried.sql).toContain('jsonb_set(');
  });

  it('excludes short web lists at the repository read used for community votes, while maintenance can see them', async () => {
    const { store, statements, query } = setup();
    const book = { title: 'Quiet Signal', authors: ['Test Author'] };
    const row = (listId: string, count: number) => [
      listId,
      'web',
      '',
      null,
      '',
      null,
      null,
      now.toISOString(),
      null,
      now.toISOString(),
      null,
      null,
      Array.from({ length: count }, () => book),
      [],
      null,
    ];
    query.mockImplementation(({ text }, params) => {
      if (!text.includes('from "discover_lists"')) return Promise.resolve({ rows: [] });
      const minimum = text.includes('jsonb_array_length("discover_lists"."books")') && params.includes(WEB_MIN_BOOKS) && params.includes('web:%');
      const rows = minimum ? [row('web:ready', WEB_MIN_BOOKS), row('reddit:short', 1)] : [row('web:short', 1)];
      return Promise.resolve({ rows });
    });
    const voting = await savedCommunityLists(store, { get: () => Promise.resolve({ enabled: true } as never) }, now);
    expect(voting.map(({ listId }) => listId)).toEqual(['web:ready', 'reddit:short']);
    expect(communityListSources(voting)([book])).toBe(2);
    expect((await store.savedWebListForRead('web:short'))?.listId).toBe('web:short');
    expect(statements().at(-1)?.sql).not.toContain('jsonb_array_length');
  });

  it('reports whether the guarded retry update actually wrote a row', async () => {
    const { store, query, statements } = setup();
    const update = { books: [], details: [], webArticle: { entries: [], count: null } };
    const saved = { ...update, listId: 'web:test', source: 'web', url: '', title: '', publishedAt: null, refreshedAt: now } as const;
    expect(await store.saveWebRetry(saved, update)).toBe(false);
    query.mockResolvedValueOnce({ rows: [['web:test']] });
    expect(await store.saveWebRetry(saved, update)).toBe(true);
    expect(statements()[0].sql).toMatch(/where .*"refreshed_at".*"web_article".*::jsonb.*"details".*::jsonb.*returning "list_id"/);
  });

  it('asks only for the work the tick can still do', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched([], now, { lookups: false, covers: true });
    const [read] = statements();
    expect(read.sql).toContain(`'$[*] ? ((!(exists(@.coverChecked ? (@ == 3)))`);
    expect(read.sql).not.toContain('@ == null');
    expect(await store.nextUnmatched([], now, { lookups: false, covers: false })).toBeUndefined();
    expect(statements()).toHaveLength(1);
  });

  it('matches the newest lists first', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched();
    expect(statements()[0].sql).toMatch(
      /order by coalesce\("discover_lists"\."year", extract\(year from "discover_lists"\."published_at"\)\) desc nulls last, "discover_lists"\."published_at" desc nulls last, "discover_lists"\."list_id"/,
    );
  });

  it('reads Hardcover lists only while Hardcover is on, and only those refreshed in the last 30 days', async () => {
    const on = setup({ enabled: true, apiKey: 'key' });
    await on.store.browse(now);
    const read = on.statements().at(-1)!;
    expect(read.params).toContain('hardcover');
    expect(read.params).toContain('2026-11-13T12:00:00.000Z');

    const off = setup({ enabled: true, apiKey: ' ' });
    await off.store.browse(now);
    expect(off.statements().at(-1)!.params).not.toContain('hardcover');
  });

  it('keeps Hardcover trending on the Discover page', async () => {
    const { store, statements } = setup({ enabled: true, apiKey: 'key' });
    await store.current(now, 'page');
    const years = statements().find(({ sql }) => sql.startsWith('select "list_id", "year", "source"'));
    expect(years?.params).toContain('hardcover:trending');
  });

  it('reads a bounded set of club snapshots including undated shelves, outside the regular Browse catalog', async () => {
    const { store, statements } = setup();
    await store.bookClubLists(now);
    expect(statements()[0]).toMatchObject({
      sql: expect.stringContaining('"published_at" desc nulls first'),
      params: ['book_clubs', now.toISOString(), 57],
    });
    await store.browse(now);
    expect(statements().at(-1)?.params).not.toContain('book_clubs');
  });

  it('looks up the books on a Hardcover list refreshed in the last 30 days', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched([], now);
    expect(statements()[0].params).toEqual(expect.arrayContaining(['npr', 'goodreads_choice', 'guardian', 'hardcover', '2026-11-13T12:00:00.000Z']));
  });
});
