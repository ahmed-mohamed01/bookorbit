import { describe, expect, it } from 'vitest';

import type { WebResult } from '../web/web-search.client';
import { reviewResultFor, sameCriticBook, sameGuessedBook, siteReviewUrl } from './critic-match';
import type { CriticPage, CriticSiteConfig } from './critic-site';

const book = { title: 'The Way of Kings', authors: ['Brandon Sanderson'] };
const page = (title: string, authors = ['Brandon Sanderson'], isbns: string[] = []): CriticPage => ({
  title,
  authors,
  isbns,
  verdict: null,
  starred: false,
  label: null,
  quote: null,
  quotes: [],
  forAi: [],
  publishedAt: null,
});
const site: CriticSiteConfig = {
  site: 'kirkus',
  host: 'www.critics.test',
  query: (title) => title,
  guesses: () => [],
  isReviewUrl: ({ pathname }) => pathname.startsWith('/book-reviews/'),
  parse: () => null,
};

describe('sameCriticBook', () => {
  const result = { url: '', words: 'mistborn the final empire a novel', alone: true };

  it.each([
    ['the same title in capitals and one shared author', page('THE WAY OF KINGS', ['A. Editor', 'B. Sanderson']), book],
    ['a subtitle only the critic has', page('The Way of Kings: Book One of the Stormlight Archive'), book],
    ['a subtitle only the library has', page('Mistborn'), { ...book, title: 'Mistborn: The Final Empire' }],
    ['a suffix after the surname', page('The Way of Kings', ['Brandon Sanderson Jr.']), book],
    ['a collection the reader has as a collection', page('Dune Omnibus'), { ...book, title: 'Dune Omnibus' }],
  ])('accepts %s', (_, found, own) => {
    expect(sameCriticBook(found, own, result)).toBe(true);
  });

  it.each([
    ['the same title by another author', page('The Way of Kings', ['Louise Cooper']), book],
    ['a page without an author', page('The Way of Kings', []), book],
    ['another title by the author', page('Words of Radiance'), book],
    ['a subtitle after a dash', page('Mistborn – The Well of Ascension'), { ...book, title: 'Mistborn' }],
    ['two different subtitles', page('Mistborn: The Well of Ascension'), { ...book, title: 'Mistborn: The Final Empire' }],
    ['another volume', page('Mistborn (Book 2)'), { ...book, title: 'Mistborn (Book 1)' }],
    ['an omnibus', page('The Way of Kings: Omnibus'), book],
    ['a boxed set', page('The Way of Kings (Boxed Set)'), book],
    ['a study guide', page('The Way of Kings: A Study Guide'), book],
    ['a summary', page('The Way of Kings: Summary'), book],
    ['one book of a set the reader has', page('Mistborn'), { ...book, title: 'Mistborn: The Complete Trilogy' }],
    ['a page without a title', page(''), book],
  ])('rejects %s', (_, found, own) => {
    expect(sameCriticBook(found, own, result)).toBe(false);
  });

  it('does not accept a missing subtitle the result never showed, or while another title was in the results', () => {
    const own = { ...book, title: 'Mistborn: The Final Empire' };
    expect(sameCriticBook(page('Mistborn'), own, { ...result, words: 'mistborn vin joins a crew' })).toBe(false);
    expect(sameCriticBook(page('Mistborn'), own, { ...result, alone: false })).toBe(false);
    expect(sameCriticBook(page('Mistborn: The Well of Ascension'), { ...book, title: 'Mistborn' }, { ...result, alone: false })).toBe(false);
    expect(sameCriticBook(page('MISTBORN: The Final Empire'), own, { ...result, words: '', alone: false })).toBe(true);
  });
});

