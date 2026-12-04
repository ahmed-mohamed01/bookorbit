import type { ReadBookKnowledgeMode } from '../plus/plus-mode';
import { describe, expect, it, vi } from 'vitest';
import { StoryGuideEstimator } from '../../story-guides/story-guide-estimator.service';
import { PlusStoryGuideEstimator } from './plus-story-guide-estimator';

const text = { fileId: 5, textKey: 'key', sections: [{ words: 1000 }], language: 'en' };
const models = { fast: { connectionId: 1, model: 'm' } };
const upstream = { words: 1000, minutes: 3, cost: 0.05 };

const priced = { fast: { prices: { input: 1, output: 1 } }, careful: { prices: { input: 1, output: 1 } } };

function dependencies(slots: unknown = priced): ConstructorParameters<typeof StoryGuideEstimator> {
  const settings = { slots: vi.fn().mockResolvedValue(slots) };
  const rates = { table: vi.fn().mockResolvedValue({ msPerUnit: () => 60_000 }) };
  return [settings, {}, rates] as never;
}

function make(slots?: unknown, mode?: ReadBookKnowledgeMode) {
  return new PlusStoryGuideEstimator(dependencies(slots), undefined, mode, () => true);
}

describe('PlusStoryGuideEstimator', () => {
  it("returns upstream's figures untouched when isPlus is false", async () => {
    const deps = dependencies();
    const readMode = vi.fn().mockResolvedValue('fiction');
    const estimator = new PlusStoryGuideEstimator(deps, 0, readMode, () => false);
    const original = new StoryGuideEstimator(...deps);
    const book = {
      ...text,
      sections: [
        { s: 0, words: 1000 },
        { s: 1, words: 2000 },
      ],
    };
    const steps = ['lines'];
    const progress = { order: ['text', 'lines'], phase: 'text', done: 1, total: 1 };
    expect(await estimator.estimate(book, steps, models)).toEqual(await original.estimate(book, steps, models));
    expect(await estimator.minutesLeft(book, steps, models, progress)).toBe(await original.minutesLeft(book, steps, models, progress));
    expect(readMode).not.toHaveBeenCalled();
  });

  it('leaves other steps to upstream', async () => {
    const spy = vi.spyOn(StoryGuideEstimator.prototype, 'estimate').mockResolvedValue(upstream);
    try {
      expect(await make().estimate(text, ['names'], {})).toBe(upstream);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['fiction', 'nonfiction', null] as const)('prices and times the Plus lines pass for saved mode %s', async (mode) => {
    const estimator = make(priced, vi.fn().mockResolvedValue(mode));
    const steps = ['lines'];
    const progress = { order: ['text', 'lines'], phase: 'text', done: 1, total: 1 };
    const book = { ...text, sections: [{ words: 1000 }, { words: 1000 }, { words: 1000 }] };
    const estimate = await estimator.estimate(book, steps, models);
    const minutes = await estimator.minutesLeft(book, steps, models, progress);
    if (mode === 'fiction') {
      expect(estimate).toEqual({ words: 3000, cost: 0, minutes: 0 });
      expect(minutes).toBe(1);
    } else {
      expect(estimate.cost).toBeGreaterThan(0);
      expect(minutes).toBe(3);
    }
  });

  it('prices and times the sequential strand call once per section', async () => {
    const estimator = make();
    const book = { ...text, sections: [{ words: 12_000 }, { words: 1000 }] };
    expect(await estimator.estimate(book, ['strands'], models)).toEqual({ words: 13_000, minutes: 2, cost: 0.0021 });
    expect(await estimator.minutesLeft(book, ['strands'], models, { order: ['strands'], phase: 'strands', done: 1, total: 2 })).toBe(1);
  });

  it('prices one guise call before detection and uses the live unit count during detection', async () => {
    const estimator = make();
    expect(await estimator.estimate(text, ['guises'], models)).toEqual({ words: 1000, minutes: 1, cost: 0.0075 });
    expect(await estimator.minutesLeft(text, ['guises'], models, { order: ['guises'], phase: 'guises', done: 1, total: 3 })).toBe(2);
  });

  it('budgets for one conditional narrator call on the careful slot', async () => {
    const estimator = make({ fast: { prices: null }, careful: { prices: { input: 2, output: 3 } } });
    expect(await estimator.estimate(text, ['pov-naming'], models)).toEqual({ words: 1000, minutes: 1, cost: 0.0049 });
  });
});
