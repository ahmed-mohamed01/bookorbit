import { index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { users } from '../../../db/schema';
import type { AwardId } from '../awards/award.config';
import type { BuildResult } from '../discover-builder.service';
import type { DiscoverCacheKind } from '../discover-cache';

export const discoverProviderCache = pgTable(
  'discover_provider_cache',
  {
    kind: text('kind').$type<DiscoverCacheKind>().notNull(),
    domain: text('domain').notNull(),
    key: text('key').notNull(),
    payload: text('payload').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.kind, table.domain, table.key] })],
);

export const discoverUserState = pgTable(
  'discover_user_state',
  {
    userId: integer('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: text('state').$type<BuildResult['state']>().notNull(),
    sections: text('sections'),
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
  },
  (table) => [index('discover_user_state_due_at_idx').on(table.dueAt)],
);

export const discoverDismissals = pgTable(
  'discover_dismissals',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workKey: text('work_key').notNull(),
    title: text('title').notNull(),
    authors: jsonb('authors').$type<string[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.workKey] })],
);

export const discoverAwards = pgTable('discover_awards', {
  awardId: text('award_id').$type<AwardId>().primaryKey(),
  year: integer('year'),
  items: text('items'),
  refreshedAt: timestamp('refreshed_at', { withTimezone: true }),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
});
