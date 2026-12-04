import { Logger } from '@nestjs/common';
import { gzipSync, gunzipSync } from 'node:zlib';
import { fakeStepContext, syntheticNames, syntheticText } from '../../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { StoryGuideFeature } from '../../../story-guides/story-guide.feature';
import { SelectedStoryGuideFeature } from '../../selection/selected-story-guide-feature';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { seriesClosingStep } from './series-closing';
import { seriesIdentityStep } from './series-identity';
import { SeriesStateRepository, type StoredClosing } from './series-state.repository';
import { SeriesStateService } from './series-state.service';
import type { ClosingState, MainVolume } from './series-state';

const first: MainVolume = { seriesId: 7, position: 1, index: '1', role: 'main', prev: null };
const second: MainVolume = { ...first, position: 2, index: '2' };
const subject = { key: 'second', bookId: 2 };
const seed: ClosingState = { v: 1, lineage: ['first'], volume: first, ledger: [], cards: {}, events: [] };

afterEach(() => vi.restoreAllMocks());

it.each([Buffer.from('invalid gzip'), gzipSync('invalid JSON')])(
  'falls back for corrupt closing bytes and retries on the next resolve',
  async (corrupt) => {
    let closing = corrupt;
    const repo = new SeriesStateRepository({
      execute: () => ({ rows: [{ subject_key: 'first', closing }] }),
    } as never);
    vi.spyOn(repo, 'volume').mockResolvedValue({ seriesId: 7, seriesIndex: '2', seriesUnit: 'volume' });
    vi.spyOn(repo, 'unpublishedJobs').mockResolvedValue([]);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const service = new SeriesStateService(repo);
    expect(await service.resolve(subject)).toEqual({ volume: second });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[story_guide.series_state\] \[fail\].*errorClass=\S+ error=".+"/));
    closing = gzipSync(JSON.stringify({ ...seed, narrator: { key: 'old', title: 'Old narrator' } }));
    expect(await service.resolve(subject)).toMatchObject({ seed, volume: { prev: 'first' } });
  },
);

it('retries a series resolution after the cached promise rejects', async () => {
  vi.spyOn(StoryGuideFeature.prototype, 'resolveSubject').mockResolvedValue(subject as StoryGuideSubject);
  const resolve = vi.fn().mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue({ volume: second });
  const pipeline = { name: 'x1.w', kind: 'plus', steps: [], assembleVersion: 1 };
  const feature = new SelectedStoryGuideFeature(
    [null, null, null, null, null, pipeline] as never,
    {} as never,
    { select: () => pipeline } as never,
    {} as never,
    { resolve, record: vi.fn() },
    { artifactInfo: vi.fn() },
  ).forPipeline();
  const ref = { type: 'book-file', bookId: 2, fileId: 2 } as const;
  await expect(feature.resolveSubject(ref)).rejects.toThrow('temporary failure');
  await expect(feature.resolveSubject(ref)).resolves.toEqual({ ...subject, volume: second });
  await expect(feature.resolveSubject(ref)).resolves.toEqual({ ...subject, volume: second });
  expect(resolve).toHaveBeenCalledTimes(2);
});

function namedBook(passages: string[][], entries: Parameters<typeof syntheticNames>[1]) {
  const text = syntheticText(passages);
  const merge = mergePlusNames(text.passages, syntheticNames(text, entries));
  const review = applyPlusReview([], merge, text);
  return { text, merge, review };
}

function candidateBook(sameKind: number, differentKind: number) {
  const { text, merge, review } = namedBook([['Tavi watched Rian.', 'Rian waved.']], {
    c1p1: [['Tavi'], ['Rian']],
    c1p2: [['Rian']],
  });
  const ledger = Array.from({ length: sameKind + differentKind }, (_, index) => ({
    key: `earlier-${index}`,
    name: `Earlier ${index}`,
    names: [index === 0 ? 'rian' : 'tavi'],
    kind: index < differentKind ? ('place' as const) : ('character' as const),
    first: 1,
    last: 1,
    positions: [1],
    tier: 'line' as const,
    joins: [],
  }));
  return fakeStepContext({ text: { book: text }, merge: { book: merge }, review: { cast: review } }, undefined, {
    volume: second,
    seed: { ...seed, ledger },
  });
}

it('asks all 151 same-kind pairs when the other 50 overlap only by name', async () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const ctx = candidateBook(151, 50);
  await seriesIdentityStep((value) => value).run(ctx, { id: 'book' });
  const pairs = ctx.requests.flatMap(({ user }) => JSON.parse(user));
  expect(pairs).toHaveLength(151);
  expect(pairs.every(({ current, previous }) => current.kind === previous.kind)).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('asked=151 capped=0'));
});

it('asks the entry with more passages first when the series candidate budget fills', async () => {
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  const ctx = candidateBook(202, 0);
  await seriesIdentityStep((value) => value).run(ctx, { id: 'book' });
  const pairs = ctx.requests.flatMap(({ user }) => JSON.parse(user));
  expect(pairs).toHaveLength(200);
  expect(pairs[0].current.name).toBe('Rian');
  expect(log).toHaveBeenCalledWith(expect.stringContaining('asked=200 capped=2'));
});

it('keeps the Book 1 death as the only death record when Book 2 sets death again', async () => {
  const { text, merge, review } = namedBook([['Tavi appeared.']], { c1p1: [['Tavi']] });
  const entry = {
    key: 'tavi',
    name: 'Tavi',
    names: ['tavi'],
    kind: 'character' as const,
    first: 1,
    last: 1,
    positions: [1],
    joins: [],
    tier: 'line' as const,
  };
  const origin = { book: 1, chapter: 'Part 1', at: { s: 0, end: true as const } };
  const death = { text: 'Died in Book 1', origin, era: 'present' as const, from: -1 };
  const prior: ClosingState = {
    ...seed,
    ledger: [entry],
    cards: { tavi: { tier: 'line', texts: {}, lists: { deathHistory: [death] }, appearances: 1, seenPresent: true } },
  };
  const ctx = fakeStepContext(
    {
      text: { book: text },
      merge: { book: merge },
      review: { cast: review },
      series: { book: { keys: { 0: 'tavi' }, ledger: [entry], joins: [], carryFrom: { 0: 0 } } },
      profiles: { c1: { unit: 0, era: 'present', changes: [{ id: 0, tier: 'line', appeared: true, died: true }], events: [] } },
    },
    undefined,
    { key: 'second', volume: { ...second, prev: 'first' }, seed: prior },
  );
  const read = vi.fn().mockResolvedValue({ book: { sections: [{ index: 0, text: 'Tavi appeared.' }] } });
  const stored = (await seriesClosingStep({ read }, false).run(ctx, { id: 'book' })) as StoredClosing;
  const closing = JSON.parse(gunzipSync(Buffer.from(stored.compressed, 'base64')).toString()) as ClosingState;
  expect(closing.cards.tavi.lists.deathHistory).toEqual([death]);
});
