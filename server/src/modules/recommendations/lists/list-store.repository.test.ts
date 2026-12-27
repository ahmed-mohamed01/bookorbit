import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import * as schema from '../../../db/schema';
import { ListStoreRepository } from './list-store.repository';

const now = new Date('2026-12-13T12:00:00Z');

function setup(hardcover?: { enabled: boolean; apiKey: string }) {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const config = hardcover && { getConfig: () => Promise.resolve({ goodreads: { enabled: true }, hardcover }) };
  const store = new ListStoreRepository(drizzle({ client: { query } as never, schema }), config as never);
  const statements = () => query.mock.calls.map(([{ text }, params]) => ({ sql: text.replace(/\s+/g, ' ').trim(), params }));
  return { store, statements };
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
