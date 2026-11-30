import { Injectable, Logger } from '@nestjs/common';
import type { ForkStoryGuideBuildStats } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { AiJobRow } from '../../../db/schema';
import type { AiArtifactInfo } from '../../ai-jobs/ai-artifact.repository';
import type { AiStep } from '../../ai-jobs/ai-feature';
import { AiStepRates } from '../../ai-jobs/ai-step-rates.service';
import { buildStats, stepModels } from './story-guide-build-stats';
import { StoryGuideBuildStatsRepository } from './story-guide-build-stats.repository';

const EVENT = 'story_guide.build_stats';

function failure(error: unknown): string {
  return `errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}"`;
}

/**
 * Whole-book model time and cost, recorded once when a job publishes its guide. A later job for the
 * same book re-stamps the reused units to itself, so these can never be recomputed for an older guide.
 */
@Injectable()
export class StoryGuideBuildStatsService {
  private readonly logger = new Logger(StoryGuideBuildStatsService.name);

  constructor(
    private readonly repo: StoryGuideBuildStatsRepository,
    private readonly rates: AiStepRates,
  ) {}

  /** Never throws: a guide is published whether or not its stats could be saved. */
  async record(row: AiJobRow, steps: () => readonly Pick<AiStep, 'id' | 'slot'>[]): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[${EVENT}] [start] jobId=${row.id} feature=${row.feature} kind=${row.kind} - build stats started`);
    try {
      const artifact = await this.repo.publishedArtifact(row.feature, row.id);
      if (!artifact) {
        this.logger.log(
          `[${EVENT}] [end] jobId=${row.id} feature=${row.feature} durationMs=${Date.now() - startedAt} saved=false - no artifact from this job`,
        );
        return;
      }
      const [usage, timings, table] = await Promise.all([
        this.repo.stepUsage(row.feature, artifact.subjectKey, row.id),
        this.repo.jobTimings(row.feature, row.id),
        this.rates.table(row.feature),
      ]);
      const lanes = await this.repo.newestLanes(
        row.feature,
        usage.map((step) => step.step),
      );
      const models = stepModels(steps(), row.models ?? {});
      const stats = buildStats({ usage, timings, lanes, msPerUnit: (step) => table.msPerUnit(step, models.get(step)) });
      await this.repo.save({ jobId: row.id, feature: row.feature, subjectKey: artifact.subjectKey, artifactSha256: artifact.sha256, ...stats });
      this.logger.log(
        `[${EVENT}] [end] jobId=${row.id} feature=${row.feature} durationMs=${Date.now() - startedAt} modelMs=${stats.modelMs} estimated=${stats.estimated} priced=${stats.costMicros !== null} saved=true - build stats recorded`,
      );
    } catch (error) {
      this.logger.warn(
        `[${EVENT}] [fail] jobId=${row.id} feature=${row.feature} durationMs=${Date.now() - startedAt} ${failure(error)} - build stats not saved`,
      );
    }
  }

  /** The stats the guide's own job recorded; null for guides published before they were kept. */
  async forArtifact(artifact: Pick<AiArtifactInfo, 'jobId' | 'sha256'>, withCost: boolean): Promise<{ build: ForkStoryGuideBuildStats } | null> {
    if (!artifact.jobId) return null;
    const startedAt = Date.now();
    try {
      const row = await this.repo.find(artifact.jobId);
      if (!row || row.artifactSha256 !== artifact.sha256) return null;
      const build: ForkStoryGuideBuildStats = { seconds: Math.round(row.modelMs / 1000), estimated: row.estimated };
      if (withCost) build.cost = row.costMicros === null ? null : Math.round(row.costMicros / 100) / 10_000;
      return { build };
    } catch (error) {
      this.logger.warn(`[${EVENT}] [fail] jobId=${artifact.jobId} durationMs=${Date.now() - startedAt} ${failure(error)} - build stats not read`);
      return null;
    }
  }
}
