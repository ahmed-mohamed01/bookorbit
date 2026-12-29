import { sql } from 'drizzle-orm';
import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { userBookNotes, users } from '../../../db/schema';
import type { WebArticle } from '../web/web-article';
import type { AwardBookDetail, AwardCatalogBook } from '../awards/award-year';
import type { AwardBook } from '../awards/award-parser';
import type { AwardId } from '../awards/award.config';
import type { DiscoverItem, DiscoverLane, DiscoverLatestCard, DiscoverWebArticle } from '@bookorbit/types';
import type { LearnedEvent } from '../discover-learning.repository';
import type { ListDetail } from '../lists/list-store.repository';
import type { GoodreadsBudgetState } from '../lists/goodreads-budget';
import type { ListBook, ListLane, ListSource } from '../lists/list-book';
import type { BuildResult } from '../discover-builder.service';
import type { DiscoverCacheKind } from '../discover-cache';
import type { LatestStoredCard } from '../latest/latest-cards';
import type { TierLetter } from '../tiers/tier-data';
import type { StoredTastes } from '../tastes/taste-store.repository';
import type { ReviewExtraction } from '../my-reviews/my-review-prompt';
import type { MatchModel } from '../tastes/taste-settings.service';
import type { TasteFit } from '../latest/taste-fit';

export const discoverTierImport = pgTable('discover_tier_import', {
  singleton: boolean('singleton').primaryKey(),
  version: uuid('version').notNull(),
  uploaded: boolean('uploaded').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull(),
  series: integer('series').notNull(),
  lists: integer('lists').notNull(),
  ratings: integer('ratings').notNull(),
});

export const discoverTierSeries = pgTable('discover_tier_series', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  author: text('author').notNull(),
  slug: text('slug').notNull(),
});

export const discoverTierRatings = pgTable(
  'discover_tier_ratings',
  {
    listNumber: integer('list_number').notNull(),
    seriesId: text('series_id')
      .notNull()
      .references(() => discoverTierSeries.id),
    letter: text('letter').$type<TierLetter>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.listNumber, table.seriesId] })],
);

export const discoverRedditReads = pgTable('discover_reddit_reads', {
  month: text('month').primaryKey(),
  reads: integer('reads').notNull().default(0),
  stoppedReason: text('stopped_reason').$type<'credit'>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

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
    summary: jsonb('summary').$type<{ weights: Partial<Record<DiscoverLane, number>>; events: LearnedEvent[]; fit?: TasteFit }>(),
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
    seriesName: text('series_name'),
    coverUrl: text('cover_url'),
    upstreamHash: text('upstream_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.workKey] }),
    index('discover_dismissals_user_hash_idx').on(table.userId, table.upstreamHash),
  ],
);

/** Books a reader marked "more like this": each seeds the next build and lifts its author a little. */
export const discoverLikes = pgTable(
  'discover_likes',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workKey: text('work_key').notNull(),
    title: text('title').notNull(),
    authors: jsonb('authors').$type<string[]>().notNull(),
    seriesName: text('series_name'),
    audibleId: text('audible_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.workKey] })],
);

export const discoverBrowseSettings = pgTable('discover_browse_settings', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  sourcesOff: text('sources_off')
    .array()
    .notNull()
    .default(sql`'{}'`),
  awardsOff: text('awards_off')
    .array()
    .notNull()
    .default(sql`'{}'`),
  pageSize: integer('page_size').notNull().default(20),
  libraryId: integer('library_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const discoverAwards = pgTable('discover_awards', {
  awardId: text('award_id').$type<AwardId>().primaryKey(),
  year: integer('year'),
  items: text('items'),
  refreshedAt: timestamp('refreshed_at', { withTimezone: true }),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  books: jsonb('books').$type<AwardCatalogBook[]>(),
});

export const discoverAwardYears = pgTable(
  'discover_award_years',
  {
    awardId: text('award_id').$type<AwardId>().notNull(),
    year: integer('year').notNull(),
    books: jsonb('books').$type<AwardBook[]>().notNull(),
    details: jsonb('details').$type<(AwardBookDetail | null)[]>().notNull(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    outageUntil: timestamp('outage_until', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.awardId, table.year] }),
    index('discover_award_years_pending_idx')
      .on(table.year.desc(), table.awardId)
      .where(sql`${table.nextAttemptAt} is not null`),
  ],
);

export const discoverLists = pgTable('discover_lists', {
  listId: text('list_id').primaryKey(),
  source: text('source').$type<ListSource>().notNull(),
  title: text('title').notNull(),
  lane: text('lane').$type<ListLane>(),
  url: text('url').notNull(),
  year: integer('year'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  refreshedAt: timestamp('refreshed_at', { withTimezone: true }),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  failedSince: timestamp('failed_since', { withTimezone: true }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  books: jsonb('books').$type<ListBook[]>().notNull(),
  details: jsonb('details').$type<(ListDetail | null)[]>().notNull(),
  webArticle: jsonb('web_article').$type<WebArticle>(),
});

export const discoverListBudget = pgTable('discover_list_budget', {
  source: text('source').primaryKey(),
  state: jsonb('state').$type<GoodreadsBudgetState>().notNull(),
});

export const discoverExposures = pgTable(
  'discover_exposures',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workKey: text('work_key').notNull(),
    shownDays: integer('shown_days').notNull().default(0),
    lastShownOn: date('last_shown_on'),
    firstOfferedAt: timestamp('first_offered_at', { withTimezone: true }),
    lastOfferedAt: timestamp('last_offered_at', { withTimezone: true }),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    restUntil: timestamp('rest_until', { withTimezone: true }),
    skipped: boolean('skipped').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.userId, table.workKey] })],
);

