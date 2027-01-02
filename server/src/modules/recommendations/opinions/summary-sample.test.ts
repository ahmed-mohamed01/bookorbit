import { describe, expect, it } from 'vitest';

import type { AudibleReview, GuardianOpinion, OpinionSources } from './opinion-sources';
import { sampleReviews } from './opinions-summary.service';
import { NO_SITE_TEXT, sourceCounts, summarySample, textKinds, type SiteText } from './summary-sample';

const BUDGET = 24_000;
const listener = (id: string, body: string): AudibleReview => ({
  id,
  title: `Title ${id}`,
  body,
  ratings: { overall: 4, story: 4, performance: 5 },
  submittedAt: null,
});
const critic = (source: GuardianOpinion['review']['source'], excerpt: string): GuardianOpinion => ({
  excerpt,
  review: { source, title: 'x', url: `https://${source}.test/`, stars: null, publishedAt: '' },
});
const reader = (id: string, text: string) => ({ id, text, rating: 2, likes: 0 });
const size = (value: unknown) => JSON.stringify(value).length;
const long = (word: string, characters = 40_000) => `${word} `.repeat(characters / (word.length + 1));
const everything = (length: number): [OpinionSources, SiteText] => [
  {
    audible: { rating: null, helpful: [listener('h', long('ear', length))], critical: [listener('c', long('bad', length))] },
    critics: [critic('guardian', long('press', length))],
  },
  {
    hardcover: [reader('1', long('hard', length))],
    goodreads: [reader('2', long('good', length))],
    reddit: [long('talk', length)],
  },
];

describe('summarySample', () => {
  it('files every text under its source, and leaves a source without text out', () => {
    const sources = {
      audible: { rating: null, helpful: [listener('h', 'Nice')], critical: [] },
      critics: [critic('kirkus', 'Sharp'), critic('npr', '')],
    };
    expect(summarySample(sources, { ...NO_SITE_TEXT, hardcover: [reader('1', 'Slow')], reddit: ['Try it'] }, BUDGET)).toEqual({
      audible: { helpful: ['Title h\nRatings out of five (overall, story, narration): 4, 4, 5\nNice'], critical: [] },
      critics: [{ source: 'Kirkus', text: 'Sharp' }],
      hardcover: ['Rated 2 out of 5\nSlow'],
      reddit: ['Try it'],
    });
  });

  it('gives only the critics whose tone is asked for an index, their place among all critics', () => {
    const critics = [critic('kirkus', 'A'), critic('guardian', 'B'), critic('bookmarks', 'C'), critic('npr', 'D')];
    expect(summarySample({ audible: null, critics }, NO_SITE_TEXT, BUDGET).critics).toEqual([
      { source: 'Kirkus', text: 'A' },
      { index: 1, source: 'The Guardian', text: 'B' },
      { source: 'Book Marks', text: 'C' },
      { index: 3, source: 'NPR', text: 'D' },
    ]);
  });

  it('gives five long sources an equal share within the budget', () => {
    const sample = summarySample(...everything(40_000), BUDGET);
    expect(size(sample)).toBeLessThanOrEqual(BUDGET);
    const shares = [sample.audible, sample.critics, sample.hardcover, sample.goodreads, sample.reddit].map(size);
    expect(Math.min(...shares)).toBeGreaterThan(BUDGET / 5 - 500);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(500);
  });

  it('passes the share a short source does not use on to the others', () => {
    const [sources, site] = everything(40_000);
    const sample = summarySample(sources, { ...NO_SITE_TEXT, reddit: ['Short'], hardcover: site.hardcover }, BUDGET);
    expect(size(sample)).toBeLessThanOrEqual(BUDGET);
    expect(size(sample.hardcover)).toBeGreaterThan(7_500);
    expect(sample.reddit).toEqual(['Short']);
  });

  it('sends fewer texts rather than scraps, in their saved order, and counts only those', () => {
    const many = (side: string, count: number) => Array.from({ length: count }, (_, index) => listener(`${side}${index}`, long(side, 2_000)));
    const readers = Array.from({ length: 30 }, (_, index) => reader(String(index), `No${index} ${long('hard', 2_000)}`));
    const talk = Array.from({ length: 12 }, (_, index) => `No${index} ${long('talk', 1_000)}`);
    const sources = { audible: { rating: null, helpful: many('h', 35), critical: many('c', 15) }, critics: [critic('kirkus', long('press', 3_000))] };
    const sample = summarySample(sources, { hardcover: readers, goodreads: readers, reddit: talk }, BUDGET);
    expect(size(sample)).toBeLessThanOrEqual(BUDGET);
    expect(size(sample)).toBeGreaterThan(BUDGET - 1_500);
    const { helpful, critical } = sample.audible!;
    const texts = [...helpful, ...critical, ...sample.hardcover!, ...sample.goodreads!, ...sample.reddit!];
    expect(Math.min(...texts.map(({ length }) => length))).toBeGreaterThanOrEqual(500);
    expect(helpful.length).toBeGreaterThan(2);
    expect(helpful.length - critical.length).toBeGreaterThanOrEqual(0);
    expect(helpful.length - critical.length).toBeLessThanOrEqual(1);
    helpful.forEach((text, index) => expect(text).toMatch(new RegExp(`^Title h${index}\\nRatings out of five .+: 4, 4, 5\\n`)));
    sample.hardcover!.forEach((text, index) => expect(text).toContain(`\nNo${index} `));
    sample.reddit!.forEach((text, index) => expect(text).toMatch(new RegExp(`^No${index} `)));
    expect(sourceCounts(sample)).toEqual({
      audible: helpful.length + critical.length,
      hardcover: sample.hardcover!.length,
      goodreads: sample.goodreads!.length,
      reddit: sample.reddit!.length,
      critics: 1,
    });
  });

  it('goes on with the longer side when one side of the listeners runs out', () => {
    const sources = {
      audible: { rating: null, helpful: [1, 2, 3].map((id) => listener(`h${id}`, 'Nice')), critical: [listener('c', 'Bad')] },
      critics: [],
    };
    expect(sourceCounts(summarySample(sources, NO_SITE_TEXT, BUDGET)).audible).toBe(4);
  });

  it('keeps some text of every source, also from many long texts that grow when escaped', () => {
    const many = Array.from({ length: 30 }, (_, index) => reader(String(index), '<"\n>'.repeat(1_000)));
    const sample = summarySample(everything(9_000)[0], { hardcover: many, goodreads: many, reddit: ['a', 'b'] }, BUDGET);
    expect(JSON.stringify(sample).replaceAll(/[<>]/g, '\\u003c').length).toBeLessThanOrEqual(BUDGET);
    for (const texts of [sample.hardcover!, sample.goodreads!]) {
      expect(texts.length).toBeGreaterThan(1);
      expect(Math.min(...texts.map(({ length }) => length))).toBeGreaterThanOrEqual(500);
    }
    expect(sourceCounts(sample)).toMatchObject({ audible: 2, reddit: 2, critics: 1 });
  });

  it('keeps one shortened text of each source when even the floor does not fit', () => {
    const sample = summarySample(...everything(5_000), 1_500);
    expect(size(sample)).toBeLessThanOrEqual(1_500);
    expect(sourceCounts(sample)).toEqual({ audible: 1, hardcover: 1, goodreads: 1, reddit: 1, critics: 1 });
  });

  it('never cuts through the middle of a character', () => {
    const { reddit } = summarySample({ audible: null, critics: [] }, { ...NO_SITE_TEXT, reddit: ['😀'.repeat(20_000)] }, 1_001);
    expect(reddit![0]).toMatch(/^(?:😀)+$/u);
  });
});

