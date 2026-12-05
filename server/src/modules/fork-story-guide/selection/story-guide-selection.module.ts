import { SeriesStateRepository } from '../plus/series/series-state.repository';
import { SeriesStateService } from '../plus/series/series-state.service';
import { STORY_GUIDE_FEATURE } from '@bookorbit/types';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { AppSettingsModule } from '../../app-settings/app-settings.module';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';

import { parseModeAnswer } from '../../book-knowledge/xray/xray-mode';
import { setOpenRouterOverrides } from '../../ai/adapters/fork-openrouter-overrides';
import { AiConnectionService } from '../../ai/ai-connection.service';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { AiStepRates } from '../../ai-jobs/ai-step-rates.service';
import { createStoryGuidePipeline } from '../../story-guides/pipeline/create-pipeline';
import { STORY_GUIDE_PIPELINE } from '../../story-guides/pipeline/story-guide-pipeline';
import { BookService } from '../../book/book.service';
import { StoryGuideEstimator } from '../../story-guides/story-guide-estimator.service';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { StoryGuidesRepository } from '../../story-guides/story-guides.repository';
import { StoryTextService } from '../../story-guides/story-text.service';
import { PlusStoryGuideEstimator } from './plus-story-guide-estimator';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';
import { StoryGuidePlusSettingsController } from '../plus/plus-settings.controller';
import { StoryGuidePlusSettingsService } from '../plus/plus-settings.service';
import { storyGuidePlusConfig } from '../plus/plus.config';
import { StoryGuideBuildStatsSchemaBootstrapService } from '../build-stats/story-guide-build-stats-schema-bootstrap.service';
import { StoryGuideBuildStatsRepository } from '../build-stats/story-guide-build-stats.repository';
import { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';

export function savedModeReader(jobs: Pick<AiJobsService, 'readArtifact'>) {
  return async (key: string) => {
    const artifact = await jobs.readArtifact(STORY_GUIDE_FEATURE, key, [1]);
    if (artifact.kind !== 'found' || !artifact.body || typeof artifact.body !== 'object') return null;
    const { pipeline } = artifact.body as { pipeline?: unknown };
    return typeof pipeline === 'string' && /^x\d+\.bk\d+\.as\d+$/.test(pipeline) ? parseModeAnswer(artifact.body) : null;
  };
}

@Module({
  imports: [AppSettingsModule, ConfigModule.forFeature(storyGuidePlusConfig)],
  controllers: [StoryGuidePlusSettingsController],
  providers: [
    StoryGuidePlusSettingsService,
    StoryGuideBuildStatsRepository,
    StoryGuideBuildStatsSchemaBootstrapService,
    SeriesStateRepository,
    SeriesStateService,
  ],
  exports: [StoryGuidePlusSettingsService, StoryGuideBuildStatsRepository, SeriesStateService, ConfigModule],
})
export class StoryGuideSelectionModule {}

/**
 * Listed after upstream's providers so the selection owns the pipeline, estimator and feature tokens.
 */
export const storyGuideSelectionProviders = [
  StoryGuideBuildStatsService,
  {
    provide: StoryGuideEstimator,
    useFactory: (
      settings: AiSettingsService,
      connections: AiConnectionService,
      rates: AiStepRates,
      selectionSettings: StoryGuidePlusSettingsService,
      jobs: AiJobsService,
      config: ConfigType<typeof storyGuidePlusConfig>,
    ) =>
      new PlusStoryGuideEstimator(
        [settings, connections, rates],
        config.throughSection,
        savedModeReader(jobs),
        () => selectionSettings.get().pipeline === 'plus',
      ),
    inject: [AiSettingsService, AiConnectionService, AiStepRates, StoryGuidePlusSettingsService, AiJobsService, storyGuidePlusConfig.KEY],
  },
  {
    provide: STORY_GUIDE_PIPELINE,
    useFactory: (
      texts: StoryTextService,
      settings: StoryGuidePlusSettingsService,
      config: ConfigType<typeof storyGuidePlusConfig>,
      jobs: AiJobsService,
    ) => {
      setOpenRouterOverrides(config.openRouterOverrides);
      const models = Object.keys(config.openRouterOverrides).sort().join(',');
      Logger.log(
        `[story_guide.openrouter_overrides] [start] models="${sanitizeLogValue(models)}" - OpenRouter routing overrides registered`,
        StoryGuideSelectionModule.name,
      );
      return new SelectedStoryGuidePipeline(
        createStoryGuidePipeline(texts),
        texts,
        settings,
        config.throughSection,
        savedModeReader(jobs),
        config.benchFocus,
        config.benchDumpDir,
      );
    },
    inject: [StoryTextService, StoryGuidePlusSettingsService, storyGuidePlusConfig.KEY, AiJobsService],
  },
  {
    provide: StoryGuideFeature,
    useFactory: (
      texts: StoryTextService,
      repository: StoryGuidesRepository,
      settings: AiSettingsService,
      books: BookService,
      estimator: StoryGuideEstimator,
      pipeline: SelectedStoryGuidePipeline,
      stats: StoryGuideBuildStatsService,
      series: SeriesStateService,
      connections: AiConnectionService,
      rates: AiStepRates,
      jobs: AiJobsService,
    ) =>
      new SelectedStoryGuideFeature(
        [texts, repository, settings, books, estimator, pipeline],
        new StoryGuideEstimator(settings, connections, rates),
        pipeline,
        stats,
        series,
        jobs,
      ),
    inject: [
      StoryTextService,
      StoryGuidesRepository,
      AiSettingsService,
      BookService,
      StoryGuideEstimator,
      STORY_GUIDE_PIPELINE,
      StoryGuideBuildStatsService,
      SeriesStateService,
      AiConnectionService,
      AiStepRates,
      AiJobsService,
    ],
  },
];
