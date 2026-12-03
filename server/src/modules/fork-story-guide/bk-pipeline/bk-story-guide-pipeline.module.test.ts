import type { AiJobRow } from '../../../db/schema';
import type { ClosingState } from '../plus/series/series-state';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { SeriesStateService } from '../plus/series/series-state.service';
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
import { bkStoryGuidePipelineProviders, savedModeReader } from './bk-story-guide-pipeline.module';
import { BkStoryGuideRunner } from './bk-story-guide-runner.service';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';
import { StoryGuideBuildStatsRepository } from '../build-stats/story-guide-build-stats.repository';
import { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';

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
        stub(StoryGuideBuildStatsRepository),
        { provide: SeriesStateService, useValue: { resolve: vi.fn(), record: vi.fn() } },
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
    const record = vi.spyOn(module.get(StoryGuideBuildStatsService), 'record').mockResolvedValue();
    const published = { id: 'job-1', pipeline: feature.forPipeline().pipeline } as never;
    await feature.published(published);
    expect(record).toHaveBeenCalledWith(published, expect.any(Function));
    expect(record.mock.calls[0]![1]().map(({ id }) => id)).toEqual(['bk']);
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
    expect(feature.pipeline).toMatch(/\.w[a-zA-Z0-9]{15}\.ca\d+\.p27$/);
    expect(feature.pipeline.length).toBeLessThanOrEqual(40);
    expect(feature.forPipeline(queuedBk.pipeline).steps.map(({ id }) => id)).toEqual(['bk']);
    expect(queuedBk.steps.map(({ id }) => id)).toEqual(['bk']);
    const queuedPlus = feature.forPipeline();
    const models = { fast: { connectionId: 1, model: 'm', effort: 'high' as const }, careful: { connectionId: 2, model: 'n' } };
    expect(queuedBk.modelChoices).toBeUndefined();
    expect(queuedPlus.modelChoices?.(models)).toEqual({
      fast: { ...models.fast, effort: 'minimal' },
      careful: { ...models.careful, effort: 'minimal' },
    });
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
    expect(feature.modelChoices(models)).toBe(models);
    expect(feature.forPipeline(queuedPlus.pipeline).modelChoices?.(models)).toEqual(queuedPlus.modelChoices?.(models));
    expect(feature.forPipeline(queuedPlus.pipeline).steps.map(({ id }) => id)).toContain('cards');
    await module.close();
  });

  it.each([
    ['x1.bk1.as1', 'nonfiction'],
    ['x1.v030c04070e040708050t030204.ca20.p22', null],
    ['cut0.1.abcdefgh1234', null],
  ] as const)('only reuses the saved mode from Book Knowledge (%s)', async (pipeline, expected) => {
    const readArtifact = vi.fn<AiJobsService['readArtifact']>().mockResolvedValue({
      kind: 'found',
      format: 1,
      body: { mode: 'nonfiction', pipeline },
      sha256: 'sha',
      builtAt: new Date(),
    });
    const read = savedModeReader({ readArtifact });
    await expect(read('key')).resolves.toBe(expected);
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

describe('resuming a legacy Plus job', () => {
  const legacy = 'x1.v030c04070e030608050t030204.ca20.p22';
  const makeFeature = () => {
    const pipeline = new SelectedStoryGuidePipeline(
      { steps: [], assembleVersion: 1 } as never,
      { read: vi.fn() },
      { get: () => ({ pipeline: 'book-knowledge', cards: true }) },
    );
    const shared = [{}, {}, {}, {}, {}, pipeline] as ConstructorParameters<typeof BkStoryGuideFeature>[0];
    const repo = { publish: vi.fn().mockResolvedValue(true) };
    const series = new SeriesStateService(repo as never);
    const volume = { seriesId: 7, index: '2', position: 2, role: 'main', prev: 'first' } as const;
    const seed: ClosingState = {
      v: 1,
      lineage: ['first'],
      volume: { ...volume, position: 1, index: '1', prev: null },
      ledger: [],
      cards: {},
      events: [],
    };
    vi.spyOn(series, 'resolve').mockResolvedValue({ volume, seed });
    const feature = new SelectedStoryGuideFeature(shared, {} as never, pipeline, { record: vi.fn(), forArtifact: vi.fn() }, series);
    return { feature, repo, volume, seed };
  };

  it('attaches the seed through the selected Plus pipeline', async () => {
    const { feature, volume, seed } = makeFeature();
    const subject = { bookId: 2, key: 'second' } as StoryGuideSubject;
    const resolve = vi.spyOn(BkStoryGuideFeature.prototype, 'resolveSubject').mockResolvedValue(subject);
    try {
      await expect(feature.forPipeline(legacy).resolveSubject({ bookId: 2, fileId: 2 })).resolves.toMatchObject({ volume, seed });
    } finally {
      resolve.mockRestore();
    }
  });

  it('publishes closing state through the selected Plus pipeline', async () => {
    const { feature, repo } = makeFeature();
    await feature.published({ id: 'legacy-job', feature: 'story-guides', pipeline: legacy, status: 'completed' } as AiJobRow);
    expect(repo.publish).toHaveBeenCalledWith('story-guides', 'legacy-job');
  });
});
