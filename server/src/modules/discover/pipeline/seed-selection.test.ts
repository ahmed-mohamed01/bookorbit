import { describe, expect, it } from 'vitest';
import { knownBooks, selectSeeds, withinSeedCaps, type ReadingRow } from './seed-selection';

function row(title: string, overrides: Partial<ReadingRow> = {}): ReadingRow {
  return {
    bookId: 1,
    groupKey: title,
    title,
    authors: [`Author of ${title}`],
    seriesName: null,
    seriesIndex: null,
    audibleId: null,
    status: 'read',
    rating: null,
    finishedAt: null,
    ...overrides,
  };
}

describe('selectSeeds', () => {
  it('puts a 5 first and alternates with a newer unrated finish', () => {
    const rows = [
      row('Unknown finish', { rating: 3 }),
      row('Recent', { finishedAt: new Date('2026-12-10') }),
      row('Five stars', { rating: 5, finishedAt: new Date('2026-12-01') }),
      row('Four stars', { rating: 4 }),
      row('Three stars', { rating: 3, finishedAt: new Date('2026-12-11') }),
    ];

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(['Five stars', 'Recent', 'Four stars', 'Three stars', 'Unknown finish']);
  });

  it('drops abandoned even when rated 5', () => {
    const rows = [row('Abandoned', { status: 'abandoned', rating: 5 }), row('Finished edition', { groupKey: 'Abandoned' }), row('Kept')];

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(['Kept']);
  });

  it('drops a book rated 2 that is finished', () => {
    const rows = [
      row('Two stars', { rating: 2 }),
      row('A better-rated edition', { groupKey: 'Two stars', rating: 5 }),
      row('One star', { rating: 1 }),
      row('Kept'),
    ];

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(['Kept']);
  });

  it('folds an ebook and audiobook into one seed and keeps the Audible ID', () => {
    const rows = [
      row('Both formats', { rating: 5, finishedAt: new Date('2026-12-01') }),
      row('Another favourite', { rating: 5, finishedAt: new Date('2026-12-05') }),
      row('Both formats', { bookId: 2, audibleId: 'B012345678', finishedAt: new Date('2026-12-10') }),
    ];

    const seeds = selectSeeds(rows);
    expect(seeds.map((seed) => seed.title)).toEqual(['Both formats', 'Another favourite']);
    expect(seeds.map(({ audibleId, rank }) => ({ audibleId, rank }))).toEqual([
      { audibleId: 'B012345678', rank: 0 },
      { audibleId: null, rank: 1 },
    ]);
  });

  it('offers ordered candidates even when their library series or author is already represented', () => {
    const rows = [
      row('Series one', { authors: ['A. Writer'], seriesName: 'The North Trilogy' }),
      row('Series two', { authors: ['A Writer'], seriesName: 'North' }),
      row('Series three', { seriesName: 'North Saga' }),
      row('Standalone one', { authors: ['A. Writer'] }),
      row('Standalone two', { authors: ['Coauthor', 'A Writer'] }),
      row('Another author'),
    ];

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(rows.map(({ title }) => title));
  });

  it('folds The Final Empire dramatized file into the proper edition across group keys', () => {
    const authors = ['Brandon Sanderson'];
    const dramatized = row('The Final Empire (1 of 3) [Dramatized Adaptation]', {
      authors,
      audibleId: 'B012345678',
      rating: 5,
    });
    const proper = row('The Final Empire', { authors, audibleId: 'B012345679' });

    for (const rows of [
      [dramatized, proper],
      [proper, dramatized],
    ]) {
      expect(selectSeeds(rows)).toEqual([{ title: proper.title, authors, audibleId: proper.audibleId, seriesName: null, rank: 0 }]);
    }
    expect(selectSeeds([dramatized, { ...proper, audibleId: null }])[0].audibleId).toBeNull();
    expect(selectSeeds([{ ...dramatized, rating: 2 }, proper])).toEqual([]);
    expect(selectSeeds([dramatized, { ...proper, status: 'unread' }])[0].title).toBe(proper.title);
  });

  it('folds grouped editions connected through another edition of The Final Empire', () => {
    const authors = ['Brandon Sanderson'];
    const proper = row('The Final Empire', { authors, audibleId: 'B012345679' });
    const grouped = row('Mistborn', { authors, groupKey: proper.groupKey, status: 'abandoned' });
    const dramatized = row('The Final Empire (1 of 3) [Dramatized Adaptation]', { authors });

    expect(selectSeeds([dramatized, grouped, proper])).toEqual([]);
  });

  it('folds Arcanum Unbounded: The Cosmere Collection: Library Edition across group keys', () => {
    const authors = ['Brandon Sanderson'];
    const title = 'Arcanum Unbounded: The Cosmere Collection';
    expect(selectSeeds([row(title, { authors }), row(title + ': Library Edition', { authors })]).map((seed) => seed.title)).toEqual([title]);
  });

  it('alternates rated seeds and the latest unrated finishes in recency order', () => {
    const rows = [
      row('The Temporal Void', { finishedAt: new Date('2026-12-08') }),
      row('Operation Bounce House', { finishedAt: new Date('2026-12-11') }),
      row('The Well of Ascension', { rating: 4 }),
      row('The Hero of Ages', { rating: 5 }),
      row('Crossroads of Twilight', { rating: 3, finishedAt: new Date('2026-12-09') }),
    ];
    expect(selectSeeds(rows).map(({ title }) => title)).toEqual([
      'The Hero of Ages',
      'Operation Bounce House',
      'The Well of Ascension',
      'The Temporal Void',
      'Crossroads of Twilight',
    ]);
    expect(selectSeeds(rows.slice(0, 3)).map(({ title }) => title)).toEqual(['The Well of Ascension', 'Operation Bounce House', 'The Temporal Void']);
  });

  it('offers every ordered candidate', () => {
    const titles = Array.from({ length: 41 }, (_, index) => `Book ${index + 1}`);
    const rows = titles.map((title) => row(title));

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(titles);
  });

  it('keeps a want-to-read book rated 4', () => {
    const rows = [
      row('Rated want-to-read', { status: 'want_to_read', rating: 4 }),
      row('Unrated want-to-read', { status: 'want_to_read' }),
      row('Three stars and unread', { status: 'unread', rating: 3 }),
      row('Finished'),
    ];

    expect(selectSeeds(rows).map((seed) => seed.title)).toEqual(['Rated want-to-read', 'Finished']);
  });
});

