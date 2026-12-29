import { describe, expect, it } from 'vitest';

import type { GuardianOpinion } from '../opinions/opinion-sources';
import { criticOpinion, withoutRepeatedQuotes, type CriticPage, type CriticSite } from './critic-site';

const page = (extra: Partial<CriticPage> = {}): CriticPage => ({
  title: 'Nova',
  authors: ['A. Writer'],
  isbns: [],
  verdict: null,
  starred: false,
  label: null,
  quote: null,
  quotes: [],
  forAi: [],
  publishedAt: null,
  ...extra,
});
const review = (site: CriticSite, extra: Partial<CriticPage>) => criticOpinion(site, 'https://critics.test/nova', page(extra)).review;

describe('criticOpinion', () => {
  it.each([
    [{ starred: true }, 'positive'],
    [{ starred: true, label: 'Skip It' }, 'positive'],
    [{ label: 'GET IT' }, 'positive'],
    [{ label: ' skip it ' }, 'negative'],
    [{ label: 'Our Verdict' }, null],
    [{}, null],
  ] as const)('reads the Kirkus verdict %j as %s', (extra, tone) => {
    expect(review('kirkus', extra).tone).toBe(tone);
  });

  it.each(['positive', 'mixed', 'negative', null] as const)("gives Book Marks' own verdict %s", (verdict) => {
    expect(review('bookmarks', { verdict, starred: true, label: 'SKIP IT' }).tone).toBe(verdict);
  });

  it('marks a starred Kirkus review and gives quotes for Book Marks only', () => {
    const quotes = [{ outlet: 'The Paper', text: 'Good.' }];
    expect(review('kirkus', { starred: true, quotes })).toMatchObject({ starred: true });
    expect(review('kirkus', { starred: true, quotes })).not.toHaveProperty('quotes');
    expect(review('kirkus', {})).not.toHaveProperty('starred');
    expect(review('bookmarks', { starred: true, quotes })).toMatchObject({ quotes });
    expect(review('bookmarks', { starred: true, quotes })).not.toHaveProperty('starred');
  });
});

describe('withoutRepeatedQuotes', () => {
  const own = (source: 'guardian' | 'npr', excerpt = 'Its own words.'): GuardianOpinion => ({
    excerpt,
    review: { source, title: 'Nova', url: `https://${source}.test`, stars: null, publishedAt: '' },
  });
  const outlets = ['The Guardian (UK)', 'NPR', 'The Paper', 'Guardian', 'The Manila Guardian'];
  const bookmarks = criticOpinion('bookmarks', 'https://critics.test/nova', page({ quotes: outlets.map((outlet) => ({ outlet, text: 'Good.' })) }));
  const left = (critics: GuardianOpinion[]) =>
    withoutRepeatedQuotes([...critics, bookmarks])
      .at(-1)!
      .review.quotes!.map(({ outlet }) => outlet);

  it('leaves out only the quotes of a paper whose own review is there', () => {
    expect(left([])).toEqual(outlets);
    expect(left([own('guardian')])).toEqual(['NPR', 'The Paper', 'The Manila Guardian']);
    expect(left([own('npr')])).toEqual(['The Guardian (UK)', 'The Paper', 'Guardian', 'The Manila Guardian']);
    expect(left([own('guardian', '')])).toEqual(outlets);
  });

  it.each(['Kirkus', 'Kirkus Reviews'])("leaves out the quote from %s beside Kirkus' own page, whichever comes first", (outlet) => {
    const quotes = [
      { outlet, text: 'Rich.' },
      { outlet: 'Kirkus Tribune', text: 'Good.' },
    ];
    const marks = criticOpinion('bookmarks', 'https://critics.test/marks', page({ quotes }));
    const kirkus = criticOpinion('kirkus', 'https://critics.test/kirkus', page({ quote: 'Read it.', forAi: ['Read it.'] }));
    const [first, second] = withoutRepeatedQuotes([kirkus, marks]);
    expect(first).toEqual(kirkus);
    expect(second.review.quotes).toEqual([quotes[1]]);
    expect(withoutRepeatedQuotes([marks, kirkus])).toEqual([second, first]);
    expect(withoutRepeatedQuotes([marks])).toEqual([marks]);
  });

  it('takes them out of the text too, and keeps the entry when none is left', () => {
    const [, partly] = withoutRepeatedQuotes([own('guardian'), bookmarks]);
    expect(partly.excerpt).toBe('NPR: Good.\nThe Paper: Good.\nThe Manila Guardian: Good.');
    expect(partly.review.excerpt).toBe(partly.excerpt);
    const only = criticOpinion('bookmarks', 'https://critics.test/nova', page({ verdict: 'mixed', quotes: [{ outlet: 'NPR', text: 'Good.' }] }));
    const [, emptied] = withoutRepeatedQuotes([own('npr'), only]);
    expect(emptied).toMatchObject({ excerpt: '', review: { source: 'bookmarks', tone: 'mixed', quotes: [], excerpt: null } });
  });
});
