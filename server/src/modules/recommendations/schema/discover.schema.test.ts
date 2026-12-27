import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { DISCOVER_SCHEMA_SQL } from './discover-schema';
import {
  discoverAwards,
  discoverAwardYears,
  discoverBrowseSettings,
  discoverDismissals,
  discoverExposures,
  discoverLatestOpens,
  discoverSavedBooks,
  discoverSavedLists,
  discoverLatestSeen,
  discoverLatestState,
  discoverLikes,
  discoverListBudget,
  discoverLists,
  discoverProviderCache,
  discoverRedditReads,
  discoverUserState,
} from './discover.schema';

const tables = [
  discoverProviderCache,
  discoverRedditReads,
  discoverUserState,
  discoverDismissals,
  discoverAwards,
  discoverBrowseSettings,
  discoverAwardYears,
  discoverLists,
  discoverListBudget,
  discoverExposures,
  discoverLikes,
  discoverLatestSeen,
  discoverLatestState,
  discoverLatestOpens,
  discoverSavedBooks,
  discoverSavedLists,
];

describe('Discover schema', () => {
  it('keys browse settings by reader and defaults to all sources on with 20 rows', () => {
    expect(discoverBrowseSettings.userId.primary).toBe(true);
    expect(getTableConfig(discoverBrowseSettings).foreignKeys).toHaveLength(1);
    expect(DISCOVER_SCHEMA_SQL).toContain('"sources_off" text[] NOT NULL DEFAULT \'{}\'');
    expect(DISCOVER_SCHEMA_SQL).toContain('"awards_off" text[] NOT NULL DEFAULT \'{}\'');
    expect(DISCOVER_SCHEMA_SQL).toContain('"page_size" integer NOT NULL DEFAULT 20');
  });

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
    expect(getTableConfig(discoverAwardYears).primaryKeys[0].columns.map(({ name }) => name)).toEqual(['award_id', 'year']);
  });

  it('indexes pending historical years newest first', () => {
    const [index] = getTableConfig(discoverAwardYears).indexes;
    expect(index.config.columns.map((column) => 'name' in column && column.name)).toEqual(['year', 'award_id']);
    expect(DISCOVER_SCHEMA_SQL).toContain(
      `CREATE INDEX IF NOT EXISTS "${index.config.name}" ON "discover_award_years" ("year" DESC, "award_id") WHERE "next_attempt_at" IS NOT NULL;`,
    );
  });

  it('indexes the normalized ownership keys in a block that cannot stop startup', () => {
    const block = DISCOVER_SCHEMA_SQL.slice(DISCOVER_SCHEMA_SQL.indexOf('DO $$ BEGIN'));
    expect(block).toContain(`ON "book_metadata" ((upper(trim("audible_id"))))`);
    expect(block).toContain(`ON "book_metadata" ((regexp_replace("isbn13", '[^0-9]', '', 'g')))`);
    expect(block).toContain(`ON "authors" ((regexp_replace(lower(normalize("name", NFKD)), '[^[:alnum:]]', '', 'g')))`);
    expect(block).toMatch(/EXCEPTION WHEN OTHERS THEN\n {2}RAISE WARNING .+\nEND \$\$;\n$/);
  });

  it('indexes the due timestamp on both schema paths', () => {
    const [index] = getTableConfig(discoverUserState).indexes;
    expect(index.config.columns).toEqual([expect.objectContaining({ name: 'due_at' })]);
    expect(DISCOVER_SCHEMA_SQL).toContain(`CREATE INDEX IF NOT EXISTS "${index.config.name}" ON "discover_user_state" ("due_at");`);
  });
});
