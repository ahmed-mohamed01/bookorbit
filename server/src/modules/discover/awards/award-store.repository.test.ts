import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { unmatchedAwardItem } from './award-matcher.service';
import { AwardStoreRepository, type StoredAward } from './award-store.repository';
import { AWARDS } from './award.config';

const now = new Date('2026-12-12T12:00:00Z');
const leaseEnd = new Date('2026-12-12T13:00:00Z');
const idleCutoff = new Date('2026-11-12T12:00:00Z');
const ids = AWARDS.map(({ id }) => id);
const book = { title: 'The Everlasting', authors: ['Alix E. Harrow'], result: 'winner' as const };
const award: StoredAward = { awardId: 'hugo', year: 2026, items: [{ item: unmatchedAwardItem(book), matched: true }], refreshedAt: now };

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const store = new AwardStoreRepository(drizzle({ client: { query } as never }));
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

  it('adds missing awards as due now without touching existing rows', async () => {
    const { store, statement } = setup();
    await store.takeDue(now);
    expect(statement().sql).toMatch(/^insert into "discover_awards" .* on conflict do nothing$/);
    expect(statement().params).toEqual(ids.flatMap((id) => [id, now.toISOString()]));
  });

  it('locks and leases one due award, skipping any that another instance holds', async () => {
    const { store, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ awardId: 'nebula' }] });
    await expect(store.takeDue(now)).resolves.toBe('nebula');
    const { sql, params } = statement(1);
    expect(sql).toMatch(/due_at <= \$\d+::timestamptz .*order by due_at, award_id limit 1 for update skip locked/);
    expect(sql).toMatch(/update "discover_awards" set due_at = \$\d+::timestamptz, attempted_at = \$\d+::timestamptz .*returning/);
    expect(params).toEqual([...ids, now.toISOString(), idleCutoff.toISOString(), leaseEnd.toISOString(), now.toISOString()]);
  });

  it('claims nothing until someone has opened Discover in the last 30 days', async () => {
    const { store, statement } = setup();
    await expect(store.takeDue(now)).resolves.toBeNull();
    expect(statement(1).sql).toMatch(/exists \(select 1 from "discover_user_state" where last_viewed_at >= \$\d+::timestamptz\)/);
    expect(statement(1).params).toContain(idleCutoff.toISOString());
  });

  it('saves a result with its next due time', async () => {
    const { store, statement } = setup();
    await store.save(award, leaseEnd);
    expect(statement().sql).toMatch(/on conflict \("award_id"\) do update set "year" = .*"items" = .*"refreshed_at" = .*"due_at" = /);
    expect(statement().params).toEqual(
      expect.arrayContaining(['hugo', 2026, JSON.stringify(award.items), now.toISOString(), leaseEnd.toISOString()]),
    );
  });

  it('moves only the due time after a failure', async () => {
    const { store, statement } = setup();
    await store.recordFailure('hugo', leaseEnd);
    expect(statement()).toEqual({
      sql: 'update "discover_awards" set "due_at" = $1 where "discover_awards"."award_id" = $2',
      params: [leaseEnd.toISOString(), 'hugo'],
    });
  });
});
