import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { DiscoverTitlesService } from '../discover-titles.service';
import { GuardianClient } from '../lists/guardian.client';
import { AudibleSimilarClient } from '../providers/audible-similar.client';
import audibleFixture from './__fixtures__/audible-reviews-project-hail-mary.json';
import { AudibleOpinionsService } from './audible-opinions.service';
import { guardianOpinions, withoutPassingMentions } from './guardian-opinions';
import { guardianReviewQuery } from './guardian-query';
import type { GuardianOpinion } from './opinion-sources';

const book = { title: 'Project Hail Mary', author: 'Andy Weir' };
const asin = 'B08G9PRS1K';
const fetchMock = vi.fn<typeof fetch>();

function catalogProduct(title: string, author: string, id: string) {
  return { asin: id, title, authors: [{ name: author }] };
}

function createAudible(wideSearch = false) {
  const client = new AudibleSimilarClient();
  return new AudibleOpinionsService(client, new DiscoverTitlesService(client, new MemoryDiscoverCache(), () => Promise.resolve(wideSearch)));
}

function guardianRow(id: string, title: string, bodyText: string, starRating?: string) {
  return {
    webTitle: title,
    webUrl: `https://www.theguardian.com/books/${id}`,
    webPublicationDate: '2026-01-01T12:00:00Z',
    fields: { bodyText, starRating },
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('Audible opinions', () => {
  it('parses the supplied response and requests helpful and critical reviews with the same catalog transport', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json(audibleFixture)));
    const answer = await createAudible().get({ ...book, audibleId: asin }, 'com');
    expect(answer?.rating).toEqual({ rating: 4.9, count: 318946, url: `https://www.audible.com/pd/${asin}` });
    expect(answer?.audibleId).toBe(asin);
    expect(answer?.helpful).toHaveLength(6);
    expect(answer?.readers).toEqual({
      positive: 98,
      mixed: 1,
      negative: 1,
      count: 318946,
      counts: { positive: 312894, mixed: 4193, negative: 1859 },
    });
    expect(answer?.helpful[0]).toEqual({
      id: audibleFixture.customer_reviews[0].id,
      title: audibleFixture.customer_reviews[0].title.trim(),
      body: expect.any(String),
      ratings: { overall: 5, story: 5, performance: 5 },
      submittedAt: '2021-06-25T02:12:24Z',
    });
    expect(answer?.helpful[0].body).toBeTruthy();
    const urls = fetchMock.mock.calls.map(([url]) => url as URL);
    expect(urls.map(({ pathname }) => pathname)).toEqual(Array(2).fill(`/1.0/catalog/products/${asin}/reviews`));
    expect(urls.map(({ searchParams }) => Object.fromEntries(searchParams))).toEqual(
      [
        ['MostHelpful', '50'],
        ['MostCritical', '30'],
      ].map(([sort_by, num_results]) => ({ num_results, response_groups: 'review_attrs,rating', sort_by })),
    );
  });

  it('uses the US store once when the configured store has fewer than five distinct reviews', async () => {
    fetchMock.mockImplementation((input) =>
      Promise.resolve(
        Response.json(
          (input as URL).hostname === 'api.audible.co.uk'
            ? { ...audibleFixture, customer_reviews: audibleFixture.customer_reviews.slice(0, 4) }
            : audibleFixture,
        ),
      ),
    );
    const answer = await createAudible().get({ ...book, audibleId: asin }, 'co.uk');
    expect(answer?.rating?.url).toBe(`https://www.audible.com/pd/${asin}`);
    expect(fetchMock.mock.calls.map(([url]) => (url as URL).hostname)).toEqual([
      'api.audible.co.uk',
      'api.audible.co.uk',
      'api.audible.com',
      'api.audible.com',
    ]);
  });

  it('returns at most fifteen critical reviews, not filled up with more, when helpful reviews are unavailable', async () => {
    const critical = Array.from({ length: 20 }, (_, index) => {
      const review = audibleFixture.customer_reviews[index % audibleFixture.customer_reviews.length];
      return { ...review, id: `critical-${index}`, ratings: { ...review.ratings, overall_rating: 1 } };
    });
    fetchMock
      .mockResolvedValueOnce(Response.json({ ...audibleFixture, customer_reviews: [] }))
      .mockResolvedValueOnce(Response.json({ ...audibleFixture, customer_reviews: critical }));
    const answer = await createAudible().get({ ...book, audibleId: asin }, 'com');
    expect(answer?.reviews).toHaveLength(15);
    expect(answer?.reviews?.[0]).toMatchObject({ kind: 'critical', title: critical[0].title.trim(), rating: 1 });
    expect(answer?.reviews?.every(({ kind }) => kind === 'critical')).toBe(true);
  });

  it('shows 35 helpful and 15 critical reviews and keeps 25 and 15 for the summary', async () => {
    const many = (prefix: string, overall: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...audibleFixture.customer_reviews[1],
        id: `${prefix}-${index}`,
        ratings: { overall_rating: overall, story_rating: overall, performance_rating: overall },
      }));
    fetchMock
      .mockResolvedValueOnce(Response.json({ ...audibleFixture, customer_reviews: many('h', 5, 50) }))
      .mockResolvedValueOnce(Response.json({ ...audibleFixture, customer_reviews: many('c', 2, 30) }));
    const answer = await createAudible().get({ ...book, audibleId: asin }, 'com');
    expect(answer?.reviews?.map(({ kind }) => kind)).toEqual([...Array(35).fill('helpful'), ...Array(15).fill('critical')]);
    expect(answer?.helpful).toHaveLength(25);
    expect(answer?.critical).toHaveLength(15);
  });

  it('looks up the title and author without an ASIN and skips unrelated search hits', async () => {
    fetchMock.mockImplementation((input) =>
      Promise.resolve(
        Response.json(
          (input as URL).pathname.endsWith('/reviews')
            ? { ...audibleFixture, rating: null }
            : { products: [catalogProduct(book.title, 'Another Author', 'B000000001'), catalogProduct(book.title, book.author, asin)] },
        ),
      ),
    );
    const answer = await createAudible().get(book, 'com');
    expect(answer?.rating).toBeNull();
    expect(answer?.critical).toHaveLength(6);
    const urls = fetchMock.mock.calls.map(([url]) => url as URL);
    expect(Object.fromEntries(urls[0].searchParams)).toMatchObject(book);
    expect(urls.slice(1).every(({ pathname }) => pathname.includes(asin))).toBe(true);
  });

  it('does not use a title match by a different author', async () => {
    fetchMock.mockResolvedValue(Response.json({ products: [catalogProduct(book.title, 'Another Author', asin)] }));
    await expect(createAudible().get(book, 'com')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  describe('for an ID the store may not sell', () => {
    const invented = {
      customer_reviews: [],
      rating: { num_reviews: 0, overall_distribution: { num_ratings: 1, display_average_rating: '5.0', num_five_star_ratings: 1 } },
    };
    const nothing = { rating: null, readers: null, helpful: [], critical: [], reviews: [], checked: true };
    const unsoldId = 'B01NAE4H74';
    const columbus = { title: 'Columbus Day', author: 'Craig Alanson', audibleId: unsoldId };
    type Product = ReturnType<typeof catalogProduct> & object;

    /** Answers as the live stores do. `sold` holds the reviews of each ID a store sells, `search` its title search. */
    function stores(answers: Record<string, { sold?: Record<string, object>; search?: Product[]; failing?: 'reviews' | 'products' | 'search' }>) {
      fetchMock.mockImplementation((input) => {
        const url = input as URL;
        const { sold = {}, search = [], failing } = answers[url.hostname.replace('api.audible.', '')];
        const [, id, reviews] = /products(?:\/(\w+))?(\/reviews)?$/.exec(url.pathname)!;
        const asked = reviews ? 'reviews' : url.searchParams.has('asins') ? 'products' : 'search';
        if (asked === failing) return Promise.resolve(new Response('', { status: 500 }));
        if (asked === 'reviews') return Promise.resolve(Response.json(sold[id] ?? invented));
        if (asked === 'search') return Promise.resolve(Response.json({ products: search.slice(0, Number(url.searchParams.get('num_results'))) }));
        const asin = url.searchParams.get('asins')!;
        const product = sold[asin] ? catalogProduct('Any title', 'Any Author', asin) : { asin, asset_details: [], is_vvab: false };
        return Promise.resolve(Response.json({ products: [product] }));
      });
    }

    const asked = () =>
      fetchMock.mock.calls.map(([input]) => {
        const url = input as URL;
        const kind = url.pathname.endsWith('/reviews') ? 'reviews' : url.searchParams.has('asins') ? 'products' : 'search';
        return `${url.hostname.replace('api.audible.', '')} ${kind}`;
      });

    it('asks nothing more for a book with reviews', async () => {
      stores({ com: { sold: { [asin]: audibleFixture } } });
      expect(await createAudible().get({ ...book, audibleId: asin }, 'com')).not.toHaveProperty('checked');
      expect(asked()).toEqual(['com reviews', 'com reviews']);
    });

    it('looks the book up by title and picks the most rated edition over the translated ones', async () => {
      const edition = (id: string, title: string, language: string, num_ratings: number) => ({
        ...catalogProduct(title, columbus.author, id),
        language,
        rating: { overall_distribution: { num_ratings, average_rating: 4.6 } },
      });
      stores({
        com: {
          sold: { B01N48VJFJ: audibleFixture },
          search: [
            edition('B0SPANISH1', 'Columbus Day (Spanish Edition)', 'spanish', 12),
            edition('B0GERMAN01', 'Columbus Day (German Edition)', 'german', 340),
            edition('B01N48VJFJ', 'Columbus Day', 'english', 5_739),
          ],
        },
      });
      const answer = await createAudible().get(columbus, 'com');
      expect(answer?.rating).toMatchObject({ count: 318946, url: 'https://www.audible.com/pd/B01N48VJFJ' });
      expect(answer?.audibleId).toBe('B01N48VJFJ');
      expect(answer?.helpful).toHaveLength(6);
      expect(asked()).toEqual(['com reviews', 'com reviews', 'com products', 'com search', 'com reviews', 'com reviews']);
    });

    it('finds the first book when the store lists five later volumes before it', async () => {
      const author = 'J.M. Clarke';
      const search = [6, 2, 4, 9, 5].map((volume) => catalogProduct(`Mark of the Fool ${volume}`, author, `B00000000${volume}`));
      search.push({ ...catalogProduct('Mark of the Fool', author, 'B0B6JPQXR6'), subtitle: 'A Progression Fantasy Epic' } as Product);
      stores({ com: { sold: Object.fromEntries(search.map(({ asin: id }) => [id, audibleFixture])), search } });
      const answer = await createAudible(true).get({ title: 'Mark of the Fool', author, audibleId: unsoldId }, 'com');
      expect(answer?.rating?.url).toBe('https://www.audible.com/pd/B0B6JPQXR6');
    });

    it.each([
      ['another volume', { title: 'Mark of the Fool', author: 'J.M. Clarke' }, ['Mark of the Fool 6', 'Mark of the Fool 2', 'Mark of the Fool 4']],
      ['a volume named after a colon', { title: 'Mark of the Fool', author: 'J.M. Clarke' }, ['Mark of the Fool: Book 6']],
      ['a dramatized edition', { title: 'The Final Empire', author: 'Brandon Sanderson' }, ['The Final Empire (1 of 3) [Dramatized Adaptation]']],
      ['a study guide', { title: 'The Martian', author: 'Andy Weir' }, ['Study Guide: The Martian', 'The Martian: Study Guide']],
    ])('takes no reviews from %s and saves no invented rating', async (_label, work, titles) => {
      const search = titles.map((title, index) => catalogProduct(title, work.author, `B00000000${index}`));
      stores({ com: { sold: Object.fromEntries(search.map(({ asin: id }) => [id, audibleFixture])), search } });
      expect(await createAudible().get({ ...work, audibleId: unsoldId }, 'com')).toEqual(nothing);
      expect(asked()).toEqual(['com reviews', 'com reviews', 'com products', 'com search']);
    });

    it('takes no reviews from a later volume the store tells apart only by its place in the series', async () => {
      const sixth = { ...catalogProduct('Mark of the Fool', 'J.M. Clarke', 'B000000006'), series: [{ title: 'Mark of the Fool', sequence: '6' }] };
      stores({ com: { sold: { B000000006: audibleFixture }, search: [sixth] } });
      expect(await createAudible().get({ title: 'Mark of the Fool', author: 'J.M. Clarke', audibleId: unsoldId }, 'com')).toEqual(nothing);
    });

    it('takes no reviews from a study guide by its own author', async () => {
      const search = [catalogProduct('The Martian: Study Guide', 'SuperSummary', 'B000000001')];
      stores({ com: { sold: { B000000001: audibleFixture }, search } });
      expect(await createAudible().get({ title: 'The Martian', author: 'Andy Weir', audibleId: unsoldId }, 'com')).toEqual(nothing);
    });

    it('does not look up a book the store sells without reviews, and keeps its rating', async () => {
      const rated = { customer_reviews: [], rating: { overall_distribution: { num_ratings: 7, display_average_rating: '4.4' } } };
      stores({ com: { sold: { [asin]: rated } } });
      const answer = await createAudible().get({ ...book, audibleId: asin }, 'com');
      expect(answer).toMatchObject({ rating: { rating: 4.4, count: 7 }, helpful: [], checked: true });
      expect(asked()).toEqual(['com reviews', 'com reviews', 'com products']);
    });

    it.each(['products', 'search'] as const)('fails the fetch when the %s request fails', async (failing) => {
      stores({ com: { failing } });
      await expect(createAudible().get(columbus, 'com')).rejects.toThrow();
    });

    it("checks the reader's store and then the US one, each looked up once", async () => {
      stores({ 'co.uk': {}, com: { sold: { B01N48VJFJ: audibleFixture }, search: [catalogProduct('Columbus Day', columbus.author, 'B01N48VJFJ')] } });
      const answer = await createAudible().get(columbus, 'co.uk');
      expect(answer?.rating?.url).toBe('https://www.audible.com/pd/B01N48VJFJ');
      const store = (region: string) => ['reviews', 'reviews', 'products', 'search'].map((kind) => `${region} ${kind}`);
      expect(asked()).toEqual([...store('co.uk'), ...store('com'), 'com reviews', 'com reviews']);
    });

    it.each([
      ['US', { 'co.uk': {}, com: { failing: 'products' as const } }],
      ["reader's", { 'co.uk': { failing: 'products' as const }, com: {} }],
    ])("does not call an empty answer checked when the %s store's check failed", async (_label, answers) => {
      stores(answers);
      expect(await createAudible().get(columbus, 'co.uk')).toEqual({ ...nothing, checked: undefined });
    });
  });
});

describe('Guardian opinions', () => {
  it("shows only this book's entry from a short-reviews round-up, not its standfirst about every book", () => {
    const body =
      'First Novel Ann Author Fourth Estate, £14.99, pp352 A moving first book about a family. It drags in the middle. ' +
      'Second Book: What Should We Save? B.K. Writer Profile Books, £14.99, pp256 An illuminating study of rivers. ' +
      'Crying in H Mart: A Memoir Michelle Zauner Picador, £9.99, pp256 (paperback) Zauner remembers the food of her childhood. A raw and tender portrayal of grief. ' +
      '• To order these books go to guardianbookshop.com.';
    const row = guardianRow('in-brief', 'In brief: First Novel, Second Book, Crying in H Mart – review', body);
    const [result] = guardianOpinions([{ ...row, fields: { ...row.fields, trailText: 'A family drama; rivers; and grief through food' } }], {
      title: 'Crying in H Mart',
      author: 'Michelle Zauner',
    });
    expect(result.review.excerpt).toBe('Zauner remembers the food of her childhood. A raw and tender portrayal of grief.');
    expect(result.excerpt).toBe(result.review.excerpt);
    const [first] = guardianOpinions([row], { title: 'First Novel', author: 'Ann Author' });
    expect(first.review.excerpt).toBe('A moving first book about a family. It drags in the middle.');
    const [second] = guardianOpinions([row], { title: 'Second Book', author: 'B.K. Writer' });
    expect(second.review.excerpt).toBe('An illuminating study of rivers.');
  });

  it('shows no standfirst for a round-up headline that lists several books when no entry is found', () => {
    const row = guardianRow(
      'in-brief-2',
      'In brief: First Novel, Crying in H Mart – review',
      'Short notices of new books, among them a memoir by Michelle Zauner.',
    );
    const [result] = guardianOpinions([{ ...row, fields: { ...row.fields, trailText: 'A family drama and grief through food' } }], {
      title: 'Crying in H Mart',
      author: 'Michelle Zauner',
    });
    expect(result.review.excerpt).toBeNull();
  });

  it('skips a round-up that names the book only in passing, and keeps one that lists it as reviewed', () => {
    const passing = guardianRow(
      'roundup-1',
      'The best recent science fiction and fantasy – reviews roundup',
      'Project Hail Mary by Andy Weir (Del Rey). The author of The Martian returns with another lone scientist in trouble.',
    );
    const listed = guardianRow(
      'roundup-2',
      'The best science fiction of the year',
      'The Martian by Andy Weir (Del Rey). A stranded astronaut science-solves his way home, with jokes.',
    );
    const results = guardianOpinions(
      [{ ...passing, fields: { ...passing.fields, trailText: 'Project Hail Mary by Andy Weir; Widowland by CJ Carey' } }, listed],
      {
        title: 'The Martian',
        author: 'Andy Weir',
      },
    );
    expect(results.map(({ review }) => review.url)).toEqual(['https://www.theguardian.com/books/roundup-2']);
    expect(results[0].review.excerpt).toBe('The Martian by Andy Weir (Del Rey). A stranded astronaut science-solves his way home, with jokes.');
    expect(results[0].excerpt).toContain('stranded astronaut');
  });

  it('cuts this book\'s entry from a round-up run together as "Title by Author (Publisher, £price) Review."', () => {
    const body =
      'Action-packed as well as thought-provoking, this is one of the best science-fiction books of the year. ' +
      'When There Are Wolves Again by EJ Swift (Arcadia, £20) Like Swift’s previous novel, this book is powered by a love of nature. ' +
      'Evocative and beautifully written, it inspires as an argument for rewilding in Britain. ' +
      'The White Octopus Hotel by Alexandra Bell (Del Rey, £18.99) Eve has grown up feeling responsible for her sister’s death. ' +
      'Last Book by Cy Third (Tor, £9.99) Fine.';
    const row = guardianRow('sf-roundup-3', 'The best recent science fiction, fantasy and horror – review roundup', body);
    const [wolves] = guardianOpinions([row], { title: 'When There Are Wolves Again', author: 'E. J. Swift' });
    expect(wolves.review.excerpt).toBe(
      'Like Swift’s previous novel, this book is powered by a love of nature. Evocative and beautifully written, it inspires as an argument for rewilding in Britain.',
    );
    const [octopus] = guardianOpinions([row], { title: 'The White Octopus Hotel', author: 'Alexandra Bell' });
    expect(octopus.review.excerpt).toBe('Eve has grown up feeling responsible for her sister’s death.');
  });

  it('shows nothing from a round-up paragraph that only mentions the book after other text', () => {
    const body = 'Also out this month, and worth a look: When There Are Wolves Again by EJ Swift (Arcadia, £20), plus three more.';
    const row = guardianRow('sf-roundup-2', 'The best recent science fiction – review roundup', body);
    const [result] = guardianOpinions([row], { title: 'When There Are Wolves Again', author: 'E. J. Swift' });
    expect(result.review.excerpt).toBeNull();
  });

  it("does not take another book's review for this one when it names this book in passing", () => {
    const sequel = guardianRow(
      'phm',
      'Project Hail Mary by Andy Weir review – lost in space',
      'Andy Weir’s The Martian was a phenomenon. This new book is weaker and the jokes grate.',
      '2',
    );
    expect(
      guardianOpinions([{ ...sequel, fields: { ...sequel.fields, trailText: 'A lone astronaut wakes up' } }], {
        title: 'The Martian',
        author: 'Andy Weir',
      }),
    ).toEqual([]);
  });

  it.each([
    ['The Hunger Games', 'Suzanne Collins', 'Sunrise on the Reaping by Suzanne Collins review – The Hunger Games prequel'],
    ['Dune', 'Frank Herbert', 'Dune Messiah by Frank Herbert review – the desert again'],
    ['The Ministry for the Future', 'Kim Stanley Robinson', 'The Ministry for the Future meets cli-fi: Another Book by Jane Doe review'],
  ])('does not match %s to a headline that reviews another book', (title, author, headline) => {
    const row = guardianRow('other', headline, 'The author returns.', '3');
    expect(guardianOpinions([{ ...row, fields: { ...row.fields, trailText: 'Another story' } }], { title, author })).toEqual([]);
  });

  it('keeps a round-up that lists the book in its body, without the round-up stars', () => {
    const row = guardianRow('roundup-3', 'The best science fiction of the year', 'The Martian by Andy Weir (Del Rey). A stranded astronaut.', '4');
    expect(guardianOpinions([row], { title: 'The Martian', author: 'Andy Weir' })).toMatchObject([{ review: { stars: null } }]);
  });

  it('does not join a sentence ending in ! or ? onto the next book in a short-reviews round-up', () => {
    const body =
      'Moon Book Ann Writer Gollancz, £16.99, pp400 A space romp. Fans of Andy Weir’s The Martian will love it! ' +
      'Deep Sea Bo Fisher Orbit, £9.99, pp300 (paperback) A submarine thriller that sinks. ' +
      'Third One Cy Third Tor, £20, pp200 Fine. • To order';
    const row = guardianRow('ib', 'In brief: Moon Book, Deep Sea, Third One – review', body);
    expect(guardianOpinions([row], { title: 'The Martian', author: 'Andy Weir' })).toEqual([]);
    expect(guardianOpinions([row], { title: 'Deep Sea', author: 'Bo Fisher' })[0].review.excerpt).toBe('A submarine thriller that sinks.');
    expect(guardianOpinions([row], { title: 'Moon Book', author: 'Ann Writer' })[0].review.excerpt).toBe(
      'A space romp. Fans of Andy Weir’s The Martian will love it!',
    );
  });

  it.each(['Tchaikovsky, Adrian', 'Adrian Tchaikovsky Jr.'])('reads the surname from the author credit %s', (author) => {
    const row = guardianRow('cot', 'Children of Time review – spiders in space', 'Tchaikovsky builds a world.', '4');
    expect(guardianOpinions([row], { title: 'Children of Time', author })).toMatchObject([{ review: { stars: 4 } }]);
  });

  it.each([
    ['a plain title', 'Catch-22', 'Joseph Heller', '"Catch-22"'],
    [
      'a subtitle that could be a title',
      "The Testaments: The Sequel To The Handmaid's Tale",
      'Margaret Atwood',
      '("The Testaments" OR "The Sequel To The Handmaid\'s Tale") AND "Atwood"',
    ],
    ['a subtitle that only describes the book', 'Emma: A Novel', 'Jane Austen', '"Emma" AND "Austen"'],
    ['a numbered subtitle', 'Dungeon Crawler Carl: Book 1', 'Matt Dinniman', '"Dungeon Crawler Carl" AND "Dinniman"'],
    ['a later volume of a series', 'My Struggle: Book Two', 'Karl Ove Knausgaard', '"My Struggle Book Two"'],
    ['an accented surname', 'Solitude: A Novel', 'Gabriel García Márquez', '"Solitude" AND "Márquez"'],
    ['a suffix after the surname', 'Solitude: A Novel', 'Adrian Tchaikovsky Jr.', '"Solitude" AND "Tchaikovsky"'],
    ['a colon with no author', 'Emma: A Novel', '', '"Emma A Novel"'],
    ['a colon inside a name', 'Re:Zero', 'Tappei Nagatsuki', '"Re Zero"'],
    ['marks the Guardian refuses', 'Oh! (What) [a] / "lovely" * war; #1', 'Ann Writer', '"Oh What a lovely war 1"'],
  ])('asks the Guardian for %s in words it accepts', (_name, title, author, query) => {
    expect(guardianReviewQuery({ title, author })).toBe(query);
  });

  describe('titles with a subtitle', () => {
    const testaments = { title: "The Testaments: The Sequel To The Handmaid's Tale", author: 'Margaret Atwood' };
    const row = (headline: string, trailText = '', bodyText = '') => {
      const article = guardianRow('article', headline, bodyText, '4');
      return { ...article, fields: { ...article.fields, trailText } };
    };

    it.each([
      ['the headline leaves a descriptive subtitle out', 'Educated: A Memoir', 'Tara Westover', 'Educated by Tara Westover review – escape', ''],
      ['the headline credits nobody', 'Educated: A Memoir', 'Tara Westover', 'Educated review – escape', 'Tara Westover’s childhood'],
      ['the headline shortens the first name', 'Home: A Novel', 'John Ronald Reuel Tolkien', 'Home by JRR Tolkien review – hearth', ''],
      ['the first volume is numbered', 'Red Rising: Book 1', 'Pierce Brown', 'Red Rising by Pierce Brown review – Mars', ''],
      [
        'the headline has the words of the subtitle',
        testaments.title,
        testaments.author,
        'The Testaments by Margaret Atwood review – follow-up to The Handmaid’s Tale',
        '',
      ],
      [
        'the standfirst has them',
        testaments.title,
        testaments.author,
        'The Testaments by Margaret Atwood review – a happy ending',
        'The Handmaid’s Tale returns',
      ],
      [
        'the headline gives only the part after the colon',
        'The Hunger Games: Mockingjay',
        'Suzanne Collins',
        'Mockingjay by Suzanne Collins review – war',
        'The Hunger Games ends',
      ],
    ])('finds the review when %s', (_name, title, author, headline, trail) => {
      expect(guardianOpinions([row(headline, trail)], { title, author })).toMatchObject([{ review: { stars: 4 } }]);
    });

    it.each([
      ['The Hunger Games: Mockingjay', 'Suzanne Collins', 'The Hunger Games by Suzanne Collins review – fight to the death'],
      ['Red Rising: Dark Age', 'Pierce Brown', 'Red Rising by Pierce Brown review – Mars'],
      ['My Struggle: Book Two', 'Karl Ove Knausgaard', 'My Struggle by Karl Ove Knausgaard review – a life'],
      ['Dune: House Atreides', 'Brian Herbert', 'Dune by Frank Herbert review – the House of Atreides'],
      ['Mistborn: The Well of Ascension', 'Brandon Sanderson', 'Mistborn – Shadows of Self by Brandon Sanderson review'],
      ['Mistborn: The Well of Ascension', 'Brandon Sanderson', 'Mistborn: Shadows of Self by Brandon Sanderson review – more metal'],
      ['The Two Towers: The Lord of the Rings', 'J.R.R. Tolkien', 'The Lord of the Rings by JRR Tolkien review – an epic'],
      ['Golden Son: The Red Rising Saga', 'Pierce Brown', 'Morning Star: The Red Rising Saga by Pierce Brown review – an end'],
      ['Emma: A Novel', 'Jane Austen', 'Persuasion: A Novel by Jane Austen review – second chances'],
      ['Circe: A Novel', 'Madeline Miller', 'Circe by Jane Doe review – myths'],
      ['Circe: A Novel', 'Madeline Miller', 'Circe by Mary Miller review – myths'],
    ])('does not take for %s by %s the review "%s"', (title, author, headline) => {
      expect(guardianOpinions([row(headline, `Better than ${author}.`, `${author} writes on.`)], { title, author })).toEqual([]);
    });

    it.each([
      [
        'Golden Son: The Red Rising Saga',
        'Pierce Brown',
        'Morning Star: The Red Rising Saga by Pierce Brown review – an end',
        'After Golden Son, Darrow returns',
        '',
      ],
      ['My Struggle: Volume V', 'Karl Ove Knausgaard', 'My Struggle by Karl Ove Knausgaard review – a life', '', ''],
      ['My Struggle: Volume II', 'Karl Ove Knausgaard', 'My Struggle by Karl Ove Knausgaard review – a life', '', ''],
      ['The Hunger Games: The Complete Trilogy', 'Suzanne Collins', 'The Hunger Games by Suzanne Collins review – a fight', '', ''],
      ['The Hunger Games: The Complete Collection', 'Suzanne Collins', 'The Hunger Games by Suzanne Collins review – a fight', '', ''],
      ['Circe: A Novel', 'Madeline Miller', 'Circe: Poems by Madeline Miller review – verse', '', ''],
      ['Circe: A Novel', 'Madeline Miller', 'Circe review – myths', 'A witch speaks', ''],
      ['Emma: A Novel', 'Jane Austen', 'Persuasion: A Novel by Jane Austen review – second chances', 'Unlike Emma, quiet', ''],
      ['The Hunger Games: Mockingjay', 'Suzanne Collins', 'Mockingjay by Jane Doe review – birds', 'Not The Hunger Games of Suzanne Collins', ''],
      ['The Hunger Games: Mockingjay', 'Suzanne Collins', 'The Hunger Games by Suzanne Collins review – a fight', '', 'Mockingjay comes later.'],
    ])('does not take for %s by %s the article "%s" (%s)', (title, author, headline, trail, body) => {
      expect(guardianOpinions([row(headline, trail, body)], { title, author })).toEqual([]);
    });

    it.each(['Home by N.K. Jemisin (Orbit, £9). A house.', 'Also good: Away by Al Other; Home by NK Jemisin, a house story.'])(
      'finds the entry listed as "%s"',
      (entry) => {
        const home = { title: 'Home: A Novel', author: 'N.K. Jemisin' };
        expect(guardianOpinions([row('The best recent books – roundup', '', entry)], home)).toHaveLength(1);
      },
    );

    it.each([
      ['Home: A Novel', 'Toni Morrison', 'Coming Home by Toni Morrison (Chatto, £15). A return.'],
      ['The Hunger Games: Mockingjay', 'Suzanne Collins', 'The Hunger Games by Suzanne Collins (Scholastic, £8). A fight.'],
      ['Home: A Novel', 'Toni Morrison', 'Home by Tom Morrison (Chatto, £15). A return.'],
    ])('does not take for %s by %s a round-up entry on another book', (title, author, entry) => {
      expect(guardianOpinions([row('The best recent books – roundup', '', `Some fine novels.\n\n${entry}`)], { title, author })).toEqual([]);
    });

    it('reads the entry a round-up lists under the short name', () => {
      const entry = 'Home by Toni Morrison (Chatto, £15). A return.';
      const home = { title: 'Home: A Novel', author: 'Toni Morrison' };
      expect(guardianOpinions([row('The best recent books – roundup', '', `Some fine novels.\n\n${entry}`)], home)).toMatchObject([
        { review: { stars: null, excerpt: entry }, excerpt: entry },
      ]);
      expect(guardianOpinions([row('The best recent books – roundup', '', `Some fine novels. ${entry}`)], home)).toMatchObject([
        { review: { excerpt: null } },
      ]);
    });

    it('reads the entry in short reviews run together only under this title and author', () => {
      const brief = (header: string) =>
        row(
          'In brief: Two books – reviews',
          '',
          `${header} Gollancz, £16.99, pp400 A heist in the ash. Deep Sea Bo Fisher Orbit, £9.99, pp300 A dive. • To order`,
        );
      const home = { title: 'Home: A Novel', author: 'Toni Morrison' };
      expect(guardianOpinions([brief('Home Toni Morrison')], home)[0].review.excerpt).toBe('A heist in the ash.');
      expect(guardianOpinions([brief('Home Fires Toni Morrison')], home)).toEqual([]);
      expect(
        guardianOpinions([brief('Mistborn Brandon Sanderson')], { title: 'Mistborn: The Well of Ascension', author: 'Brandon Sanderson' }),
      ).toEqual([]);
    });
  });

  it('searches the books review tag with the quoted title and leaves the API key in the header', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ response: { results: [] } }));
    const client = new GuardianClient({ guardianApiKey: 'example-key' });
    await expect(client.reviews(guardianReviewQuery(book))).resolves.toEqual([]);
    const [[url, options]] = fetchMock.mock.calls;
    expect(Object.fromEntries((url as URL).searchParams)).toEqual({
      q: '"Project Hail Mary"',
      section: 'books',
      tag: 'tone/reviews',
      'show-fields': 'starRating,trailText,bodyText',
      'page-size': '5',
    });
    expect((url as URL).href).not.toContain('example-key');
    expect(options?.headers).toMatchObject({ 'api-key': 'example-key' });
    await expect(new GuardianClient({ guardianApiKey: null }).reviews(book.title)).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  describe('a possessive mention in passing', () => {
    const lantern = { title: "Traveller's Lantern to the Harbour", author: 'Rosa Quill' };
    const passing =
      'The Number Nine, by Ivo Marsh (Lowtide, £8.99) A playful history of one digit. That was the answer the old machine gave ' +
      'in Rosa Quill’s Traveller’s Lantern to the Harbour. We learn here that bees may count.';
    const body = [
      'Salt Roads, by Una Pell (Kestrel, £12.99) A patient study of trade.',
      'On Hinges, by Bram Otley (Fenwick, £9.99) Doors, at last, get their due.',
      passing,
    ].join('\n\n');
    const roundup = guardianRow('small-books', 'Odds and ends: a critic’s choice – reviews', body);
    const saved = (excerpt: string, review: Partial<GuardianOpinion['review']> = {}): GuardianOpinion => ({
      excerpt,
      review: { source: 'guardian', title: roundup.webTitle, url: roundup.webUrl, stars: null, publishedAt: '2011-03-26', excerpt: null, ...review },
    });

    it('is not taken for a review, in a round-up entry or in the standfirst', () => {
      expect(guardianOpinions([roundup], lantern)).toEqual([]);
      const trail = { ...roundup, fields: { trailText: 'Like Rosa Quill’s Traveller’s Lantern to the Harbour, but true' } };
      expect(guardianOpinions([trail], lantern)).toEqual([]);
    });

    it.each(['Rosa Quill’s', 'Quill’s'])('still counts when the paragraph opens with "%s" and the title', (author) => {
      const own = guardianRow('small-books', roundup.webTitle, `${author} Traveller’s Lantern to the Harbour is a delight.`);
      expect(guardianOpinions([own], lantern)).toHaveLength(1);
    });

    it('drops the saved wrong match by its own title and text', () => {
      expect(withoutPassingMentions([saved(passing)], lantern)).toEqual([]);
    });

    it('keeps every saved review that may be about the book', () => {
      const kept = [
        saved(passing, { excerpt: 'Its own words.' }),
        saved(passing, { title: 'Traveller’s Lantern to the Harbour by Rosa Quill review – a delight' }),
        saved('Traveller’s Lantern to the Harbour, by Rosa Quill (Lowtide, £7) Better than Quill’s Traveller’s Lantern to the Harbour radio play.'),
        saved('Quill’s Traveller’s Lantern to the Harbour is a delight.'),
        saved('A text that names the book in no way this check knows.'),
        saved(passing, { source: 'npr' }),
      ];
      expect(withoutPassingMentions(kept, lantern)).toEqual(kept);
    });
  });

  it.each(['Books of the month', 'Emma by Jane Austen and other books'])(
    'filters unrelated books and extracts the body mention from %s',
    (headline) => {
      const title = 'Emma';
      const paragraph = `Jane Austen’s Emma is sharp and funny. ${'The critic discusses the novel. '.repeat(85)}`;
      const roundup = guardianRow('roundup', headline, `${'Unrelated introduction. '.repeat(120)}\n\n${paragraph}\n\nMore unrelated books.`);
      const rows = [
        guardianRow('wrong-book', 'Emma by another author', 'A completely different book.'),
        guardianRow('substring', 'Emmaline by Jane Austen', 'A title substring.'),
        roundup,
        guardianRow('review', 'Emma: review', 'A dedicated review of Jane Austen’s enduring novel.', '4'),
        guardianRow('extra', 'Emma by Jane Austen: another review', 'Another dedicated review.'),
      ];
      const results = guardianOpinions(rows, { title, author: 'Jane Austen' });
      expect(results.map(({ review }) => review)).toMatchObject([
        { source: 'guardian', url: roundup.webUrl, stars: null },
        { source: 'guardian', url: rows[3].webUrl, stars: 4 },
      ]);
      expect(results[0].excerpt).toContain('Jane Austen’s Emma is sharp and funny.');
      expect(results[0].excerpt.length).toBeLessThanOrEqual(2_000);
      expect(results[0].excerpt).not.toMatch(/Unrelated introduction|More unrelated books/);
    },
  );
});
