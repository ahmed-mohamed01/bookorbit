import { describe, expect, it } from 'vitest';

import { cleanText, splitSeriesTitle, uniqueBooks } from './list-book';

describe('splitSeriesTitle', () => {
  it.each([
    ['Unsouled (Cradle, #1)', 'Unsouled', 'Cradle', '1'],
    ['Domestication (Battle Mage Farmer #1)', 'Domestication', 'Battle Mage Farmer', '1'],
    ['Threshing Day (The Empyrean, #3.5)', 'Threshing Day', 'The Empyrean', '3.5'],
    ['Edgedancer (The Stormlight Archive, #2.5; Cosmere, #9)', 'Edgedancer', 'The Stormlight Archive', '2.5'],
    ['The Trilogy (A Series, #1-3)', 'The Trilogy', 'A Series', null],
    ['Book (Series (Part), #2)', 'Book', 'Series (Part)', '2'],
    ['1Q84', '1Q84', null, null],
    ['Mother of Learning: ARC 1 (Kindle Edition)', 'Mother of Learning: ARC 1', null, null],
    ['Raja the Gullible (and His Mother)', 'Raja the Gullible (and His Mother)', null, null],
  ])('reads %s', (value, title, seriesName, seriesIndex) => {
    expect(splitSeriesTitle(value)).toEqual({ title, seriesName, seriesIndex });
  });
});

describe('cleanText', () => {
  it('decodes entities and joins spaces', () => {
    expect(cleanText(' Hemlock &amp; Silver&#39;s\n  Tale ')).toBe("Hemlock & Silver's Tale");
    expect(cleanText('Q&A')).toBe('Q&A');
  });

  it('reads nothing from prose or from another type', () => {
    expect(cleanText('word '.repeat(300))).toBe('');
    expect(cleanText(1984)).toBe('');
  });
});

describe('uniqueBooks', () => {
  it('keeps the first of a book listed twice and both volumes of one title', () => {
    const book = { title: 'Regicide', authors: ['Dakota Krout'], seriesName: 'A', seriesIndex: '1' };
    const second = { ...book, seriesIndex: '2' };
    expect(uniqueBooks([book, { ...book, title: 'REGICIDE' }, second])).toEqual([book, second]);
  });
});
