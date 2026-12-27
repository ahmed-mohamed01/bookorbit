import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { RedditReadsRepository } from './reddit-reads.repository';

const month = '2026-12';

describe('Reddit read reservations', () => {
  it('increments under the cap in one atomic statement and denies a reservation when no row is returned', async () => {
    const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>();
    query.mockResolvedValueOnce({ rows: [[1]] }).mockResolvedValueOnce({ rows: [] });
    const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
    expect(await reads.reserve(month, 1)).toBe(true);
    expect(await reads.reserve(month, 1)).toBe(false);
    expect(query).toHaveBeenCalledTimes(2);
    const [[{ text }, params]] = query.mock.calls;
    expect(text).toContain('insert into "discover_reddit_reads"');
    expect(text).toContain('on conflict ("month") do update set "reads" = "discover_reddit_reads"."reads" + 1');
    expect(text).toMatch(/where \("discover_reddit_reads"."reads" < \$\d+ and "discover_reddit_reads"."stopped_reason" is null\) returning "reads"/);
    expect(params).toEqual([month, 1, 1]);
  });
});
