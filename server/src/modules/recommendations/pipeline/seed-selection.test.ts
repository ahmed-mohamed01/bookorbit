import { describe, expect, it } from 'vitest';
import { knownBooks, readingUnits, selectDislikedSeeds, selectSeeds, withinSeedCaps, type ReadingRow } from './seed-selection';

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
    startedAt: null,
    finishedAt: null,
    statusChangedAt: null,
    ratedAt: null,
    firstSessionAt: null,
    lastSessionAt: null,
    ...overrides,
  };
}

const NOW = new Date('2026-12-13T00:00:00Z');
const seedsFrom = (rows: ReadingRow[]) => selectSeeds(readingUnits(rows, NOW));
const dislikedFrom = (rows: ReadingRow[]) => selectDislikedSeeds(readingUnits(rows, NOW));

describe('selectSeeds', () => {
  it('orders by how much the reader liked a book and how recently, so a new unrated finish beats an old five', () => {
    const rows = [
      row('Old five', { rating: 5, finishedAt: new Date('2023-12-01') }),
      row('Recent three', { rating: 3, finishedAt: new Date('2026-12-11') }),
      row('Recent', { finishedAt: new Date('2026-12-10') }),
      row('Recent five', { rating: 5, finishedAt: new Date('2026-12-01') }),
      row('Four rated lately without a finish date', { rating: 4, ratedAt: new Date('2026-12-05') }),
      row('Unknown finish'),
    ];

    const seeds = seedsFrom(rows);
    expect(seeds.map((seed) => seed.title)).toEqual([
      'Recent five',
      'Four rated lately without a finish date',
      'Recent',
      'Recent three',
      'Old five',
      'Unknown finish',
    ]);
    expect(seeds.filter(({ lukewarm }) => lukewarm).map(({ title }) => title)).toEqual(['Recent three']);
  });

  it('makes one unit of a series, with its best two books as seeds and its newest date', () => {
    const series = { seriesName: 'The North Saga', authors: ['A. Writer'] };
    const rows = [
      ...Array.from({ length: 4 }, (_, i) => row(`North ${i + 1}`, { ...series, finishedAt: new Date(Date.UTC(2024, i, 1)) })),
      row('North 5', { ...series, rating: 5, finishedAt: new Date('2023-01-01') }),
      row('North 6', { ...series, status: 'reading' }),
      row('Namesake', { seriesName: 'North', authors: ['Someone Else'], finishedAt: NOW }),
    ];
    const units = readingUnits(rows, NOW);
    expect(units).toMatchObject([
      { finished: 5, at: new Date('2024-04-01') },
      { finished: 1, weight: 0.6, recency: 1 },
    ]);
    expect(units[0].weight).toBeCloseTo(1 + 0.25 * Math.log(5));
    const seeds = selectSeeds(units);
    expect(seeds.map(({ title, unit }) => [title, unit])).toEqual([
      ['Namesake', 1],
      ['North 5', 0],
      ['North 4', 0],
    ]);
    expect(seeds[1].weight).toBe(seeds[2].weight);
  });

  it('turns low ratings and given-up books into at most five disliked seeds, newest first', () => {
    const rows = [
      row('Given up', { status: 'abandoned', statusChangedAt: new Date('2026-12-12') }),
      ...Array.from({ length: 5 }, (_, i) => row(`Two stars ${i}`, { rating: 2, finishedAt: new Date(Date.UTC(2026, i, 1)) })),
      row('Liked'),
    ];
    const seeds = dislikedFrom(rows);
    expect(seeds.map(({ title }) => title)).toEqual(['Given up', 'Two stars 4', 'Two stars 3', 'Two stars 2', 'Two stars 1']);
    expect(seeds[0].weight).toBeCloseTo(-0.7, 2);
    expect(seedsFrom(rows).map(({ title }) => title)).toEqual(['Liked']);
  });

  it('seeds two volumes that differ only by a bracketed number, and one when a bare title joins them', () => {
    const authors = ['A. Writer'];
    const volumes = ['Saga (Volume 1)', 'Saga (Volume 2)'].map((title) => row(title, { authors }));
    expect(seedsFrom(volumes).map(({ title }) => title)).toEqual(['Saga (Volume 1)', 'Saga (Volume 2)']);
    expect(seedsFrom([...volumes, row('Saga', { authors })])).toHaveLength(1);
  });

  it('drops abandoned even when rated 5', () => {
    const rows = [row('Abandoned', { status: 'abandoned', rating: 5 }), row('Finished edition', { groupKey: 'Abandoned' }), row('Kept')];

    expect(seedsFrom(rows).map((seed) => seed.title)).toEqual(['Kept']);
  });

  it('drops a book rated 2 that is finished', () => {
    const rows = [
      row('Two stars', { rating: 2 }),
      row('A better-rated edition', { groupKey: 'Two stars', rating: 5 }),
      row('One star', { rating: 1 }),
      row('Kept'),
    ];

    expect(seedsFrom(rows).map((seed) => seed.title)).toEqual(['Kept']);
  });

  it('folds an ebook and audiobook into one seed and keeps the Audible ID', () => {
    const rows = [
      row('Both formats', { rating: 5, finishedAt: new Date('2026-12-01') }),
      row('Another favourite', { rating: 5, finishedAt: new Date('2026-12-05') }),
      row('Both formats', { bookId: 2, audibleId: 'B012345678', finishedAt: new Date('2026-12-10') }),
    ];

    const seeds = seedsFrom(rows);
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

    expect(seedsFrom(rows).map((seed) => seed.title)).toEqual(rows.map(({ title }) => title));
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
      expect(seedsFrom(rows)).toMatchObject([{ title: proper.title, authors, audibleId: proper.audibleId, seriesName: null, rank: 0 }]);
    }
    expect(seedsFrom([dramatized, { ...proper, audibleId: null }])[0].audibleId).toBeNull();
    expect(seedsFrom([{ ...dramatized, rating: 2 }, proper])).toEqual([]);
    expect(seedsFrom([dramatized, { ...proper, status: 'unread' }])[0].title).toBe(proper.title);
  });

  it('folds grouped editions connected through another edition of The Final Empire', () => {
    const authors = ['Brandon Sanderson'];
    const proper = row('The Final Empire', { authors, audibleId: 'B012345679' });
    const grouped = row('Mistborn', { authors, groupKey: proper.groupKey, status: 'abandoned' });
    const dramatized = row('The Final Empire (1 of 3) [Dramatized Adaptation]', { authors });

    expect(seedsFrom([dramatized, grouped, proper])).toEqual([]);
  });

  it('folds Arcanum Unbounded: The Cosmere Collection: Library Edition across group keys', () => {
    const authors = ['Brandon Sanderson'];
    const title = 'Arcanum Unbounded: The Cosmere Collection';
    expect(seedsFrom([row(title, { authors }), row(title + ': Library Edition', { authors })]).map((seed) => seed.title)).toEqual([title]);
  });

  it('offers every ordered candidate', () => {
    const titles = Array.from({ length: 41 }, (_, index) => `Book ${index + 1}`);
    const rows = titles.map((title) => row(title));

    expect(seedsFrom(rows).map((seed) => seed.title)).toEqual(titles);
  });

  it('keeps a want-to-read book rated 4', () => {
    const rows = [
      row('Rated want-to-read', { status: 'want_to_read', rating: 4 }),
      row('Unrated want-to-read', { status: 'want_to_read' }),
      row('Three stars and unread', { status: 'unread', rating: 3 }),
      row('Finished'),
    ];

    expect(seedsFrom(rows).map((seed) => seed.title)).toEqual(['Rated want-to-read', 'Finished']);
  });
});

describe('withinSeedCaps', () => {
  it('counts library series, Audible primary series names, and normalized coauthors', () => {
    const names = ['Crossroads of Twilight', 'New Spring', 'The Eye of the World', 'The Fallon Blood', 'The Fallon Pride'];
    const [crossroads, spring, eye, fallon, pride] = seedsFrom(names.map((title) => row(title, { authors: ['Robert Jordan'] })));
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
        rating: null,
        genres: [],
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
