import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { RedditReadsRepository } from './reddit-reads.repository';

const month = '2026-12';

describe('Reddit read reservations', () => {
  it.each([0, -1])('rejects cap %d even when the counter row is missing', async (cap) => {
    const query = vi.fn().mockResolvedValue({ rows: [[1]] });
    const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
    expect(await reads.reserve(month, cap)).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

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

describe('Reddit review read reservations', () => {
  it('finds the books read since a time in one query and asks nothing for an empty list', async () => {
    const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>();
    query.mockResolvedValueOnce({ rows: [['review-book:second']] });
    const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
    const since = new Date('2026-12-30T00:00:00Z');
    expect(await reads.booksReadSince([], since)).toEqual(new Set());
    expect(await reads.booksReadSince(['first', 'second'], since)).toEqual(new Set(['second']));
    expect(query).toHaveBeenCalledOnce();
    const [[{ text }, params]] = query.mock.calls;
    expect(text).toMatch(/"month" in \(\$1, \$2\) and .*"updated_at" >= \$3/);
    expect(params).toEqual(['review-book:first', 'review-book:second', since.toISOString()]);
  });

  it('rolls back the total read when the atomic review increment reaches the background ceiling', async () => {
    const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>();
    for (const rows of [[], [[900]], [], []]) query.mockResolvedValueOnce({ rows });
    const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
    expect(await reads.reserveReview(month, 1_000, 700, undefined, undefined, 600)).toBe('background');
    expect(query.mock.calls[2][1]).toEqual([`reviews:${month}`, 1, 600]);
    expect(query.mock.calls.at(-1)?.[0].text).toBe('rollback');
  });

  it.each([
    ['month', [[]], [month]],
    ['reviews', [[[1]], []], [month, 'reviews:2026-12']],
    ['daily', [[[1]], [[1]], []], [month, 'reviews:2026-12', 'books:2026-12-30']],
    ['reserved', [[[1]], [[1]], [[1]]], [month, 'reviews:2026-12', 'books:2026-12-30']],
  ] as const)('reserves month, review and first daily slot together: %s', async (reason, results, keys) => {
    const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: readonly unknown[] }>>();
    query.mockResolvedValue({ rows: [] });
    for (const rows of [[], ...results]) query.mockResolvedValueOnce({ rows });
    const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
    expect(await reads.reserveReview(month, 301, 1, { key: 'books:2026-12-30', cap: 25 })).toBe(reason);
    const commands = query.mock.calls;
    expect(commands[0][0].text).toBe('begin');
    expect(commands.slice(1, -1).map(([, [key]]) => key)).toEqual(keys);
    expect(commands.at(-1)?.[0].text).toBe(reason === 'reserved' ? 'commit' : 'rollback');
  });
});

it('rolls a per-work reservation back at its UTC-day cap before taking a book slot', async () => {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>();
  for (const rows of [[], [[1]], [[1]], [], []]) query.mockResolvedValueOnce({ rows });
  const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
  const started = new Date('2026-12-30T23:30:00Z');
  expect(await reads.reserveReview(month, 1_000, 700, { key: 'books:2026-12-30', cap: 25 }, { key: 'work', cap: 3, started })).toBe('work');
  const commands = query.mock.calls;
  expect(commands.map(([, [key]]) => key)).toEqual([undefined, month, 'reviews:2026-12', 'review-book:work', undefined]);
  const [work, params] = commands[3];
  expect(work.text).toContain('case when "discover_reddit_reads"."updated_at" <');
  expect(params).toContain('2026-12-30T00:00:00.000Z');
  expect(commands.at(-1)?.[0].text).toBe('rollback');
});

it('does not take another book slot for a second paid read on the same day', async () => {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>();
  for (const rows of [[], [[1]], [[1]], [[2]], []]) query.mockResolvedValueOnce({ rows });
  const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
  const started = new Date('2026-12-30T23:30:00Z');
  expect(await reads.reserveReview(month, 1_000, 700, { key: 'books:2026-12-30', cap: 25 }, { key: 'work', cap: 3, started })).toBe('reserved');
  expect(query.mock.calls.map(([, [key]]) => key)).toEqual([undefined, month, 'reviews:2026-12', 'review-book:work', undefined]);
});

it('deletes only expired Reddit review checkpoints in a bounded batch', async () => {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const reads = new RedditReadsRepository(drizzle({ client: { query } as never }));
  const cutoff = new Date('2026-12-23T23:30:00Z');
  await reads.pruneReviewProgress(cutoff);
  const [[{ text }, params]] = query.mock.calls;
  expect(text).toContain('delete from "discover_provider_cache"');
  expect(text).toContain('limit');
  expect(text).toMatch(/"fetched_at" <= \$\d+/);
  expect(text).not.toMatch(/payload|jsonb/);
  expect(params).toEqual(expect.arrayContaining(['feel', 'reddit-book-reviews-progress', cutoff.toISOString()]));
});