it('names the sources that have text', () => {
  expect(textKinds({ audible: { rating: null, helpful: [], critical: [] }, critics: [critic('npr', '')] }, NO_SITE_TEXT)).toEqual([]);
  expect(textKinds(...everything(100))).toEqual(['audible', 'hardcover', 'goodreads', 'reddit', 'critics']);
});

it("leaves the record's own sample as it was", () => {
  const [sources] = everything(100);
  expect(sampleReviews(sources, BUDGET)).toEqual({
    helpful: [`Title h\n${sources.audible!.helpful[0].body}\nRatings out of five (overall, story, narration): 4, 4, 5`],
    critical: [`Title c\n${sources.audible!.critical[0].body}\nRatings out of five (overall, story, narration): 4, 4, 5`],
    critics: [{ index: 0, text: sources.critics[0].excerpt }],
  });
});

it('keeps the first saved Reddit comments that fit the summary budget', () => {
  const sources = { audible: null, critics: [] };
  const comments = Array.from({ length: 15 }, (_, index) => `Comment ${index}: ${'words '.repeat(165)}`);
  const budget = 3_000;
  for (const reddit of [comments, [...comments].reverse()]) {
    const sample = summarySample(sources, { ...NO_SITE_TEXT, reddit }, budget);
    expect(size(sample)).toBeLessThanOrEqual(budget);
    expect(sample.reddit?.length).toBeGreaterThan(0);
    expect(sample.reddit?.length).toBeLessThan(15);
    sample.reddit?.forEach((text, index) => expect(reddit[index].startsWith(text)).toBe(true));
  }
});
