import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, real, serial, text, timestamp, unique, varchar } from 'drizzle-orm/pg-core';

import type { AudiobookshelfPathMapping } from '@bookorbit/types';

import { books } from '../../../db/schema/books';
import { users } from '../../../db/schema/auth';

export const audiobookshelfUserSettings = pgTable('audiobookshelf_user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  serverUrl: varchar('server_url', { length: 2048 }).notNull(),
  apiToken: varchar('api_token', { length: 2048 }).notNull(),
  enabled: boolean('enabled').notNull().default(true),
  syncStatus: boolean('sync_status').notNull().default(true),
  syncPosition: boolean('sync_position').notNull().default(true),
  pushPosition: boolean('push_position').notNull().default(false),
  syncSessions: boolean('sync_sessions').notNull().default(true),
  excludedLibraryIds: text('excluded_library_ids')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  pathMappings: jsonb('path_mappings').$type<AudiobookshelfPathMapping[]>().notNull().default([]),
  staleCount: integer('stale_count').notNull().default(0),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  lastSyncError: text('last_sync_error'),
  lastSessionWatermark: bigint('last_session_watermark', { mode: 'number' }),
  sessionBackfillCursorPage: integer('session_backfill_cursor_page'),
  sessionBackfillMaxUpdated: bigint('session_backfill_max_updated', { mode: 'number' }),
  // Set when Audiobookshelf refuses the token; automatic sync waits until it is replaced or works again.
  tokenRejectedAt: timestamp('token_rejected_at', { withTimezone: true }),
  initialReconcileCompletedAt: timestamp('initial_reconcile_completed_at', { withTimezone: true }),
  // How the last full, reconcile or poll run ended, for the Jobs area. The 30s hot tier never writes these.
  lastRunFinishedAt: timestamp('last_run_finished_at', { withTimezone: true }),
  lastRunKind: varchar('last_run_kind', { length: 16 }),
  lastRunError: text('last_run_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export const audiobookshelfBookState = pgTable(
  'audiobookshelf_book_state',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    absLibraryItemId: varchar('abs_library_item_id', { length: 255 }).notNull(),
    absTitle: varchar('abs_title', { length: 1000 }),
    absAuthorName: varchar('abs_author_name', { length: 1000 }),
    absSeriesName: varchar('abs_series_name', { length: 1000 }),
    absLibraryName: varchar('abs_library_name', { length: 500 }),
    absPath: text('abs_path'),
    absLibraryId: varchar('abs_library_id', { length: 255 }),
    bookId: integer('book_id').references(() => books.id, { onDelete: 'cascade' }),
    matchMethod: varchar('match_method', { length: 20 }),
    matchConfidence: real('match_confidence'),
    needsReview: boolean('needs_review').notNull().default(false),
    matchError: text('match_error'),
    lastMatchAttemptAt: timestamp('last_match_attempt_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastSyncedAbsUpdate: bigint('last_synced_abs_update', { mode: 'number' }),
    lastSyncedPositionAbsUpdate: bigint('last_synced_position_abs_update', { mode: 'number' }),
    lastSyncedProgressAt: timestamp('last_synced_progress_at', { withTimezone: true }),
    pushPendingAt: timestamp('push_pending_at', { withTimezone: true }),
    // Audiobookshelf activity up to this time (epoch ms) belongs to a finish or read its reader took back.
    readUndoneAt: bigint('read_undone_at', { mode: 'number' }),
    syncError: text('sync_error'),
    syncExcluded: boolean('sync_excluded').notNull().default(false),
    // Turned on by itself: what syncs while the account does not sync every matched book.
    syncIncluded: boolean('sync_included').notNull().default(false),
    // Its older sessions and unsent position still have to be synced: no run goes back for them by itself.
    catchUpPending: boolean('catch_up_pending').notNull().default(false),
    manualUnlinked: boolean('manual_unlinked').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    unique('audiobookshelf_book_state_user_item_uidx').on(t.userId, t.absLibraryItemId),
    index('audiobookshelf_book_state_user_book_idx').on(t.userId, t.bookId),
    index('audiobookshelf_book_state_user_push_pending_idx')
      .on(t.userId, t.pushPendingAt)
      .where(sql`${t.pushPendingAt} is not null`),
  ],
);

export type AudiobookshelfUserSetting = typeof audiobookshelfUserSettings.$inferSelect;
export type NewAudiobookshelfUserSetting = typeof audiobookshelfUserSettings.$inferInsert;
export type AudiobookshelfBookState = typeof audiobookshelfBookState.$inferSelect;
export type NewAudiobookshelfBookState = typeof audiobookshelfBookState.$inferInsert;
