import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import * as schema from '../../../db/schema';
import { ListStoreRepository } from './list-store.repository';

const now = new Date('2026-12-13T12:00:00Z');

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const store = new ListStoreRepository(drizzle({ client: { query } as never, schema }));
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
      `jsonb_path_exists("discover_lists"."details", '$[*] ? (@ == null || @.retryAt <= $now || (!(exists(@.coverSought)) && (!(exists(@.coverUrl)) || @.coverUrl == null || @.coverUrl like_regex "^https://books[.]google[.]com/books/content") && (!(exists(@.retryAt)) || @.retryAt <= $now)) || (!(exists(@.coverChecked ? (@ == 2))) && @.coverUrl like_regex "^https://books[.]google[.]com/books/content" && (!(exists(@.coverRetryAt)) || @.coverRetryAt <= $now)))'`,
    );
    expect(read.params).toContain(JSON.stringify({ now: now.toISOString() }));
  });

  it('asks only for the work the tick can still do', async () => {
    const { store, statements } = setup();
    await store.nextUnmatched([], now, { lookups: false, covers: true });
    const [read] = statements();
    expect(read.sql).toContain(`'$[*] ? ((!(exists(@.coverChecked ? (@ == 2)))`);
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
});
