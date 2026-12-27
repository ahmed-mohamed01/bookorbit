import { describe, expect, it } from 'vitest';

import {
  confirmFeel,
  FEEL_VERSION,
  feelPart,
  feelSimilarity,
  sharedTraits,
  underAiLead,
  themeBonus,
  voteFeelFactor,
  type FeelAxes,
  type FeelProfile,
} from './feel';

const profile = (values: Partial<Record<keyof FeelAxes, number>>, confidence = 0.9, themes: string[] = []): FeelProfile => ({
  version: FEEL_VERSION,
  axes: Object.fromEntries(Object.entries(values).map(([axis, value]) => [axis, { value, confidence }])),
  themes,
});

const cosyLitrpg = profile({ tone: 0.9, humour: 0.8, stakes: 0.15, pace: 0.5, density: 0.2, progression: 0.9 }, 0.9, ['reincarnation']);
const grimLitrpg = profile({ tone: 0.1, humour: 0.1, stakes: 0.9, pace: 0.7, density: 0.4, progression: 0.9 }, 0.9, ['reincarnation']);
const anathem = profile({ tone: 0.6, humour: 0.3, stakes: 0.5, pace: 0.15, density: 0.95, wonder: 0.95 });

describe('feelSimilarity', () => {
  it('scores near 1 for the same feel and low for the opposite', () => {
    expect(feelSimilarity(cosyLitrpg, cosyLitrpg)).toBe(1);
    expect(feelSimilarity(cosyLitrpg, grimLitrpg)!).toBeLessThan(0.35);
  });

  it('is unknown with fewer than four shared axes', () => {
    expect(feelSimilarity(cosyLitrpg, profile({ tone: 0.9, humour: 0.8, stakes: 0.1 }))).toBeNull();
    expect(feelSimilarity(cosyLitrpg, undefined)).toBeNull();
  });

  it('lets the surer side weigh more', () => {
    const unsure = profile({ tone: 0.1, humour: 0.1, stakes: 0.9, pace: 0.5 }, 0.1);
    const sure = profile({ tone: 0.9, humour: 0.8, stakes: 0.1, pace: 0.5, density: 0.1 }, 0.9);
    const mixed: FeelProfile = { ...sure, axes: { ...sure.axes, density: { value: 0.9, confidence: 0.05 } } };
    expect(feelSimilarity(cosyLitrpg, mixed)!).toBeGreaterThan(feelSimilarity(cosyLitrpg, unsure) ?? 0);
  });
});

describe('themes', () => {
  it('only break ties between books that already feel alike', () => {
    expect(themeBonus(cosyLitrpg, grimLitrpg, feelSimilarity(cosyLitrpg, grimLitrpg))).toBe(0);
    expect(themeBonus(cosyLitrpg, cosyLitrpg, 1)).toBeCloseTo(0.05);
  });
});

describe('voteFeelFactor', () => {
  it('keeps a full vote for a match, a third for a shared premise, and all of it when unknown', () => {
    expect(voteFeelFactor(1)).toBe(1);
    expect(voteFeelFactor(0)).toBeCloseTo(0.35);
    expect(voteFeelFactor(null)).toBe(1);
  });
});

describe('feelPart', () => {
  it('weighs every liked book, and names the one that adds the most', () => {
    const match = feelPart(cosyLitrpg, [
      { profile: grimLitrpg, weight: 1, title: 'Grim' },
      { profile: cosyLitrpg, weight: 0.8, title: 'Beware of Chicken' },
    ]);
    expect(match.anchor?.title).toBe('Beware of Chicken');
    const alone = feelPart(cosyLitrpg, [{ profile: cosyLitrpg, weight: 0.8, title: 'Beware of Chicken' }]).part;
    expect(match.part).toBeLessThan(alone);
    expect(match.part).toBeGreaterThan(0.5);
  });

  it('counts only likeness above the typical pair', () => {
    const typical = feelPart(cosyLitrpg, [{ profile: cosyLitrpg, weight: 1, title: 'A' }], 1);
    expect(typical.part).toBeCloseTo(0.5);
    const below = feelPart(cosyLitrpg, [{ profile: grimLitrpg, weight: 1, title: 'Grim' }], 0.9);
    expect(below.part).toBeLessThan(0.5);
    expect(below.anchor).toBeUndefined();
  });

  it('is lowered by a disliked anchor that feels the same', () => {
    const liked = feelPart(cosyLitrpg, [{ profile: cosyLitrpg, weight: 1, title: 'A' }]).part;
    const both = feelPart(cosyLitrpg, [
      { profile: cosyLitrpg, weight: 1, title: 'A' },
      { profile: cosyLitrpg, weight: -1, title: 'B' },
    ]).part;
    expect(both).toBeLessThan(liked);
  });

  it('is neutral when nothing is known', () => {
    expect(feelPart(undefined, [{ profile: cosyLitrpg, weight: 1, title: 'A' }]).part).toBe(0.5);
  });
});

describe('sharedTraits', () => {
  it('names the clearest traits both books share', () => {
    expect(sharedTraits(cosyLitrpg, cosyLitrpg)).toEqual(['lighthearted', 'progression']);
    expect(sharedTraits(cosyLitrpg, anathem)).toEqual([]);
  });

  it('skips traits either side is unsure of', () => {
    expect(sharedTraits(cosyLitrpg, profile({ tone: 0.95, humour: 0.9 }, 0.4))).toEqual([]);
  });
});

describe('confirmFeel', () => {
  const ai = (values: Partial<Record<keyof FeelAxes, number>>) => profile(values, 0.6);
  const moods = (values: Partial<Record<keyof FeelAxes, number>>, confidence: number) => profile(values, confidence);

  it('lets the AI read lead, and a mood enough readers gave only confirms it', () => {
    const merged = confirmFeel(ai({ tone: 0.8, pace: 0.8 }), moods({ tone: 0.7, pace: 0.1 }, 0.8))!;
    expect(merged.axes.tone).toEqual({ value: 0.8, confidence: 0.8 });
    expect(merged.axes.pace?.value).toBe(0.8);
    expect(merged.axes.pace?.confidence).toBeCloseTo(0.45);
    expect(merged.aiLeads).toBe(true);
  });

  it('ignores moods too few readers gave where the AI read the axis, and halves moods it did not read', () => {
    const merged = confirmFeel(ai({ tone: 0.8 }), moods({ tone: 0.1, humour: 0.9 }, 0.4))!;
    expect(merged.axes.tone).toEqual({ value: 0.8, confidence: 0.6 });
    expect(merged.axes.humour).toEqual({ value: 0.9, confidence: 0.2 });
    expect(merged.sources).toEqual({ tone: 'ai', humour: 'hardcover' });
  });

  it('reads a profile saved while Hardcover led with its Hardcover axes at half confidence', () => {
    const old: FeelProfile = { ...profile({ tone: 0.2, pace: 0.5 }, 0.8), sources: { tone: 'hardcover', pace: 'ai' } };
    const read = underAiLead(old);
    expect(read.axes.tone?.confidence).toBeCloseTo(0.4);
    expect(read.axes.pace?.confidence).toBe(0.8);
  });
});
