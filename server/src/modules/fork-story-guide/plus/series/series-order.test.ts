import { gzipSync } from 'node:zlib';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { SeriesStateRepository } from './series-state.repository';
import { SeriesStateService } from './series-state.service';
import type { ClosingState } from './series-state';

const dialect = new PgDialect();
const state = (position: number): ClosingState => ({
  v: 1,
  lineage: [position === 1 ? 'first' : position === 2 ? 'second' : 'third'],
  volume: { seriesId: 7, position, index: String(position), role: 'main', prev: null },
  ledger: [],
  cards: {},
  events: [],
});
const bytes = (value: unknown) => gzipSync(JSON.stringify(value));
const current = { key: 'third', bookId: 3 };
const first = { key: 'first', position: 1, role: 'main', artifact: 'one', saved: 'one' };
const second = { key: 'second', position: 2, role: 'main', artifact: 'two', saved: 'two' };
const side = { key: 'side', position: 2.5, role: 'side', artifact: 'half', saved: 'half' };
const stale = { key: 'stale', position: 2, role: 'main', artifact: 'changed', saved: 'old' };

it('invariant 2: a decimal build is never asked for a seed and leaves the seed for book 3 identical', async () => {
  let built = [first, second, stale];
  const db = {
    select: () => ({
      from: () => ({
        where: (query: SQL) => {
          const [id] = dialect.sqlToQuery(query).params;
          return [{ seriesId: 7, seriesIndex: id === 3 ? '3' : '2.5', seriesUnit: 'volume' }];
        },
      }),
    }),
    execute: vi.fn((query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query);
      expect(sql).toContain("ss.role = 'main'");
      expect(sql).toContain("m.series_index ~ '^[0-9]+$'");
      expect(sql).toContain('a.sha256 = ss.artifact_sha256');
      expect(params).toEqual(['story-guides', 7, 3, 'third', 'third']);
      const last = built.filter(({ role, artifact, saved }) => role === 'main' && artifact === saved).at(-1)!;
      return { rows: [{ subject_key: last.key, closing: bytes(state(last.position)) }] };
    }),
  };
  const service = new SeriesStateService(new SeriesStateRepository(db as never));
  const before = await service.resolve(current);
  expect(before.seed).toEqual(state(2));
  built = [...built, side];
  expect(await service.resolve(current)).toEqual(before);
  expect(await service.resolve({ key: 'side', bookId: 25 })).toEqual({
    volume: { seriesId: 7, position: 2.5, index: '2.5', role: 'side', prev: null },
  });
  expect(db.execute).toHaveBeenCalledTimes(2);
});

it('invariant 1: publishing writes only the state for the artifact of this job', async () => {
  const artifactRows = new Map([
    ['first', { sha256: 'sha-first', job: 'build-first' }],
    ['second', { sha256: 'sha-second', job: 'build-second' }],
    ['third', { sha256: 'sha-third', job: 'build-third' }],
  ]);
  const artifactsBefore = structuredClone(artifactRows);
  const stateRows = new Map([
    ['first', 'sha-first'],
    ['second', 'sha-second'],
  ]);
  const closing = { ...state(3), volume: { ...state(3).volume, prev: 'second' } };
  const stored = {
    lineage: closing.lineage,
    volume: closing.volume,
    size: Buffer.byteLength(JSON.stringify(closing)),
    compressed: bytes(closing).toString('base64'),
  };
  const tx = {
    select: vi
      .fn()
      .mockImplementationOnce(() => ({
        from: () => ({
          where: (query: SQL) => {
            const { params } = dialect.sqlToQuery(query);
            expect(params).toEqual(['story-guides', 'build-third']);
            return {
              limit: () => ({
                for: () => [...artifactRows].filter(([, { job }]) => job === params[1]).map(([subjectKey, row]) => ({ subjectKey, ...row })),
              }),
            };
          },
        }),
      }))
      .mockImplementationOnce(() => ({
        from: () => ({
          where: (query: SQL) => {
            expect(dialect.sqlToQuery(query).params).toEqual(['story-guides', 'third', 'build-third', 'closing', 'book']);
            return { limit: () => [{ result: stored }] };
          },
        }),
      })),
    execute: vi.fn((query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query);
      expect(sql).toContain('INSERT INTO fork_story_guide_series_state');
      expect(sql).toContain('ON CONFLICT (subject_key) DO UPDATE');
      expect(params).toEqual(['third', 'sha-third', 7, 3, 'main', 'second', bytes(closing), stored.size, closing.lineage]);
      stateRows.set(params[0] as string, params[1] as string);
    }),
  };
  const db = { transaction: (run: (arg: typeof tx) => Promise<boolean>) => run(tx) };
  const service = new SeriesStateService(new SeriesStateRepository(db as never));
  await service.record({ id: 'build-third', feature: 'story-guides', status: 'completed' });
  expect(artifactRows).toEqual(artifactsBefore);
  expect(stateRows).toEqual(
    new Map([
      ['first', 'sha-first'],
      ['second', 'sha-second'],
      ['third', 'sha-third'],
    ]),
  );
  expect(tx.execute).toHaveBeenCalledOnce();
});

it('skips a nearer seed whose chain contains the current text', async () => {
  const candidates = [
    { subject_key: 'near', closing: bytes({ ...state(2), lineage: ['third', 'near'] }), lineage: ['third', 'near'] },
    { subject_key: 'first', closing: bytes({ ...state(1), lineage: ['first'] }), lineage: ['first'] },
  ];
  const db = {
    execute: vi.fn((query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query);
      const eligible = sql.includes('ANY(ss.lineage)') ? candidates.filter(({ lineage }) => !lineage.includes(String(params.at(-1)))) : candidates;
      return { rows: eligible.slice(0, 1) };
    }),
  };
  const repo = new SeriesStateRepository(db as never);
  expect(await repo.nearest(7, 3, 'third')).toMatchObject({ subjectKey: 'first', state: { lineage: ['first'] } });
});
