import { describe, expect, it } from 'vitest';

import { CRITIC_SITE_CONFIGS } from './critic-sites';

const [kirkus, bookmarks] = CRITIC_SITE_CONFIGS;
const AUTHOR = 'A. Writer';
const onKirkus = (title: string, author = AUTHOR) =>
  kirkus.guesses(title, author).map((url) => url.replace('https://www.kirkusreviews.com/book-reviews/', ''));
const onBookMarks = (title: string, author = AUTHOR) =>
  bookmarks.guesses(title, author).map((url) => url.replace('https://bookmarks.reviews/reviews/', ''));

describe('likely Kirkus addresses', () => {
  it.each([
    ['The Alignment Problem', 'Brian Christian', 'brian-christian/alignment-problem/'],
    [
      "The Dictator's Handbook: Why Bad Behavior Is Almost Always Good Politics",
      'Bruce Bueno de Mesquita',
      'bruce-bueno-de-mesquita/dictators-handbook/',
    ],
    ['Algorithms to Live By: The Computer Science of Human Decisions', 'Brian Christian', 'brian-christian/algorithms-to-live-by/'],
    ['The Faith', 'Brian Moynahan', 'brian-moynahan/the-faith/'],
    ['The Predictioneer’s Game', 'Bruce Bueno de Mesquita', 'bruce-bueno-de-mesquita/the-predictioneers-game/'],
    ['Good Economics for Hard Times', 'Abhijit V. Banerjee', 'abhijit-v-banerjee/good-economics-for-hard-times/'],
    ['Love, Pamela', 'Pamela Anderson', 'pamela-anderson/love-pamela/'],
  ])('include the real one of %s', (title, author, address) => {
    expect(onKirkus(title, author)).toContain(address);
  });

  it('are the main title without its article, then with it', () => {
    expect(onKirkus('The Final Empire: A Story')).toEqual(['a-writer/final-empire/', 'a-writer/the-final-empire/']);
    expect(onKirkus('A Dangerous Business')).toEqual(['a-writer/dangerous-business/', 'a-writer/a-dangerous-business/']);
  });

  it('are the main title, then with its subtitle, when there is no article', () => {
    expect(onKirkus('Mistborn: The Final Empire')).toEqual(['a-writer/mistborn/', 'a-writer/mistborn-the-final-empire/']);
    expect(onKirkus('Fingersmith')).toEqual(['a-writer/fingersmith/']);
    expect(onKirkus('The')).toEqual(['a-writer/the/']);
  });

  it.each([
    ['N. K. Jemisin', 'nk-jemisin'],
    ['N.K. Jemisin', 'nk-jemisin'],
    ['J. R. R. Tolkien', 'jrr-tolkien'],
    ['Ursula K. Le Guin', 'ursula-k-le-guin'],
    ['Gabriel García Márquez', 'gabriel-garcia-marquez'],
    ['Jo Nesbø', 'jo-nesbo'],
    ["Flannery O'Connor", 'flannery-oconnor'],
    ['One Writer, Another Writer', 'one-writer'],
  ])('write the author %s as %s', (author, slug) => {
    expect(onKirkus('Home', author)).toEqual([`${slug}/home/`]);
  });
});

describe('likely Book Marks addresses', () => {
  it('are the whole title, then the main title', () => {
    expect(onBookMarks('The Alignment Problem: Machine Learning and Human Values')).toEqual([
      'the-alignment-problem-machine-learning-and-human-values/',
      'the-alignment-problem/',
    ]);
    expect(onBookMarks('Fingersmith')).toEqual(['fingersmith/']);
  });

  it('are none for a page that is no review', () => {
    expect(onBookMarks('All')).toEqual([]);
  });
});

describe('both sites', () => {
  it.each([
    ['Unsouled [Dramatized Adaptation]', 'unsouled'],
    ['Unsouled (1 of 3)', 'unsouled'],
    ['Unsouled (Cradle Book 1)', 'unsouled'],
    ['Unsouled: Cradle, Book 1', 'unsouled'],
    ['Unsouled: Book One of Cradle', 'unsouled'],
    ['Unsouled - Cradle #1', 'unsouled'],
    ['Unsouled, Cradle Book 1', 'unsouled'],
    ['Berserk, Vol. 3', 'berserk'],
    ['Berserk Volume 3', 'berserk'],
    ['Henry IV, Part 1', 'henry-iv'],
    ['Eleanor & Park', 'eleanor-park'],
    ['Les Misérables', 'les-miserables'],
    ['Catch-22', 'catch-22'],
    ['1984', '1984'],
    ['The Jungle Book 2', 'the-jungle-book-2'],
  ])('write %s as %s', (title, slug) => {
    expect(onBookMarks(title)).toEqual([`${slug}/`]);
    expect(onKirkus(title)).toContain(`a-writer/${slug}/`);
  });

  it.each([
    ['', AUTHOR],
    ['  ', AUTHOR],
    ['...', AUTHOR],
    ['こころ', AUTHOR],
    ['Kokoro', ''],
    ['Kokoro', ' . '],
  ])('have no guess for "%s" by "%s"', (title, author) => {
    expect(onKirkus(title, author)).toEqual([]);
    expect(onBookMarks(title, author)).toEqual([]);
  });

  it.each(CRITIC_SITE_CONFIGS)('gives at most two different addresses that are reviews of $site', (site) => {
    for (const title of ['The One: The Two - The Three', 'One: One', 'A/B: C?d#e', '../../all']) {
      const urls = site.guesses(title, AUTHOR);
      expect(urls.length).toBeLessThanOrEqual(2);
      expect(new Set(urls).size).toBe(urls.length);
      for (const url of urls) expect(site.isReviewUrl(new URL(url)) && new URL(url).href === url).toBe(true);
    }
  });
});