/** When the Latest feed first saw each list, and each of its books, across all readers. */
export const discoverLatestSeen = pgTable('discover_latest_seen', {
  cardId: text('card_id').primaryKey(),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
  /** Seen on the feed's first run, so it may have come out long before: dated by its year, never as new. */
  baseline: boolean('baseline').notNull(),
  /** Work key to when it was first seen on the list. */
  entries: jsonb('entries').$type<Record<string, string>>().notNull(),
});

/** One reader's Latest feed as last ranked, kept until something it depends on changes. */
export const discoverLatestState = pgTable('discover_latest_state', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  rankedAt: timestamp('ranked_at', { withTimezone: true }).notNull(),
  fingerprint: text('fingerprint').notNull(),
  /** Ranked best first. */
  cards: jsonb('cards').$type<LatestStoredCard[]>().notNull(),
  /** Made list id to when this reader first got it. */
  madeSeen: jsonb('made_seen').$type<Record<string, string>>().notNull(),
});

export const discoverLatestOpens = pgTable(
  'discover_latest_opens',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cardId: text('card_id').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.cardId] })],
);

export const discoverTastes = pgTable('discover_tastes', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  tastes: jsonb('tastes').$type<StoredTastes>().notNull(),
  builtAt: timestamp('built_at', { withTimezone: true }).notNull(),
});

export const discoverSavedBooks = pgTable(
  'discover_saved_books',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workKey: text('work_key').notNull(),
    title: text('title').notNull(),
    authors: jsonb('authors').$type<string[]>().notNull(),
    seriesName: text('series_name'),
    seriesIndex: text('series_index'),
    coverUrl: text('cover_url'),
    audibleId: text('audible_id'),
    upstreamHash: text('upstream_hash').notNull(),
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.workKey] }),
    index('discover_saved_books_user_hash_idx').on(table.userId, table.upstreamHash),
  ],
);

export type SavedListSnapshot = {
  card: DiscoverLatestCard;
  best: DiscoverItem[];
  rest: DiscoverItem[];
  matchedKeys: string[];
  article?: DiscoverWebArticle;
};

export const discoverSavedLists = pgTable(
  'discover_saved_lists',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cardId: text('card_id').notNull(),
    snapshot: jsonb('snapshot').$type<SavedListSnapshot>().notNull(),
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.cardId] }),
    index('discover_saved_lists_user_saved_idx').on(table.userId, table.savedAt.desc(), table.cardId),
  ],
);

export const discoverMyReviewSettings = pgTable('discover_my_review_settings', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  generation: integer('generation').notNull().default(0),
  shownAt: timestamp('shown_at', { withTimezone: true }),
});

export const discoverMyReviews = pgTable(
  'discover_my_reviews',
  {
    userId: integer('user_id').notNull(),
    bookId: integer('book_id').notNull(),
    workKey: text('work_key').notNull(),
    reviewHash: text('review_hash').notNull(),
    recordHash: text('record_hash').notNull(),
    extraction: jsonb('extraction').$type<ReviewExtraction>(),
    vectorModel: jsonb('vector_model').$type<MatchModel>(),
    vectors: text('vectors'),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.bookId] }),
    foreignKey({ columns: [table.userId, table.bookId], foreignColumns: [userBookNotes.userId, userBookNotes.bookId] }).onDelete('cascade'),
  ],
);
