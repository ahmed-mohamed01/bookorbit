import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import * as schema from '../../../db/schema';
import { unmatchedAwardItem } from './award-matcher.service';
import { AwardStoreRepository, CLAIM_LEASE_MS, HISTORY_RECLAIM_MS, type StoredAward } from './award-store.repository';
import { bookDetail, yearItems } from './award-year';
import { AWARDS } from './award.config';

const now = new Date('2026-12-12T12:00:00Z');
const leaseEnd = new Date('2026-12-12T12:15:00Z');
const idleCutoff = new Date('2026-11-12T12:00:00Z');
const ids = AWARDS.map(({ id }) => id);
const book = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' as const };
const award: StoredAward = { awardId: 'hugo', year: 2026, items: [{ item: unmatchedAwardItem(book), matched: true }], refreshedAt: now };

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  query.mockImplementation(({ text }) => Promise.resolve({ rows: text.includes('pg_try_advisory_xact_lock') ? [{ locked: true }] : [] }));
  const store = new AwardStoreRepository(drizzle({ client: { query } as never, schema }));
  const statement = (index = 0) => {
    const [{ text }, params] = query.mock.calls[index];
    return { sql: text.replace(/\s+/g, ' ').trim(), params };
  };
  return { query, statement, store };
}

describe('AwardStoreRepository', () => {
  it('reads only awards refreshed since the given time', async () => {
    const { store, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [['hugo', 2026, JSON.stringify(award.items), now.toISOString()]] });
    await expect(store.current(idleCutoff)).resolves.toEqual([award]);
    expect(statement().sql).toMatch(/from "discover_awards" where "discover_awards"\."refreshed_at" >= \$1$/);
    expect(statement().params).toEqual([idleCutoff.toISOString()]);
  });

  it('finds the saved result of one award however old, and none for a row that was only claimed', async () => {
    const { store, query, statement } = setup();
    await expect(store.find('hugo')).resolves.toBeNull();
    expect(statement().sql).toMatch(/"award_id" = \$1 and "discover_awards"\."refreshed_at" is not null\)$/);
    query.mockResolvedValueOnce({ rows: [['hugo', 2026, JSON.stringify(award.items), now.toISOString()]] });
    await expect(store.find('hugo')).resolves.toEqual(award);
  });

  it('gives the language of items saved without one', async () => {
    const { store, query } = setup();
    const items = award.items.map((entry) => ({ ...entry, item: { ...entry.item, language: null } }));
    query.mockResolvedValue({ rows: [['hugo', 2026, JSON.stringify(items), now.toISOString()]] });
    expect((await store.current(idleCutoff))[0].items[0].item.language).toBe('en');
    expect((await store.find('hugo'))?.items[0].item.language).toBe('en');
  });

  it('keeps an older year the page has gone back to beside the saved books', async () => {
    const { store, query, statement } = setup();
    const waiting: StoredAward = { ...award, older: { year: 2025, since: now.toISOString() } };
    await store.save(waiting, leaseEnd);
    const items = statement().params.find((param) => typeof param === 'string' && param.includes('workKey'));
    query.mockResolvedValue({ rows: [['hugo', 2026, items, now.toISOString()]] });
    await expect(store.find('hugo')).resolves.toEqual(waiting);
    await expect(store.current(idleCutoff)).resolves.toEqual([waiting]);
  });

  it('adds missing awards as due now without touching existing rows', async () => {
    const { store, statement } = setup();
    await store.takeDue(now);
    expect(statement().sql).toMatch(/^insert into "discover_awards" .* on conflict do nothing$/);
    expect(statement().params).toEqual(ids.flatMap((id) => [id, now.toISOString()]));
  });

  it('locks and leases one due award, skipping any that another instance holds', async () => {
    const { store, query, statement } = setup();
    query.mockImplementation(({ text }) =>
      Promise.resolve({
        rows: text.includes('pg_try_advisory_xact_lock') ? [{ locked: true }] : text.includes('with due') ? [{ awardId: 'nebula' }] : [],
      }),
    );
    await expect(store.takeDue(now)).resolves.toBe('nebula');
    const { sql, params } = statement(3);
    expect(sql).toMatch(/due_at <= \$\d+::timestamptz .*order by due_at, award_id limit 1 for update skip locked/);
    expect(sql).toMatch(/update "discover_awards" set due_at = \$\d+::timestamptz, attempted_at = \$\d+::timestamptz .*returning/);
    expect(sql).toContain('not exists (select 1 from "discover_award_years" where lease_until >');
    expect(params).toEqual([...ids, now.toISOString(), idleCutoff.toISOString(), now.toISOString(), leaseEnd.toISOString(), now.toISOString()]);
  });

  it('claims nothing until someone has opened Discover in the last 30 days', async () => {
    const { store, statement } = setup();
    await expect(store.takeDue(now)).resolves.toBeNull();
    expect(statement(3).sql).toMatch(/exists \(select 1 from "discover_user_state" where last_viewed_at >= \$\d+::timestamptz\)/);
    expect(statement(3).params).toContain(idleCutoff.toISOString());
  });

  it('saves a result with its next due time', async () => {
    const { store, statement } = setup();
    await store.save(award, leaseEnd);
    expect(statement().sql).toMatch(/on conflict \("award_id"\) do update set "year" = .*"items" = .*"refreshed_at" = .*"due_at" = /);
    expect(statement().params).toEqual(
      expect.arrayContaining(['hugo', 2026, JSON.stringify(award.items), now.toISOString(), leaseEnd.toISOString()]),
    );
  });

  it('makes years with unchecked covers due only once their cover retry time has passed', async () => {
    const { store, statement } = setup();
    await store.scheduleCoverChecks(now);
    expect(statement().sql).toContain('@.coverRetryAt <= $now');
    expect(statement().params).toContain(JSON.stringify({ now: now.toISOString() }));
  });

  it('moves only the due time after a failure', async () => {
    const { store, statement } = setup();
    await store.recordFailure('hugo', leaseEnd);
    expect(statement()).toEqual({
      sql: 'update "discover_awards" set "due_at" = $1 where "discover_awards"."award_id" = $2',
      params: [leaseEnd.toISOString(), 'hugo'],
    });
  });

  it('decodes history separately from the light catalog and attaches saved details to its book', async () => {
    const { store, query, statement } = setup();
    const matched = { item: { ...unmatchedAwardItem(book), description: 'Provider detail' }, matched: true };
    const details = [bookDetail(matched, now)];
    query.mockResolvedValueOnce({ rows: [['hugo', 2025, [book]]] }).mockResolvedValueOnce({ rows: [['hugo', 2025, [book], details]] });
    await expect(store.historyCatalog('hugo')).resolves.toEqual([{ awardId: 'hugo', year: 2025, books: [book] }]);
    expect(statement().sql).not.toContain('"details"');
    expect((await store.history('hugo', [2025])).map(yearItems)).toEqual([[matched]]);
    expect(statement(1).params).toEqual(['hugo', 2025]);
  });

  it('reads the saved details of the wanted titles from the newest and the earlier years', async () => {
    const { store, query, statement } = setup();
    const matched = { item: { ...unmatchedAwardItem(book), coverUrl: 'https://covers.example/earlier.jpg' }, matched: true };
    const unmatched = { item: unmatchedAwardItem(book), matched: false };
    const other = { item: unmatchedAwardItem({ ...book, title: 'Another Book' }), matched: true };
    query
      .mockResolvedValueOnce({ rows: [['hugo', 2026, JSON.stringify([...award.items, unmatched, other]), now.toISOString()]] })
      .mockResolvedValueOnce({ rows: [{ year: 2020, book, detail: bookDetail(matched, now) }] });
    await expect(store.matchedItems([book.title])).resolves.toEqual([...award.items, matched]);
    expect(statement(1).params).toContain(JSON.stringify([book.title]));
    await expect(store.matchedItems([])).resolves.toEqual([]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('upserts earlier years and removes years at or above an accepted newest year in one transaction', async () => {
    const { store, statement } = setup();
    await store.save(award, leaseEnd, [
      { year: 2025, books: [book], details: [null] },
      { year: 2026, books: [book], details: [null] },
    ]);
    expect(statement().sql).toBe('begin');
    expect(statement(1).sql).toMatch(/^delete from "discover_award_years".*"year" >= /);
    expect(statement(1).params).toEqual(['hugo', 2026]);
    expect(statement(2).sql).toMatch(/on conflict \("award_id","year"\) do update set "books" = excluded.books, "details" = excluded.details/);
    expect(statement(2).params).toEqual(['hugo', 2025, JSON.stringify([book]), '[null]', now.toISOString()]);
    expect(statement(3).sql).toContain('insert into "discover_awards"');
    expect(statement(4).sql).toBe('commit');
  });

  it('only leases a pending historical year, with never looked up books first, then the longest wait, and newest refreshes and outages taking precedence', async () => {
    const { store, query, statement } = setup();
    const row = { awardId: 'hugo', year: 2025, books: [book], details: [null] };
    query.mockImplementation(({ text }) =>
      Promise.resolve({ rows: text.includes('pg_try_advisory_xact_lock') ? [{ locked: true }] : text.includes('with due') ? [row] : [] }),
    );
    await expect(store.takeHistoryDue(now)).resolves.toEqual({ ...row, leaseUntil: leaseEnd });
    expect(statement(1).sql).toContain('pg_try_advisory_xact_lock');
    expect(statement(2).sql).toMatch(/next_attempt_at <= .*exists \(select 1 from "discover_user_state"/);
    expect(statement(2).sql).toContain('due_at = attempted_at + make_interval');
    expect(statement(2).sql).toMatch(/set lease_until = \$\d+::timestamptz, next_attempt_at = \$\d+::timestamptz/);
    expect(statement(2).params.slice(-2)).toEqual([leaseEnd.toISOString(), new Date(leaseEnd.getTime() + HISTORY_RECLAIM_MS).toISOString()]);
    expect(statement(2).sql).toMatch(
      /lease_until > .*outage_until > .*order by jsonb_path_exists\(details, '\$\[\*\] \? \(@ == null\)'\) desc, case when jsonb_path_exists\(details, '\$\[\*\] \? \(@ == null\)'\) then null else next_attempt_at end, year desc, award_id limit 1 for update skip locked/,
    );
  });

  it('clears due after the last match and fences writes to the held lease', async () => {
    const { store, query, statement } = setup();
    const details = [bookDetail({ ...award.items[0], coverSought: true }, now)];
    query.mockResolvedValueOnce({ rows: [[2025]] });
    const claim = { awardId: 'hugo' as const, year: 2025, books: [book], details, leaseUntil: leaseEnd };
    const savedAt = new Date(now.getTime() + 5 * 60 * 1000);
    const renewed = new Date(savedAt.getTime() + CLAIM_LEASE_MS);
    await expect(store.saveHistoryProgress(claim, savedAt)).resolves.toBe(true);
    expect(statement().params).toEqual([JSON.stringify(details), null, renewed.toISOString(), 'hugo', 2025, leaseEnd.toISOString()]);
    expect(claim.leaseUntil).toEqual(renewed);
    expect(statement().sql).toContain('"discover_award_years"."lease_until" > clock_timestamp()');
    query.mockResolvedValueOnce({ rows: [[2025]] });
    const pausedUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    await store.saveHistoryProgress(claim, now, pausedUntil);
    query.mockResolvedValueOnce({ rows: [] });
    await expect(store.saveHistoryProgress(claim, savedAt)).resolves.toBe(false);
    expect(claim.leaseUntil).toEqual(leaseEnd);
    const dayAfterPause = new Date(pausedUntil.getTime() + 24 * 60 * 60 * 1000).toISOString();
    expect(statement(1).params).toEqual(expect.arrayContaining([dayAfterPause, pausedUntil.toISOString()]));
    await store.releaseHistory(claim, now);
    const earliest = new Date(now.getTime() + HISTORY_RECLAIM_MS).toISOString();
    expect(statement(3).params).toEqual([earliest, earliest, null, 'hugo', 2025, leaseEnd.toISOString()]);
    expect(statement(3).sql).toMatch(/"next_attempt_at" = case when .*"next_attempt_at" < .* else .*"next_attempt_at" end/);
  });
});
