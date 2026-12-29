import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { REVIEWS_WAITING_BUILD_DELAY_MS } from '../discover.constants';
import { MyReviewsRepository } from './my-reviews.repository';

const row = { userId: 7, bookId: 15, reviewHash: 'review-hash', recordHash: 'record-hash', workKey: 'work' };

function setup(enabled = true, generation = 2, noteExists = true, shownAt: string | null = '2026-12-29 10:00:00+00') {
  const query = vi.fn(({ text }: { text: string }, params: unknown[]) => {
    void params;
    if (text.includes('from "discover_my_review_settings"') && text.endsWith('for update')) {
      return Promise.resolve({ rows: [[row.userId, enabled, generation, shownAt]] });
    }
    if (text.includes('from "user_book_notes"') && text.endsWith('for update')) {
      return Promise.resolve({ rows: noteExists ? [[row.bookId]] : [] });
    }
    return Promise.resolve({ rows: [] });
  });
  const sent = (start: string) =>
    query.mock.calls.filter(([config]) => config.text?.startsWith(start)).map(([{ text }, params]) => ({ text, params }));
  return { repository: new MyReviewsRepository(drizzle({ client: { query } as never })), sent };
}

describe('MyReviewsRepository', () => {
  it('scans waiting notes in bounded pages scoped to the reader', async () => {
    const { repository, sent } = setup();
    await repository.scan({ userId: 7, bookId: 20 }, 100, 7);
    const [scan] = sent('select');
    expect(scan.text).toContain('("user_book_notes"."user_id", "user_book_notes"."book_id") > ($2, $3)');
    expect(scan.text).toContain('"user_book_notes"."user_id" = $4');
    expect(scan.text).toMatch(/limit \$7$/);
    expect(scan.params).toEqual([true, 7, 20, 7, true, 600_000, 100]);
  });

  it('scans the newest notes without evidence across readers in one bounded page', async () => {
    const { repository, sent } = setup();
    await repository.scanUnread(100);
    const [scan] = sent('select');
    expect(scan.text).toContain('left join "discover_my_reviews"');
    expect(scan.text).toContain('where ("discover_my_reviews"."user_id" is null');
    expect(scan.text).toContain('"user_book_notes"."note" is not null');
    expect(scan.text).toContain('"book_metadata"."title" is not null');
    expect(scan.text).toContain('inner join "discover_my_review_settings"');
    expect(scan.text).toContain('"discover_my_review_settings"."shown_at" <= now() - ');
    expect(scan.text).toMatch(/order by "user_book_notes"."updated_at" desc, .* limit \$4$/);
    expect(scan.params).toEqual([true, true, 600_000, 100]);
  });

  it('reads evidence for just the selected enabled reader, one bounded page at a time', async () => {
    const { repository, sent } = setup();
    await repository.readPage(7, 20, 100);
    const [read] = sent('select');
    expect(read.text).toContain('"discover_my_reviews"."user_id" = $1');
    expect(read.text).toContain('"discover_my_review_settings"."enabled" = $2');
    expect(read.text).toContain('"discover_my_reviews"."book_id" > $3');
    expect(read.text).toMatch(/limit \$4$/);
    expect(read.params).toEqual([7, true, 20, 100]);
  });

  it('locks the preference and note, then writes evidence and schedules a build in the same transaction', async () => {
    const { repository, sent } = setup();
    const before = Date.now();
    expect(await repository.save(2, row)).toBe(true);
    const after = Date.now();
    const [preference, note] = sent('select');
    expect(preference.text).toMatch(/"user_id" = \$1 for update$/);
    expect(note.text).toContain('"user_book_notes"."user_id" = $1');
    expect(note.text).toContain('"user_book_notes"."book_id" = $2');
    expect(note.text).toContain('sha256(convert_to("user_book_notes"."note"');
    expect(note.params).toEqual([7, 15, row.reviewHash]);
    const statements = sent('');
    expect(statements.map(({ text }) => text.split(' ').slice(0, 3).join(' '))).toEqual([
      'begin',
      'insert into "discover_my_review_settings"',
      'select "user_id", "enabled",',
      'select "book_id" from',
      'insert into "discover_my_reviews"',
      'update "discover_user_state" set',
      'commit',
    ]);
    const [update] = sent('update "discover_user_state"');
    expect(update.text).toBe(
      'update "discover_user_state" set "due_at" = $1 where ("discover_user_state"."user_id" = $2 and ("discover_user_state"."due_at" is null or "discover_user_state"."due_at" > $3))',
    );
    const [dueAt] = update.params as [string, number, string];
    expect(update.params).toEqual([dueAt, row.userId, dueAt]);
    expect(Date.parse(dueAt)).toBeGreaterThanOrEqual(before + REVIEWS_WAITING_BUILD_DELAY_MS);
    expect(Date.parse(dueAt)).toBeLessThanOrEqual(after + REVIEWS_WAITING_BUILD_DELAY_MS);
  });

  it.each([
    [false, 2, true],
    [true, 3, true],
    [true, 2, false],
  ])('rejects an ineligible save with enabled=%s, generation=%s and noteExists=%s', async (enabled, generation, noteExists) => {
    const { repository, sent } = setup(enabled, generation, noteExists);
    expect(await repository.save(2, row)).toBe(false);
    expect(sent('insert into "discover_my_reviews"')).toHaveLength(0);
    expect(sent('update "discover_user_state"')).toHaveLength(0);
  });

  it('increments the generation on a switch change and deletes only that reader’s evidence on opt-out', async () => {
    const { repository, sent } = setup();
    await repository.setEnabled(7, false);
    expect(sent('insert')[0].text).toContain('"discover_my_review_settings"."generation" + 1');
    expect(sent('delete')).toEqual([{ text: 'delete from "discover_my_reviews" where "discover_my_reviews"."user_id" = $1', params: [7] }]);
  });

  it.each(['scan', 'current'] as const)('%s takes notes only of an active reader who was shown the switch', async (method) => {
    const { repository, sent } = setup();
    if (method === 'scan') await repository.scan({ userId: 0, bookId: 0 }, 100);
    else await repository.current({ ...row, generation: 2 });
    const [query] = sent('select');
    const { params } = query;
    expect(query.text).toContain('inner join "users"');
    expect(query.text).toContain('"users"."active" = $');
    expect(query.text).toContain('inner join "discover_my_review_settings"');
    // By the database's clock, long enough after the notice appeared to press "Turn off". No row and no time both fail it.
    expect(query.text).toMatch(/"discover_my_review_settings"\."shown_at" <= now\(\) - \$\d+ \* interval '1 millisecond'/);
    expect(params).toContain(10 * 60 * 1000);
    expect(query.text).toContain('"discover_my_review_settings"."enabled" = $');
  });

  it('saves no evidence for a reader who was not shown the switch', async () => {
    const { repository, sent } = setup(true, 2, true, null);
    expect(await repository.save(2, row)).toBe(false);
    expect(sent('insert into "discover_my_reviews"')).toHaveLength(0);
  });

  it('reads no row as on but not shown', async () => {
    const { repository } = setup();
    expect(await repository.preference(7)).toEqual({ enabled: true, shown: false });
  });

  it('marks one reader as shown, keeps the first time, and touches nothing else', async () => {
    const { repository, sent } = setup();
    await repository.markShown(7);
    const statements = sent('');
    expect(statements).toHaveLength(1);
    expect(statements[0].text).toContain('insert into "discover_my_review_settings"');
    expect(statements[0].text).toContain('coalesce("discover_my_review_settings"."shown_at", excluded.shown_at)');
    expect(statements[0].params[0]).toBe(7);
  });

  it('counts saving the switch as having seen it, without a new generation for the same value', async () => {
    const { repository, sent } = setup();
    await repository.setEnabled(7, true);
    const [insert] = sent('insert');
    expect(insert.text).toContain('coalesce("discover_my_review_settings"."shown_at", excluded.shown_at)');
    expect(insert.text).toContain('case when "discover_my_review_settings"."enabled" is distinct from excluded.enabled');
  });

  it('keeps saved evidence when a save leaves it out', async () => {
    const { repository, sent } = setup();
    await repository.save(2, row);
    const [insert] = sent('insert into "discover_my_reviews"');
    expect(insert.text.split('do update set')[1]).not.toMatch(/"extraction"|"vectors"|"vector_model"/);
  });
});
