import { isTasteRow } from './taste-row-ids';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { indexAwardMentions } from '../awards/award-mentions.service';
import type { AwardCatalogYear } from '../awards/award-year';
import type { CandidateBook } from '../candidates/candidate-titles.service';
import { DiscoverBuilderService } from '../discover-builder.service';
import { FeelReadError, type QueuedFeelBook } from '../feel/feel.service';
import { ReviewEvidence } from '../my-reviews/review-fit';
import type { StoredList } from '../lists/list-store.repository';
import { FEEL_VERSION, type FeelProfile } from '../pipeline/feel';
import { unitKey } from '../pipeline/anchors';
import { similarPart } from '../pipeline/score';
import type { ReadingRow, Seed } from '../pipeline/seed-selection';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { VectorBook } from '../tastes/book-vectors.service';
import type { TasteBook } from '../tastes/taste-books';
import type { SavedTaste } from '../tastes/taste-identity';
import { readingRow, record } from '../tastes/testing';
import { storedList } from '../candidates/testing';
import { TastePicksService } from './taste-picks.service';
import { LATELY_ROW_ID, TASTE_HIGHLY_ID } from './taste-row-ids';
import { fitBook, offered, ownWork, pointAt, SCALE, savedTaste } from './testing';

const NOW = new Date('2026-12-28T12:00:00Z');
const PLACES: Record<string, number> = { E1: 0, E2: 40, E3: -40, W1: 180, W2: 220, W3: 140 };
const EAST = ['E1', 'E2', 'E3'];
const WEST = ['W1', 'W2', 'W3'];

interface Setup {
  enabled?: boolean;
  tastes?: SavedTaste[] | null;
  /** Where each book lies; one that is left out has no record. */
  places?: Record<string, number>;
  blurbs?: string[];
  /** Titles Audible lists beside a book of the reader's. */
  similar?: Record<string, string[]>;
  /** Award and list books that have a record. */
  scanned?: { title: string; wins?: number; named?: string[]; change?: Partial<DiscoverTitle> }[];
  years?: AwardCatalogYear[];
  /** Rows on the page the reader has now. */
  saved?: string[];
  feelRanking?: boolean;
  lists?: StoredList[];
  goodreadsEnabled?: boolean;
  /** Saved lists of the library's books, by the book. */
  library?: Record<string, { liked: boolean; books: string[] }>;
  rated?: Record<string, Partial<DiscoverTitle>>;
  dismissed?: { title: string; daysAgo: number }[];
  funny?: string;
}

