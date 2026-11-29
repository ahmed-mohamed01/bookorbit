import { STORY_GUIDE_FEATURE } from '@bookorbit/types';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { AppSettingsModule } from '../../app-settings/app-settings.module';

import { AiModule } from '../../ai/ai.module';
import { parseModeAnswer } from '../../book-knowledge/xray/xray-mode';
import { BookKnowledgeModule } from '../../book-knowledge/book-knowledge.module';
import { AiConnectionService } from '../../ai/ai-connection.service';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { AiStepRates } from '../../ai-jobs/ai-step-rates.service';
import { STORY_GUIDE_PIPELINE } from '../../story-guides/pipeline/story-guide-pipeline';
import { BookService } from '../../book/book.service';
import { StoryGuideEstimator } from '../../story-guides/story-guide-estimator.service';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { StoryGuidesRepository } from '../../story-guides/story-guides.repository';
import { StoryTextService } from '../../story-guides/story-text.service';
import { BkStoryGuideEstimator } from './bk-story-guide-estimator';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';
import { StoryGuidePlusSettingsController } from '../plus/plus-settings.controller';
import { StoryGuidePlusSettingsService } from '../plus/plus-settings.service';
import { storyGuidePlusConfig } from '../plus/plus.config';
import { createBkStoryGuidePipeline } from './bk-story-guide-pipeline';
import { BkStoryGuideRunner } from './bk-story-guide-runner.service';

@Module({
  imports: [AiModule, BookKnowledgeModule, AppSettingsModule, ConfigModule.forFeature(storyGuidePlusConfig)],
  controllers: [StoryGuidePlusSettingsController],
  providers: [BkStoryGuideRunner, StoryGuidePlusSettingsService],
  exports: [BkStoryGuideRunner, StoryGuidePlusSettingsService, ConfigModule],
})
export class BkPipelineModule {}

/**
 * Listed in StoryGuidesModule's providers after upstream's own: the pipeline in place of upstream's, an
 * estimator that prices the `bk` step and a feature that refuses jobs BK cannot build (the later provider of a token wins).
 */
export const bkStoryGuidePipelineProviders = [
  {
    provide: StoryGuideEstimator,
    useFactory: (
      settings: AiSettingsService,
      connections: AiConnectionService,
      rates: AiStepRates,
      texts: StoryTextService,
      runner: BkStoryGuideRunner,
      jobs: AiJobsService,
      config: ConfigType<typeof storyGuidePlusConfig>,
    ) => new BkStoryGuideEstimator([settings, connections, rates], texts, runner, jobs, config.throughSection),
    inject: [AiSettingsService, AiConnectionService, AiStepRates, StoryTextService, BkStoryGuideRunner, AiJobsService, storyGuidePlusConfig.KEY],
  },
  {
    provide: STORY_GUIDE_PIPELINE,
    useFactory: (
      runner: BkStoryGuideRunner,
      texts: StoryTextService,
      settings: StoryGuidePlusSettingsService,
      config: ConfigType<typeof storyGuidePlusConfig>,
      jobs: AiJobsService,
    ) =>
      new SelectedStoryGuidePipeline(
        createBkStoryGuidePipeline(runner),
        texts,
        settings,
        config.throughSection,
        async (key) => {
          const artifact = await jobs.readArtifact(STORY_GUIDE_FEATURE, key, [1]);
          return artifact.kind === 'found' ? parseModeAnswer(artifact.body) : null;
        },
        config.benchFocus,
      ),
    inject: [BkStoryGuideRunner, StoryTextService, StoryGuidePlusSettingsService, storyGuidePlusConfig.KEY, AiJobsService],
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
      runner: BkStoryGuideRunner,
    ) => new SelectedStoryGuideFeature([texts, repository, settings, books, estimator, pipeline], runner, pipeline),
    inject: [StoryTextService, StoryGuidesRepository, AiSettingsService, BookService, StoryGuideEstimator, STORY_GUIDE_PIPELINE, BkStoryGuideRunner],
  },
];
