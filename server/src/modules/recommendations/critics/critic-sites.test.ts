import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { WebResult, WebSearchAnswer } from '../web/web-search.client';
import { siteReviewUrl } from './critic-match';
import { CriticPagesService } from './critic-pages.service';
import { CRITIC_SITE_CONFIGS } from './critic-sites';

const [kirkus, bookmarks] = CRITIC_SITE_CONFIGS;
/** The sites as they are read when no likely address is the book's. */
const SEARCHED = CRITIC_SITE_CONFIGS.map((site) => ({ ...site, guesses: () => [] }));
const HOUR = 3_600_000;
const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');

describe('the search for a review', () => {
  it('asks for the title word for word, the author and one site', () => {
    expect(kirkus.query("The Dictator's Handbook", 'Bruce Bueno de Mesquita')).toBe(
      '"The Dictator\'s Handbook" Bruce Bueno de Mesquita site:kirkusreviews.com/book-reviews',
    );
    expect(bookmarks.query('Fingersmith', 'Sarah Waters')).toBe('"Fingersmith" Sarah Waters site:bookmarks.reviews');
  });

  it('is not broken by quotation marks', () => {
    expect(bookmarks.query('The "Real" “Story”', 'A. "Al" Writer')).toBe('"The Real Story" A. Al Writer site:bookmarks.reviews');
  });

  it('leaves out the subtitle of a long title only', () => {
    const long = "The Dictator's Handbook: Why Bad Behavior Is Almost Always Good Politics";
    expect(bookmarks.query(long, 'X')).toBe('"The Dictator\'s Handbook" X site:bookmarks.reviews');
    expect(bookmarks.query('Dune: The Novel', 'X')).toBe('"Dune: The Novel" X site:bookmarks.reviews');
    const whole = 'A Very Long Title Without Any Subtitle That Goes On And On And On';
    expect(bookmarks.query(whole, 'X')).toBe(`"${whole}" X site:bookmarks.reviews`);
  });
});

describe('review addresses', () => {
  const KIRKUS = 'https://www.kirkusreviews.com';
  const MARKS = 'https://bookmarks.reviews';

  it.each([
    [
      kirkus,
      `${KIRKUS}/book-reviews/caro-claire-burke/yesteryear/?adid=339961064862&hsa_src=g#top`,
      `${KIRKUS}/book-reviews/caro-claire-burke/yesteryear/`,
    ],
    [kirkus, `${KIRKUS}/book-reviews/george-orwell/1984/`, `${KIRKUS}/book-reviews/george-orwell/1984/`],
    [bookmarks, `${MARKS}/reviews/fingersmith/?utm_source=x`, `${MARKS}/reviews/fingersmith/`],
  ])('takes a review without its query (%#)', (site, url, clean) => {
    expect(siteReviewUrl(url, site)?.href).toBe(clean);
  });

  it.each([
    [kirkus, `${KIRKUS}/book-reviews/`],
    [kirkus, `${KIRKUS}/book-reviews/bookshelf-button/2000096392/`],
    [kirkus, `${KIRKUS}/book-reviews/like-dislike/2000096392/`],
    [kirkus, `${KIRKUS}/book-reviews/a-writer/a-book/print/`],
    [kirkus, `${KIRKUS}/book-lists/most-anticipated-fiction-2027/`],
    [kirkus, `${KIRKUS}/author/alastair-smith/`],
    [kirkus, `${MARKS}/book-reviews/a/b/`],
    [bookmarks, `${MARKS}/reviews/`],
    [bookmarks, `${MARKS}/reviews/all/`],
    [bookmarks, `${MARKS}/reviews/all/fingersmith/`],
    [bookmarks, `${MARKS}/reviews//all/fingersmith/`],
    [bookmarks, `${MARKS}/reviewer/donna-seaman/`],
    [bookmarks, `${MARKS}/category/fiction/`],
  ])('leaves out other pages (%#)', (site, url) => {
    expect(siteReviewUrl(url, site)).toBeNull();
  });
});