describe('withinSeedCaps', () => {
  it('counts library series, Audible primary series names, and normalized coauthors', () => {
    const names = ['Crossroads of Twilight', 'New Spring', 'The Eye of the World', 'The Fallon Blood', 'The Fallon Pride'];
    const [crossroads, spring, eye, fallon, pride] = selectSeeds(names.map((title) => row(title, { authors: ['Robert Jordan'] })));
    const candidate = (
      seed: typeof crossroads,
      seriesName: string | null,
      series: NonNullable<Parameters<typeof withinSeedCaps>[0]['match']>['series'] = [],
    ) => ({
      seed: { ...seed, seriesName },
      match: {
        asin: 'B000000001',
        title: seed.title,
        authors: seed.authors,
        series,
        subtitle: null,
        coverUrl: null,
        year: null,
        description: null,
        adult: false,
        deliveryType: null,
        language: 'english',
        ratingCount: 0,
      },
    });
    const accepted = [candidate(crossroads, 'The Wheel of Time'), candidate(spring, 'Wheel of Time Series')];
    expect(withinSeedCaps(candidate(eye, 'Wheel of Time Saga'), accepted)).toBe(false);
    const wheel = { name: 'The Wheel of Time', asin: null, index: '1' };
    expect(withinSeedCaps(candidate(eye, 'Book One', [wheel]), accepted)).toBe(false);
    expect(withinSeedCaps(candidate(fallon, null, [{ ...wheel, index: null }]), accepted)).toBe(true);
    expect(withinSeedCaps(candidate({ ...pride, authors: ['Coauthor', 'Robert Jordan.'] }, null), [...accepted, candidate(fallon, null)])).toBe(
      false,
    );
  });
});

describe('knownBooks', () => {
  it('keeps every known Arcanum Unbounded edition’s normalized Audible ID', () => {
    const title = 'Arcanum Unbounded: The Cosmere Collection';
    const authors = ['Brandon Sanderson'];
    expect(
      knownBooks([row(title, { authors, audibleId: ' b012345678 ' }), row(title + ': Library Edition', { authors, audibleId: 'b012345679' })]).works,
    ).toEqual([
      { title, authors, audibleId: 'B012345678' },
      { title: title + ': Library Edition', authors, audibleId: 'B012345679' },
    ]);
  });

  it('counts on_hold, skimmed, rereading and any rated book as known, but not unread', () => {
    const rows = [
      row('On hold', { status: 'on_hold', seriesName: 'The North Saga', authors: ['A. Writer', 'Coauthor'] }),
      row('Skimmed', { status: 'skimmed' }),
      row('Rereading', { status: 'rereading' }),
      row('Rated unread', { status: 'unread', rating: 1 }),
      row('Rated want-to-read', { status: 'want_to_read', rating: 3 }),
      row('Unread', { status: 'unread', seriesName: 'Unknown Series' }),
      row('Want to read', { status: 'want_to_read' }),
    ];

    const known = knownBooks(rows);
    expect(known.works.map((work) => work.title)).toEqual(['On hold', 'Skimmed', 'Rereading', 'Rated unread', 'Rated want-to-read']);
    expect(known.series).toEqual([{ token: 'north', authorTokens: ['awriter', 'coauthor'] }]);
  });
});
