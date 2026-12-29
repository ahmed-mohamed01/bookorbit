import { describe, expect, it } from 'vitest';

import { hardcoverFeel, hardcoverTags } from './hardcover-moods';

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

describe('hardcoverTags', () => {
  it('keeps genre, mood and reader tags that three readers agree on', () => {
    const cached = {
      Genre: [
        { tag: 'Fantasy', count: 40 },
        { tag: 'Xianxia', count: 2 },
      ],
      Mood: [{ tag: 'Lighthearted', count: 12 }],
      Tag: [
        { tag: 'Found Family', count: 12 },
        { tag: 'farming', count: 3 },
      ],
      'Content Warning': [{ tag: 'Violence', count: 30 }],
    };
    expect(hardcoverTags(cached)).toEqual(['fantasy', 'found family', 'lighthearted', 'farming']);
    expect(hardcoverTags(undefined)).toEqual([]);
  });

  it('keeps the side of a contradiction most readers took, counting also those too few to keep', () => {
    const kept = (left: number, right: number) =>
      hardcoverTags({
        Tag: tags([
          ['Character driven', left],
          ['Plot driven', right],
          ['Cozy', 4],
        ]),
      });
    expect(kept(9, 3)).toEqual(['character driven', 'cozy']);
    expect(kept(9, 4)).toEqual(['cozy']);
    expect(kept(5, 2)).toEqual(['cozy']);
    expect(kept(4, 1)).toEqual(['cozy']);
    expect(hardcoverTags(dungeonCrawlerCarl)).not.toContain('a mix driven');
  });

  it('leaves out a tag with a blank name', () => {
    expect(hardcoverTags({ Tag: tags([['   ', 5]]) })).toEqual([]);
  });

  it('keeps the highest count when a tag occurs in multiple groups', () => {
    const cached = {
      Genre: [{ tag: 'Fantasy', count: 10 }],
      Mood: [{ tag: 'Lighthearted', count: 8 }],
      Tag: [
        { tag: ' fantasy ', count: 3 },
        { tag: 'Lighthearted', count: 12 },
        { tag: 'Farming', count: 5 },
      ],
    };
    expect(hardcoverTags(cached)).toEqual(['lighthearted', 'fantasy', 'farming']);
  });
});
