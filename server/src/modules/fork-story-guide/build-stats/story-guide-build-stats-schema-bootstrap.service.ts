import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { splitSchemaStatements } from '../../../common/utils/schema-bootstrap.utils';
import { STORY_GUIDE_BUILD_STATS_SCHEMA_SQL } from './story-guide-build-stats-schema';
import { StoryGuideBuildStatsRepository } from './story-guide-build-stats.repository';

export const STORY_GUIDE_BUILD_STATS_TABLES = ['fork_story_guide_build_stats'] as const;

@Injectable()
export class StoryGuideBuildStatsSchemaBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(StoryGuideBuildStatsSchemaBootstrapService.name);

  constructor(private readonly repo: StoryGuideBuildStatsRepository) {}

  async onModuleInit(): Promise<void> {
    const startedAt = Date.now();
    try {
      const missing = await this.repo.findMissingTables(STORY_GUIDE_BUILD_STATS_TABLES);
      await this.repo.applySchemaStatements(splitSchemaStatements(STORY_GUIDE_BUILD_STATS_SCHEMA_SQL));
      if (missing.length > 0) {
        this.logger.log(
          `[story_guide.build_stats_schema] [end] durationMs=${Date.now() - startedAt} tablesCreated=${missing.length} - schema bootstrap completed`,
        );
      }
    } catch (error) {
      this.logger.error(
        `[story_guide.build_stats_schema] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - schema bootstrap failed`,
      );
      throw error;
    }
  }
}
