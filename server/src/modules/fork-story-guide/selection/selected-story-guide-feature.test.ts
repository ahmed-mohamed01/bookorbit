import { gzipSync } from 'node:zlib';
import type { AiJobRow } from '../../../db/schema';
import { createStoryGuidePipeline, storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { SeriesStateRepository } from '../plus/series/series-state.repository';
import { SeriesStateService } from '../plus/series/series-state.service';
import type { ClosingState } from '../plus/series/series-state';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { SelectedStoryGuideFeature } from './selected-story-guide-feature';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

const cut = 'cut14.1.abcdef012345';
const subject = { bookId: 2, key: 'second' } as StoryGuideSubject;
const ref = { bookId: 2, fileId: 2 };
const seed: ClosingState = {
  v: 1,
  lineage: ['first'],
  volume: { seriesId: 7, position: 1, index: '1', role: 'main', prev: null },
  ledger: [],
  cards: {},
  events: [],
};

function fixture(pipeline: 'plus' | 'upstream' = 'plus') {
  const source = { read: vi.fn() };
  const upstream = createStoryGuidePipeline(source);
  const selection = new SelectedStoryGuidePipeline(upstream, source, { get: () => ({ pipeline, cards: true }) });
  const closing = gzipSync(JSON.stringify(seed));
  const repo = new SeriesStateRepository({ execute: vi.fn().mockResolvedValue({ rows: [{ subject_key: 'first', closing }] }) } as never);
  vi.spyOn(repo, 'volume').mockResolvedValue({ seriesId: 7, seriesIndex: '2', seriesUnit: 'volume' });
  vi.spyOn(repo, 'unpublishedJobs').mockResolvedValue([]);
  const publish = vi.spyOn(repo, 'publish').mockResolvedValue(false);
  const series = new SeriesStateService(repo);
  const resolve = vi.spyOn(series, 'resolve');
  vi.spyOn(StoryGuideFeature.prototype, 'resolveSubject').mockResolvedValue(subject);
  const stats = { record: vi.fn(), forArtifact: vi.fn() };
  const artifactInfo = vi.fn().mockResolvedValue(null);
  const feature = new SelectedStoryGuideFeature([null, null, null, null, null, selection] as never, {} as never, selection, stats, series, {
    artifactInfo,
  });
  return {
    feature,
    publish,
    resolve,
    fullName: selection.select('x1.old.ca1.p1').name,
    upstreamName: storyGuidePipelineName(upstream.steps, upstream.assembleVersion),
    upstreamSteps: upstream.steps.map(({ id }) => id),
    stats,
    artifactInfo,
  };
}

afterEach(() => vi.restoreAllMocks());

it.each(['cut', 'full'] as const)('attaches a stored predecessor to a %s Plus build', async (kind) => {
  const { feature, fullName } = fixture();
  await expect(feature.forPipeline(kind === 'cut' ? cut : fullName).resolveSubject(ref)).resolves.toEqual({
    ...subject,
    seed,
    volume: { seriesId: 7, position: 2, index: '2', role: 'main', prev: 'first' },
  });
});

it('uses the plain upstream feature and schedules every step to update a Plus guide', async () => {
  const { feature, fullName, upstreamName, upstreamSteps, resolve } = fixture('upstream');
  const selected = feature.forPipeline();
  expect(Object.getPrototypeOf(selected)).toBe(StoryGuideFeature.prototype);
  expect(selected.pipeline).toBe(upstreamName);
  expect(selected.modelChoices).toBeUndefined();
  expect(selected.coverageOf).toBeUndefined();
  const reuse = { kind: 'update' as const, models: {}, artifact: { pipeline: fullName, generation: 1, models: null } };
  expect(selected.stepsToRun(reuse)).toEqual(upstreamSteps);
  expect(feature.stepsToRun(reuse)).toEqual(upstreamSteps);
  await expect(selected.resolveSubject(ref)).resolves.toBe(subject);
  expect(resolve).not.toHaveBeenCalled();
});

it('records upstream build stats without publishing series state', async () => {
  const { feature, upstreamName, upstreamSteps, publish, stats } = fixture();
  const row = { id: 'upstream-job', feature: 'story-guides', pipeline: upstreamName, status: 'completed' } as AiJobRow;
  await feature.published(row);
  expect(stats.record).toHaveBeenCalledWith(row, expect.any(Function));
  expect(stats.record.mock.calls[0]![1]().map(({ id }: { id: string }) => id)).toEqual(upstreamSteps);
  expect(publish).not.toHaveBeenCalled();
});

it('passes a completed cut job to series publication', async () => {
  const { feature, publish } = fixture();
  await feature.published({ id: 'cut-job', feature: 'story-guides', pipeline: cut, status: 'completed' } as AiJobRow);
  expect(publish).toHaveBeenCalledWith('story-guides', 'cut-job');
});

it('uses a resumed legacy job’s published pipeline even if the setting changed during the build', async () => {
  const { feature, upstreamName, upstreamSteps, publish, stats, artifactInfo } = fixture('plus');
  const row = { id: 'legacy-job', feature: 'story-guides', subjectKey: 'second', pipeline: 'x1.bk123.as1', status: 'completed' } as AiJobRow;
  artifactInfo.mockResolvedValue({ jobId: row.id, pipeline: upstreamName });
  await feature.published(row);
  expect(artifactInfo).toHaveBeenCalledWith(row.feature, row.subjectKey);
  expect(stats.record.mock.calls[0]![1]().map(({ id }: { id: string }) => id)).toEqual(upstreamSteps);
  expect(publish).not.toHaveBeenCalled();
});
