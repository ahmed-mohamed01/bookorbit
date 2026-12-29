import { describe, expect, it } from 'vitest';
import type { GuardianOpinion, OpinionSources } from '../opinions/opinion-sources';
import { NO_MORE_TEXT } from './reader-reviews';
import { recordText, reviewsRead } from './record-text';

const review = (id: string, body: string) => ({ id, title: 't', body, ratings: { overall: 5, story: 5, performance: 5 }, submittedAt: null });
const sources = (helpful: number, critical: number): OpinionSources => ({
  audible: {
    rating: null,
    helpful: Array.from({ length: helpful }, (_, i) => review(`h${i}`, 'h'.repeat(1900))),
    critical: Array.from({ length: critical }, (_, i) => review(`c${i}`, 'c'.repeat(1900))),
  },
  critics: [],
});

describe('record text', () => {
  it('keeps both favourable and critical reviews inside the budget', () => {
    const text = recordText('blurb', sources(25, 15));
    expect(text.helpful.length).toBeGreaterThan(0);
    expect(text.critical.length).toBeGreaterThan(0);
    expect([...text.helpful, ...text.critical].join('').length).toBeLessThanOrEqual(24_000);
  });

  it('gives the whole budget to favourable reviews when none are critical', () => {
    expect(recordText(null, sources(25, 0)).helpful.join('').length).toBeGreaterThan(recordText(null, sources(25, 15)).helpful.join('').length);
  });

  it('includes a critic excerpt and counts it with the reader reviews', () => {
    const excerpt = 'A critic praises the setting.';
    const text = recordText('blurb', {
      ...sources(1, 1),
      critics: [
        {
          excerpt,
          review: { source: 'guardian', title: 'Review', url: 'https://example.com/review', stars: null, publishedAt: '2026-12-01' },
        },
      ],
    });
    expect(text.critics).toEqual([excerpt]);
    expect(reviewsRead(text)).toBe(3);
  });

  it('has no reviews when nothing is saved', () => {
    const text = recordText('blurb', undefined);
    expect(text).toEqual({ publisher: 'blurb', critics: [], helpful: [], critical: [], threads: [], from: [] });
    expect(reviewsRead(text)).toBe(0);
  });

  it('adds only empty threads and the sources when there is no extra text', () => {
    expect(recordText('blurb', sources(1, 0))).toEqual({
      publisher: 'blurb',
      critics: [],
      helpful: [`t\n${'h'.repeat(1900)}\nRatings out of five (overall, story, narration): 5, 5, 5`],
      critical: [],
      threads: [],
      from: ['audible'],
    });
  });

  const reader = (rating: number) => ({ id: '1', text: 'r'.repeat(100), rating, likes: 0 });
  const npr = {
    excerpt: 'A staff pick.',
    review: { source: 'npr' as const, title: 'Books We Love', url: 'https://example.com/npr', stars: null, publishedAt: '2026-12-01' },
  };

  it('names the sources whose text was sent, in a fixed order', () => {
    const more = { critics: [npr], hardcover: [reader(5)], goodreads: [reader(2)], threads: ['Try this one.'] };
    const text = recordText('blurb', sources(1, 0), more);
    expect(text.from).toEqual(['audible', 'npr', 'hardcover', 'goodreads', 'reddit']);
    expect(text.threads).toEqual(['Try this one.']);
    expect(reviewsRead(text)).toBe(4);
  });

  it('leaves out a source with no text in the sample', () => {
    const more = { ...NO_MORE_TEXT, critics: [{ ...npr, excerpt: '' }], hardcover: [reader(5)] };
    expect(recordText('blurb', sources(20, 0), more, 0).from).toEqual([]);
    expect(recordText('blurb', undefined, more).from).toEqual(['hardcover']);
    const crowded = { ...NO_MORE_TEXT, hardcover: Array.from({ length: 15 }, (_, i) => ({ ...reader(5), id: String(i) })) };
    const goodreadsLast = { ...crowded, goodreads: [reader(5)] };
    expect(recordText('blurb', sources(0, 0), goodreadsLast).from).toEqual(['hardcover', 'goodreads']);
  });

  it("names the product whose listeners were read, and none when no listener's review was", () => {
    const heard = (helpful: number): OpinionSources => ({ ...sources(0, 0), audible: { ...sources(helpful, 0).audible!, audibleId: 'B08G9PRS1K' } });
    const more = { ...NO_MORE_TEXT, hardcover: [reader(5)] };
    expect(recordText('blurb', heard(1), more).audibleId).toBe('B08G9PRS1K');
    expect(recordText('blurb', heard(0), more)).not.toHaveProperty('audibleId');
    expect(recordText('blurb', sources(1, 0))).not.toHaveProperty('audibleId');
  });

  it('does not count thread talk as reviews', () => {
    const text = recordText('blurb', undefined, { ...NO_MORE_TEXT, threads: ['Try this one.', 'Skip it.'] });
    expect(text.from).toEqual(['reddit']);
    expect(reviewsRead(text)).toBe(0);
  });

  describe('Book Marks quotes', () => {
    const quotes = [{ outlet: 'NPR', text: 'Lovely.' }];
    const bookmarks = (more: { outlet: string; text: string }[] = []): GuardianOpinion => {
      const all = [...quotes, ...more];
      return {
        excerpt: all.map(({ outlet, text }) => `${outlet}: ${text}`).join('\n'),
        review: { source: 'bookmarks', title: 'Nova', url: 'https://example.com/marks', stars: null, publishedAt: '', quotes: all },
      };
    };

    it("leaves out a quote from NPR beside NPR's own review", () => {
      const text = recordText('blurb', undefined, { ...NO_MORE_TEXT, critics: [npr, bookmarks([{ outlet: 'The Paper', text: 'Slow.' }])] });
      expect(text.critics).toEqual(['A staff pick.', 'The Paper: Slow.']);
      expect(text.from).toEqual(['npr', 'bookmarks']);
    });

    it("leaves out a quote from Kirkus beside Kirkus' own page", () => {
      const kirkus: GuardianOpinion = { excerpt: 'Read it.', review: { ...npr.review, source: 'kirkus', url: 'https://example.com/kirkus' } };
      const marks = bookmarks([{ outlet: 'Kirkus', text: 'Rich.' }]);
      const text = recordText('blurb', undefined, { ...NO_MORE_TEXT, critics: [kirkus, marks] });
      expect(text.critics).toEqual(['Read it.', 'NPR: Lovely.']);
      expect(text.from).toEqual(['kirkus', 'bookmarks']);
    });

    it('still names Book Marks when every quote was left out, so the record is not written again every day', () => {
      const text = recordText('blurb', undefined, { ...NO_MORE_TEXT, critics: [npr, bookmarks()] });
      expect(text.critics).toEqual(['A staff pick.']);
      expect(text.from).toEqual(['npr', 'bookmarks']);
      expect(reviewsRead(text)).toBe(1);
    });

    it('does not name a Book Marks page that never had text', () => {
      const empty = { ...bookmarks(), excerpt: '' };
      expect(recordText('blurb', undefined, { ...NO_MORE_TEXT, critics: [npr, empty] }).from).toEqual(['npr']);
    });
  });
});
