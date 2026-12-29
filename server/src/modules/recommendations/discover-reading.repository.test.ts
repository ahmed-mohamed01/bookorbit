import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { DiscoverReadingRepository, mapReadingRow } from './discover-reading.repository';

const raw = {
  bookId: 13,
  groupKey: 'g7',
  title: 'Arcanum Unbounded: The Cosmere Collection: Library Edition',
  authors: ['First Author', 'Second Author'],
  seriesName: 'A Series',
  seriesIndex: '2',
  audibleId: null,
  status: 'read' as const,
  rating: null,
  startedAt: null,
  finishedAt: '2026-01-02 12:00:00+00',
  statusChangedAt: null,
  ratedAt: null,
  firstSessionAt: null,
  lastSessionAt: '2026-01-02 11:00:00+00',
};

describe('mapReadingRow', () => {
  it('preserves the reading signals', () => {
    const signals = {
      completedReads: 2,
      readSeconds: 36_000,
      cawpile: { c: 1, a: 2, w: 3, p: 4, i: 5, l: 6 },
      cawpileVariant: 'fiction' as const,
    };
    expect(mapReadingRow({ ...raw, ...signals })).toMatchObject(signals);
  });

  it('preserves the library blurb and genres', () => {
    const mapped = mapReadingRow({ ...raw, description: '<p>A farmer cultivates.</p>', genres: ['Fantasy', 'Humour'] });
    expect(mapped.description).toBe('<p>A farmer cultivates.</p>');
    expect(mapped.genres).toEqual(['Fantasy', 'Humour']);
  });

  it('preserves author order and null rating and converts its dates', () => {
    expect(mapReadingRow(raw)).toEqual({ ...raw, finishedAt: new Date('2026-01-02T12:00:00Z'), lastSessionAt: new Date('2026-01-02T11:00:00Z') });
  });

  it('uses unread for a rating without a status row', () => {
    expect(mapReadingRow({ ...raw, status: null, rating: 4, finishedAt: null })).toMatchObject({
      status: 'unread',
      rating: 4,
      finishedAt: null,
    });
  });
});

describe('DiscoverReadingRepository', () => {
  it('checks for a recent view or reading session for the same user in one query', async () => {
    const execute = vi.fn<(query: SQL) => Promise<{ rows: { active: boolean }[] }>>().mockResolvedValue({ rows: [{ active: true }] });
    const repository = new DiscoverReadingRepository({ execute } as never);
    const cutoff = new Date('2026-11-12T12:00:00Z');
    await expect(repository.hasRecentActivity(42, cutoff)).resolves.toBe(true);
    const { sql, params } = new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
    expect(sql).toContain('"discover_user_state"."user_id" = $1 and "discover_user_state"."last_viewed_at" >= $2');
    expect(sql).toContain('"reading_sessions"."user_id" = $3 and "reading_sessions"."started_at" >= $4');
    expect(params).toEqual([42, cutoff.toISOString(), 42, cutoff.toISOString()]);
  });

  it('includes this user’s finished books with missing files in the union of status and rating book IDs', async () => {
    const execute = vi.fn<(query: SQL) => Promise<{ rows: (typeof raw)[] }>>().mockResolvedValue({ rows: [raw] });
    const repository = new DiscoverReadingRepository({ execute } as never);

    await expect(repository.readingRows(42)).resolves.toEqual([mapReadingRow(raw)]);
    expect(execute).toHaveBeenCalledTimes(1);
    const { sql, params } = new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
    const query = sql.replaceAll(/\s+/g, ' ');
    expect(query).toMatch(
      /from "user_book_status" where "user_book_status"\."user_id" = \$\d+ union select "user_book_ratings"\."book_id" from "user_book_ratings" where "user_book_ratings"\."user_id" = \$\d+/,
    );
    expect(query).not.toContain('"books"."status"');
    for (const table of ['user_book_status', 'user_book_ratings']) {
      expect(query).toMatch(new RegExp(String.raw`left join "${table}" on "${table}"\."book_id" = "books"\."id" and "${table}"\."user_id" = \$\d+`));
    }
    expect(params).toEqual([42, 42, 42, 42, 42, 42, 42, 42]);
    expect(query).toMatch(
      /from "reading_progress" inner join "book_files" on "book_files"\."id" = "reading_progress"\."book_file_id" where "reading_progress"\."user_id" = \$\d+/,
    );
    expect(query).toMatch(/from "audiobook_progress" where "audiobook_progress"\."user_id" = \$\d+/);
    expect(query).toContain('furthest.percentage as "progress"');
    expect(query).toMatch(/case when "user_book_ratings"\."rating" is not null then "user_book_ratings"\."updated_at"::text end as "ratedAt"/);
    expect(query).toMatch(/from "reading_sessions" where "reading_sessions"\."user_id" = \$\d+ group by "reading_sessions"\."book_id"/);
    expect(query).toMatch(
      /reads as \( select "reading_attempts"\."book_id", count\(\*\) as completed from "reading_attempts" where "reading_attempts"\."user_id" = \$\d+ and "reading_attempts"\."outcome" = 'completed' and "reading_attempts"\."deleted_at" is null and "reading_attempts"\."book_id" is not null group by "reading_attempts"\."book_id" \)/,
    );
    expect(query).toContain('sum("reading_sessions"."duration_seconds")');
    expect(query).toContain('coalesce(reads.completed, 0)::int as "completedReads"');
    expect(query).toContain('sessions.total_seconds::float8 as "readSeconds"');
    const scores = ['c', 'a', 'w', 'p', 'i', 'l'].map((letter) => `'${letter}', "user_book_ratings"."cawpile_${letter}"`).join(', ');
    expect(query).toContain(`case when "user_book_ratings"."cawpile_c" is not null then json_build_object( ${scores} ) end as "cawpile"`);
    expect(query).toContain('order by "book_authors"."display_order"');
    expect(query).toContain('FROM book_links bl');
    expect(query).not.toMatch(/\b(?:users|app_settings)\b/);
  });

  it('reads the start of the library blurb and the genres of each book without binding a new parameter', async () => {
    const execute = vi.fn<(query: SQL) => Promise<{ rows: (typeof raw)[] }>>().mockResolvedValue({ rows: [raw] });
    await new DiscoverReadingRepository({ execute } as never).readingRows(42);
    const { sql, params } = new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
    const query = sql.replaceAll(/\s+/g, ' ');
    expect(query).toContain('left("book_metadata"."description", 12000) as "description"');
    expect(query).toContain(
      'array( select "genres"."name" from "book_genres" inner join "genres" on "genres"."id" = "book_genres"."genre_id" where "book_genres"."book_id" = "books"."id" order by "genres"."name" ) as "genres"',
    );
    expect(params).toEqual([42, 42, 42, 42, 42, 42, 42, 42]);
  });
});
