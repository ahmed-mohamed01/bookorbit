import { DISCOVER_RETRY_MS } from './discover.constants';
import type { BuiltSection } from './pipeline/pick-scoring';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import { unmatchedItem } from './awards/award-matcher.service';
import type { BuildResult } from './discover-builder.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DISCOVER_CACHE_TTL_MS } from './discover.constants';

const DAY = 24 * 60 * 60 * 1000;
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
  it('loads anchor and series evidence in one query scoped to the readers and their libraries', async () => {
    const { store, statement, query } = setup();
    await expect(store.bookAnchorEvidence([])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
    const rows = [
      { position: 0, seriesName: 'Ends of Magic', isAnchor: true, subtitle: 'An Isekai LitRPG Adventure', labels: [] },
      { position: 0, seriesName: 'Ends of Magic', isAnchor: false, subtitle: null, labels: ['LitRPG'] },
      { position: 1, seriesName: null, isAnchor: true, subtitle: null, labels: ['Science Fiction', 'Fantasy'] },
    ];
    query.mockResolvedValueOnce({ rows });
    await expect(
      store.bookAnchorEvidence([
        { userId: 2, bookId: 21 },
        { userId: 5, bookId: 42 },
      ]),
    ).resolves.toEqual(rows);
    expect(query).toHaveBeenCalledOnce();
    expect(statement().sql).toContain(
      '"user_library_access"."user_id" = wanted.user_id and "user_library_access"."library_id" = "books"."library_id"',
    );
    expect(statement().sql).toContain(
      '"user_library_access"."user_id" = anchors.user_id and "user_library_access"."library_id" = "books"."library_id"',
    );
    expect(statement().sql).toContain('order by "book_series_memberships"."display_order"');
    expect(statement().sql).toContain('limit 48');
    expect(statement().params).toEqual([
      JSON.stringify([
        { user_id: 2, book_id: 21, position: 0 },
        { user_id: 5, book_id: 42, position: 1 },
      ]),
    ]);
  });

  it('takes a lease only when no one holds it, and ends only the lease it took', async () => {
    const { store, statement, query } = setup();
    const until = new Date(at.getTime() + 600_000);
    await expect(store.claimLease('opinion-warm', 'lease', 'turn', at, until)).resolves.toBe(false);
    expect(statement().sql).toMatch(
      /on conflict \("kind","domain","key"\) do update set "fetched_at" = \$\d+ where "discover_provider_cache"\."fetched_at" <= \$\d+ returning "key"$/,
    );
    expect(statement().params).toContain(at.toISOString());
    query.mockResolvedValueOnce({ rows: [['turn']] });
    await expect(store.claimLease('opinion-warm', 'lease', 'turn', at, until)).resolves.toBe(true);
    await store.releaseLease('opinion-warm', 'lease', 'turn', until, new Date(at.getTime() + 50_000));
    expect(statement(2).sql).toMatch(/"fetched_at" = \$\d+\)$/);
    expect(statement(2).params).toEqual([new Date(at.getTime() + 50_000).toISOString(), 'opinion-warm', 'lease', 'turn', until.toISOString()]);
  });

  it('keeps one waiting row a key with the time it is due, and reads the oldest due one', async () => {
    const { store, statement, query } = setup();
    await store.addDue('feel', 'waiting', 'book', { n: 1 }, at);
    expect(statement().sql).toMatch(/^insert into "discover_provider_cache" .* on conflict \("kind","domain","key"\) do nothing$/);
    expect(statement().params).toEqual(['feel', 'waiting', 'book', '{"n":1}', at.toISOString()]);

    await expect(store.nextDue('feel', 'waiting', at)).resolves.toBeUndefined();
    expect(statement(1).sql).toMatch(
      /where \("discover_provider_cache"\."kind" = \$1 and "discover_provider_cache"\."domain" = \$2 and "discover_provider_cache"\."fetched_at" <= \$3\) order by "discover_provider_cache"\."fetched_at", "discover_provider_cache"\."key" limit \$4$/,
    );
    expect(statement(1).params).toEqual(['feel', 'waiting', at.toISOString(), 1]);
    query.mockResolvedValueOnce({ rows: [['book', '{"n":1}']] });
    await expect(store.nextDue('feel', 'waiting', at)).resolves.toEqual({ key: 'book', value: { n: 1 } });

    await store.putOffDue('feel', 'waiting', 'book', { n: 2 }, retryAt);
    expect(statement(3).sql).toMatch(/^update "discover_provider_cache" set "payload" = \$1, "fetched_at" = \$2 where/);
    expect(statement(3).params).toEqual(['{"n":2}', retryAt.toISOString(), 'feel', 'waiting', 'book']);
    await store.removeDue('feel', 'waiting', 'book');
    expect(statement(4).sql).toMatch(/^delete from "discover_provider_cache" where/);
    expect(statement(4).params).toEqual(['feel', 'waiting', 'book']);
  });

  it('pages and counts the saved keys of one kind and domain', async () => {
    const { store, statement, query } = setup();
    query.mockResolvedValueOnce({ rows: [['b'], ['c']] });
    await expect(store.keysAfter('feel', 'vectors', 'a', 2)).resolves.toEqual(['b', 'c']);
    expect(statement().sql).toMatch(/"key" > \$3\) order by "discover_provider_cache"\."key" limit \$4$/);
    expect(statement().params).toEqual(['feel', 'vectors', 'a', 2]);
    query.mockResolvedValueOnce({ rows: [{ count: '7' }] });
    await expect(store.countKeys('feel', 'vectors')).resolves.toBe(7);
    expect(statement(1).params).toEqual(['feel', 'vectors']);
  });

  it('reads a cache entry only inside its TTL and scopes it by kind, domain and key', async () => {
    vi.useFakeTimers({ now: at });
    try {
      const { store, statement, query } = setup();
      await expect(store.get('match', 'co.uk', 'book')).resolves.toBeUndefined();
      expect(statement().sql).toMatch(/"fetched_at" > \$4/);
      expect(statement().params).toEqual(['match', 'co.uk', 'book', new Date(at.getTime() - DISCOVER_CACHE_TTL_MS).toISOString()]);
      const row = (payload: string, ageMs: number) => ({ rows: [['book', payload, new Date(at.getTime() - ageMs).toISOString()]] });
      query.mockResolvedValueOnce(row('null', DAY - 1));
      await expect(store.get('match', 'co.uk', 'book')).resolves.toBeNull();
      query.mockResolvedValueOnce(row('null', DAY));
      await expect(store.get('match', 'co.uk', 'book')).resolves.toBeUndefined();
      query.mockResolvedValueOnce(row('[]', DAY));
      await expect(store.get('similar', 'co.uk', 'book')).resolves.toBeUndefined();
      query.mockResolvedValueOnce(row('[]', DAY));
      await expect(store.get('series', 'co.uk', 'book')).resolves.toEqual([]);
      query.mockResolvedValueOnce(row('[1]', DISCOVER_CACHE_TTL_MS - 1));
      await expect(store.get('similar', 'co.uk', 'book')).resolves.toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a found reader title for good and asks again for one not found after 30 days', async () => {
    vi.useFakeTimers({ now: at });
    try {
      const { store, statement, query } = setup();
      const age = (ms: number) => new Date(at.getTime() - ms).toISOString();
      query.mockResolvedValueOnce({
        rows: [
          ['found', '{"title":"The Everlasting"}', age(400 * DAY)],
          ['missing', 'null', age(30 * DAY)],
          ['recent', 'null', age(30 * DAY - 1)],
        ],
      });
      await expect(store.getMany('titles', 'com', ['found', 'missing', 'recent'])).resolves.toEqual(
        new Map<string, unknown>([
          ['found', { title: 'The Everlasting' }],
          ['recent', null],
        ]),
      );
      expect(statement().params.at(-1)).toBe(age(100 * 365 * DAY));
    } finally {
      vi.useRealTimers();
    }
  });

  it('empties the named lists in the database, so a light read never loads them', async () => {
    const { store, statement, query } = setup();
    query.mockResolvedValueOnce({ rows: [['book', '{"version":3,"audible":{"reviews":[]},"critics":[]}', at.toISOString()]] });
    await expect(store.getManyEmptied('opinion-sources', 'com:off', ['book'], [['audible', 'reviews'], ['critics']])).resolves.toEqual(
      new Map([['book', { version: 3, audible: { reviews: [] }, critics: [] }]]),
    );
    expect(statement().sql).toContain(
      `select "key", (jsonb_set(jsonb_set("discover_provider_cache"."payload"::jsonb, $1::text[], '[]'::jsonb, false), $2::text[], '[]'::jsonb, false))::text`,
    );
    expect(statement().params.slice(0, 2)).toEqual(['{audible,reviews}', '{critics}']);
    await expect(store.getManyEmptied('opinion-sources', 'com:off', [], [['critics']])).resolves.toEqual(new Map());
    expect(query).toHaveBeenCalledOnce();
  });

  it('finds the entries with a value at a path in the database, without loading them', async () => {
    const { store, statement, query } = setup();
    query.mockResolvedValueOnce({ rows: [['book']] });
    const paths = [
      ['audible', 'helpful', '0'],
      ['audible', 'critical', '0'],
    ];
    await expect(store.keysWithAny('opinion-sources', 'com:off', ['book', 'other'], paths)).resolves.toEqual(new Set(['book']));
    expect(statement().sql).toMatch(/^select "key" from /);
    expect(statement().sql).toContain(
      '("discover_provider_cache"."payload"::jsonb #> $5::text[]) is not null or ("discover_provider_cache"."payload"::jsonb #> $6::text[]) is not null',
    );
    expect(statement().params).toEqual(['opinion-sources', 'com:off', 'book', 'other', '{audible,helpful,0}', '{audible,critical,0}']);
    await expect(store.keysWithAny('opinion-sources', 'com:off', [], paths)).resolves.toEqual(new Set());
    expect(query).toHaveBeenCalledOnce();
  });

  it('binds the list and text field names when looking up long text', async () => {
    const { store, statement, query } = setup();
    const fields = { list: "items' title", field: 'body text', minLength: 80 };
    query.mockResolvedValueOnce({ rows: [['book']] });

    await expect(store.keysWithLongText('feel', 'source', ['book', 'other'], fields)).resolves.toEqual(new Set(['book']));
    const { sql, params } = statement();
    expect(sql).toMatch(/^select "key" from /);
    expect(sql).toContain('case when jsonb_typeof("discover_provider_cache"."payload"::jsonb -> $6::text) = \'array\'');
    expect(sql).toContain("jsonb_typeof(item.value -> $8::text) = 'string'");
    expect(sql).toContain('regexp_count((item.value ->> $14::text) collate "C", $15)');
    expect(sql).not.toContain(fields.list);
    expect(sql).not.toContain(fields.field);
    expect(params).toEqual([
      'feel',
      'source',
      'book',
      'other',
      expect.any(String),
      fields.list,
      fields.list,
      fields.field,
      fields.field,
      80,
      fields.field,
      80,
      fields.field,
      fields.field,
      '[\u{10000}-\u{10ffff}]',
      80,
    ]);
    await expect(store.keysWithLongText('feel', 'source', [], fields)).resolves.toEqual(new Set());
    expect(query).toHaveBeenCalledOnce();
  });

  it('reads and writes the reader titles together', async () => {
    vi.useFakeTimers({ now: at });
    try {
      const { store, statement, query } = setup();
      await expect(store.getMany('titles', 'com', [])).resolves.toEqual(new Map());
      await store.setMany('titles', 'com', new Map());
      expect(query).not.toHaveBeenCalled();

      const age = (ms: number) => new Date(at.getTime() - ms).toISOString();
      query.mockResolvedValueOnce({ rows: ['null', '[1]'].map((payload, i) => [`key ${i}`, payload, age(DAY - 1)]) });
      await expect(store.getMany('titles', 'com', ['key 0', 'key 1', 'key 2'])).resolves.toEqual(
        new Map<string, unknown>([
          ['key 0', null],
          ['key 1', [1]],
        ]),
      );
      expect(statement().params.slice(0, 5)).toEqual(['titles', 'com', 'key 0', 'key 1', 'key 2']);
      await store.setMany(
        'titles',
        'com',
        new Map([
          ['key 0', 1],
          ['key 1', 2],
        ]),
      );
      expect(statement(1).params).toEqual(['titles', 'com', 'key 0', '1', age(0), 'titles', 'com', 'key 1', '2', age(0)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('upserts JSON text for a cache lookup and purges only older entries of kinds not kept until replaced', async () => {
    const { store, statement } = setup();
    await store.set('similar', 'com', 'asin', { title: 'A\u0000B' });
    expect(statement().sql).toMatch(/on conflict \("kind","domain","key"\) do update set "payload" = .*"fetched_at" = /);
    expect(statement().params.slice(0, 4)).toEqual(['similar', 'com', 'asin', '{"title":"A\\u0000B"}']);
    await store.purgeCache(at);
    expect(statement(1)).toEqual({
      sql: 'delete from "discover_provider_cache" where ("discover_provider_cache"."fetched_at" < $1 and "discover_provider_cache"."kind" not in ($2, $3, $4, $5, $6, $7, $8, $9) and ("discover_provider_cache"."kind" <> $10 or "discover_provider_cache"."payload" = $11))',
      params: [
        at.toISOString(),
        'opinion-sources',
        'opinion-summary',
        'opinion-sentiment',
        'npr-writeup',
        'npr-year',
        'feel',
        'todays-pick',
        'web-lists',
        'titles',
        'null',
      ],
    });
  });

  it('reads state and decodes only the stored sections for the requested user', async () => {
    const { store, statement, query } = setup();
    await expect(store.getState(42)).resolves.toBeNull();
    query.mockResolvedValueOnce({ rows: [[42, 'ready', JSON.stringify(sections), null, at.toISOString(), at.toISOString(), null, null]] });
    await expect(store.getState(42)).resolves.toEqual({
      userId: 42,
      state: 'ready',
      sections,
      summary: null,
      generatedAt: at,
      attemptedAt: at,
      dueAt: null,
      lastViewedAt: null,
    });
    expect(statement().sql).toContain('where "discover_user_state"."user_id" = $1');
    expect(statement().params).toEqual([42]);
  });

  it('leaves stand-in listings out of picks built before they were recognized', async () => {
    const { store, query } = setup();
    const [section] = sections;
    const kept = { ...unmatchedItem({ title: 'Kept', authors: ['A'] }, { kind: 'list', listTitle: 'L', otherListCount: 0 }), year: 2020 };
    const saved = [
      { ...section, items: [{ ...kept, year: 2200, coverUrl: null }, kept, { ...kept, year: 2200, coverUrl: 'https://covers.test/a.jpg' }] },
      { ...section, items: [{ ...kept, year: 2200, coverUrl: null }] },
    ];
    query.mockResolvedValueOnce({ rows: [[42, 'ready', JSON.stringify(saved), null, at.toISOString(), at.toISOString(), null, null]] });
    expect((await store.getState(42))?.sections).toEqual([
      { ...section, items: [kept, { ...kept, year: null, coverUrl: 'https://covers.test/a.jpg' }] },
    ]);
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
    expect(params.slice(0, 6)).toEqual([42, 'ready', JSON.stringify(sections), at.toISOString(), at.toISOString(), '2026-12-19T12:00:00.000Z']);
    expect(sql).toContain('on conflict ("user_id") do update');
    expect(sql).toMatch(/"discover_user_state"\."due_at" > \$\d+::timestamptz/);
    expect(params).toContain(startedAt.toISOString());
    expect(sql).toMatch(/"due_at" is distinct from "discover_user_state"\."attempted_at" \+ make_interval/);
    expect(sql).toContain('least("discover_user_state"."due_at", excluded.due_at)');
    expect(sql).toContain('else excluded.due_at');
    expect(sql).not.toMatch(/"last_viewed_at" =/);
  });

  it('keeps saved sections and their time, for as long as they may be shown, when a build got no answers', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'ready', sections: [], picks: [], seeds: [], noAnswers: true }, startedAt, at);
    const { sql, params } = statement();
    const keep = /case when "discover_user_state"\."sections" <> '\[\]' and "discover_user_state"\."generated_at" > \$\d+::timestamptz then/.source;
    const kept = (column: string) => `"${column}" = ${keep} "discover_user_state"\\."${column}" else excluded\\.${column} end`;
    expect(sql).toMatch(new RegExp(kept('sections')));
    expect(sql).toMatch(new RegExp(kept('generated_at')));
    expect(params).toContain(new Date(at.getTime() - 30 * DAY).toISOString());
    expect(params.slice(0, 6)).toEqual([42, 'ready', '[]', at.toISOString(), at.toISOString(), '2026-12-19T12:00:00.000Z']);
  });

  it('keeps the saved summary with the saved sections when a build got no answers', async () => {
    const { store, statement } = setup();
    const summary = { weights: {}, events: [] };
    await store.saveBuild(42, { state: 'ready', sections: [], picks: [], seeds: [], noAnswers: true, summary }, startedAt, at);
    const keep = /case when "discover_user_state"\."sections" <> '\[\]' and "discover_user_state"\."generated_at" > \$\d+::timestamptz then/.source;
    expect(statement().sql).toMatch(new RegExp(`"summary" = ${keep} "discover_user_state"\\."summary" else excluded\\.summary end`));
  });

  it('does not keep a saved page made by taste for a build with no answers made while off', async () => {
    const { store, statement } = setup();
    const sections = [{ id: 'genre:fantasy', items: [] }] as unknown as BuiltSection[];
    await store.saveBuild(42, { state: 'ready', sections, picks: [], seeds: [], noAnswers: true, replacesTastePage: true }, startedAt, at);
    const { sql, params } = statement();
    expect(sql).toMatch(/"sections" = case when .*"discover_user_state"\."sections" !~ \$\d+ then/);
    const mark = new RegExp(params.find((param) => typeof param === 'string' && param.includes('latelyTaste')) as string);
    for (const id of ['taste:east', 'taste-highly', 'outside-usual', 'taste-lately']) expect(JSON.stringify([{ id, items: [] }])).toMatch(mark);
    expect(JSON.stringify([{ id: 'for-you', items: [{ latelyTaste: 0 }] }])).toMatch(mark);
    expect(JSON.stringify([{ id: 'for-you', items: [{ title: 'Of "id":"taste: and latelyTaste":' }] }])).not.toMatch(mark);
  });

  it('keeps a page made by taste over an empty one, and tries again after the wait for a failure', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'ready', sections: [], picks: [], seeds: [], noAnswers: true, replacesTastePage: true }, startedAt, at);
    const { sql, params } = statement();
    expect(sql).not.toContain('!~');
    expect(sql).toMatch(
      /case when "discover_user_state"\."sections" <> '\[\]' and .* "discover_user_state"\."sections" ~ \$\d+ then \$\d+::timestamptz else excluded\.due_at end/,
    );
    expect(params).toContain(new Date(at.getTime() + DISCOVER_RETRY_MS).toISOString());
  });

  it('asks for a build without cutting short a claim or a wait after a failure', async () => {
    const { store, statement } = setup();
    await store.requestBuild(42, at);
    expect(statement().sql).toBe(
      'update "discover_user_state" set "due_at" = $1 where ("discover_user_state"."user_id" = $2 and ("discover_user_state"."due_at" is null or "discover_user_state"."due_at" > $3) and ("discover_user_state"."due_at" between "discover_user_state"."attempted_at" and "discover_user_state"."attempted_at" + make_interval(secs => $4)) is not true) returning "user_id"',
    );
    // A claim holds a row for 60 minutes, and a user deferred at its end waits up to 65 more.
    expect(statement().params).toEqual([at.toISOString(), 42, at.toISOString(), 125 * 60]);
  });

  it('tells whether the build was asked for', async () => {
    const { store, query } = setup();
    await expect(store.requestBuild(42, at)).resolves.toBe(false);
    query.mockResolvedValueOnce({ rows: [[42]] });
    await expect(store.requestBuild(42, at)).resolves.toBe(true);
  });

  it('preserves the last build when the source is off', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'source_off' }, startedAt, at);
    const { sql, params } = statement();
    expect(params.slice(0, 6)).toEqual([42, 'source_off', null, null, at.toISOString(), '2026-12-19T12:00:00.000Z']);
    const update = sql.split('do update set ')[1];
    expect(update).toMatch(/^"state" = .*"attempted_at" = .*"due_at" = /);
    expect(update).not.toMatch(/"(sections|generated_at|last_viewed_at)" =/);
  });

  it('saves needs_seeds without sections', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'needs_seeds' }, startedAt, at);
    expect(statement().params.slice(0, 3)).toEqual([42, 'needs_seeds', null]);
  });

  it('clears the learned summary of the last ready build when a build needs seeds', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'needs_seeds' }, startedAt, at);
    const { sql, params } = statement();
    const update = sql.split('do update set ')[1];
    const summary = /"summary" = \$(\d+)/.exec(update);
    expect(summary).not.toBeNull();
    expect(params[Number(summary![1]) - 1]).toBeNull();
  });

  it('leaves the learned summary alone when a ready build has none', async () => {
    const { store, statement } = setup();
    await store.saveBuild(42, { state: 'ready', sections, picks: [], seeds: [] }, startedAt, at);
    expect(statement().sql.split('do update set ')[1]).not.toContain('"summary" =');
  });

  it('marks existing rows due only if the new time is earlier', async () => {
    const { store, statement } = setup();
    await store.markDue(42, at);
    expect(statement().sql).toMatch(/^update "discover_user_state" .*"user_id" = .*"due_at" is null or .*"due_at" > /);
    expect(statement().params).toEqual([at.toISOString(), 42, at.toISOString()]);
  });

  it('advances all saved Discover rows in one update without postponing users already due', async () => {
    const { store, query, statement } = setup();
    await store.markAllDue(at);
    expect(query).toHaveBeenCalledOnce();
    expect(statement().sql).toMatch(
      /^update "discover_user_state" set "due_at" = .* where \(.*"due_at" > .* between .*"attempted_at" .* is not true\)/,
    );
    expect(statement().sql).not.toContain('is null');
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

  it('saves a like once per user and work, keeping its series and Audible ID when omitted later', async () => {
    const { store, statement } = setup();
    const work = { workKey: 'work-one', title: 'A book', authors: ['An Author'], seriesName: null, audibleId: 'B08G9PRS1K' };
    await store.addLike(42, work);
    expect(statement().sql).toContain('insert into "discover_likes"');
    expect(statement().sql).toContain('on conflict ("user_id","work_key") do update set "series_name" = coalesce(excluded.series_name');
    expect(statement().sql).toContain('"audible_id" = coalesce(excluded.audible_id');
    expect(statement().params).toEqual(expect.arrayContaining([42, 'work-one', 'A book', JSON.stringify(['An Author']), 'B08G9PRS1K']));
  });

  it("lists a user's likes newest first, optionally capped, and removes one for that user only", async () => {
    const { store, query, statement } = setup();
    const createdAt = new Date('2026-12-10T00:00:00Z');
    query.mockResolvedValueOnce({ rows: [['work-one', 'A book', ['An Author'], null, 'B08G9PRS1K', createdAt.toISOString()]] });
    await expect(store.likes(42)).resolves.toEqual([
      { workKey: 'work-one', title: 'A book', authors: ['An Author'], seriesName: null, audibleId: 'B08G9PRS1K', createdAt },
    ]);
    expect(statement().sql).toContain(
      'where "discover_likes"."user_id" = $1 order by "discover_likes"."created_at" desc, "discover_likes"."work_key"',
    );
    expect(statement().sql).not.toContain('limit');
    expect(statement().params).toEqual([42]);

    await store.likes(42, 10);
    expect(statement(1).sql).toMatch(/limit \$2$/);
    expect(statement(1).params).toEqual([42, 10]);

    await store.removeLike(43, 'work-one');
    expect(statement(2).sql).toContain('delete from "discover_likes" where ("discover_likes"."user_id" = $1 and "discover_likes"."work_key" = $2)');
    expect(statement(2).params).toEqual([43, 'work-one']);
  });

  it('scopes dismissal reads to the user', async () => {
    const { store, query, statement } = setup();
    query.mockResolvedValueOnce({ rows: [['work-one', 'A book', ['An Author'], null, at.toISOString()]] });
    await expect(store.dismissals(42)).resolves.toEqual([
      { workKey: 'work-one', title: 'A book', authors: ['An Author'], seriesName: null, createdAt: at },
    ]);
    await expect(store.dismissals(43)).resolves.toEqual([]);
    expect(statement().sql).toContain('where "discover_dismissals"."user_id" = $1');
    expect(statement().params).toEqual([42]);
    expect(statement(1).sql).toBe(statement().sql);
    expect(statement(1).params).toEqual([43]);

    await expect(store.dismissals(42, at)).resolves.toEqual([]);
    expect(statement(2).sql).toContain('where ("discover_dismissals"."user_id" = $1 and "discover_dismissals"."created_at" < $2)');
    expect(statement(2).params).toEqual([42, at.toISOString()]);
  });
});
