import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import type { BuildResult } from './discover-builder.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DISCOVER_CACHE_TTL_MS } from './discover.constants';

const at = new Date('2026-12-12T12:00:00Z');
const startedAt = new Date('2026-12-12T11:55:00Z');
const retryAt = new Date('2026-12-12T13:00:00Z');
const sections = [{ id: 'for-you', kind: 'for_you', title: 'For you', items: [] }] satisfies Extract<BuildResult, { state: 'ready' }>['sections'];

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const store = new DiscoverStoreRepository(drizzle({ client: { query } as never }));
  const statement = (index = 0) => {
    const [{ text }, params] = query.mock.calls[index];
    return { sql: text.replace(/\s+/g, ' ').trim(), params };
  };
  return { query, statement, store };
}

describe('DiscoverStoreRepository', () => {
  it('reads a cache entry only inside its TTL and scopes it by kind, domain and key', async () => {
    vi.useFakeTimers({ now: at });
    try {
      const { store, statement, query } = setup();
      await expect(store.get('match', 'co.uk', 'book')).resolves.toBeUndefined();
      expect(statement().sql).toMatch(/"fetched_at" > \$4/);
      expect(statement().params).toEqual(['match', 'co.uk', 'book', new Date(at.getTime() - DISCOVER_CACHE_TTL_MS).toISOString()]);
      query.mockResolvedValueOnce({ rows: [['null']] });
      await expect(store.get('match', 'co.uk', 'book')).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('upserts JSON text for a cache lookup and purges only older entries', async () => {
    const { store, statement } = setup();
    await store.set('similar', 'com', 'asin', { title: 'A\u0000B' });
    expect(statement().sql).toMatch(/on conflict \("kind","domain","key"\) do update set "payload" = .*"fetched_at" = /);
    expect(statement().params.slice(0, 4)).toEqual(['similar', 'com', 'asin', '{"title":"A\\u0000B"}']);
    await store.purgeCache(at);
    expect(statement(1)).toEqual({
      sql: 'delete from "discover_provider_cache" where "discover_provider_cache"."fetched_at" < $1',
      params: [at.toISOString()],
    });
  });

  it('reads state and decodes only the stored sections for the requested user', async () => {
    const { store, statement, query } = setup();
    await expect(store.getState(42)).resolves.toBeNull();
    query.mockResolvedValueOnce({ rows: [[42, 'ready', JSON.stringify(sections), at.toISOString(), at.toISOString(), null, null]] });
    await expect(store.getState(42)).resolves.toEqual({
      userId: 42,
      state: 'ready',
      sections,
      generatedAt: at,
      attemptedAt: at,
      dueAt: null,
      lastViewedAt: null,
    });
    expect(statement().sql).toContain('where "discover_user_state"."user_id" = $1');
    expect(statement().params).toEqual([42]);
  });

  it('records failures without overwriting the state, sections or generation time', async () => {
    const { store, statement } = setup();
    await store.recordFailure(42, retryAt, at);
    expect(statement()).toEqual({
      sql: 'update "discover_user_state" set "attempted_at" = $1, "due_at" = $2 where "discover_user_state"."user_id" = $3',
      params: [at.toISOString(), retryAt.toISOString(), 42],
    });
  });

  it('saves only built sections and retains an earlier due time set during a build', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'ready', sections, picks: [], seeds: [] }, startedAt, at);
    const { sql, params } = statement();
    expect(params.slice(0, 6)).toEqual([42, 'ready', JSON.stringify(sections), at.toISOString(), at.toISOString(), '2026-12-13T12:00:00.000Z']);
    expect(sql).toContain('on conflict ("user_id") do update');
    expect(sql).toMatch(/"discover_user_state"\."due_at" > \$\d+::timestamptz/);
    expect(params).toContain(startedAt.toISOString());
    expect(sql).toMatch(/"due_at" is distinct from "discover_user_state"\."attempted_at" \+ make_interval/);
    expect(sql).toContain('least("discover_user_state"."due_at", excluded.due_at)');
    expect(sql).toContain('else excluded.due_at');
    expect(sql).not.toMatch(/"last_viewed_at" =/);
  });

  it('preserves the last build when the source is off', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'source_off' }, startedAt, at);
    const { sql, params } = statement();
    expect(params.slice(0, 6)).toEqual([42, 'source_off', null, null, at.toISOString(), '2026-12-13T12:00:00.000Z']);
    const update = sql.split('do update set ')[1];
    expect(update).toMatch(/^"state" = .*"attempted_at" = .*"due_at" = /);
    expect(update).not.toMatch(/"(sections|generated_at|last_viewed_at)" =/);
  });

  it('saves needs_seeds without sections', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'needs_seeds' }, startedAt, at);
    expect(statement().params.slice(0, 3)).toEqual([42, 'needs_seeds', null]);
  });

  it('marks existing rows due only if the new time is earlier', async () => {
    const { store, statement } = setup();
    await store.markDue(42, at);
    expect(statement().sql).toMatch(/^update "discover_user_state" .*"user_id" = .*"due_at" is null or .*"due_at" > /);
    expect(statement().params).toEqual([at.toISOString(), 42, at.toISOString()]);
  });

  it('records a view without scheduling a build when Audible is off', async () => {
    const { store, statement } = setup();
    await store.markViewed(42, at, false);
    expect(statement().sql).toContain('insert into "discover_user_state"');
    expect(statement().sql).toMatch(/"last_viewed_at" = greatest\("discover_user_state"\."last_viewed_at", excluded.last_viewed_at\)/);
    expect(statement().sql).not.toContain('"due_at" =');
    expect(statement().params).toContain(42);
    expect(statement().params).toContain(at.toISOString());
  });

  it('requeues an idle row atomically when scheduling is enabled', async () => {
    const { store, statement } = setup();
    await store.markViewed(42, at, true);
    expect(statement().sql).toContain(
      'case when "discover_user_state"."due_at" is null and "discover_user_state"."attempted_at" is not null then excluded.last_viewed_at else "discover_user_state"."due_at" end',
    );
  });

  it('clears only the due time of a still-inactive user, preserving a racing visit', async () => {
    const { store, statement } = setup();
    await store.clearDue(42, startedAt);
    expect(statement().sql).toMatch(
      /^update "discover_user_state" set "due_at" = \$1 where \("discover_user_state"\."user_id" = \$2 and \("discover_user_state"\."last_viewed_at" is null or "discover_user_state"\."last_viewed_at" < \$3\)\)$/,
    );
    expect(statement().params).toEqual([null, 42, startedAt.toISOString()]);
  });

  it('defers only the remaining claimed users without changing their last attempt', async () => {
    const { store, statement, query } = setup();
    await store.deferDue([], retryAt);
    await store.deferDue([42, 43], retryAt);
    expect(query).toHaveBeenCalledTimes(1);
    expect(statement()).toEqual({
      sql: 'update "discover_user_state" set "due_at" = $1 where "discover_user_state"."user_id" in ($2, $3)',
      params: [retryAt.toISOString(), 42, 43],
    });
  });

  it('atomically locks and claims a bounded batch and sets a finite retry time', async () => {
    const { store, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [{ userId: 42 }] });
    await expect(store.takeDue(at, 2)).resolves.toEqual([42]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(statement().sql).toMatch(/due_at <= \$\d+::timestamptz order by due_at, user_id limit \$\d+ for update skip locked/i);
    expect(statement().sql).toMatch(/update "discover_user_state".*set due_at = .*returning .*"userId"/i);
    expect(statement().params).toContain(2);
    expect(statement().params).toEqual([at.toISOString(), 2, retryAt.toISOString(), at.toISOString()]);
  });

  it('makes duplicate dismissals a no-op using the user and work conflict key', async () => {
    const { store, statement } = setup();
    const work = { workKey: 'work-one', title: 'A book', authors: ['An Author'] };
    await store.addDismissal(42, work);
    await store.addDismissal(42, work);
    expect(statement()).toEqual(statement(1));
    expect(statement().sql).toContain('on conflict ("user_id","work_key") do nothing');
    expect(statement().params).toEqual([42, work.workKey, work.title, JSON.stringify(work.authors)]);
  });

  it('scopes dismissal reads and removal to the user', async () => {
    const { store, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [['work-one', 'A book', ['An Author']]] });
    await expect(store.dismissals(42)).resolves.toEqual([{ workKey: 'work-one', title: 'A book', authors: ['An Author'] }]);
    await expect(store.dismissals(43)).resolves.toEqual([]);
    expect(statement().sql).toContain('where "discover_dismissals"."user_id" = $1');
    expect(statement().params).toEqual([42]);
    expect(statement(1).sql).toBe(statement().sql);
    expect(statement(1).params).toEqual([43]);

    await expect(store.dismissals(42, at)).resolves.toEqual([]);
    expect(statement(2).sql).toContain('where ("discover_dismissals"."user_id" = $1 and "discover_dismissals"."created_at" < $2)');
    expect(statement(2).params).toEqual([42, at.toISOString()]);

    await store.removeDismissal(43, 'work-one');
    expect(statement(3).sql).toContain('where ("discover_dismissals"."user_id" = $1 and "discover_dismissals"."work_key" = $2)');
    expect(statement(3).params).toEqual([43, 'work-one']);
  });
});
