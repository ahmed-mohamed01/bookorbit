import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { DISCOVER_LIKE_BUILD_DELAY_MS, REVIEWS_WAITING_BUILD_DELAY_MS } from '../discover.constants';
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
  discoverTastes,
  discoverMyReviewSettings,
  discoverMyReviews,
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
  discoverTastes,
  discoverMyReviewSettings,
  discoverMyReviews,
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
      if (table === discoverMyReviews) {
        expect(columns.map(({ name }) => name)).toEqual(['user_id', 'book_id']);
        expect(foreignColumns.map(({ name }) => name)).toEqual(['user_id', 'book_id']);
        expect(key.onDelete).toBe('cascade');
        expect(definition).toContain('REFERENCES "public"."user_book_notes"("user_id", "book_id") ON DELETE CASCADE');
        continue;
      }
      expect(columns.map(({ name }) => name)).toEqual(['user_id']);
      expect(foreignColumns.map(({ name }) => name)).toEqual(['id']);
      expect(key.onDelete).toBe('cascade');
      expect(definition).toContain('REFERENCES "public"."users"("id") ON DELETE CASCADE');
    }
  });

  it('removes extraction when a review is edited or cleared without deleting the note row', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain('DELETE FROM discover_my_reviews WHERE user_id = OLD.user_id AND book_id = OLD.book_id');
    expect(DISCOVER_SCHEMA_SQL).toContain('BEFORE UPDATE OF note, user_id, book_id ON user_book_notes');
    expect(DISCOVER_SCHEMA_SQL).toContain('OLD.note IS DISTINCT FROM NEW.note');
    expect(DISCOVER_SCHEMA_SQL).toContain('WHERE user_id = OLD.user_id AND (due_at IS NULL OR due_at > next_due)');
    expect(DISCOVER_SCHEMA_SQL).toContain('IF FOUND THEN\n    next_due := clock_timestamp() + CASE');
  });

  it('adds when the review switch was shown to an existing table, with nothing set for anyone', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain('ALTER TABLE "discover_my_review_settings" ADD COLUMN IF NOT EXISTS "shown_at" timestamp with time zone;');
    expect(DISCOVER_SCHEMA_SQL).not.toMatch(/UPDATE ("?)discover_my_review_settings/);
    expect(discoverMyReviewSettings.shownAt.notNull).toBe(false);
  });

  it('uses the shorter delay for blank, null or rekeyed notes', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain('WHEN OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.book_id IS DISTINCT FROM NEW.book_id');
    expect(DISCOVER_SCHEMA_SQL).toContain(
      `OR NEW.note IS NULL OR NEW.note ~ '^[[:space:]]*$' THEN interval '${DISCOVER_LIKE_BUILD_DELAY_MS} milliseconds'`,
    );
  });

  it('uses the waiting delay for edits to other text', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain(`ELSE interval '${REVIEWS_WAITING_BUILD_DELAY_MS} milliseconds'`);
  });

  it('uses the shorter delay and returns the old row on deletion', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain(`WHEN TG_OP = 'DELETE' THEN interval '${DISCOVER_LIKE_BUILD_DELAY_MS} milliseconds'`);
    expect(DISCOVER_SCHEMA_SQL).toContain("IF TG_OP = 'DELETE' THEN\n    RETURN OLD;");
  });

  it('runs the same function before a note row is deleted', () => {
    expect(DISCOVER_SCHEMA_SQL).toContain(
      'CREATE OR REPLACE TRIGGER discover_my_review_deleted BEFORE DELETE ON user_book_notes\n' +
        'FOR EACH ROW EXECUTE FUNCTION discover_my_review_changed();\n--> statement-breakpoint',
    );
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
