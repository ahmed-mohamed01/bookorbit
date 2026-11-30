import { bigint, boolean, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

// Created by STORY_GUIDE_BUILD_STATS_SCHEMA_SQL; not in the db/schema barrel, so drizzle-kit never sees it.
export const forkStoryGuideBuildStats = pgTable('fork_story_guide_build_stats', {
  jobId: uuid('job_id').primaryKey(),
  feature: varchar('feature', { length: 40 }).notNull(),
  subjectKey: varchar('subject_key', { length: 128 }).notNull(),
  artifactSha256: varchar('artifact_sha256', { length: 64 }).notNull(),
  modelMs: bigint('model_ms', { mode: 'number' }).notNull(),
  estimated: boolean('estimated').notNull(),
  costMicros: bigint('cost_micros', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type ForkStoryGuideBuildStatsRow = typeof forkStoryGuideBuildStats.$inferSelect;
export type NewForkStoryGuideBuildStatsRow = typeof forkStoryGuideBuildStats.$inferInsert;
