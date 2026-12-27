import { describe, expect, it } from 'vitest';

import { planQueries } from './web-queries';

const standalone = (title: string) => ({ title, authors: [], seriesName: null, lane: null });

const NOW = new Date('2026-12-26T12:00:00Z');

describe('planQueries', () => {
  it('includes the series, first author and lane for a series anchor, and title and author for a standalone', () => {
    const recent = [
      { title: 'Anarchist', authors: ['Alexander Olson', 'Second Author'], seriesName: 'Ends of Magic', lane: 'litrpg' as const },
      { title: 'Anathem', authors: ['Neal Stephenson'], seriesName: null, lane: null },
    ];
    const queries = planQueries({ weights: {}, recent, moods: [] }, NOW, 0, 4);
    expect(queries.slice(0, 2).map(({ text }) => text)).toEqual([
      'books like Ends of Magic Alexander Olson LitRPG progression fantasy',
      'what to read after Anathem Neal Stephenson',
    ]);
  });

  it('uses one slot per series and fills the freed slot with the next anchor', () => {
    const series = { authors: ['Alexander Olson'], seriesName: 'Ends of Magic', lane: null };
    const recent = [
      { ...series, title: 'Antimage' },
      { ...series, title: 'Anarchist', seriesName: 'ENDS OF MAGIC' },
      { title: 'Anathem', authors: ['Neal Stephenson'], seriesName: null, lane: null },
    ];
    for (const run of [0, 1]) {
      const books = planQueries({ weights: {}, recent, moods: [] }, NOW, run, 4).filter(({ kind }) => kind === 'book');
      expect(books).toHaveLength(2);
      expect(books.filter(({ text }) => /ends of magic/i.test(text))).toHaveLength(1);
      expect(books.some(({ text }) => text.includes('Anathem Neal Stephenson'))).toBe(true);
    }
  });

  it('asks about recent books first, then the reader lanes by weight', () => {
    const queries = planQueries(
      { weights: { science_fiction: 11, litrpg: 9, fantasy: 7 }, recent: ['Antimage', 'Anathem'].map(standalone), moods: [] },
      NOW,
      0,
      6,
    );
    expect(queries).toHaveLength(6);
    expect(queries.slice(0, 2).map(({ kind }) => kind)).toEqual(['book', 'book']);
    expect(queries[0].text).toBe('books like Antimage');
    expect(queries[2]).toMatchObject({ kind: 'lane', lane: 'science_fiction' });
    expect(queries.filter(({ lane }) => lane === 'science_fiction').length).toBeGreaterThanOrEqual(2);
  });

  it('gives books at most half the queries', () => {
    const queries = planQueries({ weights: { fantasy: 1 }, recent: ['A', 'B', 'C', 'D', 'E', 'F'].map(standalone), moods: [] }, NOW, 0, 4);
    expect(queries.filter(({ kind }) => kind === 'book')).toHaveLength(2);
  });

  it('never asks more than the limit and never repeats itself', () => {
    const queries = planQueries({ weights: { fantasy: 1 }, recent: [], moods: ['dark', 'epic'] }, NOW, 3, 10);
    expect(queries.length).toBeLessThanOrEqual(10);
    expect(new Set(queries.map(({ text }) => text.toLowerCase())).size).toBe(queries.length);
    expect(queries.some(({ kind, text }) => kind === 'mood' && /^(dark|epic) fantasy books/.test(text))).toBe(true);
  });

  it('words the same taste differently on the next run', () => {
    const taste = { weights: { fantasy: 1 }, recent: ['Anathem'].map(standalone), moods: [] };
    expect(planQueries(taste, NOW, 0, 3).map(({ text }) => text)).not.toEqual(planQueries(taste, NOW, 1, 3).map(({ text }) => text));
  });

  it('falls back to fantasy and science fiction for a reader with no lanes yet', () => {
    const queries = planQueries({ weights: {}, recent: [], moods: [] }, NOW, 0, 2);
    expect(queries.map(({ lane }) => lane)).toEqual(['fantasy', 'fantasy']);
  });

  it('sends a title as a few plain words', () => {
    const [query] = planQueries(
      { weights: {}, recent: ['The Very Long Title: Of A Book That Goes On And On <script>'].map(standalone), moods: [] },
      NOW,
      0,
      1,
    );
    expect(query.text).toBe('books like The Very Long Title: Of A Book That');
  });
});
