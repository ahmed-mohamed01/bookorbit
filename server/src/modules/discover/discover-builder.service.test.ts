import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscoverBuilderService } from './discover-builder.service';
import type { ReadingRow, Seed } from './pipeline/seed-selection';
import type { DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

const domain = 'co.uk';
const umbrella = { asin: 'B000000100', name: 'The Cosmere', index: null };
const started = { asin: 'B000000101', name: 'Started Series', index: '1' };
const newSeries = { asin: 'B000000102', name: 'New Series', index: '1' };

let nextId = 0;
function book(title: string, overrides: Partial<DiscoverTitle> = {}): DiscoverTitle {
  return {
    asin: `B${String(++nextId).padStart(9, '0')}`,
    title,
    authors: [`Author of ${title}`],
    subtitle: null,
    language: 'english',
    series: [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 0,
    ...overrides,
  };
}

function row(title: DiscoverTitle, overrides: Partial<ReadingRow> = {}): ReadingRow {
  const bookId = ++nextId;
  return {
    bookId,
    groupKey: `b${bookId}`,
    title: title.title,
    authors: title.authors,
    seriesName: null,
    seriesIndex: null,
    audibleId: title.asin,
    status: 'read',
    rating: null,
    finishedAt: null,
    ...overrides,
  };
}

describe('DiscoverBuilderService', () => {
  const reading = { readingRows: vi.fn<(userId: number) => Promise<ReadingRow[]>>() };
  const titles = {
    matchSeed: vi.fn<(seed: Seed, domain: string) => Promise<DiscoverTitle | null>>(),
    similarTo: vi.fn<(asin: string, domain: string) => Promise<DiscoverTitle[]>>(),
    firstInSeries: vi.fn<(asin: string, domain: string) => Promise<DiscoverTitle[]>>(),
  };
  const config = { getConfig: vi.fn<() => Promise<{ audible: { enabled: boolean; domain: string } }>>() };
  const builder = new DiscoverBuilderService(reading, titles, config);

  beforeEach(() => {
    vi.resetAllMocks();
    config.getConfig.mockResolvedValue({ audible: { enabled: true, domain } });
    titles.firstInSeries.mockResolvedValue([]);
  });

  it('makes no lookup when Audible is off', async () => {
    config.getConfig.mockResolvedValue({ audible: { enabled: false, domain } });

    await expect(builder.build(7, [])).resolves.toEqual({ state: 'source_off' });
    expect(reading.readingRows).not.toHaveBeenCalled();
    expect(titles.matchSeed).not.toHaveBeenCalled();
    expect(titles.similarTo).not.toHaveBeenCalled();
    expect(titles.firstInSeries).not.toHaveBeenCalled();
  });

  it('asks for seeds when nothing is finished or liked', async () => {
    reading.readingRows.mockResolvedValue([row(book('Unfinished'), { status: 'reading', rating: 3 })]);

    await expect(builder.build(7, [])).resolves.toEqual({ state: 'needs_seeds' });
    expect(reading.readingRows).toHaveBeenCalledExactlyOnceWith(7);
    expect(titles.matchSeed).not.toHaveBeenCalled();
  });

  it('leaves out read, dismissed and started-series books and reports drops', async () => {
    const seed = book('Seed', { series: [umbrella, started] });
    const read = book('Read');
    const dismissed = book('Dismissed');
    const sameSeries = book('Already Started', { series: [{ ...started, index: '2' }] });
    const sameNamedSeries = book('Local Series Sequel', {
      authors: read.authors,
      series: [{ asin: null, name: 'Local Series', index: '1' }],
    });
    const foreign = book('Foreign', { language: 'french' });
    const adult = book('Adult', { adult: true });
    const edition = book('An Omnibus');
    const missingFirst = book('Missing First', { series: [{ asin: 'B000000103', name: 'Missing Series', index: '2' }] });
    const otherSeries = book('Other Series First', { series: [umbrella, newSeries] });
    const umbrellaOnly = book('Umbrella Only', { series: [umbrella] });

    reading.readingRows.mockResolvedValue([row(seed, { rating: 5 }), row(read, { seriesName: 'Local Series' })]);
    titles.matchSeed.mockResolvedValueOnce(seed).mockResolvedValueOnce(null);
    const suggestions = [read, dismissed, sameSeries, sameNamedSeries, foreign, adult, edition, missingFirst, otherSeries, umbrellaOnly];
    titles.similarTo.mockResolvedValue(suggestions);
    const onSuggestion = vi.fn();
    const onRowsRead = vi.fn();

    const result = await builder.build(7, [dismissed], { onRowsRead, onSuggestion });
    expect(result).toMatchObject({ state: 'ready', picks: [{ title: otherSeries, votes: [{ position: 8 }] }, { title: umbrellaOnly }] });
    expect(titles.firstInSeries).toHaveBeenCalledExactlyOnceWith('B000000103', domain);
    expect(onRowsRead).toHaveBeenCalledExactlyOnceWith(2);
    expect(onSuggestion.mock.calls).toEqual(
      suggestions.map((title, index) => [
        title,
        ['known', 'known', 'started series', 'started series', 'language', 'adult or edition', 'adult or edition', 'no first book', null, null][
          index
        ],
      ]),
    );
  });

  it('excludes an author-less dismissal by work key', async () => {
    const seed = book('Seed');
    const dismissed = book('Dismissed', { authors: [] });
    const namesake = book(dismissed.title);
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5 })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([dismissed, namesake]);

    const result = await builder.build(7, [dismissed]);

    expect(result).toMatchObject({ state: 'ready', picks: [{ title: namesake }] });
  });

  it('skips a seed with no match and uses the matched seed language to choose the most rated showable first book', async () => {
    const unmatched = book('No Match', { language: 'english' });
    const seed = book('Seed', { language: 'french' });
    const sequel = book('Sequel', { language: 'french', series: [{ ...newSeries, index: '3' }] });
    const first = book('First', { language: 'french', ratingCount: 10, series: [newSeries] });
    const english = book('English First', { ratingCount: 100, series: [newSeries] });
    const edition = book('First (Dramatized Adaptation)', { language: 'french', ratingCount: 90, series: [newSeries] });
    const lowerRated = { ...first, asin: 'B000000104', ratingCount: 1 };

    reading.readingRows.mockResolvedValue([row(unmatched, { rating: 5 }), row(seed, { rating: 4 })]);
    titles.matchSeed.mockResolvedValueOnce(null).mockResolvedValueOnce(seed);
    titles.similarTo.mockResolvedValue([sequel, sequel, english]);
    titles.firstInSeries.mockResolvedValue([lowerRated, english, edition, first]);

    const result = await builder.build(7, []);
    expect(result).toMatchObject({
      state: 'ready',
      sections: [],
      seeds: [
        { seed: { title: unmatched.title }, matched: false },
        { seed: { title: seed.title }, matched: true },
      ],
      picks: [{ title: first, votes: [{ position: 0 }, { position: 1 }] }],
    });
    expect(titles.similarTo).toHaveBeenCalledExactlyOnceWith(seed.asin, domain);
    expect(titles.firstInSeries).toHaveBeenCalledExactlyOnceWith(newSeries.asin, domain);
  });

  it('drops Arcanum Unbounded by Audible ID before and after replacement even when titles and authors disagree', async () => {
    const seed = book('The Hero of Ages');
    const arcanum = book('Arcanum Unbounded: The Cosmere Collection');
    const other = book('A differently catalogued book');
    const known = row(arcanum, {
      authors: [],
      title: 'Arcanum Unbounded: The Cosmere Collection: Library Edition',
      audibleId: ` ${arcanum.asin.toLowerCase()} `,
    });
    const sequel = book('Later in an unrelated series', { series: [{ ...newSeries, index: '2' }] });
    const first = book('First in an unrelated series', { asin: other.asin, series: [newSeries] });
    const anotherSeries = { asin: 'B000000105', name: 'Another Series', index: '1' };
    const knownSequel = { ...sequel, asin: arcanum.asin, series: [{ ...anotherSeries, index: '2' }] };
    reading.readingRows.mockResolvedValue([row(seed), known, row(other, { status: 'abandoned' })]);
    titles.matchSeed.mockResolvedValueOnce(seed).mockResolvedValue(null);
    titles.similarTo.mockResolvedValue([arcanum, knownSequel, sequel]);
    titles.firstInSeries.mockImplementation((asin) =>
      Promise.resolve(asin === newSeries.asin ? [first] : [book('An unread first book', { series: [anotherSeries] })]),
    );
    const onSuggestion = vi.fn();

    await expect(builder.build(7, [], { onSuggestion })).resolves.toMatchObject({ state: 'ready', picks: [] });
    expect(onSuggestion.mock.calls.map(([, reason]) => reason)).toEqual(['known', 'known', 'known']);
  });

  it('fills accepted ranks after missing matches and rejects extra Wheel of Time, Mistborn and Jordan seeds before fetching suggestions', async () => {
    const jordan = ['Robert Jordan'];
    const sanderson = ['Brandon Sanderson'];
    const wheel = { asin: 'B000000201', name: 'The Wheel of Time', index: '1' };
    const mistborn = { asin: 'B000000202', name: 'Mistborn', index: '1' };
    const catalog = [
      book("Cruelty's Antidote"),
      book('Crossroads of Twilight', { authors: jordan, series: [wheel] }),
      book('New Spring', { authors: jordan, series: [{ ...wheel, name: 'Wheel of Time Prequels' }] }),
      book('The Eye of the World', { authors: jordan, series: [wheel] }),
      book('The Hero of Ages', { authors: sanderson, series: [mistborn] }),
      book('The Well of Ascension', { authors: sanderson, series: [mistborn] }),
      book('The Final Empire', { authors: sanderson, series: [mistborn] }),
      book('The Fallon Blood', { authors: jordan }),
      book('The Fallon Pride', { authors: jordan }),
      ...Array.from({ length: 20 }, (_, index) => book(`Additional seed ${index}`)),
    ];
    reading.readingRows.mockResolvedValue(catalog.map((title, index) => row(title, { seriesName: `Library Alias ${index}` })));
    titles.matchSeed.mockImplementation((seed) =>
      Promise.resolve(catalog.find((title) => title.asin === seed.audibleId && title !== catalog[0]) ?? null),
    );
    titles.similarTo.mockResolvedValue([]);

    const accepted = [catalog[1], catalog[2], catalog[4], catalog[5], catalog[7], ...catalog.slice(9, 24)];
    const result = await builder.build(7, []);
    expect(result).toMatchObject({
      state: 'ready',
      seeds: [
        { seed: { title: catalog[0].title }, matched: false },
        ...accepted.map(({ title }, rank) => ({ seed: { title, rank }, matched: true })),
      ],
    });
    expect(titles.similarTo.mock.calls).toEqual(accepted.map(({ asin }) => [asin, domain]));
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual(
      [...catalog.slice(0, 8), ...catalog.slice(9, 24)].map(({ title }) => title),
    );
  });

  it('skips capped library series before matching', async () => {
    const wheel = { asin: 'B000000201', name: 'The Wheel of Time', index: '1' };
    const wheelBooks = Array.from({ length: 14 }, (_, index) => book(`Wheel of Time book ${index + 1}`, { authors: ['Robert Jordan'] }));
    const cradle = book('Unsouled', { series: [{ asin: 'B000000202', name: 'Cradle', index: '1' }] });
    const mistborn = book('The Final Empire', { series: [{ asin: 'B000000203', name: 'Mistborn', index: '1' }] });
    const catalog = [...wheelBooks, cradle, mistborn];
    reading.readingRows.mockResolvedValue([
      ...wheelBooks.map((title) => row(title, { seriesName: wheel.name, rating: 5 })),
      row(cradle, { rating: 4 }),
      row(mistborn, { rating: 4 }),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(catalog.find(({ asin }) => asin === seed.audibleId) ?? null));
    titles.similarTo.mockResolvedValue([]);

    const accepted = [...wheelBooks.slice(0, 2), cradle, mistborn];
    await expect(builder.build(7, [])).resolves.toMatchObject({
      state: 'ready',
      seeds: accepted.map(({ title }, rank) => ({ seed: { title, rank }, matched: true })),
    });
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual(accepted.map(({ title }) => title));
  });

  it('counts misses and post-match cap rejections toward the 40 attempts', async () => {
    const series = { asin: 'B000000201', name: 'The Wheel of Time', index: '1' };
    const matched = [book('First', { series: [series] }), book('Second', { series: [series] }), book('Third', { series: [series] })];
    const skipped = book('Skipped by library series');
    const remaining = Array.from({ length: 40 }, (_, index) => book(`Unmatched ${index + 1}`));
    reading.readingRows.mockResolvedValue([
      ...matched.map((title) => row(title, { rating: 5 })),
      row(skipped, { seriesName: series.name, rating: 5 }),
      ...remaining.map((title) => row(title, { rating: 4 })),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(matched.find(({ asin }) => asin === seed.audibleId) ?? null));
    titles.similarTo.mockResolvedValue([]);

    await builder.build(7, []);

    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual([...matched, ...remaining.slice(0, 37)].map(({ title }) => title));
    expect(titles.similarTo.mock.calls).toEqual(matched.slice(0, 2).map(({ asin }) => [asin, domain]));
  });

  it('builds with rated and recent unrated seeds alternating', async () => {
    const hero = book('The Hero of Ages');
    const well = book('The Well of Ascension');
    const bounceHouse = book('Operation Bounce House');
    reading.readingRows.mockResolvedValue([row(well, { rating: 4 }), row(bounceHouse), row(hero, { rating: 5 })]);
    titles.matchSeed.mockResolvedValue(hero);
    titles.similarTo.mockResolvedValue([]);

    await builder.build(7, []);
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual([hero.title, bounceHouse.title, well.title]);
  });

  it('returns ready with empty picks when eligible seeds exist and none match', async () => {
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(null);

    await expect(builder.build(7, [])).resolves.toMatchObject({ state: 'ready', sections: [], picks: [], seeds: [{ matched: false }] });
    expect(titles.similarTo).not.toHaveBeenCalled();
  });

  it('skips failed match and similar lookups when half the attempted seeds fail', async () => {
    const [badMatch, badSimilar, good, noMatch] = ['Bad match', 'Bad similar', 'Good', 'No match'].map((title) => book(title));
    const suggestion = book('Suggestion');
    reading.readingRows.mockResolvedValue([badMatch, badSimilar, good, noMatch].map((title) => row(title)));
    const error = new DiscoverSourceError('Bad lookup', 'lookup');
    titles.matchSeed.mockImplementation((seed) => {
      if (seed.title === badMatch.title) return Promise.reject(error);
      return Promise.resolve([badSimilar, good].find(({ title }) => title === seed.title) ?? null);
    });
    titles.similarTo.mockImplementation((asin) => (asin === badSimilar.asin ? Promise.reject(error) : Promise.resolve([suggestion])));

    await expect(builder.build(7, [])).resolves.toMatchObject({
      state: 'ready',
      picks: [{ title: suggestion, votes: [{ seed: { title: good.title, rank: 0 } }] }],
      seeds: [
        { seed: { title: good.title }, matched: true },
        { seed: { title: noMatch.title }, matched: false },
      ],
    });
  });

  it('escalates when a majority of attempted seeds fail', async () => {
    const books = ['One', 'Two', 'Three'].map((title) => book(title));
    reading.readingRows.mockResolvedValue(books.map((title) => row(title)));
    const error = new DiscoverSourceError('Bad lookup', 'lookup');
    titles.matchSeed.mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValueOnce(null);

    await expect(builder.build(7, [])).rejects.toMatchObject({ scope: 'source' });
    expect(titles.matchSeed).toHaveBeenCalledTimes(3);
    expect(titles.similarTo).not.toHaveBeenCalled();
  });

  it('skips a failed first-book lookup while keeping other suggestions', async () => {
    const seed = book('Seed');
    const suggestion = book('Suggestion');
    const first = book('First', { series: [newSeries] });
    const sequel = book('Sequel', { series: [{ ...newSeries, index: '2' }] });
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([sequel, first, suggestion]);
    titles.firstInSeries.mockRejectedValue(new DiscoverSourceError('Bad lookup', 'lookup'));

    await expect(builder.build(7, [])).resolves.toMatchObject({ state: 'ready', picks: [{ title: suggestion }] });
  });

  it('ends the build immediately on a source-wide seed failure', async () => {
    reading.readingRows.mockResolvedValue([row(book('One')), row(book('Two'))]);
    const error = new DiscoverSourceError('Catalog unavailable', 'source');
    titles.matchSeed.mockRejectedValueOnce(error);

    await expect(builder.build(7, [])).rejects.toBe(error);
    expect(titles.matchSeed).toHaveBeenCalledTimes(1);
  });

  it('passes a source-wide first-book failure on instead of returning short sections', async () => {
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([book('Sequel', { series: [{ ...newSeries, index: '2' }] })]);
    const error = new DiscoverSourceError('Catalog unavailable', 'source');
    titles.firstInSeries.mockRejectedValue(error);

    await expect(builder.build(7, [])).rejects.toBe(error);
  });
});
