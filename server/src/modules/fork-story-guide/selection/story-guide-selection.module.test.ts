import type { AiJobRow } from '../../../db/schema';
import type { ClosingState } from '../plus/series/series-state';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { SeriesStateService } from '../plus/series/series-state.service';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setOpenRouterOverrides } from '../../ai/adapters/fork-openrouter-overrides';
import { OpenAiChatAdapter } from '../../ai/adapters/openai-chat.adapter';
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
import { validate } from 'class-validator';
import { UpdateStoryGuidePlusSettingsDto } from '../plus/plus-settings.controller';
import { PlusStoryGuideEstimator } from './plus-story-guide-estimator';
import { storyGuideSelectionProviders, savedModeReader } from './story-guide-selection.module';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';
import { StoryGuideBuildStatsRepository } from '../build-stats/story-guide-build-stats.repository';
import { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';

describe('storyGuideSelectionProviders', () => {
  const defaultOverrides = {
    'z-ai/glm-5.3-flash': { provider: { order: ['relace/fp4', 'wafer/us'], allow_fallbacks: true } },
  };

  afterEach(() => {
    setOpenRouterOverrides();
    vi.unstubAllEnvs();
  });

  it("replaces upstream's estimator, pipeline and feature when listed after them", async () => {
    vi.stubEnv('STORY_GUIDE_OPENROUTER_OVERRIDES', undefined);
    const stub = (token: abstract new (...args: never[]) => unknown) => ({ provide: token, useValue: {} });
    const getValue = vi.fn().mockResolvedValue(null);
    const setValue = vi.fn().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        stub(AiSettingsService),
        stub(AiConnectionService),
        stub(AiStepRates),
        stub(StoryTextService),
        { provide: AppSettingsService, useValue: { getValue, setValue } },
        StoryGuidePlusSettingsService,
        { provide: storyGuidePlusConfig.KEY, useValue: storyGuidePlusConfig() },
        stub(AiJobsService),
        stub(StoryGuidesRepository),
        stub(StoryGuideBuildStatsRepository),
        { provide: SeriesStateService, useValue: { resolve: vi.fn(), record: vi.fn() } },
        stub(BookService),
        StoryGuideEstimator,
        { provide: STORY_GUIDE_PIPELINE, useValue: { steps: [{ id: 'names' }], assembleVersion: 1 } },
        StoryGuideFeature,
        ...storyGuideSelectionProviders,
      ],
    }).compile();

    await module.init();
    const request = new OpenAiChatAdapter().buildRequest(
      { baseUrl: 'https://openrouter.ai/api/v1', key: null, headers: [] },
      { model: 'z-ai/glm-5.3-flash:floor', messages: [], json: 'none', maxOutputTokens: 800, omit: new Set() },
    );
    expect(JSON.parse(request.body!)).toMatchObject({ model: 'z-ai/glm-5.3-flash:floor', ...defaultOverrides['z-ai/glm-5.3-flash'] });
    expect(module.get(StoryGuideEstimator)).toBeInstanceOf(PlusStoryGuideEstimator);
    expect(module.get(STORY_GUIDE_PIPELINE)).toBeInstanceOf(SelectedStoryGuidePipeline);
    expect(module.get(StoryGuideFeature)).toBeInstanceOf(SelectedStoryGuideFeature);
    const feature = module.get<SelectedStoryGuideFeature>(StoryGuideFeature);
    const record = vi.spyOn(module.get(StoryGuideBuildStatsService), 'record').mockResolvedValue();
    const published = { id: 'job-1', pipeline: feature.forPipeline().pipeline } as never;
    await feature.published(published);
    expect(record).toHaveBeenCalledWith(published, expect.any(Function));
    expect(record.mock.calls[0]![1]()).toEqual(feature.steps);
    const pipeline = module.get<SelectedStoryGuidePipeline>(STORY_GUIDE_PIPELINE);
    const settings = module.get(StoryGuidePlusSettingsService);
    expect(settings.get()).toEqual({ pipeline: 'plus', cards: true });
    expect(getValue).toHaveBeenCalledWith('ai.fork.story-guide');
    expect(feature.pipeline).toBe(pipeline.select().name);
    expect(feature.steps.map(({ id }) => id)).toContain('cards');
    expect(feature.steps.map(({ id }) => id)).not.toContain('ties');
    expect(feature.pipeline).toMatch(/\.w[a-zA-Z0-9]{15}\.ca\d+\.p27$/);
    expect(feature.pipeline.length).toBeLessThanOrEqual(40);
    const queuedPlus = feature.forPipeline();
    const models = { fast: { connectionId: 1, model: 'm', effort: 'high' as const }, careful: { connectionId: 2, model: 'n' } };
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
    await settings.update({ pipeline: 'upstream', cards: false });
    expect(setValue).toHaveBeenCalledWith('ai.fork.story-guide', '{"pipeline":"upstream","cards":false}');
    expect(feature.pipeline).toBe(pipeline.select().name);
    expect(pipeline.select().kind).toBe('upstream');
    expect(feature.modelChoices(models)).toBe(models);
    expect(feature.forPipeline(queuedPlus.pipeline).modelChoices?.(models)).toEqual(queuedPlus.modelChoices?.(models));
    expect(feature.forPipeline(queuedPlus.pipeline).steps.map(({ id }) => id)).toContain('cards');
    await module.close();
  });

  it.each([{}, { 'example/model': { provider: { order: ['example-provider'] } } }])('replaces the defaults with %j', (overrides) => {
    vi.stubEnv('STORY_GUIDE_OPENROUTER_OVERRIDES', undefined);
    expect(storyGuidePlusConfig().openRouterOverrides).toEqual(defaultOverrides);
    vi.stubEnv('STORY_GUIDE_OPENROUTER_OVERRIDES', JSON.stringify(overrides));
    expect(storyGuidePlusConfig().openRouterOverrides).toEqual(overrides);
  });

  it.each(['', '{', 'null', '[]', '{"example/model":null}', '{"example/model":{"provider":[]}}', '{"example/model":{"reasoning":1}}'])(
    'rejects invalid OpenRouter configuration %s at load',
    (value) => {
      vi.stubEnv('STORY_GUIDE_OPENROUTER_OVERRIDES', value);
      expect(() => storyGuidePlusConfig()).toThrow(RangeError);
    },
  );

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

  it.each([
    [null, 'plus', true],
    ['{"pipeline":"book-knowledge","cards":false}', 'plus', false],
    ['{"pipeline":"upstream","cards":false}', 'upstream', false],
    ['{"pipeline":"unknown"}', 'plus', true],
    ['bad json', 'plus', true],
  ])('loads %s as %s with cards=%s', async (stored, pipeline, cards) => {
    const getValue = vi.fn().mockResolvedValue(stored);
    const setValue = vi.fn();
    const settings = new StoryGuidePlusSettingsService({ getValue, setValue } as never);
    await settings.onModuleInit();
    expect(settings.get()).toEqual({ pipeline, cards });
    expect(setValue).not.toHaveBeenCalled();
  });

  it.each(['plus', 'upstream', 'book-knowledge'])('validates the PUT mode %s', async (pipeline) => {
    const dto = Object.assign(new UpdateStoryGuidePlusSettingsDto(), { pipeline, cards: true });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map(({ property }) => property)).toEqual(pipeline === 'book-knowledge' ? ['pipeline'] : []);
  });
});

describe('resuming a legacy Plus job', () => {
  const legacy = 'x1.v030c04070e030608050t030204.ca20.p22';
  const makeFeature = () => {
    const pipeline = new SelectedStoryGuidePipeline(
      { steps: [], assembleVersion: 1 } as never,
      { read: vi.fn() },
      { get: () => ({ pipeline: 'upstream', cards: true }) },
    );
    const shared = [{}, {}, {}, {}, {}, pipeline] as ConstructorParameters<typeof StoryGuideFeature>;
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
    const feature = new SelectedStoryGuideFeature(shared, {} as never, pipeline, { record: vi.fn(), forArtifact: vi.fn() }, series, {
      artifactInfo: vi.fn().mockResolvedValue(null),
    });
    return { feature, repo, volume, seed };
  };

  it('attaches the seed through the selected Plus pipeline', async () => {
    const { feature, volume, seed } = makeFeature();
    const subject = { bookId: 2, key: 'second' } as StoryGuideSubject;
    const resolve = vi.spyOn(StoryGuideFeature.prototype, 'resolveSubject').mockResolvedValue(subject);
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