describe('sameGuessedBook', () => {
  const same = (own: string, found: string) => sameGuessedBook(page(found), { ...book, title: own });

  it.each([
    ['Saga (Vol. 2)', 'Saga'],
    ['Saga (Vol. 2)', 'Saga: From the Saga series, Vol. 1'],
    ['Saga (Vol. 2)', 'Saga (Vol. 3)'],
    ['Saga, Vol. 2', 'Saga'],
    ['Saga (Book Two)', 'Saga'],
    ['Saga (Book 2 of 5)', 'Saga'],
    ['Saga (Vol. 2: The Return)', 'Saga'],
    ['Saga (Saga Book 2)', 'Saga'],
    ['Saga (Book 2 of the Series)', 'Saga'],
    ['The Lorien Saga (Lorien Saga #2)', 'The Lorien Saga'],
    ['Saga (Saga Comics Vol. 2)', 'Saga'],
    ['Overlord (Light Novel, Vol. 6)', 'Overlord'],
    ['Overlord [Deluxe Edition Book 2]', 'Overlord'],
    ['Saga (Vols. 1-3)', 'Saga'],
  ])('refuses for "%s" the page "%s"', (own, found) => {
    expect(same(own, found)).toBe(false);
  });

  it.each([
    ['Saga (Vol. 2)', 'Saga (Volume Two)'],
    ['Saga (Vol. 2)', 'Saga: From the Saga series, Vol. 2'],
    ['Saga (Vol. 1)', 'Saga'],
    ['Saga', 'Saga: From the Saga series, Vol. 1'],
    ['Unsouled (Cradle Book 1)', 'Unsouled'],
    ['Wintersteel (Cradle Book 8)', 'Wintersteel'],
    ['Wintersteel (Cradle, #8)', 'Wintersteel'],
    ['Wintersteel (Book 8 of Cradle)', 'Wintersteel'],
    ['Wintersteel: Cradle, Book 8', 'Wintersteel: Cradle, Book 8'],
    ['Dune Messiah (Dune Chronicles Book 2)', 'Dune Messiah'],
    ['Mistborn: The Well of Ascension (Mistborn Book 2)', 'Mistborn: The Well of Ascension'],
  ])('accepts for "%s" the page "%s"', (own, found) => {
    expect(same(own, found)).toBe(true);
  });

  it('leaves what a search result accepts as it was', () => {
    expect(sameCriticBook(page('Saga'), { ...book, title: 'Saga (Vol. 2)' }, { url: '', words: 'saga', alone: true })).toBe(true);
  });
});

