import { gzipSync } from 'node:zlib';
import type { AiJobRow } from '../../../db/schema';
import { storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { SeriesStateRepository } from '../plus/series/series-state.repository';
import { SeriesStateService } from '../plus/series/series-state.service';
import type { ClosingState } from '../plus/series/series-state';
import { BkStoryGuideFeature } from './bk-story-guide-feature';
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

function fixture() {
  const bookKnowledge = { steps: [{ id: 'bk', version: 1 }], assembleVersion: 1 };
  const selection = new SelectedStoryGuidePipeline(bookKnowledge as never, { read: vi.fn() }, { get: () => ({ pipeline: 'plus', cards: true }) });
  const closing = gzipSync(JSON.stringify(seed));
  const repo = new SeriesStateRepository({ execute: vi.fn().mockResolvedValue({ rows: [{ subject_key: 'first', closing }] }) } as never);
  vi.spyOn(repo, 'volume').mockResolvedValue({ seriesId: 7, seriesIndex: '2', seriesUnit: 'volume' });
  vi.spyOn(repo, 'unpublishedJobs').mockResolvedValue([]);
  const publish = vi.spyOn(repo, 'publish').mockResolvedValue(false);
  const series = new SeriesStateService(repo);
  const resolve = vi.spyOn(series, 'resolve');
  vi.spyOn(BkStoryGuideFeature.prototype, 'resolveSubject').mockResolvedValue(subject);
  const feature = new SelectedStoryGuideFeature(
    [null, null, null, null, null, selection] as never,
    { enabled: vi.fn(), sourceFileId: vi.fn() },
    selection,
    { record: vi.fn(), forArtifact: vi.fn() },
    series,
  );
  return {
    feature,
    publish,
    resolve,
    fullName: selection.select().name,
    bkName: storyGuidePipelineName(bookKnowledge.steps, bookKnowledge.assembleVersion),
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

it('resolves Book Knowledge without consulting series state', async () => {
  const { feature, bkName, resolve } = fixture();
  await expect(feature.forPipeline(bkName).resolveSubject(ref)).resolves.toBe(subject);
  expect(resolve).not.toHaveBeenCalled();
});

it('passes a completed cut job to series publication', async () => {
  const { feature, publish } = fixture();
  await feature.published({ id: 'cut-job', feature: 'story-guides', pipeline: cut, status: 'completed' } as AiJobRow);
  expect(publish).toHaveBeenCalledWith('story-guides', 'cut-job');
});
