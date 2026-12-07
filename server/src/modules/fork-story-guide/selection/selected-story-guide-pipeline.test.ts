import type { ForkStoryGuideSettings } from '@bookorbit/types';
import { createStoryGuidePipeline, storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import { createPlusStoryGuidePipeline } from '../plus/create-plus-pipeline';
import { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

function fixture() {
  const source = { read: vi.fn() };
  const upstream = createStoryGuidePipeline(source);
  const upstreamName = storyGuidePipelineName(upstream.steps, upstream.assembleVersion);
  const settings: ForkStoryGuideSettings = { pipeline: 'plus', cards: true };
  const selected = new SelectedStoryGuidePipeline(upstream, source, { get: () => settings });
  return { source, upstream, upstreamName, settings, selected };
}

it('selects the Plus variants according to the cards setting', () => {
  const { selected, settings } = fixture();
  expect(selected.select().name).toMatch(/\.ca30\.p27$/);
  settings.cards = false;
  expect(selected.select().name).toMatch(/\.p27$/);
  expect(selected.select().name).not.toContain('.ca');
});

it('preserves the upstream pipeline and resolves its exact name in either mode', () => {
  const { selected, settings, upstream, upstreamName } = fixture();
  const original = selected.select(upstreamName);
  expect(original).toEqual({ ...upstream, name: upstreamName, kind: 'upstream' });
  settings.pipeline = 'upstream';
  expect(selected.select()).toBe(original);
});

it.each(['plus', 'upstream'] as const)('uses the current %s pipeline for former BK and unknown names', (pipeline) => {
  const { selected, settings } = fixture();
  settings.pipeline = pipeline;
  for (const name of ['x1.bk123.as1', 'nonsense', 'x1.te1.as1']) {
    expect(selected.select(name)).toBe(selected.select());
  }
});

it('resolves a queued cut with its original section and cards setting', () => {
  const { selected, source, settings } = fixture();
  settings.pipeline = 'upstream';
  const cut = createPlusStoryGuidePipeline(source, { throughSection: 40, cards: true });
  expect(cut.name).toMatch(/^cut14\.1\./);
  expect(selected.select(cut.name).name).toBe(cut.name);
});
