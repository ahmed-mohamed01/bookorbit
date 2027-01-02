import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { ReviewWantedRepository } from './review-wanted.repository';

const now = new Date('2026-12-30T12:00:00Z');

function setup(batches: unknown[][] = [[]]) {
  const execute = vi.fn<(query: SQL) => Promise<{ rows: unknown[] }>>(() => Promise.resolve({ rows: batches.shift() ?? [] }));
  const wanted = new ReviewWantedRepository({ execute } as never);
  const query = (index = 0) => new PgDialect().sqlToQuery(execute.mock.calls[index][0]);
  return { wanted, execute, query };
}

describe('review order', () => {
  it('orders groups 2 to 5 and gives each reader a turn within a group', async () => {
    const { wanted, query } = setup();
    await wanted.history(10, 5, now);
    expect(query().sql).toMatch(/partition by priority, user_id order by started desc, activity desc, evidence\.book_id\)/);
    expect(query().sql).toMatch(/order by lapsed, priority, turn, user_id, book_id/);
    expect(query().params).toEqual(expect.arrayContaining([10, 5]));
  });

  it('puts reading books past a tenth ahead of other reading books', async () => {
    const { wanted, query } = setup();
    await wanted.history(10, 0, now);
    expect(query().sql).toMatch(/greatest\([\s\S]*"reading_progress"."percentage"[\s\S]*"audiobook_progress"."percentage"[\s\S]*\) >= 10/);
    expect(query().sql).toMatch(/greatest\([\s\S]*max\("reading_sessions"."started_at"\)[\s\S]*"user_book_status"."updated_at"/);
  });

  it('keeps a book once at its highest rank', async () => {
    const { wanted, query } = setup();
    await wanted.history(10, 0, now);
    expect(query().sql).toContain('distinct on (book_id)');
    expect(query().sql).toContain('order by book_id, priority, turn, user_id');
  });

  it('uses a strict 90-day cutoff for recently added and finished books', async () => {
    const { wanted, query } = setup();
    await wanted.history(10, 0, now);
    expect(query().sql).toMatch(/"books"."added_at" > \$\d+/);
    expect(query().sql).toMatch(/coalesce\("user_book_status"."finished_at", "user_book_status"."updated_at"\) > \$\d+/);
    expect(query().params.filter((value) => value === '2026-10-01T12:00:00.000Z')).toHaveLength(2);
  });

  it('skips missing IDs, saved pages and active marks only for Goodreads', async () => {
    const { wanted, query } = setup();
    await wanted.history(10, 0, now);
    await wanted.goodreadsNext(10, now);
    expect(query().sql).not.toContain('goodreads-page');
    expect(query(1).sql).toContain("~ '^[0-9]{1,12}$'");
    expect(query(1).sql).toContain("domain = 'goodreads-page'");
    expect(query(1).sql).toMatch(/"payload"::jsonb->>'until'\)::bigint <=/);
  });

  it('bounds Reddit pages and filters chapters and authorless books before ranking', async () => {
    const { wanted, query } = setup();
    await wanted.redditPage(500, 400, now);
    expect(query().sql).toMatch(/case when activity > .* then 2 else 6 end/);
    expect(query().sql).toContain('"reading_sessions"."ended_at"');
    expect(query().sql).toContain('"reading_progress"."last_read_at"');
    expect(query().sql).toContain('"audiobook_progress"."captured_at"');
    expect(query().sql).toContain('and priority = best_priority');
    expect(query().sql).toContain('"book_metadata"."title" !~*');
    expect(query().sql).toMatch(/exists \(\s*select "authors"."name"/);
    expect(query().sql).not.toContain('goodreads-page');
    expect(query().params.slice(-2)).toEqual([200, 400]);
  });

  it('uses a separate turn key per library for recent Reddit additions without joining grants', async () => {
    const { wanted, query } = setup();
    await wanted.redditPage(10, 0, now);
    await wanted.goodreadsNext(10, now);
    expect(query().sql).not.toContain('"user_library_access"');
    expect(query().sql).toMatch(/select "books"\."id", -"books"\."library_id", 4, false, "books"\."added_at"/);
    expect(query(1).sql).toMatch(/select "books"\."id", 0, 4, false, "books"\."added_at"/);
  });

  it('limits a Reddit page to what changed since a date, after choosing the best group of each book', async () => {
    const { wanted, query } = setup();
    await wanted.redditPage(10, 0, now);
    await wanted.redditPage(10, 0, now, new Date('2026-12-30T00:00:00Z'));
    expect(query().sql).not.toMatch(/and evidence\.activity >/);
    expect(query(1).sql).toMatch(/priority = best_priority[\s\S]*and evidence\.activity > \$\d+::timestamptz/);
    expect(query(1).params).toContain('2026-12-30T00:00:00.000Z');
  });

  it('pages the whole library for Reddit by date from a place, 200 at most, and reads details for that page only', async () => {
    const row = (bookId: number, change = {}) => ({
      bookId,
      title: 'The Slate Compass',
      author: 'Ada Winmoor',
      seriesName: null,
      addedAt: '2026-01-01 00:00:00.123456+00',
      eligible: true,
      ...change,
    });
    const { wanted, query } = setup([[row(4), row(5, { eligible: false }), row(6, { author: null })], [row(7)]]);
    expect(await wanted.redditLibraryPage(3, now)).toEqual({
      books: [{ bookId: 4, title: 'The Slate Compass', author: 'Ada Winmoor', seriesName: null }],
      next: { addedAt: '2026-01-01 00:00:00.123456+00', bookId: 6 },
    });
    expect(query().sql).toMatch(/with page as materialized \([\s\S]*order by "books"\."added_at" desc, "books"\."id" limit \$\d+\s*\)/);
    expect(query().sql).toContain('"book_metadata"."title" !~*');
    expect(query().params).toEqual(expect.arrayContaining(['2026-10-01T12:00:00.000Z', 0]));
    expect(await wanted.redditLibraryPage(500, now, { addedAt: '2026-01-01 00:00:00.123456+00', bookId: 6 })).not.toHaveProperty('next');
    expect(query(1).sql).toMatch(/"added_at" < \$\d+::timestamptz or \("books"\."added_at" = \$\d+::timestamptz and "books"\."id" > \$\d+\)/);
    expect(query(1).params).toEqual(expect.arrayContaining(['2026-01-01 00:00:00.123456+00', 6, 200]));
  });

  it('pages the whole library for critics in its own order, 200 at most', async () => {
    const { wanted, query } = setup();
    await wanted.criticPage(500, new Set([7, 9]), now);
    expect(query().sql).toMatch(/-"books"\."library_id", 5, false/);
    expect(query().sql).toMatch(/"user_book_status"\."user_id", 4, false/);
    expect(query().sql).toMatch(/union all select "books"\."id", 0, 6, false, "books"\."added_at" from "books"/);
    expect(query().sql).toMatch(/unnest\(\$\d+::int\[\]\) as seen/);
    expect(query().params.slice(-3)).toEqual(['{7,9}', 200, 0]);
  });

  it('puts books with lapsed marks last', async () => {
    const lapsed = { bookId: 1, group: 2, lapsed: true };
    const clean = { bookId: 2, group: 6, lapsed: false };
    const { wanted } = setup([[lapsed], [clean]]);
    expect(await wanted.goodreadsNext(2, now)).toMatchObject([{ bookId: 2 }, { bookId: 1 }]);
  });

  it('looks for untried group 6 books before filling the last slot with a ranked retry', async () => {
    const first = { bookId: 1, group: 2, lapsed: false };
    const lapsed = { bookId: 2, group: 2, lapsed: true };
    const lastGroup = { bookId: 3, group: 6, lapsed: false };
    const { wanted, query } = setup([[first, lapsed], [lastGroup]]);
    expect(await wanted.goodreadsNext(2, now)).toEqual([first, lastGroup]);
    expect(query(1).params.at(-1)).toBe(1);
  });

  it('counts processing metadata work while paused and queued work only while running', async () => {
    const { wanted, query } = setup([[{ busy: true }], [{ busy: false }]]);
    expect(await wanted.metadataBusy()).toBe(true);
    expect(await wanted.metadataBusy()).toBe(false);
    expect(query().sql).toMatch(/exists \([\s\S]*"status" = 'processing'[\s\S]*\) or \(/);
    expect(query().sql).toMatch(/not exists \([\s\S]*book_metadata_fetch_paused[\s\S]*\) and exists \([\s\S]*"status" = 'queued'/);
  });

  it('backfills saved review markers in a limited batch and counts present books using only markers', async () => {
    const { wanted, execute, query } = setup([[], [{ count: 120 }]]);
    expect(await wanted.booksWithReviews()).toBe(120);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(query().sql).toContain('jsonb_array_length');
    expect(query().sql).toMatch(/order by [^\n]*key[\s\S]*limit \$\d+/);
    expect(query().params).toContain(100);
    expect(query().sql).toContain('on conflict (kind, domain, key) do nothing');
    expect(query().params).toContain('reviews-backfill');
    expect(query(1).sql).toMatch(/count\(\*\)::integer/);
    expect(query(1).sql).toContain('"book_metadata"."goodreads_id"');
    expect(query(1).sql).toContain("'present'");
    expect(query(1).sql).not.toContain('jsonb');
    expect(query(1).sql).toContain('offset 0');
    expect(query(1).params).toContain('reviews:');
  });

  it('asks for group 6 only for the unused slots', async () => {
    const row = { bookId: 7, group: 2, lapsed: false };
    const full = setup([[row]]);
    await full.wanted.goodreadsNext(1, now);
    expect(full.execute).toHaveBeenCalledTimes(1);
    const short = setup([[row], []]);
    await short.wanted.goodreadsNext(10, now);
    expect(short.execute).toHaveBeenCalledTimes(2);
    expect(short.query(1).sql).toContain('6 as "group"');
    expect(short.query(1).params).toEqual(expect.arrayContaining([7, 9]));
  });
});