describe('reviewResultFor', () => {
  const url = 'https://www.critics.test/book-reviews/brandon-sanderson/the-way-of-kings/';
  const find = (title: string, own = book, at = url) => reviewResultFor([{ url: at, title }], site, own)?.url ?? null;

  it.each([
    'THE WAY OF KINGS',
    'The Way of Kings | Kirkus Reviews',
    'The Way of Kings by Brandon Sanderson - Kirkus',
    'Kirkus Reviews | The Way of Kings',
    'Book Marks reviews of The Way of Kings by Brandon Sanderson',
    'The Way of Kings: Book One of the Stormlight Archive | Kirkus Reviews',
  ])('takes a result titled "%s"', (title) => {
    expect(find(title)).toBe(url);
  });

  it.each(['The Way of Kings by Louise Cooper | Kirkus Reviews', 'Words of Radiance | Kirkus Reviews', 'The Way of Kings Omnibus', ''])(
    'passes over a result titled "%s"',
    (title) => {
      expect(find(title)).toBeNull();
    },
  );

  it('needs the author named somewhere before it accepts a missing subtitle', () => {
    const own = { ...book, title: 'Mistborn' };
    expect(find('Mistborn: The Final Empire', own, 'https://critics.test/book-reviews/mistborn/')).toBeNull();
    expect(find('Mistborn: The Final Empire', own, 'https://critics.test/book-reviews/brandon-sanderson/mistborn/')).not.toBeNull();
  });

  describe('with subtitles', () => {
    const at = (slug: string, title: string, snippet?: string): WebResult => ({
      url: `https://www.critics.test/book-reviews/brandon-sanderson/${slug}/`,
      title,
      ...(snippet ? { snippet } : {}),
    });
    const slug = (results: WebResult[], title: string) =>
      reviewResultFor(results, site, { ...book, title })
        ?.url.split('/')
        .at(-2) ?? null;
    const full = 'Mistborn: The Final Empire';

    it('prefers the whole title to an earlier loose match', () => {
      expect(slug([at('loose', 'Mistborn', 'The Final Empire'), at('whole', 'Mistborn: The Final Empire')], full)).toBe('whole');
      expect(slug([at('loose', 'Mistborn: The Well of Ascension'), at('whole', 'MISTBORN')], 'Mistborn')).toBe('whole');
    });

    it("needs the book's own subtitle in the snippet when the result's title lacks it", () => {
      expect(slug([at('bare', 'Mistborn | Kirkus Reviews', 'THE FINAL EMPIRE. A crew plans a heist.')], full)).toBe('bare');
      expect(slug([at('bare', 'Mistborn | Kirkus Reviews', 'A crew plans a heist.')], full)).toBeNull();
      expect(slug([at('bare', 'Mistborn | Kirkus Reviews')], full)).toBeNull();
    });

    it('takes no loose match while the site shows another title with the same main part', () => {
      const [one, two] = [at('one', 'Dog Man: Unleashed'), at('two', 'Dog Man: Fetch-22')];
      expect(slug([one], 'Dog Man')).toBe('one');
      expect(slug([one, two], 'Dog Man')).toBeNull();
      expect(slug([one, at('dash', 'Dog Man – Fetch-22')], 'Dog Man')).toBeNull();
      expect(slug([one, at('again', 'Dog Man: Unleashed | Kirkus Reviews')], 'Dog Man')).toBe('one');
      expect(slug([one, { ...two, url: 'https://elsewhere.test/book-reviews/two/' }], 'Dog Man')).toBe('one');
      expect(slug([at('bare', 'Mistborn', 'The Final Empire'), at('other', 'Mistborn: The Well of Ascension')], full)).toBeNull();
    });

    it('takes one address given twice under two titles for one page', () => {
      const url = 'https://www.critics.test/book-reviews/brandon-sanderson/kings/';
      const found = [
        { url: `${url}?page=2`, title: 'The Way of Kings', snippet: 'by Brandon Sanderson' },
        { url, title: 'The Way of Kings: The Stormlight Archive', snippet: 'by Brandon Sanderson' },
      ];
      expect(reviewResultFor(found, site, book)).toMatchObject({ url, alone: true });
      expect(reviewResultFor(found.toReversed(), site, book)).toMatchObject({ url, alone: true });
    });

    it('does not take what follows a dash for the name of a site', () => {
      const dash = at('dash', 'Mistborn – The Well of Ascension', 'After The Final Empire');
      expect(slug([dash], full)).toBeNull();
      expect(slug([dash], 'Mistborn')).toBeNull();
      expect(slug([dash], 'Mistborn: The Well of Ascension')).toBe('dash');
    });

    it('lets the page leave out a subtitle the result gave, whatever else was found', () => {
      const results = [at('whole', full), at('other', 'Mistborn: The Well of Ascension')];
      const own = { ...book, title: full };
      const result = reviewResultFor(results, site, own)!;
      expect(sameCriticBook(page('Mistborn'), own, result)).toBe(true);
      expect(sameCriticBook(page('Mistborn: The Well of Ascension'), own, result)).toBe(false);
    });

    it('does not take a genre label for a subtitle', () => {
      expect(slug([at('james', 'JAMES | Kirkus Reviews')], 'James: A Novel')).toBe('james');
      expect(slug([at('kindred', 'Kindred | Kirkus Reviews')], 'Kindred: A Graphic Novel')).toBeNull();

      const own = { ...book, title: 'Educated' };
      const result = reviewResultFor([at('bare', 'Educated'), at('label', 'Educated: A Memoir')], site, own)!;
      expect(result).toMatchObject({ url: at('bare', '').url, alone: true });
      expect(sameCriticBook(page('Educated: A Memoir'), own, result)).toBe(true);
      expect(sameCriticBook(page('James'), { ...book, title: 'James: A Novel' }, { url: '', words: 'james', alone: false })).toBe(true);
      expect(sameCriticBook(page('Kindred'), { ...book, title: 'Kindred: A Graphic Novel' }, { url: '', words: 'kindred', alone: true })).toBe(false);
    });

    it('prefers, of two books with the whole title, the one that names the author', () => {
      const home = (slugName: string, snippet: string) => ({ url: `https://www.critics.test/book-reviews/${slugName}/`, title: 'HOME', snippet });
      expect(slug([home('other', 'By Toni Morrison.'), home('own', 'By Brandon Sanderson.')], 'Home')).toBe('own');
      expect(slug([home('first', 'A house.'), home('second', 'A home.')], 'Home')).toBe('first');
    });

    it('keeps a title that itself speaks of reviews', () => {
      expect(slug([at('books', 'The New York Review of Books')], 'Books')).toBeNull();
    });
  });

  it('takes the first review page of the site itself', () => {
    const title = 'The Way of Kings';
    const results = [
      { url: 'https://critics.test.evil.example/book-reviews/x/', title },
      { url: 'https://www.critics.test/stars/', title },
      { url: 'https://www.critics.test/book-reviews/other/', title: 'Elantris' },
      { url: 'http://critics.test/book-reviews/brandon-sanderson/first/', title },
      { url, title },
    ];
    expect(reviewResultFor(results, site, book)?.url).toBe('https://critics.test/book-reviews/brandon-sanderson/first/');
    expect(siteReviewUrl('not a url', site)).toBeNull();
  });
});
