import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { AbsorbSettingsSyncRepository } from './absorb-settings-sync.repository';

describe('AbsorbSettingsSyncRepository', () => {
  let repository: AbsorbSettingsSyncRepository;
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[][]; rowCount?: number }>>();

  beforeEach(async () => {
    query.mockReset().mockResolvedValue({ rows: [], rowCount: 1 });
    const db = drizzle({ client: { query } as never, schema });
    const module = await Test.createTestingModule({
      providers: [AbsorbSettingsSyncRepository, { provide: DB, useValue: db }],
    }).compile();
    repository = module.get(AbsorbSettingsSyncRepository);
  });

  afterEach(() => vi.useRealTimers());

  it('writes the latest copy, inserts device metadata and prunes only the user history in the same transaction', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    const settings = { device: { name: `  ${'📱'.repeat(101)}  `, platform: '  iOS  ' }, appVersion: '2.1', theme: 'dark' };
    const json = JSON.stringify(settings);
    const bytes = Buffer.byteLength(json);
    query.mockImplementation(({ text }) =>
      Promise.resolve({
        rows: text.startsWith('select "id", "created_at", "bytes"')
          ? [
              [42, '2026-12-10T12:00:00.000Z', bytes],
              [8, '2026-10-01T12:00:00.000Z', 20],
            ]
          : [],
      }),
    );

    await expect(repository.saveVersion(9, settings)).resolves.toEqual({ bytes, pruned: 1 });

    const calls = query.mock.calls;
    expect(calls.map(([{ text }]) => text)).toEqual([
      'begin',
      expect.stringContaining('pg_advisory_xact_lock_shared'),
      expect.stringContaining('for no key update'),
      expect.stringContaining('insert into "user_preferences"'),
      expect.stringContaining('insert into "absorb_settings_versions"'),
      expect.stringContaining('where "absorb_settings_versions"."user_id" = $1'),
      expect.stringContaining('where ("absorb_settings_versions"."user_id" = $1 and "absorb_settings_versions"."id" in ($2))'),
      'commit',
    ]);
    expect(calls[3]?.[1]).toEqual(expect.arrayContaining([9, 'absorb_settings', json]));
    expect(calls[4]?.[1]).toEqual([9, json, '📱'.repeat(100), 'iOS', '2.1', bytes, '2026-12-10T12:00:00.000Z']);
    expect(calls[5]?.[1]).toEqual([9]);
    expect(calls[6]?.[1]).toEqual([9, 8]);
  });

  it('stores null metadata for a non-string device name, a blank platform or a non-string app version', async () => {
    await repository.saveVersion(9, { device: { name: { label: 'Phone' }, platform: '  ' }, appVersion: 3 });
    expect(query.mock.calls[4]?.[1].slice(2, 5)).toEqual([null, null, null]);
  });

  it('rolls back the latest copy if saving history fails', async () => {
    query.mockImplementation(({ text }) => {
      if (text.startsWith('insert into "absorb_settings_versions"')) return Promise.reject(new Error('db down'));
      return Promise.resolve({ rows: [] });
    });

    await expect(repository.saveVersion(9, { appVersion: '2.1' })).rejects.toThrow();
    expect(query.mock.calls.at(-1)?.[0].text).toBe('rollback');
  });

  it('scopes both reads to the caller and sorts metadata newest first', async () => {
    const list = repository.listVersions(9).toSQL();
    expect(list.sql).toContain('where "absorb_settings_versions"."user_id" = $1');
    expect(list.sql).toContain('order by "absorb_settings_versions"."created_at" desc, "absorb_settings_versions"."id" desc');
    expect(list.sql).not.toContain('"settings"');
    expect(list.params).toEqual([9]);

    await expect(repository.findVersion(7, 42)).resolves.toBeUndefined();
    const [[{ text }, params]] = query.mock.calls;
    expect(text).toContain('where ("absorb_settings_versions"."user_id" = $1 and "absorb_settings_versions"."id" = $2)');
    expect(params).toEqual([7, 42]);
  });

  it('deletes one version of the caller under the history lock, but never the newest', async () => {
    query.mockImplementation(({ text }) => Promise.resolve({ rows: text.startsWith('select "id" from "absorb') ? [[42]] : [], rowCount: 1 }));

    await expect(repository.deleteVersion(9, 42)).resolves.toBe('latest');
    expect(query.mock.calls.some(([{ text }]) => text.startsWith('delete'))).toBe(false);

    query.mockClear();
    await expect(repository.deleteVersion(9, 8)).resolves.toBe('deleted');
    expect(query.mock.calls.map(([{ text }]) => text)).toEqual([
      'begin',
      expect.stringContaining('pg_advisory_xact_lock_shared'),
      expect.stringContaining('for no key update'),
      expect.stringContaining('order by "absorb_settings_versions"."id" desc limit'),
      'delete from "absorb_settings_versions" where ("absorb_settings_versions"."user_id" = $1 and "absorb_settings_versions"."id" = $2)',
      'commit',
    ]);
    expect(query.mock.calls[4]?.[1]).toEqual([9, 8]);
  });

  it('reports a version the caller does not have', async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(repository.deleteVersion(9, 8)).resolves.toBe('missing');
  });

  it('aggregates history per user and keeps users who only have a latest copy', () => {
    const history = repository.listStored().toSQL();
    expect(history.sql).toContain('left join lateral');
    expect(history.sql).toContain('count(*) over ()::int');
    expect(history.sql).toContain('sum("bytes") over ()::int');
    expect(history.sql).toContain('where "absorb_settings_versions"."user_id" = "user_preferences"."user_id"');
    expect(history.sql).toContain('order by "absorb_settings_versions"."created_at" desc, "absorb_settings_versions"."id" desc limit');
    expect(history.sql).toContain('coalesce("versions", 0)');
    expect(history.sql).toContain('coalesce("total_bytes", 0)');
    expect(history.sql).toContain('"history"."device_name"');
  });

  it('purges a single user from both stores and leaves other preference categories alone', async () => {
    await expect(repository.deleteForUser(9)).resolves.toBe(1);
    expect(query.mock.calls.slice(3, 5)).toEqual([
      [expect.objectContaining({ text: 'delete from "absorb_settings_versions" where "absorb_settings_versions"."user_id" = $1' }), [9]],
      [expect.objectContaining({ text: expect.stringContaining('"user_preferences"."category" = $2') }), [9, 'absorb_settings']],
    ]);
  });

  it('purges all versions and only Absorb latest copies in the same transaction', async () => {
    await expect(repository.deleteAll()).resolves.toBe(1);
    expect(query.mock.calls.map(([{ text }]) => text)).toEqual([
      'begin',
      expect.stringContaining('pg_advisory_xact_lock('),
      'delete from "absorb_settings_versions"',
      'delete from "user_preferences" where "user_preferences"."category" = $1',
      'commit',
    ]);
    expect(query.mock.calls[3]?.[1]).toEqual(['absorb_settings']);
  });
});