function setup({
  enabled = true,
  tastes = [savedTaste('east', EAST), savedTaste('west', WEST)],
  places = {},
  blurbs = [],
  similar = {},
  scanned = [],
  years = [],
  lists = [],
  goodreadsEnabled = true,
  library,
  rated = {},
  dismissed = [],
  saved = [],
  feelRanking = false,
  funny,
}: Setup = {}) {
  const at: Record<string, number> = { ...PLACES, ...places };
  const authorsOf = (title: string) => [`Author of ${title}`];
  const titled = new Map<string, DiscoverTitle>();
  const titleOf = (title: string, change: Partial<DiscoverTitle> = {}) => {
    if (!titled.has(title)) {
      const unrated = [...EAST, ...WEST].includes(title) ? { rating: null, ratingCount: 0 } : {};
      titled.set(title, offered(title, { ...unrated, ...rated[title], ...change }));
    }
    return titled.get(title)!;
  };
  const found = <T>(works: WorkRef[], value: (title: string) => T | undefined) =>
    new Map(works.flatMap((work) => (value(work.title) === undefined ? [] : [[workKey(work), value(work.title)!] as const])));
  const profile: FeelProfile = { version: FEEL_VERSION, axes: {}, themes: [] };
  const recordOf = (title: string) =>
    title in at
      ? record(['fine'], [], {
          ...(blurbs.includes(title) && { known: 'blurb' }),
          ...(title === funny && { answers: { moods: { funny: { value: 0.9, confidence: 0.9 } }, characters: {}, suits: null } }),
        })
      : undefined;

  const get = vi.fn(() => Promise.resolve({ enabled, connectionId: 1, model: 'vendor/embed-8b' }));
  const settings = { get, read: vi.fn(() => get()) };
  const feel = {
    records: vi.fn((works: WorkRef[]) => Promise.resolve(found(works, recordOf))),
    profiles: vi.fn((works: WorkRef[]) => Promise.resolve(found(works, (title) => (title in at ? profile : undefined)))),
    rankingEnabled: vi.fn(() => Promise.resolve(feelRanking)),
    ratings: vi.fn(() => Promise.resolve(new Map<string, { rating: number; count: number }>())),
    queue: vi.fn((books: QueuedFeelBook[]) => Promise.resolve(books.length)),
    matching: vi.fn(() => settings.get().then((saved) => saved.enabled)),
    switchedOff: vi.fn(() => settings.get().then((saved) => !saved.enabled)),
    recordsStrict: vi.fn((works: WorkRef[]) => feel.records(works)),
    profilesStrict: vi.fn((works: WorkRef[]) => feel.profiles(works)),
  };
  const books = [...EAST, ...WEST].map((title): TasteBook => ({ ...ownWork(title), verdict: 1, weight: 1, volumes: 1, top: false, row: null }));
  const reader = {
    build: vi.fn(() => Promise.resolve(null)),
    workOut: vi.fn(() => Promise.resolve({ tastes: tastes && { tastes, alone: [], unknown: [], builtAt: NOW }, books, missing: [] })),
    fitBooks: vi.fn(() =>
      Promise.resolve({ scale: SCALE, books: new Map(Object.entries(PLACES).map(([title, place]) => [ownWork(title).key, fitBook(title, place)])) }),
    ),
    queueMissing: vi.fn(() => Promise.resolve()),
  };
  const vectors = {
    missing: vi.fn((asked: VectorBook[]) => Promise.resolve(asked)),
    fill: vi.fn(() => Promise.resolve({ saved: 0, failed: 0, refused: 0 })),
    load: vi.fn((asked: VectorBook[]) => Promise.resolve(new Map(asked.map(({ work }) => [workKey(work), {}])))),
  };
  const commonness = {
    forFit: vi.fn((asked: VectorBook[]) =>
      Promise.resolve({
        scale: SCALE,
        points: new Map(asked.map(({ work, record: { known } }) => [workKey(work), pointAt(at[work.title], { known })])),
      }),
    ),
  };
  const page = scanned.map(({ title, wins = 0, named = [title], change }): CandidateBook => ({
    work: { title, authors: authorsOf(title) },
    title: titleOf(title, change),
    named: named.map((name) => ({ title: name, authors: authorsOf(title) })),
    wins,
    nominations: 0,
    sources: 0,
    seriesName: null,
    record: recordOf(title)!,
    profile,
  }));
  const candidates = { scan: vi.fn(async (visit: (page: CandidateBook[]) => void | Promise<void>) => void (await visit(page))) };
  const mentions = indexAwardMentions(years);
  const awards = { lookup: vi.fn(() => Promise.resolve(mentions)) };
  const store = {
    getState: vi.fn(() => Promise.resolve({ sections: saved.map((id) => ({ id })) })),
    get: vi.fn(() => Promise.resolve({ enabled: true })),
  };
  const browse = vi.fn(() => Promise.resolve(lists));
  const forEvaluation = vi.fn(() => Promise.resolve(lists));
  const service = new TastePicksService(
    settings as never,
    reader as never,
    feel as never,
    vectors as never,
    commonness as never,
    candidates as never,
    { browse, forEvaluation, goodreadsEnabled: () => Promise.resolve(goodreadsEnabled) } as never,
    awards as never,
    store as never,
    library || Object.keys(rated).length > 0
      ? ({
          forReader: () =>
            Promise.resolve(
              Object.entries(library ?? {}).map(([title, { liked, books }]) => ({
                unit: {
                  key: unitKey(ownWork(title)),
                  volumes: [{ ...ownWork(title), seriesIndex: null, language: null }],
                  verdict: liked ? 1 : null,
                  read: liked,
                },
                from: titleOf(title),
                books: books.map((name, place) => ({ key: ownWork(name).key, place })),
              })),
            ),
          titlesOf: (keys: string[]) =>
            Promise.resolve(
              new Map(
                [...Object.values(library ?? {}).flatMap(({ books }) => books), ...Object.keys(rated)]
                  .map((name) => [ownWork(name).key, titleOf(name)] as const)
                  .filter(([key]) => keys.includes(key)),
              ),
            ),
        } as never)
      : undefined,
  );

  const rows: ReadingRow[] = [...EAST, ...WEST].map((title, i) =>
    readingRow(title, { bookId: i + 1, authors: authorsOf(title), rating: 5, ratedAt: NOW, finishedAt: new Date('2026-06-01') }),
  );
  const matchSeed = vi.fn((seed: Seed) => Promise.resolve(titleOf(seed.title)));
  const titles = {
    matchSeed,
    similarTo: (asin: string) => {
      const [own] = [...titled.values()].filter((title) => title.asin === asin);
      return Promise.resolve((similar[own.title] ?? []).map((title) => titleOf(title)));
    },
    firstInSeries: () => Promise.resolve([]),
    readerTitles: () => Promise.resolve(new Map<string, DiscoverTitle>()),
  };
  const none = [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined] as const;
  /** With 'none', a builder that has no tastes services at all. */
  const build = async (withPicks: boolean | 'none' = true, useLately = true) => {
    const builder = new DiscoverBuilderService(
      { readingRows: () => Promise.resolve(rows) },
      titles,
      { getConfig: () => Promise.resolve({ audible: { enabled: true, domain: 'co.uk' } }) },
      awards,
      undefined,
      undefined,
      undefined,
      feel as never,
      ...none,
      withPicks === 'none' ? undefined : (reader as never),
      withPicks === true ? (service as never) : undefined,
    );
    const built = await builder.build(
      7,
      dismissed.map(({ title, daysAgo }) => ({
        title,
        authors: authorsOf(title),
        workKey: ownWork(title).key,
        createdAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
      })),
      undefined,
      NOW,
      [],
      useLately,
    );
    if (built.state !== 'ready') throw new Error('Expected a ready build');
    return built;
  };
  return { service, build, feel, reader, vectors, commonness, candidates, matchSeed, settings, rows, store, browse, forEvaluation, awards };
}

