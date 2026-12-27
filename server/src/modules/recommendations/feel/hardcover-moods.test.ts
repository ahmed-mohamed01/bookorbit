import { describe, expect, it } from 'vitest';

import { hardcoverFeel } from './hardcover-moods';

const tags = (entries: [string, number][]) => entries.map(([tag, count]) => ({ tag, count, category: 'x' }));

// Carl's Doomsday Scenario as Hardcover tags it.
const dungeonCrawlerCarl = {
  Mood: tags([
    ['Adventurous', 137],
    ['funny', 126],
    ['lighthearted', 54],
    ['tense', 40],
    ['dark', 38],
    ['mysterious', 20],
    ['emotional', 16],
    ['hopeful', 10],
  ]),
  Tag: tags([
    ['Loveable Characters', 107],
    ['A mix driven', 64],
    ['Plot driven', 38],
    ['Character driven', 15],
    ['LitRPG', 6],
  ]),
  'Content Warning': tags([
    ['Violence', 5],
    ['Murder', 2],
    ['Death', 2],
  ]),
};

describe('hardcoverFeel', () => {
  it('reads the moods readers agree on into axes', () => {
    const feel = hardcoverFeel(dungeonCrawlerCarl)!;
    expect(feel.axes.humour!.value).toBe(1);
    expect(feel.axes.tone!.value).toBeGreaterThan(0.6);
    expect(feel.axes.tone!.value).toBeLessThan(0.8);
    expect(feel.axes.drive!.value).toBeCloseTo((64 * 0.5 + 15) / (64 + 38 + 15), 2);
    expect(feel.axes.progression!.value).toBe(1);
    expect(feel.axes.violence!.value).toBe(1);
    expect(feel.sources?.tone).toBe('hardcover');
  });

  it('ignores moods too few readers gave', () => {
    const feel = hardcoverFeel(dungeonCrawlerCarl)!;
    // Mysterious (20) and emotional (16) are under a fifth of adventurous (137).
    expect(feel.axes.emotion).toBeUndefined();
  });

  it('grows confidence with the number of readers', () => {
    const few = hardcoverFeel({ Mood: tags([['dark', 3]]) })!;
    const many = hardcoverFeel({ Mood: tags([['dark', 60]]) })!;
    expect(few.axes.tone!.confidence).toBeLessThan(0.3);
    expect(many.axes.tone!.confidence).toBeGreaterThan(0.9);
  });

  it('returns nothing when readers agreed on nothing', () => {
    expect(hardcoverFeel({ Mood: tags([['dark', 2]]) })).toBeUndefined();
    expect(hardcoverFeel(null)).toBeUndefined();
    expect(hardcoverFeel({ Mood: 'oops' })).toBeUndefined();
  });
});
