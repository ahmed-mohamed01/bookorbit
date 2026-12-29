import { describe, expect, it } from 'vitest';

import { orderedPoints, redditSummary } from './summary-text';

describe('orderedPoints', () => {
  const points = ['Narration: Warm voices.', 'Plot: Brisk.', 'Writing: The narrative is plain.'];

  it('moves the narration point last when listener reviews were read', () => {
    expect(orderedPoints(points, true)).toEqual(['Plot: Brisk.', 'Writing: The narrative is plain.', 'Narration: Warm voices.']);
  });

  it.each(['Narration', 'narration', 'Narrator', 'Audiobook performance', '**Narration**'])(
    'drops a "%s" point without listener reviews',
    (topic) => {
      expect(orderedPoints([`${topic}: Warm voices.`, 'Plot: Brisk.', 'Narrative voice: Wry.'], false)).toEqual([
        'Plot: Brisk.',
        'Narrative voice: Wry.',
      ]);
    },
  );

  it.each(['Narration is warm throughout.', 'narrators differ in skill.', 'Narrated with care by two voices.', '**Narration** is warm.'])(
    'drops "%s", which names no topic, without listener reviews',
    (point) => {
      expect(orderedPoints([point, 'Plot: Brisk.'], false)).toEqual(['Plot: Brisk.']);
      expect(orderedPoints([point, 'Plot: Brisk.'], true)).toEqual([point, 'Plot: Brisk.']);
    },
  );

  it('keeps a point about the story when it only sounds like narration', () => {
    const story = ['Narrative drive is strong.', 'Characters: Narrated by a liar.', 'The narrator lies.'];
    expect(orderedPoints(story, false)).toEqual(story);
  });

  it('gives every narration topic the one name the apps know', () => {
    expect(orderedPoints(['Narrator: Warm voices.'], true)).toEqual(['Narration: Warm voices.']);
  });
});

describe('redditSummary', () => {
  it('keeps at most three sentences, ending at a sentence end', () => {
    expect(redditSummary(' Readers  love it. It starts slow! Is it for Dr. Who fans? Some quit. More. ')).toBe(
      'Readers love it. It starts slow! Is it for Dr. Who fans?',
    );
  });

  it('drops a last sentence that was cut off, and ends a lone one', () => {
    expect(redditSummary('Readers love it. It starts slow and')).toBe('Readers love it.');
    expect(redditSummary('Readers love it')).toBe('Readers love it.');
  });

  it('keeps whole sentences within the length limit', () => {
    const sentence = `Many ${'word '.repeat(70).trim()}.`;
    expect(redditSummary(`Short one. ${sentence} ${sentence}`)).toBe(`Short one. ${sentence}`);
  });

  it('cuts a first sentence over the limit at a word', () => {
    const summary = redditSummary(`Many ${'word '.repeat(200).trim()}. More.`)!;
    expect(summary).toMatch(/^Many (?:word )+word…$/);
    expect(summary.length).toBeLessThanOrEqual(600);
    expect(summary.length).toBeGreaterThan(590);
    expect(redditSummary('x'.repeat(900))).toHaveLength(600);
  });

  it.each([undefined, null, 5, '', '  '])('gives null for %s', (value) => {
    expect(redditSummary(value)).toBeNull();
  });
});