type Built = Awaited<ReturnType<ReturnType<typeof setup>['build']>>;
const rowsWith = ({ sections }: Built, title: string) =>
  sections.filter(({ items }) => items.some((item) => item.title === title)).map(({ id }) => id);
const around = (names: string, at: number) => Object.fromEntries(names.split(' ').map((name, i) => [name, at + i]));
const asins = (built: Built) => JSON.parse(JSON.stringify(built).replaceAll(/B1\d{8}/g, 'asin')) as Built;
const EASTERN = 'Ea Eb Ec Ed Ee Ef';
const WESTERN = 'Wa Wb Wc Wd We Wf';
const usual = { similar: { E1: EASTERN.split(' '), W1: WESTERN.split(' ') }, places: { ...around(EASTERN, 0), ...around(WESTERN, 180) } };

describe('picking by taste in a build', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['debug', 'log', 'warn'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation((line: string) => void logs.push(line));
  });
  afterEach(() => vi.restoreAllMocks());

  it('produces the same build with an empty evidence read or the review switch off', async () => {
    const { build, reader, rows } = setup({ ...usual, funny: 'Eb' });
    const before = await build();
    const worked = await reader.workOut();
    let enabled = true;
    let submitted = false;
    const read = vi.fn(() =>
      enabled && submitted
        ? rows.slice(0, 2).map((row) => ({
            workKey: workKey(row),
            bookId: row.bookId,
            confirmed: [],
            contradicted: [],
            named: [],
            vectorModel: null,
            namedVectors: null,
            moods: { funny: { value: 0.9, confidence: 0.9 } },
            characters: {},
          }))
        : [],
    );
    reader.workOut.mockImplementation(() => {
      const rows = read();
      return Promise.resolve({
        ...worked,
        ...(rows.length && { reviews: new ReviewEvidence(rows, { connectionId: 1, model: 'fixture' }) }),
      });
    });
    expect(await build()).toEqual(before);
    submitted = true;
    const on = await build();
    expect(on.picks.find(({ title }) => title.title === 'Eb')?.score).toBe(before.picks.find(({ title }) => title.title === 'Eb')!.score + 2);
    expect(rowsWith(on, 'Eb')).toEqual(rowsWith(before, 'Eb'));
    enabled = false;
    expect(await build()).toEqual(before);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('boosts eligible picks only and uses saved data when reordering a page after progress', async () => {
    const places = { ...PLACES, ...usual.places };
    const made = setup(usual);
    const { rows, reader, service } = made;
    reader.fitBooks.mockResolvedValue({
      scale: SCALE,
      books: new Map(Object.entries(places).map(([title, angle]) => [ownWork(title).key, fitBook(title, angle)])),
    });
    rows[0].finishedAt = new Date(NOW.getTime() - 86_400_000);
    rows[3].finishedAt = new Date(NOW.getTime() - 2 * 86_400_000);
    const without = await made.build(true, false);
    const withLately = await made.build();
    const score = (built: Built) => new Map(built.picks.map(({ title, score }) => [title.title, score]));
    const before = score(without);
    const after = score(withLately);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    expect(after.get('Ea')).toBeGreaterThan(before.get('Ea')!);
    expect([...after].every(([title, value]) => value >= before.get(title)!)).toBe(true);
    expect(withLately.sections.some(({ id }) => id === LATELY_ROW_ID)).toBe(true);

    reader.workOut.mockClear();
    made.vectors.fill.mockClear();
    made.candidates.scan.mockClear();
    const reordered = await service.reorderSaved(without.sections, () => Promise.resolve(rows), [], NOW, new Map());
    expect(reordered.some(({ id }) => id === LATELY_ROW_ID)).toBe(true);
    expect(reader.workOut).not.toHaveBeenCalled();
    expect(made.vectors.fill).not.toHaveBeenCalled();
    expect(made.candidates.scan).not.toHaveBeenCalled();
  });

  it('keeps recent reading out of the complete build when taste ranking is off', async () => {
    const made = setup({ ...usual, enabled: false });
    made.rows[0].finishedAt = new Date(NOW.getTime() - 86_400_000);
    made.rows[1].finishedAt = new Date(NOW.getTime() - 2 * 86_400_000);
    expect(asins(await made.build())).toEqual(asins(await made.build(false)));
    expect(made.reader.fitBooks).not.toHaveBeenCalled();
  });

  it('never says a page made by taste may replace one, whatever the switch says by then', async () => {
    // Award winners fill the tastes' rows while the reader's own books bring no suggestion.
    const read = [...Array.from({ length: 15 }, (_, i) => `East${i}`), ...Array.from({ length: 15 }, (_, i) => `West${i}`)];
    const places = { ...around(read.slice(0, 15).join(' '), 0), ...around(read.slice(15).join(' '), 180) };
    const made = setup({ similar: {}, places, scanned: read.map((title) => ({ title, wins: 1 })) });
    made.feel.switchedOff.mockResolvedValue(true);
    const built = await made.build();
    expect(built.noAnswers).toBe(true);
    expect(built.sections.some(({ id }) => isTasteRow(id))).toBe(true);
    expect(built.replacesTastePage).toBeUndefined();
  });

  it('gives exactly today’s build when it is off, has no model, or the reader has no tastes', async () => {
    const without = setup(usual);
    const today = asins(await without.build(false));
    const same = async (change: Setup, arrange?: (made: ReturnType<typeof setup>) => void) => {
      const made = setup({ ...usual, ...change });
      arrange?.(made);
      expect(asins(await made.build())).toEqual(today);
      return made;
    };
    const off = await same({ enabled: false });
    expect(off.reader.workOut).not.toHaveBeenCalled();
    expect(off.candidates.scan).not.toHaveBeenCalled();
    expect(off.feel.queue.mock.calls).toEqual(
      (await same({ enabled: false })).feel.queue.mock.calls.map((call) => [
        call[0].map((book, i) => ({ ...book, audibleId: off.feel.queue.mock.calls[0][0][i].audibleId })),
      ]),
    );
    expect(off.reader.build).toHaveBeenCalledOnce();
    await same({}, ({ reader }) => reader.workOut.mockResolvedValue(null as never));
    const empty = await same({ tastes: [] });
    const exact = setup({ ...usual, tastes: [], lists: [storedList('web', ['Ea'])], rated: { E1: { rating: 4.8, ratingCount: 600 } } });
    expect(await exact.build()).toEqual(await exact.build(false));
    expect(exact.forEvaluation).not.toHaveBeenCalled();
    expect(empty.browse).not.toHaveBeenCalled();
    expect(empty.forEvaluation).not.toHaveBeenCalled();
    expect(empty.reader.queueMissing).toHaveBeenCalledOnce();
    expect(empty.reader.build).not.toHaveBeenCalled();
    await same({ tastes: null });
    await same({ tastes: [savedTaste('east', EAST, { hidden: true })] });
    await same({}, ({ reader }) => reader.fitBooks.mockResolvedValue(null as never));
    await same({}, ({ reader }) => reader.fitBooks.mockRejectedValue(new Error('database down')));
  });

  it('builds the same while off, with a model chosen, as a build with no tastes services at all', async () => {
    const off = setup({ ...usual, enabled: false });
    expect(asins(await off.build())).toEqual(asins(await setup(usual).build('none')));
    expect(off.vectors.fill).not.toHaveBeenCalled();
    expect(off.commonness.forFit).not.toHaveBeenCalled();
  });

  it('uses community lists for praise and backing while keeping the marquee rows on major sources', async () => {
    const list = (source: StoredList['source'], listId: string, title = 'Quiet Signal') => ({
      ...storedList(source, [title], 2026, { authors: [`Author of ${title}`] }),
      listId,
    });
    const lists = [
      list('web', 'web:small-shelf:2025'),
      list('web', 'web:small-shelf:2026'),
      list('goodreads_shelf', 'goodreads-shelf:quiet-futures'),
      list('book_clubs', 'club:reading-room:2026'),
      list('web', 'web:small-shelf:2026', 'Distant Signal'),
      list('goodreads_shelf', 'goodreads-shelf:quiet-futures', 'Distant Signal'),
      list('book_clubs', 'club:reading-room:2026', 'Distant Signal'),
    ];
    const scenario = {
      ...usual,
      similar: { ...usual.similar, E1: ['Ea', 'Eb'] },
      places: { ...usual.places, 'Quiet Signal': 3, 'Distant Signal': 90 },
      scanned: [{ title: 'Quiet Signal' }, { title: 'Distant Signal' }],
    };
    const counted = await setup({ ...scenario, lists }).build();
    expect(rowsWith(counted, 'Quiet Signal')).toContain('taste:east');
    expect(rowsWith(counted, 'Quiet Signal')).not.toContain(TASTE_HIGHLY_ID);
    expect(rowsWith(counted, 'Distant Signal')).toEqual([]);
    const pick = counted.picks.find(({ title }) => title.title === 'Quiet Signal');
    expect(pick?.parts.curated).toBeGreaterThan(0);
    const short = await setup({ ...scenario, lists, goodreadsEnabled: false }).build();
    expect(rowsWith(short, 'Quiet Signal')).toEqual([]);
    const linked = { ...scenario, similar: { ...scenario.similar, E1: ['Ea', 'Eb', 'Quiet Signal'] } };
    const linkedWithLists = await setup({ ...linked, lists }).build();
    const linkedWithoutLists = await setup(linked).build();
    const scoreOf = ({ picks }: Built) => picks.find(({ title }) => title.title === 'Quiet Signal')!.score;
    expect(scoreOf(linkedWithLists)).toBeGreaterThan(scoreOf(linkedWithoutLists));
  });

  it('uses batched saved ratings from taste members to back a title with fewer listeners', async () => {
    const east = savedTaste('east', ['E1', 'E2'], { also: [ownWork('E3')] });
    const { build } = setup({
      ...usual,
      tastes: [east, savedTaste('west', WEST)],
      rated: { E1: { rating: 4.3, ratingCount: 100 }, E2: { rating: 4.5, ratingCount: 800 }, E3: { rating: 4.7, ratingCount: 1_000 } },
      places: { ...usual.places, 'Faint Echo': 5 },
      scanned: [{ title: 'Faint Echo', change: { rating: 4.5, ratingCount: 600 } }],
    });
    const built = await build();
    expect(built.picks.find(({ title }) => title.title === 'Faint Echo')?.ratingAlone).toBe(true);
  });

  it('offers a book with unnumbered series entries only when a source names the book', async () => {
    const series = [{ asin: 'B0SERIES00', name: 'Cloud Almanac', index: null }];
    const { build } = setup({
      ...usual,
      places: { ...usual.places, 'Cloud Ledger': 3, 'Cloud Letter': 3, 'Cloud Index': 3 },
      scanned: [
        { title: 'Cloud Ledger', named: ['Cloud Ledger'], wins: 1, change: { series } },
        { title: 'Cloud Letter', named: ['Cloud Almanac'], change: { series, ratingCount: 5_000 } },
        { title: 'Cloud Index', named: [], change: { series, ratingCount: 5_000 } },
      ],
    });
    const built = await build();
    expect(built.picks.map(({ title }) => title.title)).toContain('Cloud Ledger');
    expect(built.picks.map(({ title }) => title.title)).not.toContain('Cloud Letter');
    expect(built.picks.map(({ title }) => title.title)).not.toContain('Cloud Index');
  });

  it('gives each taste two starting books, however much stronger another is', async () => {
    const { build, matchSeed } = setup(usual);
    await build();
    const first = matchSeed.mock.calls.slice(0, 4).map(([{ title }]) => title[0]);
    expect(first.filter((side) => side === 'E')).toHaveLength(2);
    expect(first.filter((side) => side === 'W')).toHaveLength(2);
  });

  it('adds award and list books that fit, and keeps a widely praised one that fits nothing outside', async () => {
    const lists = (['npr', 'guardian', 'goodreads_choice'] as const).map((source) =>
      storedList(source, ['Period Piece'], 2026, { authors: ['Author of Period Piece'] }),
    );
    const { build } = setup({
      ...usual,
      places: { ...usual.places, 'Fitting Winner': 5, 'Fitting Nominee': 5, 'Period Piece': 90, 'Other Winner': 90 },
      scanned: [
        { title: 'Fitting Winner', wins: 1 },
        { title: 'Fitting Nominee' },
        { title: 'Period Piece', wins: 1 },
        { title: 'Other Winner', wins: 1 },
      ],
      lists,
    });
    const built = await build();
    expect(rowsWith(built, 'Fitting Winner')).toHaveLength(1);
    expect(rowsWith(built, 'Fitting Winner')).not.toContain('outside-usual');
    expect(rowsWith(built, 'Fitting Nominee')).toEqual([]);
    expect(rowsWith(built, 'Period Piece')).toEqual(['outside-usual']);
    expect(built.sections.find(({ id }) => id === 'outside-usual')!.items[0].sources).toHaveLength(3);
    expect(rowsWith(built, 'Other Winner')).toEqual([]);
    expect(built.picks.some(({ title }) => title.title === 'Period Piece')).toBe(false);
  });

  it('takes in the books on the library’s saved lists, backed by liked books only, and never a dismissed one', async () => {
    const library = {
      E1: { liked: true, books: ['Beside Liked', 'Turned Down', 'Elsewhere'] },
      Unopened: { liked: false, books: ['Beside Unopened', 'Beside Liked'] },
    };
    const places = { ...usual.places, 'Beside Liked': 3, 'Turned Down': 3, 'Beside Unopened': 3, Elsewhere: 90 };
    const { build } = setup({ ...usual, places, library, dismissed: [{ title: 'Turned Down', daysAgo: 2 }] });
    const built = await build();
    const pick = built.picks.find(({ title }) => title.title === 'Beside Liked')!;
    expect(pick.votes.map(({ seed, position }) => [seed.title, position])).toEqual([['E1', 0]]);
    expect(rowsWith(built, 'Beside Liked')).toHaveLength(1);
    for (const title of ['Turned Down', 'Beside Unopened', 'Elsewhere']) {
      expect(built.picks.some((one) => one.title.title === title)).toBe(false);
      expect(rowsWith(built, title)).toEqual([]);
    }
  });

  it('counts one liked book once, though the build and the library both have its list', async () => {
    const both = await setup({ ...usual, library: { E1: { liked: true, books: EASTERN.split(' ') } } }).build();
    expect(both.picks.find(({ title }) => title.title === 'Ea')!.parts.similar).toBeCloseTo(similarPart([1]), 5);
  });

  it('counts what is known of a scanned book for the same book in a similar list, and offers no later volume', async () => {
    const { build } = setup({
      ...usual,
      similar: { ...usual.similar, W1: [...WESTERN.split(' '), 'Shared'] },
      places: { ...usual.places, Shared: 2, 'Second Volume': 2 },
      scanned: [
        { title: 'Shared', wins: 1 },
        { title: 'Second Volume', wins: 1, change: { series: [{ asin: 'B0SERIES00', name: 'Ash', index: '2' }] } },
      ],
    });
    const built = await build();
    // Linked only from the other taste: its win is what speaks for it.
    expect(built.picks.filter(({ title }) => title.title === 'Shared')).toHaveLength(1);
    expect(rowsWith(built, 'Second Volume')).toEqual([]);
  });

  it('keeps books without a record or known from a blurb out of every row, and asks for their records first', async () => {
    const similar = { ...usual.similar, E1: [...EASTERN.split(' '), 'Unknown', 'Cover Only'] };
    const { build, feel, reader } = setup({ ...usual, similar, places: { ...usual.places, 'Cover Only': 0 }, blurbs: ['Cover Only'] });
    const built = await build();
    for (const title of ['Unknown', 'Cover Only']) expect(rowsWith(built, title)).toEqual([]);
    expect(built.picks.map(({ title }) => title.title)).not.toContain('Unknown');
    const queued = feel.queue.mock.calls[0][0].filter(({ own }) => !own);
    expect(queued.slice(0, 2).map(({ title }) => title)).toEqual(['Unknown', 'Cover Only']);
    expect(queued.every(({ candidate }) => candidate)).toBe(true);
    expect(reader.queueMissing.mock.invocationCallOrder[0]).toBeGreaterThan(feel.queue.mock.invocationCallOrder[0]);
    expect(logs.find((line) => line.includes('[discover.taste_picks] [end]'))).toMatch(
      /userId=7 durationMs=\d+ candidates=14 known=12 waiting=1 fits=12 backed=12 rows=\d+ -/,
    );
  });

  it('scores all six parts while ranking by feel is off, with the fit in place of the feel', async () => {
    const { build, feel } = setup(usual);
    const { picks } = await build();
    expect(feel.rankingEnabled).not.toHaveBeenCalled();
    expect(picks[0].parts).toMatchObject({ critics: expect.any(Number) as number, feel: expect.any(Number) as number });
    expect(picks[0].weights?.feel).toBe(0.45);
  });

  it('counts a dismissed book in one taste only, unless the reader also rated it low or gave up on it', async () => {
    const { service, reader, rows } = setup(usual);
    const bad = ownWork('Bad');
    const found = await reader.workOut();
    reader.workOut.mockResolvedValue({ ...found, books: [...found.books, { ...found.books[0], ...bad, verdict: -0.8, top: false }] });
    const fit = await reader.fitBooks();
    reader.fitBooks.mockResolvedValue({ ...fit, books: new Map([...fit.books, [bad.key, fitBook('Bad', 10)]]) });
    const counted = async (dismissed: WorkRef[], change?: Partial<ReadingRow>) => {
      const own = change ? [readingRow('Bad', { authors: bad.authors, rating: null, ...change })] : [];
      const { judge } = (await service.begin(7, rows, [], dismissed, NOW, [...rows, ...own]))!.by!;
      const { disliked, dismissed: byTaste } = judge.judge(fitBook('Near', 10))!;
      return [disliked, ...byTaste].map((nearest) => nearest > 1);
    };
    const [everywhere, inEast] = [
      [true, false, false],
      [false, true, false],
    ];
    expect(await counted([bad])).toEqual(inEast);
    expect(await counted([bad], { rating: 5 })).toEqual(inEast);
    expect(await counted([bad], { rating: 1 })).toEqual(everywhere);
    expect(await counted([bad], { status: 'abandoned' })).toEqual(everywhere);
    expect(await counted([], { rating: 1 })).toEqual(everywhere);
  });

  it('gives a book dismissed a minute ago no place in a new build, and its place back once that is undone', async () => {
    const minute = 1 / (24 * 60);
    const built = await setup({ ...usual, dismissed: [{ title: 'Ea', daysAgo: minute }] }).build();
    expect(rowsWith(built, 'Ea')).toEqual([]);
    expect(rowsWith(built, 'Eb')).toHaveLength(1);
    expect(rowsWith(await setup(usual).build(), 'Ea')).toHaveLength(1);
  });

  const steps: [string, (made: ReturnType<typeof setup>) => void][] = [
    ['gather', ({ candidates }) => candidates.scan.mockRejectedValue(new Error('read "failed"'))],
    ['place', ({ commonness }) => commonness.forFit.mockRejectedValue(new Error('read "failed"'))],
    ['ground', ({ reader }) => reader.fitBooks.mockRejectedValue(new Error('read "failed"'))],
    ['workOut', ({ reader }) => reader.workOut.mockRejectedValue(new Error('read "failed"'))],
  ];

  it.each(steps)('fails the build when %s fails, so the saved picks stay', async (step, fail) => {
    const made = setup({ ...usual, saved: ['for_you'] });
    fail(made);
    await expect(made.build()).rejects.toThrow('read "failed"');
    expect(logs.find((line) => line.includes('[discover.taste_picks] [fail]'))).toMatch(new RegExp(`step=${step} .*so the saved picks stay$`));
    made.store.getState.mockRejectedValue(new Error('database down'));
    await expect(made.build()).rejects.toThrow('read "failed"');
  });

  it.each(steps)('ranks as today when %s fails and the reader has no picks yet', async (step, fail) => {
    for (const feelRanking of [false, true]) {
      const made = setup({ ...usual, feelRanking });
      fail(made);
      expect(asins(await made.build())).toEqual(asins(await setup({ ...usual, feelRanking }).build(false)));
      expect(made.reader.workOut).toHaveBeenCalledOnce();
      expect(made.reader.queueMissing).toHaveBeenCalledTimes(step === 'workOut' ? 0 : 1);
      expect(logs.find((line) => line.includes('[discover.taste_picks] [fail]'))).toMatch(new RegExp(`step=${step} .*so ranking as without tastes$`));
    }
  });

  const unreadable = () => new FeelReadError(new Error('read "failed"'));
  /** `call` counts the fits of one build: the reader's books, then those lately read, then the rows' order. */
  const failingFit = (made: ReturnType<typeof setup>, call: number) => {
    made.rows[0].finishedAt = new Date(NOW.getTime() - 86_400_000);
    made.rows[1].finishedAt = new Date(NOW.getTime() - 2 * 86_400_000);
    const fit = made.reader.fitBooks.getMockImplementation()!;
    let calls = 0;
    made.reader.fitBooks.mockImplementation(() => (++calls === call ? Promise.reject(unreadable()) : fit()));
  };
  const reads: [string, string, (made: ReturnType<typeof setup>) => void][] = [
    ['the books lately read', 'gather', (made) => failingFit(made, 2)],
    ['the order by recent reading', 'place', (made) => failingFit(made, 3)],
    ['the picks the scan did not judge', 'place', ({ feel }) => feel.recordsStrict.mockRejectedValue(unreadable())],
    ['their profiles', 'place', ({ feel }) => feel.profilesStrict.mockRejectedValue(unreadable())],
  ];

  it.each(reads)('keeps the saved picks when %s cannot be read', async (_what, step, fail) => {
    const made = setup({ ...usual, saved: ['for_you'] });
    fail(made);
    await expect(made.build()).rejects.toThrow('read "failed"');
    expect(logs.find((line) => line.includes('[discover.taste_picks] [fail]'))).toMatch(new RegExp(`step=${step} .*so the saved picks stay$`));
  });

  it.each(reads)('still builds a first page when %s cannot be read', async (_what, step, fail) => {
    const made = setup(usual);
    fail(made);
    expect((await made.build()).state).toBe('ready');
    expect(logs.find((line) => line.includes('[discover.taste_picks] [fail]'))).toMatch(new RegExp(`step=${step} .*so ranking as without tastes$`));
  });

  it('works the tastes out from strict reads, and reorders a saved page as it is when they fail', async () => {
    const made = setup(usual);
    const built = await made.build();
    expect(made.reader.workOut.mock.calls[0]).toContain(true);
    failingFit(made, 1);
    expect(await made.service.reorderSaved(built.sections, () => Promise.resolve(made.rows), [], NOW, new Map())).toBe(built.sections);
  });

  it('fails the build when the settings cannot be read, rather than taking ranking for off', async () => {
    const made = setup({ ...usual, saved: ['for_you'] });
    made.settings.read.mockRejectedValue(new Error('database down'));
    await expect(made.build()).rejects.toThrow('database down');
    expect(made.reader.workOut).not.toHaveBeenCalled();
  });

  it('ranks as today when none of the candidates can be compared yet', async () => {
    for (const feelRanking of [false, true]) {
      const change = { similar: usual.similar, feelRanking };
      const built = await setup(change).build();
      expect(built.sections.length).toBeGreaterThan(0);
      expect(asins(built)).toEqual(asins(await setup(change).build(false)));
    }
  });

  it('ranks as today until four picks suit a taste and have something to speak for them', async () => {
    const known = (count: number) => around(EASTERN.split(' ').slice(0, count).join(' '), 0);
    // No more candidates than these, or the page without tastes would be the fuller one.
    const similar = { E1: EASTERN.split(' ').slice(0, 4) };
    for (const feelRanking of [false, true]) {
      const change = (count: number) => ({ similar, places: known(count), feelRanking });
      expect(asins(await setup(change(3)).build())).toEqual(asins(await setup(change(3)).build(false)));
      expect((await setup(change(4)).build()).sections.map(({ id }) => id)).toContain('taste:east');
    }
    expect(logs.find((line) => line.includes('backed=3'))).toMatch(/rows=0 - too few suit a taste, so ranking as without them$/);
  });

  describe('keeps today’s page unless the one made by taste is as full', () => {
    const same = async (change: Setup, arrange?: (made: ReturnType<typeof setup>) => void) => {
      const made = setup(change);
      arrange?.(made);
      expect(asins(await made.build())).toEqual(asins(await setup(change).build(false)));
    };

    it('when there are no records', async () => {
      await same(usual, ({ reader }) => reader.fitBooks.mockResolvedValue(null as never));
    });

    it('when the reader’s own books are read but no candidate is, or only a few are', async () => {
      await same({ similar: usual.similar });
      await same({ similar: usual.similar, places: around(EASTERN.split(' ').slice(0, 4).join(' '), 0) });
      expect(logs.some((line) => line.includes('[discover.taste_page] [end]'))).toBe(true);
    });

    it('when the books’ vectors are missing', async () => {
      await same(usual, ({ commonness }) => commonness.forFit.mockResolvedValue({ scale: SCALE, points: new Map() }));
    });

    it('but not merely because many candidates are unread', async () => {
      const unread = Array.from({ length: 30 }, (_, i) => `Unread ${i}`);
      const read = Array.from({ length: 60 }, (_, i) => `Read${i}`);
      const change = {
        similar: { ...usual.similar, E1: [...EASTERN.split(' '), ...unread] },
        places: { ...usual.places, ...around(read.join(' '), 0) },
        scanned: read.map((title) => ({ title, wins: 1 })),
      };
      const built = await setup(change).build();
      expect(built.sections.map(({ id }) => id)).toContain('taste:east');
      expect(logs.find((line) => line.includes('[discover.taste_picks] [end]'))).toMatch(/waiting=30 /);
    });
  });

  it('loads list praise in bulk and gives other work a turn while it judges', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `N${i}`);
    const { build, browse, forEvaluation, candidates, awards, commonness } = setup({
      ...usual,
      places: { ...usual.places, ...around(names.join(' '), 0) },
      scanned: names.map((title) => ({ title, wins: 1 })),
    });
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 11));
    let turns = 0;
    const tick = () => {
      turns++;
      timer = setImmediate(tick);
    };
    let timer = setImmediate(tick);
    await build();
    clearImmediate(timer);
    expect(turns).toBeGreaterThan(30);
    expect(browse).toHaveBeenCalledOnce();
    expect(forEvaluation).toHaveBeenCalledOnce();
    expect(candidates.scan).toHaveBeenCalledWith(expect.any(Function), NOW, await browse.mock.results[0].value);
    // Once for the scores of the build and once here, both from the same minute's cache.
    expect(awards.lookup).toHaveBeenCalledTimes(2);
    expect(commonness.forFit.mock.calls.flatMap(([asked]) => asked).filter(({ work }) => work.title === 'N1')).toHaveLength(1);
  });

  it('leaves out a book that the store files on another shelf than the taste’s', async () => {
    const scanned = [
      { title: 'Cold Case', wins: 1, change: { genres: [['Mystery, Thriller & Suspense']] } },
      { title: 'Love and Dragons', wins: 1, change: { genres: [['Romance', 'Fantasy']] } },
    ];
    const { build, reader } = setup({ ...usual, places: { ...usual.places, 'Cold Case': 0, 'Love and Dragons': 0 }, scanned });
    const { scale, books } = await reader.fitBooks();
    const shelves = new Set(['speculative'] as const);
    reader.fitBooks.mockResolvedValue({ scale, books: new Map([...books].map(([key, book]) => [key, { ...book, shelves }])) });
    const built = await build();
    expect(rowsWith(built, 'Cold Case')).toEqual([]);
    expect(rowsWith(built, 'Love and Dragons')).toHaveLength(1);
  });

  it('picks by no more tastes than are shown', async () => {
    const many = Array.from({ length: 12 }, (_, i) => savedTaste(`t${i}`, ['W1', 'W2', 'W3']));
    // Enough praised books that the page by taste is the fuller one.
    const praised = Array.from({ length: 30 }, (_, i) => `West${i}`);
    const { build } = setup({
      ...usual,
      places: { ...usual.places, ...around(praised.join(' '), 180) },
      scanned: praised.map((title) => ({ title, wins: 1 })),
      tastes: [...many, savedTaste('east', EAST)],
    });
    const built = await build();
    expect(built.sections.some(({ id }) => id === 'taste:t0')).toBe(true);
    expect(built.sections.some(({ id }) => id === 'taste:east')).toBe(false);
  });
});
