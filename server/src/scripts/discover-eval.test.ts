import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../modules/recommendations/discover-cache';
import { DISCOVER_CACHE_VERSION } from '../modules/recommendations/discover.constants';
import { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import type { StoredList } from '../modules/recommendations/lists/list-store.repository';
import { workHash } from '../modules/recommendations/pipeline/work-identity';
import type { ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import { GoodreadsSimilarService } from '../modules/recommendations/providers/goodreads-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';
import {
  foldCut,
  historyAt,
  largestSharedDay,
  marks,
  measure,
  newStarts,
  stalledBooks,
  totals,
  type EvalTarget,
  type FoldResult,
  type MethodResult,
} from './discover-eval';
import { baselineRanking } from './discover-eval-baseline';
import { awardYearsAt, EVAL_CACHE_MISS, listsAt, offlineAudible, runEval, type EvalInput } from './discover-eval-run';
import { FileDiscoverCache } from './discover-file-cache';

const CUT = new Date('2026-06-01T00:00:00Z');
const at = (day: string) => new Date(`${day}T12:00:00Z`);

let nextId = 0;
function row(title: string, overrides: Partial<ReadingRow> = {}): ReadingRow {
  const bookId = ++nextId;
  return {
    bookId,
    groupKey: `b${bookId}`,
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

function book(title: string, overrides: Partial<DiscoverTitle> = {}): DiscoverTitle {
  return {
    asin: `B${String(++nextId).padStart(9, '0')}`,
    title,
    subtitle: null,
    authors: [`Author of ${title}`],
    language: 'english',
    series: [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 0,
    rating: null,
    genres: [],
    ...overrides,
  };
}

describe('historyAt', () => {
  const before = at('2026-05-01');
  const after = at('2026-07-01');

  it.each<[string, Partial<ReadingRow>, Partial<ReadingRow> | null]>([
    ['finished before', { finishedAt: before }, { status: 'read', finishedAt: before }],
    ['finished after', { finishedAt: after }, null],
    ['started before and finished after', { startedAt: before, finishedAt: after }, { status: 'reading', finishedAt: null }],
    [
      'opened before and finished after',
      { firstSessionAt: before, lastSessionAt: after, finishedAt: after },
      { status: 'reading', lastSessionAt: before },
    ],
    ['rated after finishing before', { finishedAt: before, rating: 5, ratedAt: after }, { status: 'read', rating: null, ratedAt: null }],
    ['rated before and finished after', { finishedAt: after, rating: 5, ratedAt: before }, { status: 'unread', rating: 5 }],
    ['read without a date, last changed before', { statusChangedAt: before }, { status: 'read' }],
    ['read without a date, last changed after', { statusChangedAt: after }, null],
    ['given up after starting before', { status: 'abandoned', startedAt: before, statusChangedAt: after }, { status: 'reading' }],
    ['given up before', { status: 'abandoned', statusChangedAt: before }, { status: 'abandoned' }],
    ['read again since before', { status: 'rereading', startedAt: before, lastSessionAt: after }, { status: 'rereading', lastSessionAt: null }],
    [
      'finished before but started rereading after the cut',
      { status: 'rereading', startedAt: after, finishedAt: before, statusChangedAt: after },
      { status: 'read', finishedAt: before, startedAt: null },
    ],
    [
      'was still reading at the cut and only reread later',
      { status: 'rereading', startedAt: before, finishedAt: after, statusChangedAt: after },
      { status: 'reading', finishedAt: null },
    ],
    ['opened after', { status: 'reading', startedAt: after }, null],
    ['only wanted', { status: 'want_to_read', statusChangedAt: before }, null],
    ['wanted and rated before', { status: 'want_to_read', rating: 4, ratedAt: before }, { status: 'want_to_read', rating: 4 }],
  ])('puts back a book %s', (_name, overrides, expected) => {
    const history = historyAt([row('A book', overrides)], CUT);
    if (expected) expect(history).toMatchObject([expected]);
    else expect(history).toEqual([]);
  });
});

describe('newStarts', () => {
  it('takes standalones and the first read of an untouched series in the window', () => {
    const north = { seriesName: 'The North Saga', authors: ['A. Writer'] };
    const south = { seriesName: 'South', authors: ['B. Writer'] };
    const rows = [
      row('North 1', { ...north, finishedAt: at('2026-05-01') }),
      row('North 2', { ...north, finishedAt: at('2026-07-01') }),
      row('South 2', { ...south, seriesIndex: '2', finishedAt: at('2026-07-02') }),
      row('South 1', { ...south, seriesIndex: '1', finishedAt: at('2026-07-02') }),
      row('Other South', { seriesName: 'South', authors: ['C. Writer'], finishedAt: at('2026-07-03') }),
      row('Standalone', { finishedAt: at('2026-06-20'), audibleId: ' b012345678 ' }),
      row('Started before', { startedAt: at('2026-05-20'), finishedAt: at('2026-06-20') }),
      row('Too late', { finishedAt: at('2026-09-20') }),
      row('Given up', { status: 'abandoned', statusChangedAt: at('2026-06-20') }),
    ];
    const targets = newStarts(rows, CUT);
    expect(targets.map(({ title }) => title)).toEqual(['Standalone', 'South 1', 'Other South']);
    expect(targets[0].audibleIds).toEqual(['B012345678']);
  });

  it('counts a book once across its editions, and not at all when one was known before', () => {
    const authors = ['A. Writer'];
    const rows = [
      row('Both formats', { authors, finishedAt: at('2026-07-01') }),
      row('Both formats', { authors, finishedAt: at('2026-06-15'), audibleId: 'B012345678' }),
      row('Known', { authors, finishedAt: at('2026-05-01') }),
      row('Known', { authors, finishedAt: at('2026-07-01') }),
    ];
    expect(newStarts(rows, CUT)).toMatchObject([{ title: 'Both formats', finishedAt: at('2026-06-15'), audibleIds: ['B012345678'] }]);
  });

  it('counts an in-window finish even if the book is being reread today', () => {
    const finishedAt = at('2026-06-15');
    const rows = [row('Reread', { status: 'rereading', finishedAt, startedAt: at('2026-09-30'), statusChangedAt: at('2026-09-30') })];
    expect(newStarts(rows, CUT)).toMatchObject([{ title: 'Reread', finishedAt }]);
  });
});

describe('measure and marks', () => {
  const target = (title: string, audibleIds: string[] = []): EvalTarget => ({
    title,
    authors: [`Author of ${title}`],
    seriesName: null,
    audibleIds,
    finishedAt: CUT,
  });

  it('finds targets by work or Audible ID and tells filtered from never listed', () => {
    const [one, other, dropped] = [book('One (Unabridged Edition)', { authors: ['Author of One'] }), book('Another name'), book('Dropped')];
    const targets = [target('One'), target('Renamed', [other.asin]), target('Dropped'), target('Nowhere')];
    const ranked = [other, one].map((title) => ({ title, lane: title === one ? ('litrpg' as const) : null }));
    const result = measure(targets, ranked, [one, other, dropped]);
    expect(result).toEqual({
      ranks: [2, 1, null, null],
      listed: [true, true, true, false],
      lanes: new Map([
        ['unknown', 1],
        ['litrpg', 1],
      ]),
    });
    expect(totals([result, { ...result, ranks: [20, 21, 60, 61] }])).toEqual({ targets: 8, listed: 6, top60: 5, top20: 3 });
  });

  const method = (hits: number, count = 20): MethodResult => ({
    ranks: Array.from({ length: count }, (_, i) => (i < hits ? 1 : null)),
    listed: Array<boolean>(count).fill(true),
    lanes: new Map(),
  });
  const fold = (current: number, baseline: number, overrides: Partial<FoldResult> = {}): FoldResult => ({
    daysAgo: 180,
    current: method(current),
    baseline: method(baseline),
    knownPicks: [],
    repeatedSeries: [],
    ...overrides,
  });
  const passes = (folds: FoldResult[]) => marks(folds).map(({ passed }) => passed);

  it.each([
    ['passes at exactly 25% and 5 points', [fold(5, 4)], [true, true, true, true, true]],
    ['needs 25%', [fold(4, 1)], [false, true, true, true, true]],
    ['needs 5 points', [fold(6, 6)], [true, false, true, true, true]],
    ['allows a fold one hit worse but not two', [fold(9, 3), fold(4, 5)], [true, true, true, true, true]],
    ['fails a fold two hits worse', [fold(12, 3), fold(4, 6)], [true, true, false, true, true]],
    [
      'fails on known books and repeated series',
      [fold(9, 1, { knownPicks: ['Known'], repeatedSeries: ['North'] })],
      [true, true, true, false, false],
    ],
    ['fails with nothing to find', [{ ...fold(0, 0), current: method(0, 0), baseline: method(0, 0) }], [false, false, true, true, true]],
  ])('%s', (_name, folds, expected) => {
    expect(passes(folds)).toEqual(expected);
  });

  it('finds the finish day most targets share', () => {
    const days = ['2026-01-05', '2026-01-04', '2026-01-05'].map((day) => ({ ...target(day), finishedAt: at(day) }));
    expect(largestSharedDay(days)).toEqual({ day: '2026-01-05', count: 2 });
    expect(largestSharedDay([])).toBeNull();
  });
});

describe('stalledBooks', () => {
  it('lists open books quiet for 60 days, oldest first', () => {
    const rows = [
      row('Quiet', { status: 'reading', lastSessionAt: foldCut(CUT, 61) }),
      row('Never opened', { status: 'on_hold' }),
      row('Active', { status: 'reading', lastSessionAt: foldCut(CUT, 59) }),
      row('Just started', { status: 'reading', startedAt: foldCut(CUT, 2), lastSessionAt: foldCut(CUT, 90) }),
      row('Finished', { lastSessionAt: foldCut(CUT, 90) }),
    ];
    expect(stalledBooks(rows, CUT).map(({ title }) => title)).toEqual(['Never opened', 'Quiet']);
  });
});

describe('awardYearsAt', () => {
  it('leaves out awards not given yet by the cut', () => {
    const years = [2025, 2026].flatMap((year) => (['nebula', 'hugo'] as const).map((awardId) => ({ awardId, year, books: [] })));
    const given = awardYearsAt(years, new Date('2026-07-15T00:00:00Z')).map(({ awardId, year }) => `${awardId} ${year}`);
    expect(given).toEqual(['nebula 2025', 'hugo 2025', 'nebula 2026']);
  });
});

function storedList(listId: string, overrides: Partial<StoredList> = {}): StoredList {
  return {
    listId,
    source: 'npr',
    title: listId,
    lane: 'nonfiction',
    year: null,
    publishedAt: null,
    refreshedAt: at('2026-12-01'),
    url: 'https://apps.npr.org/best-books/',
    books: [],
    details: [],
    ...overrides,
  };
}

describe('listsAt', () => {
  it('uses publication time first and accepts year-only lists from previous calendar years', () => {
    const lists = [
      storedList('old-year', { year: 2025 }),
      storedList('same-year-without-date', { year: 2026 }),
      storedList('published-before', { publishedAt: at('2026-05-30').toISOString(), year: 2026 }),
      storedList('published-at-cut', { publishedAt: CUT.toISOString(), year: 2025 }),
      storedList('published-after', { publishedAt: at('2026-06-02').toISOString(), year: 2025 }),
      storedList('undated', { source: 'goodreads_shelf' }),
    ];
    expect(listsAt(lists, CUT).map(({ listId }) => listId)).toEqual(['old-year', 'published-before']);
  });
});

describe('baselineRanking', () => {
  it('keeps the old order: rated first, then by seed rank and place', async () => {
    const [five, recent] = [book('Five'), book('Recent')];
    const picks = ['A', 'B', 'C'].map((title) => book(title));
    const titles = {
      matchSeed: vi.fn(({ title }: { title: string }) => Promise.resolve([five, recent].find((entry) => entry.title === title) ?? null)),
      similarTo: vi.fn((asin: string) => Promise.resolve(asin === five.asin ? [picks[0], picks[1]] : [picks[2], picks[1], five])),
      firstInSeries: vi.fn(() => Promise.resolve([])),
    };
    const rows = [row('Recent', { finishedAt: at('2026-05-30') }), row('Five', { rating: 5, finishedAt: at('2020-01-01') })];
    const { picks: ranked, suggestions } = await baselineRanking(rows, titles, 'com');
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual(['Five', 'Recent']);
    expect(ranked.map(({ title }) => title.title)).toEqual(['B', 'A', 'C']);
    expect(ranked[0].score).toBeCloseTo(1 / 1.1 + 1 / (1.1 * 1.1));
    expect(suggestions).toHaveLength(5);
  });
});

describe('runEval', () => {
  const now = new Date('2026-12-13T00:00:00Z');

  function input(overrides: Partial<EvalInput> = {}) {
    const seed = book('Seed');
    const target = book('Target', { ratingCount: 10 });
    const lines: string[] = [];
    const titles = {
      matchSeed: vi.fn(({ title }: { title: string }) => Promise.resolve(title === seed.title ? seed : null)),
      similarTo: vi.fn(() => Promise.resolve([target])),
      firstInSeries: vi.fn(() => Promise.resolve([])),
      readerTitles: vi.fn(() => Promise.resolve(new Map([[seed.asin, { ...seed, genres: [['A New Category']] }]]))),
    };
    const rows = [
      row('Seed', { finishedAt: at('2025-12-01'), audibleId: seed.asin }),
      row('Target', { finishedAt: at('2026-04-01') }),
      row('Elsewhere', { finishedAt: at('2026-04-01') }),
    ];
    const options: EvalInput = { rows, titles, domain: 'com', awardYears: [], now, folds: [270], print: (line) => lines.push(line), ...overrides };
    return { options, titles, lines };
  }

  it('builds from the past only, and prints the targets, the date warning and unlisted categories', async () => {
    const { options, titles, lines } = input();
    const [fold] = await runEval(options);
    expect(fold).toMatchObject({ daysAgo: 270, current: { ranks: [1, null] }, baseline: { ranks: [1, null] }, knownPicks: [] });
    expect(new Set(titles.matchSeed.mock.calls.map(([seed]) => seed.title))).toEqual(new Set(['Seed']));
    const text = lines.join('\n');
    expect(text).toContain('in any list 1/2 | recall@60 1/2 (50.0%) | hits@20 1');
    expect(text).toContain('Elsewhere by Author of Elsewhere (in no list)');
    expect(text).toContain('2 of 2 targets share one finish date, 2026-04-01');
    expect(text).toContain('may be wrong');
    expect(text).toContain('The newest fold was not run');
    expect(text).toContain('A New Category: NOT LISTED');
  });

  it('says when lookups failed', async () => {
    const { options, titles, lines } = input();
    titles.similarTo.mockRejectedValueOnce(new DiscoverSourceError('Bad lookup', 'lookup'));
    const rows = [...options.rows, row('Unmatched', { finishedAt: at('2025-11-01') }), row('Unmatched too', { finishedAt: at('2025-11-01') })];
    await runEval({ ...options, rows });
    expect(lines.join('\n')).toContain('1 Audible lookups failed');
  });

  it('passes only earlier curated books to the current fold and leaves the baseline unchanged', async () => {
    const { options } = input();
    const curated = (title: string, year: number) =>
      storedList(title, { year, books: [{ title, authors: [`Author of ${title}`], seriesName: null, seriesIndex: null }], details: [null] });
    const [fold] = await runEval({
      ...options,
      lists: [curated('Elsewhere', 2025), curated('Future list book', 2026)],
      rows: [...options.rows, row('Future list book', { finishedAt: at('2026-04-03') })],
    });
    expect(fold.current.listed).toEqual([true, true, false]);
    expect(fold.baseline.listed).toEqual([true, false, false]);
  });

  it('reports an incomplete cache even when the reader-title lookup can fall back to no genres', async () => {
    const { client, assertComplete } = offlineAudible();
    const cache = new MemoryDiscoverCache();
    const titles = new DiscoverTitlesService(client, cache);
    const saved = book('Saved');
    await cache.set('titles', 'com', `${saved.asin}@${DISCOVER_CACHE_VERSION}`, saved);

    await expect(titles.readerTitles([saved.asin], 'com')).resolves.toEqual(new Map([[saved.asin, saved]]));
    expect(assertComplete).not.toThrow();
    await expect(titles.readerTitles([book('Absent').asin], 'com')).resolves.toEqual(new Map());
    expect(assertComplete).toThrow(EVAL_CACHE_MISS);
  });
});

describe('FileDiscoverCache', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'discover-cache-test-'));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it('keeps answers between runs, null and unsafe keys included, as plain files in its directory', async () => {
    const path = join(directory, 'answers');
    const cache = new FileDiscoverCache(path);
    await expect(cache.get('match', 'com', 'missing')).resolves.toBeUndefined();
    await cache.set('match', 'com', '../../outside', null);
    await cache.setMany(
      'titles',
      'com',
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
    );

    const again = new FileDiscoverCache(path);
    await expect(again.get('match', 'com', '../../outside')).resolves.toBeNull();
    await expect(again.get('match', 'co.uk', '../../outside')).resolves.toBeUndefined();
    await expect(again.getMany('titles', 'com', ['a', 'b', 'c'])).resolves.toEqual(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
    );
    const files = await readdir(path);
    expect(files).toHaveLength(3);
    expect(files.every((name) => /^[a-f0-9]{64}\.json$/.test(name))).toBe(true);
  });

  it('replays Goodreads votes in the evaluation using the same files as a preview fill', async () => {
    const cache = new FileDiscoverCache(directory);
    const seed = book('Seed');
    const target = book('Target');
    const version = (key: string) => `${key}@${DISCOVER_CACHE_VERSION}`;
    for (const key of [workHash(seed), `${workHash(seed)}:${seed.asin}`]) await cache.set('match', 'com', version(key), seed);
    await cache.set('match', 'com', version(workHash(target)), target);
    await cache.set('similar', 'com', version(seed.asin), []);
    await cache.set('titles', 'com', version(seed.asin), seed);

    const fill = new GoodreadsSimilarService(
      cache,
      {
        bookPage: () => Promise.resolve({ workId: '42', genres: [], reviews: [] }),
        similar: () => Promise.resolve([{ title: target.title, authors: target.authors, seriesName: null, seriesIndex: null }]),
      },
      undefined,
      true,
    );
    expect((await fill.forSeeds(['1'])).size).toBe(1);
    const saved = new FileDiscoverCache(directory);
    const { client, assertComplete } = offlineAudible();
    const [fold] = await runEval({
      rows: [
        row(seed.title, { finishedAt: at('2025-12-01'), audibleId: seed.asin, goodreadsId: '1' }),
        row(target.title, { finishedAt: at('2026-04-01') }),
      ],
      titles: new DiscoverTitlesService(client, saved),
      goodreads: new GoodreadsSimilarService(saved),
      domain: 'com',
      awardYears: [],
      now: new Date('2026-12-13T00:00:00Z'),
      folds: [270],
      print: () => undefined,
      assertComplete,
    });
    expect(fold.current.ranks).toEqual([1]);
    expect(fold.baseline.ranks).toEqual([null]);
  });

  it('asks again when a file is damaged', async () => {
    const cache = new FileDiscoverCache(directory);
    await cache.set('series', 'com', 'a', [1]);
    const [file] = await readdir(directory);
    await writeFile(join(directory, file), '{"value":');
    await expect(cache.get('series', 'com', 'a')).resolves.toBeUndefined();
  });

  it('uses saved files before its fallback and batches missing keys', async () => {
    const store = new MemoryDiscoverCache();
    await store.setMany(
      'titles',
      'com',
      new Map([
        ['disk', 0],
        ['database', 1],
      ]),
    );
    const lookup = vi.spyOn(store, 'getMany');
    const cache = new FileDiscoverCache(directory, store);
    await cache.set('titles', 'com', 'disk', null);

    await expect(cache.get('titles', 'com', 'database')).resolves.toBe(1);
    await expect(cache.getMany('titles', 'com', ['disk', 'database', 'missing'])).resolves.toEqual(
      new Map<string, unknown>([
        ['disk', null],
        ['database', 1],
      ]),
    );
    expect(lookup).toHaveBeenCalledExactlyOnceWith('titles', 'com', ['database', 'missing']);
  });
});