describe('both sites through the page service', () => {
  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-28T12:00:00Z'));
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('finds the reviews of two books in real search results', async () => {
    const dictator = { title: "The Dictator's Handbook", author: 'Bruce Bueno de Mesquita' };
    const alignment = { title: 'The Alignment Problem', author: 'Brian Christian' };
    const results: Record<string, WebResult[]> = {
      [kirkus.query(dictator.title, dictator.author)]: [
        {
          url: 'https://www.kirkusreviews.com/book-reviews/bruce-bueno-de-mesquita/dictators-handbook/?page=4',
          title: "THE DICTATOR'S HANDBOOK - Kirkus Reviews",
          snippet: "THE DICTATOR'S HANDBOOK. WHY BAD BEHAVIOR IS ALMOST ALWAYS GOOD POLITICS. by Bruce Bueno de Mesquita ...",
        },
      ],
      [kirkus.query(alignment.title, alignment.author)]: [
        {
          url: 'https://www.kirkusreviews.com/book-reviews/brian-moynahan/the-faith/',
          title: 'THE FAITH - Kirkus Reviews',
          snippet: '... Christian history ... by Brian Moynahan · RASPUTIN. BOOK REVIEW.',
        },
      ],
      [bookmarks.query(alignment.title, alignment.author)]: [
        {
          url: 'https://bookmarks.reviews/reviews/the-alignment-problem-machine-learning-and-human-values/',
          title: 'The Alignment Problem: Machine Learning and Human Values',
          snippet:
            'Oct 6, 2020 ... The Alignment Problem: Machine Learning and Human Values by Brian Christian has an overall rating of Rave based on 3 book reviews.',
        },
        { url: 'https://bookmarks.reviews/reviewer/donna-seaman/', title: 'Donna Seaman - BookMarks reviews', snippet: 'Rave Booklist ...' },
        { url: 'https://bookmarks.reviews/reviewer/alexandra-jacobs/', title: 'Alexandra Jacobs - BookMarks reviews' },
      ],
    };
    const html: Record<string, string> = {
      'https://www.kirkusreviews.com/book-reviews/bruce-bueno-de-mesquita/dictators-handbook/': fixture('kirkus-closing-in-paragraph.html'),
      'https://bookmarks.reviews/reviews/the-alignment-problem-machine-learning-and-human-values/': fixture('bookmarks-rave.html'),
    };
    const search = {
      search: vi.fn((_: string, query: string): Promise<WebSearchAnswer> =>
        Promise.resolve({ results: results[query] ?? [], failedEngines: 0, engines: 2 }),
      ),
    };
    const pages = { page: vi.fn((url: string) => Promise.resolve({ kind: 'page', url, html: html[url] })) };
    const cache = new MemoryDiscoverCache();
    await cache.set('web-lists', 'settings', 'v1', { enabled: false, searchUrl: 'http://search.test' });
    const service = new CriticPagesService(search as never, pages as never, cache as never, SEARCHED);
    for (const { site } of CRITIC_SITE_CONFIGS) await service.setSwitch(site, true);

    const books = [dictator, alignment].map(({ title, author }) => ({
      title,
      authors: [author],
      description: null,
      genres: [],
      audibleId: null,
      own: true,
    }));
    service.warm(books as never, vi.fn().mockResolvedValue(undefined));
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(search.search).toHaveBeenCalledTimes(4);
    expect(pages.page.mock.calls.map(([url]) => url).sort()).toEqual(Object.keys(html).sort());
    const [review, ...more] = await service.forBook(dictator);
    expect(more).toEqual([]);
    expect(review.review).toMatchObject({
      source: 'kirkus',
      url: 'https://www.kirkusreviews.com/book-reviews/bruce-bueno-de-mesquita/dictators-handbook/',
      excerpt: 'A blunt made-up guide to holding on.',
      tone: null,
    });
    expect((await service.forBook(alignment)).map(({ review: { source, tone, quotes } }) => [source, tone, quotes?.length])).toEqual([
      ['bookmarks', 'positive', 3],
    ]);
  });

  it('reads both reviews at their likely addresses, with no search for them', async () => {
    const dictator = 'https://www.kirkusreviews.com/book-reviews/bruce-bueno-de-mesquita/dictators-handbook/';
    const alignment = 'https://bookmarks.reviews/reviews/the-alignment-problem-machine-learning-and-human-values/';
    const html = new Map([
      [dictator, fixture('kirkus-closing-in-paragraph.html')],
      [alignment, fixture('bookmarks-rave.html')],
    ]);
    const search = { search: vi.fn().mockResolvedValue({ results: [], failedEngines: 2, engines: 2 }) };
    const pages = {
      page: vi.fn((url: string) =>
        Promise.resolve(html.has(url) ? { kind: 'page', url, html: html.get(url) } : { kind: 'failed', reason: 'status 404' }),
      ),
    };
    const cache = new MemoryDiscoverCache();
    await cache.set('web-lists', 'settings', 'v1', { enabled: false, searchUrl: 'http://search.test' });
    const service = new CriticPagesService(search as never, pages as never, cache as never, CRITIC_SITE_CONFIGS);
    for (const { site } of CRITIC_SITE_CONFIGS) await service.setSwitch(site, true);
    const books = [
      { title: "The Dictator's Handbook", author: 'Bruce Bueno de Mesquita' },
      { title: 'The Alignment Problem: Machine Learning and Human Values', author: 'Brian Christian' },
    ];
    service.warm(
      books.map(({ title, author }) => ({ title, authors: [author], description: null, genres: [], audibleId: null })),
      vi.fn().mockResolvedValue(undefined),
    );
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const found = await Promise.all(books.map((book) => service.forBook(book)));
    expect(found.map((reviews) => reviews.map(({ review }) => review.url))).toEqual([[dictator], [alignment]]);
  });

  describe('an answer of five engines, of which three failed and one ignored the site', () => {
    const KIRKUS = 'https://www.kirkusreviews.com/book-reviews/brian-christian';
    const review = `${KIRKUS}/alignment-problem/`;
    const junk = Array.from({ length: 10 }, (_, n) => ({ url: `https://dictionary.example/the-${n}`, title: 'THE Definition & Meaning' }));
    const algorithms = {
      url: `${KIRKUS}/algorithms-to-live-by/`,
      title: 'ALGORITHMS TO LIVE BY - Kirkus Reviews',
      snippet: 'by Brian Christian & Tom Griffiths. THE ALIGNMENT PROBLEM. BOOK REVIEW.',
    };
    const secondPage = { url: `${review}?page=2`, title: 'THE ALIGNMENT PROBLEM - Kirkus Reviews', snippet: 'by Brian Christian' };

    async function ask(found: WebResult[]) {
      const search = { search: vi.fn().mockResolvedValue({ results: [...found, ...junk], failedEngines: 3, engines: 5 }) };
      const html = fixture('kirkus-closing-in-paragraph.html');
      const pages = { page: vi.fn((url: string) => Promise.resolve({ kind: 'page', url, html })) };
      const cache = new MemoryDiscoverCache();
      await cache.set('web-lists', 'settings', 'v1', { enabled: false, searchUrl: 'http://search.test' });
      const service = new CriticPagesService(search as never, pages as never, cache as never, [SEARCHED[0]]);
      await service.setSwitch('kirkus', true);
      service.warm(
        [{ title: 'The Alignment Problem', authors: ['Brian Christian'], description: null, genres: [], audibleId: null }],
        vi.fn().mockResolvedValue(undefined),
      );
      await vi.advanceTimersByTimeAsync(HOUR);
      return pages.page.mock.calls.map(([url]) => url);
    }

    it.each([
      ['the same title', 'THE ALIGNMENT PROBLEM - Kirkus Reviews'],
      ['a title with the subtitle', 'THE ALIGNMENT PROBLEM: MACHINE LEARNING AND HUMAN VALUES - Kirkus Reviews'],
    ])('reads the review once, given twice with %s', async (_, title) => {
      expect(await ask([{ url: review, title, snippet: 'by Brian Christian' }, secondPage, algorithms])).toEqual([review]);
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it("refuses the author's other book", async () => {
      expect(await ask([algorithms])).toEqual([]);
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });
  });

  it('cools down after three overly complex pages, and retries failed books after a day', async () => {
    const address = (n: number) => `https://bookmarks.reviews/reviews/story-${n}/`;
    const books = [1, 2, 3, 4].map((n) => ({
      title: `Story ${n}`,
      authors: ['A. Writer'],
      description: null,
      genres: [],
      audibleId: null,
      own: true,
    }));
    const search = {
      search: vi.fn((_: string, query: string): Promise<WebSearchAnswer> => {
        const n = Number(/Story (\d)/.exec(query)![1]);
        return Promise.resolve({ results: [{ url: address(n), title: `Story ${n} by A. Writer` }], failedEngines: 0, engines: 2 });
      }),
    };
    const html = fixture('bookmarks-rave.html').replace('<body>', `<body>${'<b>'.repeat(1_000)}`);
    const pages = { page: vi.fn((url: string) => Promise.resolve({ kind: 'page', url, html })) };
    const cache = new MemoryDiscoverCache();
    await cache.set('web-lists', 'settings', 'v1', { enabled: false, searchUrl: 'http://search.test' });
    const service = new CriticPagesService(search as never, pages as never, cache as never, [SEARCHED[1]]);
    await service.setSwitch('bookmarks', true);
    const onSaved = vi.fn().mockResolvedValue(undefined);

    service.warm(books as never, onSaved);
    await vi.advanceTimersByTimeAsync(HOUR);
    const read = () => pages.page.mock.calls.map(([url]) => url);
    expect(read()).toEqual([1, 2, 3].map(address));
    expect(Logger.prototype.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.critic_cooldown]'));
    expect(await service.switches()).toMatchObject({ bookmarks: true });

    service.resume(onSaved);
    await vi.advanceTimersByTimeAsync(0);
    expect(read().slice(3)).toEqual([4].map(address));
    await vi.advanceTimersByTimeAsync(25 * HOUR);
    service.resume(onSaved);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(read().slice(4)).toEqual([1].map(address));
  });
});
