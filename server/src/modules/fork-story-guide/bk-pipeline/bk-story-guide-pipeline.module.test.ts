import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';

import { AiConnectionService } from '../../ai/ai-connection.service';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { AppSettingsService } from '../../app-settings/app-settings.service';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { AiStepRates } from '../../ai-jobs/ai-step-rates.service';
import { STORY_GUIDE_PIPELINE } from '../../story-guides/pipeline/story-guide-pipeline';
import { BookService } from '../../book/book.service';
import { StoryGuideEstimator } from '../../story-guides/story-guide-estimator.service';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { StoryGuidesRepository } from '../../story-guides/story-guides.repository';
import { StoryTextService } from '../../story-guides/story-text.service';
import { StoryGuidePlusSettingsService } from '../plus/plus-settings.service';
import { storyGuidePlusConfig } from '../plus/plus.config';
import { BkStoryGuideEstimator } from './bk-story-guide-estimator';
import { BkStoryGuideFeature } from './bk-story-guide-feature';
import { bkStoryGuidePipelineProviders } from './bk-story-guide-pipeline.module';
import { BkStoryGuideRunner } from './bk-story-guide-runner.service';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

describe('bkStoryGuidePipelineProviders', () => {
  it("replaces upstream's estimator, pipeline and feature when listed after them", async () => {
    const stub = (token: abstract new (...args: never[]) => unknown) => ({ provide: token, useValue: {} });
    const getValue = vi.fn().mockResolvedValue(null);
    const setValue = vi.fn().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        stub(AiSettingsService),
        stub(AiConnectionService),
        stub(AiStepRates),
        stub(StoryTextService),
        stub(BkStoryGuideRunner),
        { provide: AppSettingsService, useValue: { getValue, setValue } },
        StoryGuidePlusSettingsService,
        { provide: storyGuidePlusConfig.KEY, useValue: {} },
        stub(AiJobsService),
        stub(StoryGuidesRepository),
        stub(BookService),
        StoryGuideEstimator,
        { provide: STORY_GUIDE_PIPELINE, useValue: { steps: [{ id: 'names' }], assembleVersion: 1 } },
        StoryGuideFeature,
        ...bkStoryGuidePipelineProviders,
      ],
    }).compile();

    await module.init();
    expect(module.get(StoryGuideEstimator)).toBeInstanceOf(BkStoryGuideEstimator);
    expect(module.get(STORY_GUIDE_PIPELINE).steps[0].id).toBe('bk');
    expect(module.get(StoryGuideFeature)).toBeInstanceOf(BkStoryGuideFeature);
    const feature = module.get<SelectedStoryGuideFeature>(StoryGuideFeature);
    const pipeline = module.get<SelectedStoryGuidePipeline>(STORY_GUIDE_PIPELINE);
    const settings = module.get(StoryGuidePlusSettingsService);
    expect(feature.steps[0].id).toBe('bk');
    expect(settings.get()).toEqual({ pipeline: 'book-knowledge', cards: true });
    const queuedBk = feature.forPipeline();
    await settings.update({ pipeline: 'plus', cards: true });
    expect(getValue).toHaveBeenCalledWith('ai.fork.story-guide');
    expect(setValue).toHaveBeenCalledWith('ai.fork.story-guide', '{"pipeline":"plus","cards":true}');
    expect(await feature.buildable()).toBe(true);
    expect(feature.pipeline).toBe(pipeline.select().name);
    expect(feature.steps.map(({ id }) => id)).toContain('cards');
    expect(feature.steps.map(({ id }) => id)).not.toContain('ties');
    expect(feature.pipeline).toMatch(/\.st4re\d+.*\.ca\d+\.p10$/);
    expect(feature.pipeline.length).toBeLessThanOrEqual(40);
    expect(feature.forPipeline(queuedBk.pipeline).steps.map(({ id }) => id)).toEqual(['bk']);
    expect(queuedBk.steps.map(({ id }) => id)).toEqual(['bk']);
    const queuedPlus = feature.forPipeline();
    await settings.update({ pipeline: 'plus', cards: false });
    expect(feature.pipeline).not.toBe(queuedPlus.pipeline);
    expect(feature.steps.map(({ id }) => id)).not.toContain('cards');
    const withoutCards = feature.forPipeline();
    const reuse = { kind: 'update' as const, models: {}, artifact: { pipeline: queuedPlus.pipeline, generation: 1, models: null } };
    const selectedSteps = withoutCards.stepsToRun(reuse);
    expect(selectedSteps.filter((id) => ['text', 'names', 'merge', 'strands'].includes(id))).toEqual([]);
    const beforeStrands = 'x1.te3.na4.me3.re4.li2.pr14.su1.ca10.p7';
    expect(withoutCards.stepsToRun({ ...reuse, artifact: { ...reuse.artifact, pipeline: beforeStrands } })).toContain('strands');
    expect(feature.forPipeline(beforeStrands).steps.map(({ id }) => id)).toContain('cards');
    await settings.update({ pipeline: 'book-knowledge', cards: false });
    expect(feature.pipeline).toBe(queuedBk.pipeline);
    expect(feature.forPipeline(queuedPlus.pipeline).steps.map(({ id }) => id)).toContain('cards');
    await module.close();
  });

  it('loads saved values and defaults safely when settings are missing or invalid', async () => {
    const getValue = vi.fn().mockResolvedValueOnce('{"pipeline":"plus","cards":false}').mockResolvedValueOnce('bad json');
    const module = await Test.createTestingModule({
      providers: [StoryGuidePlusSettingsService, { provide: AppSettingsService, useValue: { getValue } }],
    }).compile();
    const settings = module.get(StoryGuidePlusSettingsService);
    await module.init();
    expect(settings.get()).toEqual({ pipeline: 'plus', cards: false });
    await module.close();
    const recovered = await Test.createTestingModule({
      providers: [StoryGuidePlusSettingsService, { provide: AppSettingsService, useValue: { getValue } }],
    }).compile();
    await recovered.init();
    expect(recovered.get(StoryGuidePlusSettingsService).get()).toEqual({ pipeline: 'book-knowledge', cards: true });
    await recovered.close();
  });
});
