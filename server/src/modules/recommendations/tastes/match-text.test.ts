import { describe, expect, it } from 'vitest';

import { matchNames, matchTexts, textsHash } from './match-text';
import { record } from './testing';

describe('match texts', () => {
  it('hides the title, the short title and the series in every text', () => {
    const names = matchNames('Dungeon Crawler Carl: A LitRPG', 'Dungeon Crawler');
    expect(names).toEqual(['Dungeon Crawler Carl: A LitRPG', 'Dungeon Crawler Carl', 'Dungeon Crawler']);
    const texts = matchTexts(
      record(['DUNGEON  CRAWLER CARL is funny', 'Dungeon Crawlers are fun'], ["the Dungeon Crawler's pace"], {
        about: 'Dungeon Crawler Carl: A LitRPG follows Carl.',
        tags: ['dungeon crawler', 'funny'],
      }),
      names,
    );
    expect(texts).toEqual({
      appeal: ['this book is funny', 'Dungeon Crawlers are fun'],
      putOffs: ["the this book's pace"],
      about: 'this book follows Carl. Tags: this book, funny.',
    });
  });

  it('treats a name as plain text, does not hide inside its own replacement, and skips short names', () => {
    const hide = (text: string, ...names: string[]) => matchTexts(record([text]), names).appeal[0];
    expect(hide('What If? (2) is clever', 'What If? (2)', 'Book')).toBe('this book is clever');
    expect(hide('Ender\u2019s Game holds up', "Ender's Game")).toBe('this book holds up');
    expect(hide('It is scary', 'It')).toBe('It is scary');
    expect(hide('Élan vital', 'lan')).toBe('Élan vital');
  });

  it('adds subgenres and the first 20 tags to the about text only when there are any', () => {
    expect(matchTexts(record([]), []).about).toBe('A crew crosses the desert.');
    const tags = Array.from({ length: 25 }, (_, i) => `t${i}`);
    expect(matchTexts(record([], [], { subgenres: ['a', 'b'], tags }), []).about).toBe(
      `A crew crosses the desert. Subgenres: a, b. Tags: ${tags.slice(0, 20).join(', ')}.`,
    );
  });

  it('gives a new hash for any change of an embedded text, and none for other changes', () => {
    const hash = (...book: Parameters<typeof record>) => textsHash(matchTexts(record(...book), []));
    const base = hash(['a', 'b'], ['c']);
    expect(hash(['a', 'b'], ['c'], { reviewsRead: 99 }, 'few')).toBe(base);
    expect(hash(['a'], ['b', 'c'])).not.toBe(base);
    expect(hash(['a', 'b'], ['c'], { about: 'Else.' })).not.toBe(base);
  });
});
