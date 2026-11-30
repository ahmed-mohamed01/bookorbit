import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { applySchemaStatements, findMissingTables } from '../../../common/utils/schema-bootstrap.utils';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { aiArtifacts, aiJobSteps, aiStepTimings } from '../../../db/schema';
import { forkStoryGuideBuildStats, type ForkStoryGuideBuildStatsRow, type NewForkStoryGuideBuildStatsRow } from './story-guide-build-stats.schema';

type Db = NodePgDatabase<typeof schema>;

/** One step's cached units now stamped with a job: model units, and dollars where a price was known. */
export interface StepUsage {
  step: string;
  units: number;
  costMicros: number;
  priced: number;
}

export interface StepTiming {
  step: string;
  units: number;
  lanes: number;
  durationMs: number;
}

@Injectable()
export class StoryGuideBuildStatsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  findMissingTables(tableNames: readonly string[]): Promise<string[]> {
    return findMissingTables(this.db, tableNames);
  }

  applySchemaStatements(statements: readonly string[]): Promise<void> {
    return applySchemaStatements(this.db, statements);
  }

  async publishedArtifact(feature: string, jobId: string): Promise<{ subjectKey: string; sha256: string } | null> {
    const [row] = await this.db
      .select({ subjectKey: aiArtifacts.subjectKey, sha256: aiArtifacts.sha256 })
      .from(aiArtifacts)
      .where(and(eq(aiArtifacts.feature, feature), eq(aiArtifacts.jobId, jobId)))
      .limit(1);
    return row ?? null;
  }

  async stepUsage(feature: string, subjectKey: string, jobId: string): Promise<StepUsage[]> {
    const rows = await this.db
      .select({
        step: aiJobSteps.step,
        units: sql<number>`count(*) filter (where ${aiJobSteps.model} is not null)`.mapWith(Number),
        costMicros: sql<number>`coalesce(sum(${aiJobSteps.costMicros}), 0)`.mapWith(Number),
        priced: sql<number>`count(${aiJobSteps.costMicros})`.mapWith(Number),
      })
      .from(aiJobSteps)
      .where(and(eq(aiJobSteps.feature, feature), eq(aiJobSteps.subjectKey, subjectKey), eq(aiJobSteps.jobId, jobId)))
      .groupBy(aiJobSteps.step);
    return rows;
  }

  jobTimings(feature: string, jobId: string): Promise<StepTiming[]> {
    return this.db
      .select({ step: aiStepTimings.step, units: aiStepTimings.units, lanes: aiStepTimings.lanes, durationMs: aiStepTimings.durationMs })
      .from(aiStepTimings)
      .where(and(eq(aiStepTimings.feature, feature), eq(aiStepTimings.jobId, jobId)));
  }

  /** The lanes each step's newest kept run used. */
  async newestLanes(feature: string, steps: readonly string[]): Promise<Map<string, number>> {
    if (steps.length === 0) return new Map();
    const rows = await this.db
      .selectDistinctOn([aiStepTimings.step], { step: aiStepTimings.step, lanes: aiStepTimings.lanes })
      .from(aiStepTimings)
      .where(and(eq(aiStepTimings.feature, feature), inArray(aiStepTimings.step, [...steps])))
      .orderBy(aiStepTimings.step, desc(aiStepTimings.createdAt), desc(aiStepTimings.id));
    return new Map(rows.map((row) => [row.step, row.lanes]));
  }

  async save(row: NewForkStoryGuideBuildStatsRow): Promise<void> {
    await this.db
      .insert(forkStoryGuideBuildStats)
      .values(row)
      .onConflictDoUpdate({
        target: forkStoryGuideBuildStats.jobId,
        set: {
          feature: row.feature,
          subjectKey: row.subjectKey,
          artifactSha256: row.artifactSha256,
          modelMs: row.modelMs,
          estimated: row.estimated,
          costMicros: row.costMicros,
        },
      });
  }

  async find(jobId: string): Promise<ForkStoryGuideBuildStatsRow | null> {
    const [row] = await this.db.select().from(forkStoryGuideBuildStats).where(eq(forkStoryGuideBuildStats.jobId, jobId)).limit(1);
    return row ?? null;
  }
}
