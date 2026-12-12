import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { DISCOVER_SCHEMA_SQL } from './discover-schema';
import { discoverAwards, discoverDismissals, discoverProviderCache, discoverUserState } from './discover.schema';

const tables = [discoverProviderCache, discoverUserState, discoverDismissals, discoverAwards];

describe('Discover schema', () => {
  it.each(tables)('matches SQL columns to the Drizzle declaration', (table) => {
    const config = getTableConfig(table);
    const definition = DISCOVER_SCHEMA_SQL.split(`CREATE TABLE IF NOT EXISTS "${config.name}" (\n`)[1].split('\n);')[0];
    expect([...definition.matchAll(/^ {2}"(\w+)"/gm)].map((column) => column[1])).toEqual(config.columns.map((column) => column.name));
    for (const column of config.columns) {
      const line = definition.split('\n').find((line) => line.trimStart().startsWith(`"${column.name}" `)) ?? '';
      expect(line).toContain(`"${column.name}" ${column.getSQLType()}`);
      expect(line.includes('NOT NULL') || line.includes('PRIMARY KEY')).toBe(column.notNull);
      expect(line.includes('DEFAULT')).toBe(column.hasDefault);
      if (column.primary) expect(line).toContain('PRIMARY KEY');
    }
    for (const key of config.primaryKeys) {
      expect(definition).toContain(`PRIMARY KEY (${key.columns.map(({ name }) => `"${name}"`).join(', ')})`);
    }
    for (const key of config.foreignKeys) {
      const { columns, foreignColumns } = key.reference();
      expect(columns.map(({ name }) => name)).toEqual(['user_id']);
      expect(foreignColumns.map(({ name }) => name)).toEqual(['id']);
      expect(key.onDelete).toBe('cascade');
      expect(definition).toContain('REFERENCES "public"."users"("id") ON DELETE CASCADE');
    }
  });

  it('keys the cache by lookup, state by user, dismissals by user and work, and awards by ID', () => {
    expect(getTableConfig(discoverProviderCache).primaryKeys[0].columns.map(({ name }) => name)).toEqual(['kind', 'domain', 'key']);
    expect(discoverUserState.userId.primary).toBe(true);
    expect(getTableConfig(discoverDismissals).primaryKeys[0].columns.map(({ name }) => name)).toEqual(['user_id', 'work_key']);
    expect(getTableConfig(discoverUserState).foreignKeys).toHaveLength(1);
    expect(getTableConfig(discoverDismissals).foreignKeys).toHaveLength(1);
    expect(getTableConfig(discoverProviderCache).foreignKeys).toHaveLength(0);
    expect(discoverAwards.awardId.primary).toBe(true);
  });

  it('indexes the due timestamp on both schema paths', () => {
    const [index] = getTableConfig(discoverUserState).indexes;
    expect(index.config.columns).toEqual([expect.objectContaining({ name: 'due_at' })]);
    expect(DISCOVER_SCHEMA_SQL).toContain(`CREATE INDEX IF NOT EXISTS "${index.config.name}" ON "discover_user_state" ("due_at");`);
  });
});
