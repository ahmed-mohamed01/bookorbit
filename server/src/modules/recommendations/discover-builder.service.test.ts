import { Logger } from '@nestjs/common';
import type { DiscoverAwardMention } from '@bookorbit/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscoverBuilderService, type ItemWithSignalSeeds, startedAnchors } from './discover-builder.service';
import { DISCOVER_DISMISSAL_GRACE_PERIOD_MS, DISMISSED_AUTHOR_PENALTY } from './discover.constants';
import { totalScore } from './pipeline/score';
import type { ReadingRow, Seed } from './pipeline/seed-selection';
import { shownWorkKey, workKey, type WorkRef } from './pipeline/work-identity';
import type { QueuedFeelBook } from './feel/feel.service';
import type { FeelProfile } from './pipeline/feel';
import { tasteRatingScale } from './pipeline/taste-rating';
import type { PoolMember } from './pipeline/taste-pool';
import type { StoredList } from './lists/list-store.repository';
import type { ListBook } from './lists/list-book';
import type { DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';
import type { TierSuggestionsService } from './tiers/tier-suggestions.service';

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
    rating: null,
    genres: [],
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
    startedAt: null,
    finishedAt: null,
    statusChangedAt: null,
    ratedAt: null,
    firstSessionAt: null,
    lastSessionAt: null,
    ...overrides,
  };
}

describe('DiscoverBuilderService', () => {
  const reading = { readingRows: vi.fn<(userId: number) => Promise<ReadingRow[]>>() };
  const titles = {
    matchSeed: vi.fn<(seed: Seed, domain: string) => Promise<DiscoverTitle | null>>(),
    similarTo: vi.fn<(asin: string, domain: string) => Promise<DiscoverTitle[]>>(),
    firstInSeries: vi.fn<(asin: string, domain: string) => Promise<DiscoverTitle[]>>(),
    readerTitles: vi.fn<(asins: string[], domain: string) => Promise<Map<string, DiscoverTitle>>>(),
  };
  const config = { getConfig: vi.fn<() => Promise<{ audible: { enabled: boolean; domain: string }; goodreads?: { enabled: boolean } }>>() };
  const awards = { lookup: vi.fn<() => Promise<(work: WorkRef) => DiscoverAwardMention[]>>() };
  const builder = new DiscoverBuilderService(reading, titles, config, awards);

  beforeEach(() => {
    vi.resetAllMocks();
    config.getConfig.mockResolvedValue({ audible: { enabled: true, domain } });
    titles.firstInSeries.mockResolvedValue([]);
    titles.readerTitles.mockResolvedValue(new Map());
    awards.lookup.mockResolvedValue(() => []);
  });

  const feelProfile: FeelProfile = {
    version: 1,
    themes: [],
    axes: {
      tone: { value: 0.9, confidence: 1 },
      pace: { value: 0.9, confidence: 1 },
      wonder: { value: 0.9, confidence: 1 },
    },
  };
  function feelMocks() {
    return {
      rankingEnabled: vi.fn().mockResolvedValue(true),
      profiles: vi.fn<(works: WorkRef[]) => Promise<Map<string, FeelProfile>>>().mockResolvedValue(new Map()),
      ratings: vi.fn<(works: WorkRef[]) => Promise<Map<string, { rating: number; count: number }>>>().mockResolvedValue(new Map()),
      queue: vi.fn().mockResolvedValue(undefined),
      matching: vi.fn().mockResolvedValue(true),
      switchedOff: vi.fn().mockResolvedValue(false),
    };
  }

  it('builds Something lighter from one saved-profile batch while ranking is off and keeps the scored picks identical', async () => {
    const now = new Date();
    const seed = book('Seed');
    const candidates = Array.from({ length: 10 }, (_, i) => book(`Suggestion ${i}`, { rating: 4.9, ratingCount: 2000 }));
    reading.readingRows.mockResolvedValue([row(seed, { rating: 4, ratedAt: now })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue(candidates);
    const baseline = await builder.build(7, [], undefined, now);
    const feel = feelMocks();
    feel.rankingEnabled.mockResolvedValue(false);
    feel.profiles.mockResolvedValue(new Map(candidates.map((candidate) => [workKey(candidate), feelProfile])));
    const result = await new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel).build(
      7,
      [],
      undefined,
      now,
    );
    if (baseline.state !== 'ready' || result.state !== 'ready') throw new Error('Expected ready builds');
    expect(result.picks).toEqual(baseline.picks);
    expect(result.sections[0]).toEqual(baseline.sections[0]);
    expect(result.sections.find(({ kind }) => kind === 'lighter')?.items.map(({ title }) => title)).toEqual(
      candidates.slice(5).map(({ title }) => title),
    );
    expect(feel.profiles).toHaveBeenCalledExactlyOnceWith(candidates);
    expect(feel.ratings).not.toHaveBeenCalled();
  });

  it('works out the reader’s tastes after its own books are queued, and builds the same with or without them', async () => {
    const now = new Date();
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, ratedAt: now })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue(Array.from({ length: 8 }, (_, i) => book(`Suggestion ${i}`, { rating: 4.8, ratingCount: 2000 })));
    const feel = feelMocks();
    const none = Array.from({ length: 9 }, () => undefined) as [];
    const withTastes = (build?: () => Promise<null>) => {
      const tastes = build && { build: vi.fn((...args: unknown[]) => (void args, build())) };
      const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel, ...none, tastes);
      return { tastes, result: service.build(7, [], undefined, now) };
    };
    const baseline = await withTastes().result;
    feel.queue.mockClear();

    const working = withTastes(() => Promise.resolve(null));
    expect(await working.result).toEqual(baseline);
    const [userId, rows, liked, dismissed, at, queued] = working.tastes!.build.mock.calls[0];
    expect([userId, liked, dismissed, at]).toEqual([7, [], [], now]);
    expect(rows).toEqual([expect.objectContaining({ title: 'Seed' })]);
    expect((queued as object[])[0]).toMatchObject({ title: 'Seed', own: true });
    expect(working.tastes!.build.mock.invocationCallOrder[0]).toBeGreaterThan(feel.queue.mock.invocationCallOrder.at(-1)!);

    const owned = book('Owned');
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, ratedAt: now }), row(owned, { status: 'reading' })]);
    const likes = [seed, owned].map(({ title, authors }) => ({ title, authors, workKey: title, seriesName: null, audibleId: null, createdAt: now }));
    const tastes = { build: vi.fn((...args: unknown[]) => (void args, Promise.resolve(null))) };
    const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel, ...none, tastes);
    const withoutLikes = await service.build(7, [], undefined, now);
    tastes.build.mockClear();
    const withLikes = await service.build(7, [], undefined, now, likes);
    expect((tastes.build.mock.calls[0][2] as { title: string }[]).map(({ title }) => title)).toEqual(['Owned']);
    // For the picks, having the book still replaces the like.
    expect(withLikes).toEqual(withoutLikes);
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, ratedAt: now })]);

    expect(await withTastes(() => Promise.reject(new Error('tastes down'))).result).toEqual(baseline);
  });

  it('adds a modest tier signal to the resolved first book even with feel ranking off', async () => {
    const now = new Date();
    const seed = book('Seed');
    const series = { asin: 'B000000102', name: 'Glass Road', index: '1' };
    const first = book('The Glass Bridge', { authors: ['A Writer'], series: [series], rating: 4.9, ratingCount: 4000 });
    const second = book('The Glass Tower', { authors: first.authors, series: [{ ...series, index: '2' }] });
    const muted = book('Moonrise', { authors: ['Other Writer'], rating: 4.9, ratingCount: 4000 });
    const matchSeries = vi.fn().mockResolvedValueOnce(second).mockResolvedValueOnce(muted);
    titles.firstInSeries.mockResolvedValue([first]);
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, ratedAt: now })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([
      first,
      ...Array.from({ length: 8 }, (_, i) => book(`Another book ${i}`, { rating: 4.8, ratingCount: 2000 })),
    ]);
    const baseline = await builder.build(7, [], undefined, now);
    const reason = { kind: 'tier_lists' as const, first: 'Copper', second: 'Tin', count: 4 };
    const tiers: Pick<TierSuggestionsService, 'forReader'> = {
      forReader: vi.fn().mockResolvedValue({
        matchedRatedSeries: 3,
        agreeingReaders: 4,
        suggestions: [
          { series: { id: '01', title: series.name, author: 'A Writer', slug: 'glass-road' }, evidence: { weight: 0.2, reason, seeds: [seed] } },
          { series: { id: '02', title: muted.title, author: 'Other Writer', slug: 'moonrise' }, evidence: { weight: 0.1 } },
        ],
        excludeOwned: (works: WorkRef[]) => Promise.resolve(works.filter(({ title }) => title !== muted.title)),
      }),
    };
    const tierBuilder = new DiscoverBuilderService(
      reading,
      { ...titles, matchSeries },
      config,
      awards,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tiers,
    );
    const result = await tierBuilder.build(7, [], undefined, now);
    if (baseline.state !== 'ready' || result.state !== 'ready') throw new Error('Expected ready builds');
    expect(titles.firstInSeries).toHaveBeenCalledExactlyOnceWith(series.asin, domain);
    expect(result.picks.filter(({ title }) => title.asin === first.asin)).toHaveLength(1);
    expect(result.picks.some(({ title }) => title.asin === muted.asin || title.asin === second.asin)).toBe(false);
    expect(result.picks.find(({ title }) => title.asin === first.asin)?.score).toBeGreaterThan(
      baseline.picks.find(({ title }) => title.asin === first.asin)!.score,
    );
    expect(result.sections.find(({ kind }) => kind === 'for_you')?.items.find(({ audibleId }) => audibleId === first.asin)?.tierReason).toEqual(
      reason,
    );
  });

  it('offers the next volume without skipping owned, dismissed, or missing volumes or continuing low-rated series', async () => {
    const writer = ['Writer'];
    const other = { ...newSeries, name: 'More recent' };
    const unread = { ...newSeries, name: 'Unfinished', asin: 'B000000103' };
    const disliked = { ...newSeries, name: 'Disliked', asin: 'B000000104' };
    const gap = { ...newSeries, name: 'With a gap', asin: 'B000000105' };
    const turnedDown = { ...newSeries, name: 'Turned down', asin: 'B000000106' };
    const [gapSecond, gapFifth] = ['2', '5'].map((index) => book(`Gap volume ${index}`, { authors: ['Gap writer'], series: [{ ...gap, index }] }));
    const volume = (series: typeof started, index: string) =>
      book(`${series.name} volume ${index}`, { authors: writer, series: [{ ...series, index }] });
    const [first, third, owned, fifth] = ['1', '3', '4', '5'].map((index) => volume(started, index));
    const [otherFirst, otherSecond] = ['1', '2'].map((index) => volume(other, index));
    const [unreadFirst, unreadSecond] = ['1', '2'].map((index) => volume(unread, index));
    const [dislikedFirst, dislikedSecond] = ['1', '2'].map((index) => volume(disliked, index));
    const [turnedDownFirst, dismissed, afterDismissed] = ['1', '2', '3'].map((index) => volume(turnedDown, index));
    const now = new Date('2026-12-20');
    reading.readingRows.mockResolvedValue([
      row(first, { seriesName: started.name, seriesIndex: '1', finishedAt: new Date('2026-12-10') }),
      row(third, { seriesName: started.name, seriesIndex: '3', finishedAt: new Date('2026-12-05') }),
      row(otherFirst, { seriesName: other.name, seriesIndex: '1', finishedAt: new Date('2026-12-18') }),
      row(unreadFirst, { seriesName: unread.name, seriesIndex: '1', status: 'reading' }),
      row(dislikedFirst, { seriesName: disliked.name, seriesIndex: '1' }),
      row(dislikedFirst, { audibleId: null, seriesName: disliked.name, seriesIndex: '1', status: 'unread', rating: 1 }),
      row(gapSecond, { seriesName: gap.name, seriesIndex: '2', finishedAt: now }),
      row(turnedDownFirst, { seriesName: turnedDown.name, seriesIndex: '1' }),
    ]);
    const earlier = [first, third, otherFirst, gapSecond];
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(earlier.find(({ title }) => title === seed.title) ?? null));
    titles.similarTo.mockResolvedValue([
      volume(started, '2'),
      owned,
      fifth,
      dismissed,
      afterDismissed,
      otherSecond,
      unreadSecond,
      dislikedSecond,
      gapFifth,
      book('Standalone'),
    ]);
    const owner = { id: 7 } as import('../../common/types/request-user').RequestUser;
    const users = { findByIdWithPermissions: vi.fn().mockResolvedValue(owner) };
    const ownership = {
      visibleWorks: vi.fn().mockImplementation((items) => Promise.resolve(items.filter(({ title }: WorkRef) => title === owned.title))),
    };
    const service = new DiscoverBuilderService(
      reading,
      titles,
      config,
      awards,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      users,
      ownership,
    );
    const result = await service.build(7, [{ ...dismissed, createdAt: now }], undefined, now);
    if (result.state !== 'ready') throw new Error('Expected a ready build');
    expect(result.picks.map(({ title }) => title.title)).toEqual(['Standalone']);
    expect(result.sections).toMatchObject([
      {
        kind: 'series',
        title: 'Finish a series you started',
        subtitle: "The next book in a series you've read",
        items: [{ title: otherSecond.title, seriesIndex: '2' }],
      },
    ]);
    expect(ownership.visibleWorks).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([expect.objectContaining({ title: owned.title })]), owner);
  });

  it('reads and queues an unmatched list pick by work identity with no Audible ID', async () => {
    const title = book('A list title (Deluxe Edition)');
    const list: StoredList = {
      listId: 'npr:2025:sff',
      source: 'npr',
      lane: 'science_fiction',
      title: 'NPR',
      year: 2025,
      publishedAt: null,
      url: 'https://example.com',
      books: [{ title: title.title, authors: title.authors, seriesName: null, seriesIndex: null }],
      details: [],
      refreshedAt: new Date(),
    };
    const feel = feelMocks();
    const forItems = vi.fn().mockResolvedValue(new Map([[shownWorkKey(title), { readersPositive: null, critics: 'positive' }]]));
    reading.readingRows.mockResolvedValue([]);
    titles.matchSeed.mockResolvedValue(null);
    const result = await new DiscoverBuilderService(
      reading,
      titles,
      config,
      awards,
      { current: vi.fn().mockResolvedValue([list]) },
      undefined,
      undefined,
      feel,
      undefined,
      undefined,
      { forItems },
    ).build(7, []);
    expect(result.state).toBe('ready');
    expect(forItems).toHaveBeenCalledExactlyOnceWith([
      {
        workKey: shownWorkKey(title),
        title: 'A list title',
        authors: title.authors,
        audibleId: null,
      },
    ]);
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ title: title.title, audibleId: null })]);
    if (result.state === 'ready') expect(result.picks[0].parts.critics).toBe(0.75);
  });

  it("queues the reader's own books with the library blurb and marks only those as own", async () => {
    const now = new Date();
    const seed = book('Seed');
    const suggestion = book('Suggestion', { rating: 4.9, ratingCount: 2000 });
    const readingRows = [row(seed, { rating: 4, ratedAt: now, finishedAt: now, description: 'Library blurb.' })];
    const feel = feelMocks();
    reading.readingRows.mockResolvedValue(readingRows);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([suggestion]);
    await new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel).build(7, [], undefined, now);
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([expect.objectContaining({ title: seed.title, description: 'Library blurb.', own: true })]),
    );
    const queued = feel.queue.mock.calls[0][0] as QueuedFeelBook[];
    const readTitles = new Set(readingRows.map(({ title }) => title));
    const others = queued.filter(({ title }) => !readTitles.has(title));
    expect(others.map(({ title }) => title)).toEqual([suggestion.title]);
    for (const other of others) expect(other).not.toHaveProperty('own');
  });

  it.each([true, false])('queues own books with what the library says of them only while matching (%s)', async (matching) => {
    const now = new Date();
    const seed = book('Seed');
    const feel = feelMocks();
    feel.matching.mockResolvedValue(matching);
    reading.readingRows.mockResolvedValue([
      row(seed, { rating: 4, ratedAt: now, finishedAt: now, description: 'Library blurb.', genres: ['Shelf genre'], goodreadsId: '7' }),
    ]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([book('Suggestion', { rating: 4.9, ratingCount: 2000 })]);
    await new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel).build(7, [], undefined, now);
    const own = (feel.queue.mock.calls[0][0] as QueuedFeelBook[]).filter((queued) => queued.own);
    expect(own.length).toBeGreaterThan(0);
    for (const queued of own) {
      expect(queued.description === 'Library blurb.').toBe(matching);
      expect(queued.genres.includes('Shelf genre')).toBe(matching);
      expect(queued.goodreadsId).toBe(matching ? '7' : undefined);
      expect(queued.queuedWhileOn).toBe(matching ? true : undefined);
    }
  });

  it.each([true, false])('lets a build with no answers replace a page made by taste only while switched off (%s)', async (off) => {
    const feel = feelMocks();
    feel.matching.mockResolvedValue(false);
    feel.switchedOff.mockResolvedValue(off);
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([row(seed, { rating: 4, ratedAt: new Date(), finishedAt: new Date() })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([]);
    const result = await new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel).build(7, []);
    expect(result).toMatchObject({ state: 'ready', noAnswers: true });
    expect(result.state === 'ready' && result.replacesTastePage).toBe(off);
  });

  it('queues liked books before disliked ones', async () => {
    const now = new Date();
    const disliked = book('Disliked');
    const liked = book('Liked');
    const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const feel = feelMocks();
    reading.readingRows.mockResolvedValue([
      row(disliked, { rating: 1, ratedAt: now, finishedAt: now }),
      row(liked, { rating: 4, ratedAt: monthAgo, finishedAt: monthAgo }),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(seed.title === liked.title ? liked : disliked));
    titles.similarTo.mockResolvedValue([book('Suggestion', { rating: 4.9, ratingCount: 2000 })]);
    await new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel).build(7, [], undefined, now);
    const own = (feel.queue.mock.calls[0][0] as QueuedFeelBook[]).filter((queued) => queued.own);
    const order = own.map(({ title }) => title);
    expect(order).toContain(disliked.title);
    expect(order.indexOf(liked.title)).toBe(0);
  });

  describe('Goodreads reviews of own books', () => {
    const now = new Date();
    const seed = book('Seed');
    const run = async (goodreads: { enabled: boolean } | undefined, warm: (books: QueuedFeelBook[], onSaved: SavedPage) => void, model = true) => {
      const feel = feelMocks();
      feel.matching.mockResolvedValue(model);
      config.getConfig.mockResolvedValue({ audible: { enabled: true, domain }, goodreads });
      reading.readingRows.mockResolvedValue([row(seed, { rating: 4, ratedAt: now, finishedAt: now, goodreadsId: '7' })]);
      titles.matchSeed.mockResolvedValue(seed);
      titles.similarTo.mockResolvedValue([book('Suggestion', { rating: 4.9, ratingCount: 2000 })]);
      const none = undefined;
      const service = new DiscoverBuilderService(reading, titles, config, awards, none, none, none, feel, none, none, none, none, none, none, none, {
        warm,
      });
      await service.build(7, [], undefined, now);
      return feel;
    };
    type SavedPage = (book: QueuedFeelBook) => Promise<void>;

    it('fetches them after the queue is written, own books only, and queues a book whose page arrived', async () => {
      const warm = vi.fn<(books: QueuedFeelBook[], onSaved: SavedPage) => void>();
      const feel = await run({ enabled: true }, warm);
      expect(warm).toHaveBeenCalledTimes(1);
      expect(warm.mock.invocationCallOrder[0]).toBeGreaterThan(feel.queue.mock.invocationCallOrder[0]);
      const [books, onSaved] = warm.mock.calls[0];
      expect(books.length).toBeGreaterThan(0);
      expect(books.every(({ own, goodreadsId }) => own && goodreadsId === '7')).toBe(true);
      await onSaved(books[0]);
      expect(feel.queue).toHaveBeenLastCalledWith([books[0]]);
    });

    it('fetches none while no matching model is chosen', async () => {
      const warm = vi.fn();
      await run({ enabled: true }, warm, false);
      expect(warm).not.toHaveBeenCalled();
    });

    it('fetches none while Goodreads is off', async () => {
      const warm = vi.fn();
      await run({ enabled: false }, warm);
      expect(warm).not.toHaveBeenCalled();
    });
  });

  describe('critic pages', () => {
    const now = new Date();
    type SavedPage = (book: QueuedFeelBook) => Promise<void>;
    const mentions = Object.assign(() => [], { books: [] });
    const run = async (browse: () => Promise<StoredList[]>, switches = { kirkus: true, bookmarks: false, offReason: {} }) => {
      const feel = feelMocks();
      const warm = vi.fn<(books: QueuedFeelBook[], onSaved: SavedPage) => void>();
      const [liked, disliked] = [book('Liked'), book('Disliked')];
      config.getConfig.mockResolvedValue({ audible: { enabled: true, domain }, goodreads: { enabled: false } });
      reading.readingRows.mockResolvedValue([
        row(disliked, { rating: 1, ratedAt: now, finishedAt: now }),
        row(liked, { rating: 5, ratedAt: now, finishedAt: now }),
      ]);
      titles.matchSeed.mockImplementation(({ title }) => Promise.resolve(title === liked.title ? liked : disliked));
      const suggestions = Array.from({ length: 8 }, (_, index) =>
        book(`Suggestion ${index}`, { rating: 4.9, ratingCount: 2000, description: 'Long blurb' }),
      );
      titles.similarTo.mockImplementation((asin) => Promise.resolve(asin === liked.asin ? suggestions : []));
      const none = undefined;
      const service = new DiscoverBuilderService(
        reading,
        titles,
        config,
        { lookup: () => Promise.resolve(mentions) },
        { current: () => Promise.resolve([]), browse },
        none,
        none,
        feel,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        { warm, switches: () => Promise.resolve({ ...switches }) },
      );
      await service.build(7, [], undefined, now);
      return { feel, warm, service, switches };
    };
    const listed = (source: StoredList['source']) =>
      ({
        listId: `${source}:1`,
        source,
        title: 'Best books',
        year: 2025,
        publishedAt: now,
        books: [{ title: 'Recommended', authors: ['R. Author'] }],
        details: [],
      }) as unknown as StoredList;

    it('are asked for own liked books, other own ones, Highly recommended and then the personal rows', async () => {
      const { feel, warm } = await run(() => Promise.resolve([listed('npr'), listed('hardcover'), listed('goodreads_choice')]));
      expect(warm).toHaveBeenCalledTimes(1);
      const [books, onSaved] = warm.mock.calls[0];
      const kinds = books.map(({ title }) => title.replace(/ \d$/, ''));
      expect([...new Set(kinds)]).toEqual(['Liked', 'Disliked', 'Recommended', 'Suggestion']);
      const others = books.filter(({ own }) => !own);
      expect(others[0].title).toBe('Recommended');
      expect(others.every(({ description }) => description === null)).toBe(true);
      await onSaved(books[0]);
      expect(feel.queue).toHaveBeenLastCalledWith([books[0]]);
    });

    it('are not looked for while no site is on, and are at the first build after one is turned on', async () => {
      const browse = vi.fn(() => Promise.resolve([listed('npr')]));
      const off = { kirkus: false, bookmarks: false, offReason: {} };
      const { warm, service, switches } = await run(browse, off);
      expect(warm).not.toHaveBeenCalled();
      const reads = browse.mock.calls.length;
      switches.bookmarks = true;
      await service.build(7, [], undefined, now);
      expect(browse.mock.calls.length).toBeGreaterThan(reads);
      expect(warm).toHaveBeenCalledTimes(1);
      expect(warm.mock.calls[0][0].map(({ title }) => title)).toContain('Suggestion 0');
    });

    it('are asked for the rest when Highly recommended cannot be read', async () => {
      const { warm } = await run(() => Promise.reject(new Error('down')));
      expect(warm.mock.calls[0][0].map(({ title }) => title)).toContain('Suggestion 0');
    });
  });

  it('loads related and re-keyed picks in final batches and carries the comparison seed identity', async () => {
    const seed = book('Seed');
    const related = book('Related as named');
    const matched = book('Resolved catalog title', { authors: related.authors });
    const now = new Date();
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, finishedAt: now })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue(Array.from({ length: 6 }, (_, index) => book(`Candidate ${index}`)));
    const feel = feelMocks();
    feel.profiles.mockImplementation((works) =>
      Promise.resolve(
        new Map(
          works.flatMap((work) => {
            if (work.title === seed.title)
              return [
                [
                  workKey(work),
                  {
                    ...feelProfile,
                    comparisons: [{ ...related, author: related.authors[0], by: 'critic' as const, quote: 'A comparison', count: 1 }],
                  },
                ],
              ];
            return work.title === matched.title ? [[workKey(work), feelProfile]] : [];
          }),
        ),
      ),
    );
    const forItems = vi.fn().mockResolvedValue(new Map([[shownWorkKey(matched), { readersPositive: null, critics: 'positive' }]]));
    const result = await new DiscoverBuilderService(
      reading,
      { ...titles, matchTitle: vi.fn().mockResolvedValue(matched) },
      config,
      awards,
      undefined,
      undefined,
      undefined,
      feel,
      undefined,
      undefined,
      { forItems },
    ).build(7, [], undefined, now);
    expect(result.state).toBe('ready');
    if (result.state !== 'ready') return;
    expect(feel.profiles).toHaveBeenCalledTimes(2);
    expect(feel.profiles).toHaveBeenLastCalledWith([matched]);
    expect(feel.ratings).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([matched]));
    expect(forItems).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([expect.objectContaining({ workKey: shownWorkKey(matched), audibleId: matched.asin })]),
    );
    expect(result.picks.find(({ title }) => title.asin === matched.asin)).toMatchObject({ feelProfile, parts: { critics: 0.75 } });
    const pick = result.sections.flatMap(({ items }) => items as ItemWithSignalSeeds[]).find(({ audibleId }) => audibleId === matched.asin);
    expect(pick?.signals).toContainEqual({ kind: 'comparison', seedTitle: seed.title, by: 'critic' });
    expect(pick?.signalSeeds).toEqual([{ title: seed.title, authors: seed.authors, audibleId: seed.asin }]);
  });

  it('centres lane ratings on the same liked books that provide the neighbours', async () => {
    const feel = feelMocks();
    const sample = Array.from({ length: 20 }, (_, index) => ({
      member: {
        ...book(`Pool ${index}`),
        audibleId: null,
        seriesName: null,
        verdict: index < 10 ? -0.8 : index < 15 ? 0.4 : 1,
        weight: 1,
      } satisfies PoolMember,
      rating: index < 10 ? 2 : index < 15 ? 4 : 5,
    }));
    const candidate = book('New pick');
    feel.ratings.mockResolvedValue(
      new Map([
        ...sample.map(({ member, rating }) => [workKey(member), { rating, count: 100 }] as const),
        [workKey(candidate), { rating: 4.5, count: 100 }],
      ]),
    );
    const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel);
    const rate = await service['tasteRating'](
      sample.map(({ member }) => member),
      [{ title: candidate, votes: [], against: [] }],
      () => feelProfile,
    );
    const scale = tasteRatingScale(sample.map(({ member, rating }) => ({ rating, verdict: member.verdict, weight: member.weight })))!;
    expect(rate?.(candidate)?.part).toBeCloseTo(scale(4.5));
  });

  it('removes a dismissed four-star volume from seeds, anchors and Because you read while keeping it known', async () => {
    const now = new Date('2026-12-20');
    const first = book('The First Volume', { series: [started] });
    const dismissed = book('The Second Volume', { authors: first.authors, series: [{ ...started, index: '2' }] });
    reading.readingRows.mockResolvedValue([
      row(first, { seriesName: started.name, seriesIndex: '1', rating: 4, finishedAt: new Date('2026-12-19') }),
      row(dismissed, { seriesName: started.name, seriesIndex: '2', rating: 4, finishedAt: now }),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve([first, dismissed].find(({ title }) => title === seed.title) ?? null));
    const suggestions = Array.from({ length: 10 }, (_, index) => book(`Suggestion ${index}`, { rating: 4.9, ratingCount: 2000 }));
    titles.similarTo.mockResolvedValue([...suggestions, dismissed]);
    const forAnchors = vi.fn().mockResolvedValue(new Map());
    const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feelMocks(), undefined, {
      forAnchors,
    });
    const baseline = await service.build(7, [], undefined, now);
    if (baseline.state !== 'ready') throw new Error('Expected a ready build');
    expect(baseline.sections.find(({ kind }) => kind === 'because_you_read')?.seed?.title).toBe(dismissed.title);

    titles.matchSeed.mockClear();
    forAnchors.mockClear();
    const onSuggestion = vi.fn();
    const result = await service.build(7, [{ ...dismissed, createdAt: now }], { onSuggestion }, now);
    if (result.state !== 'ready') throw new Error('Expected a ready build');
    expect(titles.matchSeed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: first.title }), domain);
    expect(result.seeds.map(({ seed }) => seed.title)).toEqual([first.title]);
    expect(forAnchors).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ title: first.title })]);
    expect(result.sections.find(({ kind }) => kind === 'because_you_read')?.seed?.title).toBe(first.title);
    expect(onSuggestion).toHaveBeenCalledWith(dismissed, 'known');
    expect(result.picks.map(({ title }) => title.asin)).not.toContain(dismissed.asin);
  });

  it.each([
    ['abandoned', null, -0.8],
    ['read', 1, -1],
  ] as const)('uses the %s shelf verdict with rating %s after a like', async (status, rating, verdict) => {
    const now = new Date('2026-12-20');
    const liked = book('Previously liked');
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([
      row(seed, { rating: 5, finishedAt: now }),
      row(liked, { status, rating, statusChangedAt: now, ratedAt: rating === null ? null : now }),
    ]);
    titles.matchSeed.mockImplementation((work) => Promise.resolve([seed, liked].find(({ title }) => title === work.title) ?? null));
    titles.similarTo.mockResolvedValue([book('Suggestion')]);
    const feel = feelMocks();
    const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel);
    const result = await service.build(7, [], undefined, now, [
      {
        title: liked.title,
        authors: liked.authors,
        workKey: shownWorkKey(liked),
        audibleId: liked.asin,
        seriesName: null,
        createdAt: new Date('2026-12-19'),
      },
    ]);
    expect(result.state).toBe('ready');
    expect(feel.ratings.mock.calls[0][0]).toContainEqual(expect.objectContaining({ title: liked.title, verdict }));
  });

  it('applies dismissal taste and author penalties immediately and hides the pick after Undo grace', async () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const seed = book('Seed');
    const dismissed = book('Dismissed');
    const sameAuthor = book('Same author', { authors: dismissed.authors });
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5, finishedAt: now })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([dismissed, sameAuthor]);
    const feel = feelMocks();
    const service = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, undefined, feel);
    const createdAt = new Date(now.getTime() - 60_000);
    const fresh = await service.build(7, [{ ...dismissed, createdAt }], undefined, now);
    expect(feel.ratings.mock.calls[0][0]).toContainEqual(expect.objectContaining({ title: dismissed.title, verdict: -0.8 }));
    const afterGrace = new Date(createdAt.getTime() + DISCOVER_DISMISSAL_GRACE_PERIOD_MS + 1);
    const old = await service.build(7, [{ ...dismissed, createdAt }], undefined, afterGrace);
    if (fresh.state !== 'ready' || old.state !== 'ready') throw new Error('Expected ready builds');
    expect(fresh.picks.map(({ title }) => title.asin)).toContain(dismissed.asin);
    expect(old.picks.map(({ title }) => title.asin)).not.toContain(dismissed.asin);
    const freshPick = fresh.picks.find(({ title }) => title.asin === sameAuthor.asin)!;
    expect(freshPick.score).toBeCloseTo(totalScore(freshPick.parts, { author: DISMISSED_AUTHOR_PENALTY }));
  });

  it('warns once per failed optional feel step and still builds', async () => {
    const seed = book('Seed');
    reading.readingRows.mockResolvedValue([row(seed, { goodreadsId: '1' })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([book('Pick')]);
    const feel = feelMocks();
    const fail = () => new Error('Optional step timed out');
    feel.rankingEnabled.mockRejectedValueOnce(fail());
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const service = new DiscoverBuilderService(
        reading,
        titles,
        config,
        awards,
        undefined,
        undefined,
        undefined,
        feel,
        { forSeeds: vi.fn().mockRejectedValue(fail()) },
        { forAnchors: vi.fn().mockRejectedValue(fail()) },
        { forItems: vi.fn().mockRejectedValue(fail()) },
      );
      expect((await service.build(7, [])).state).toBe('ready');
      expect((await service.build(7, [])).state).toBe('ready');
      expect(warn).toHaveBeenCalledTimes(4);
      for (const step of ['feel.rankingEnabled', 'readerLists.forSeeds', 'threads.forAnchors', 'opinions.forItems']) {
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.build] [fail] userId=7 step=${step} durationMs=`));
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('builds the same picks when Goodreads is off, unavailable or has no seed IDs', async () => {
    const seed = book('Seed');
    const audible = book('Audible');
    reading.readingRows.mockResolvedValue([row(seed, { goodreadsId: '1' })]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([audible]);
    const forSeeds = vi.fn().mockRejectedValue(new Error('Unavailable'));
    const withGoodreads = new DiscoverBuilderService(reading, titles, config, awards, undefined, undefined, { forSeeds });
    const expected = await builder.build(7, []);
    expect(await withGoodreads.build(7, [])).toEqual(expected);
    expect(forSeeds).toHaveBeenCalledExactlyOnceWith(['1']);
    forSeeds.mockClear();
    config.getConfig.mockResolvedValue({ audible: { enabled: true, domain }, goodreads: { enabled: false } });
    expect(await withGoodreads.build(7, [])).toEqual(expected);
    config.getConfig.mockResolvedValue({ audible: { enabled: true, domain } });
    reading.readingRows.mockResolvedValue([row(seed)]);
    expect(await withGoodreads.build(7, [])).toEqual(await builder.build(7, []));
    expect(forSeeds).not.toHaveBeenCalled();
  });

  it.each([true, false])('raises and lowers unread picks using stored lists with Goodreads enabled=%s', async (enabled) => {
    const now = new Date('2026-12-20');
    const liked = book('Liked book');
    const disliked = [book('Disliked book'), book('Another disliked book')];
    const raised = book('Raised pick', { rating: 4.5, ratingCount: 300 });
    const lowered = book('Lowered pick', { rating: 4.5, ratingCount: 300 });
    const storedList = (listId: string, ...works: DiscoverTitle[]): StoredList => ({
      listId,
      source: 'web',
      title: listId,
      lane: null,
      year: null,
      publishedAt: null,
      url: 'https://example.com',
      books: works.map(({ title, authors }) => ({ title, authors, seriesName: null, seriesIndex: null })),
      details: [],
      refreshedAt: now,
    });
    // As the real store: only named sources come from current(), web and club lists have their own reads.
    const current = vi.fn().mockResolvedValue([]);
    const webLists = vi.fn().mockResolvedValue([storedList('web:positive', raised)]);
    const bookClubLists = vi.fn().mockResolvedValue([storedList('club:negative', lowered)]);
    config.getConfig.mockResolvedValue({ audible: { enabled: true, domain }, goodreads: { enabled } });
    reading.readingRows.mockResolvedValue([
      row(liked, { rating: 5, finishedAt: now, goodreadsId: '1' }),
      ...disliked.map((work, index) => row(work, { rating: 1, finishedAt: now, goodreadsId: String(index + 2) })),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve([liked, ...disliked].find(({ title }) => title === seed.title) ?? null));
    titles.similarTo.mockImplementation((asin) => Promise.resolve(asin === liked.asin ? [raised, lowered] : []));
    const forSeeds = vi.fn().mockResolvedValue(new Map());
    const learning = { requests: vi.fn().mockResolvedValue([]), dismissals: vi.fn().mockResolvedValue([]) };
    const service = new DiscoverBuilderService(
      reading,
      titles,
      config,
      awards,
      { current, webLists, bookClubLists },
      learning,
      undefined,
      feelMocks(),
      { forSeeds },
    );
    const baseline = await service.build(7, [], undefined, now);
    current.mockResolvedValue([storedList('hardcover:trending', liked, book('Trending elsewhere'))]);
    webLists.mockResolvedValue([storedList('web:positive', liked, raised)]);
    bookClubLists.mockResolvedValue([storedList('club:negative', ...disliked, lowered)]);
    const result = await service.build(7, [], undefined, now);
    if (baseline.state !== 'ready' || result.state !== 'ready') throw new Error('Expected ready builds');
    const score = (picks: typeof result.picks, work: DiscoverTitle) => picks.find(({ title }) => title.asin === work.asin)!.score;
    expect(score(result.picks, raised)).toBeGreaterThan(score(baseline.picks, raised));
    expect(score(result.picks, lowered)).toBeLessThan(score(baseline.picks, lowered));
    expect(result.summary?.fit?.lists?.['web:positive']).toBeGreaterThan(0);
    expect(result.summary?.fit?.lists?.['club:negative']).toBeLessThan(0);
    expect(result.summary?.fit?.lists).not.toHaveProperty('hardcover:trending');
    expect(forSeeds).toHaveBeenCalledTimes(enabled ? 2 : 0);
  });

  it('merges Goodreads votes by work and resolves only eligible Goodreads-only books in the top 60', async () => {
    const seed = book('Seed');
    const shared = book('Shared');
    const first = book('New Beginning', { series: [newSeries] });
    const sequel = book('New Sequel', { series: [{ ...newSeries, index: '2' }] });
    const known = book('Known');
    const startedBook = book('Series Sequel', { series: [{ ...started, index: '2' }] });
    const rejected = [
      book('Missing'),
      book('Adult', { adult: true }),
      book('Other Language', { language: 'french' }),
      book('Edition', { subtitle: 'Dramatized Adaptation' }),
      startedBook,
    ];
    const filler = Array.from({ length: 65 }, (_, i) => book(`Filler ${i}`));
    const choices = [shared, sequel, known, ...rejected, ...filler];
    const list: ListBook[] = choices.map(({ title, authors }) => ({ title, authors, seriesName: null, seriesIndex: null }));
    list[0].title = 'Shared (Another Series, #1)';
    reading.readingRows.mockResolvedValue([
      row(seed, { goodreadsId: '1', rating: 5, finishedAt: new Date() }),
      row(known, { status: 'reading' }),
      row(book('Earlier', { authors: startedBook.authors }), { status: 'reading', seriesName: started.name }),
    ]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([shared]);
    titles.firstInSeries.mockResolvedValue([first]);
    const matchTitle = vi.fn(({ title }: WorkRef) => Promise.resolve([sequel, ...rejected.slice(1)].find((book) => book.title === title) ?? null));
    const forSeeds = vi.fn().mockResolvedValue(new Map([['1', list]]));
    const result = await new DiscoverBuilderService(reading, { ...titles, matchTitle }, config, awards, undefined, undefined, { forSeeds }).build(
      7,
      [],
    );
    expect(result.state).toBe('ready');
    if (result.state !== 'ready') return;
    expect(result.picks.map(({ title }) => title.title)).toEqual(['Shared', 'New Beginning']);
    expect(result.picks[0].votes.map(({ source, position }) => [source ?? 'audible', position])).toEqual([
      ['audible', 0],
      ['goodreads', 0],
    ]);
    expect(result.picks[0].parts.similar).toBeCloseTo(1 - Math.exp(-1.21 / 1.2));
    expect(result.picks[1].votes[0]).toMatchObject({ position: 1, source: 'goodreads' });
    expect(titles.firstInSeries).toHaveBeenCalledExactlyOnceWith(newSeries.asin, domain);
    expect(matchTitle.mock.calls.some(([work]) => work.title === 'Filler 64')).toBe(false);
    expect(matchTitle.mock.calls.some(([work]) => work.title === 'Shared')).toBe(false);
    expect(matchTitle.mock.calls.length).toBeLessThanOrEqual(59);
  });

  it.each([
    ['offers another edition', [book('The Graveyard Shift', { series: [newSeries], ratingCount: 4 })], ['The Graveyard Shift']],
    ['offers nothing when no edition is sold', [], []],
  ])('for a suggested stand-in listing, %s', async (_name, editions, expected) => {
    const seed = book('Seed');
    const standIn = book('The Graveyard Shift', { series: [newSeries], placeholder: true });
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([standIn, book('Alone', { placeholder: true })]);
    titles.firstInSeries.mockResolvedValue(editions);
    const result = await builder.build(7, []);
    expect(result.state).toBe('ready');
    if (result.state !== 'ready') return;
    expect(result.picks.map(({ title }) => title.title)).toEqual(expected);
    expect(result.picks.some(({ title }) => title.placeholder)).toBe(false);
    expect(titles.firstInSeries).toHaveBeenCalledExactlyOnceWith(newSeries.asin, domain);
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

  it('seeds a liked book ahead of the library and ranks its similar titles first', async () => {
    const now = new Date('2026-12-14T00:00:00Z');
    const read = book('Read Long Ago');
    const liked = book('Liked Pick');
    const fromRead = book('From Read');
    const fromLiked = book('From Liked');
    const byLikedAuthor = book('Same Author', { authors: liked.authors });
    reading.readingRows.mockResolvedValue([row(read, { rating: 4, finishedAt: new Date('2024-01-01T00:00:00Z') })]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve([read, liked].find(({ title }) => title === seed.title) ?? null));
    titles.similarTo.mockImplementation((asin) =>
      Promise.resolve(asin === liked.asin ? [fromLiked] : asin === read.asin ? [fromRead, byLikedAuthor] : []),
    );
    const like = { workKey: 'k'.repeat(32), title: liked.title, authors: liked.authors, seriesName: null, audibleId: liked.asin, createdAt: now };

    const result = await builder.build(7, [], undefined, now, [like]);

    expect(result).toMatchObject({
      state: 'ready',
      seeds: [
        { seed: { title: liked.title, lukewarm: true }, matched: true },
        { seed: { title: read.title }, matched: true },
      ],
    });
    if (result.state !== 'ready') throw new Error('not ready');
    const [likedSeed, readSeed] = result.seeds.map(({ seed }) => seed);
    expect(likedSeed.weight).toBeGreaterThan(readSeed.weight);
    expect(result.picks[0].title.title).toBe(fromLiked.title);

    const plain = await builder.build(7, [], undefined, now);
    if (plain.state !== 'ready') throw new Error('not ready');
    const score = (picks: typeof plain.picks, title: string) => picks.find((pick) => pick.title.title === title)!.score;
    expect(score(result.picks, byLikedAuthor.title)).toBeCloseTo(score(plain.picks, byLikedAuthor.title) * 1.1);
  });

  it('does not seed a liked book that is dismissed or already read', async () => {
    const read = book('Read');
    const liked = book('Liked');
    reading.readingRows.mockResolvedValue([row(read, { rating: 5 })]);
    titles.matchSeed.mockResolvedValue(read);
    titles.similarTo.mockResolvedValue([book('Pick')]);
    const like = (work: DiscoverTitle) => ({
      workKey: 'k'.repeat(32),
      title: work.title,
      authors: work.authors,
      seriesName: null,
      audibleId: null,
      createdAt: new Date(),
    });

    const result = await builder.build(7, [liked], undefined, undefined, [like(liked), like(read)]);

    expect(result).toMatchObject({ state: 'ready', seeds: [{ seed: { title: read.title } }] });
    if (result.state === 'ready') expect(result.seeds).toHaveLength(1);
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
      ...Array.from({ length: 30 }, (_, index) => book(`Additional seed ${index}`)),
    ];
    reading.readingRows.mockResolvedValue(catalog.map((title, index) => row(title, { seriesName: `Library Alias ${index}` })));
    titles.matchSeed.mockImplementation((seed) =>
      Promise.resolve(catalog.find((title) => title.asin === seed.audibleId && title !== catalog[0]) ?? null),
    );
    titles.similarTo.mockResolvedValue([]);

    const accepted = [catalog[1], catalog[2], catalog[4], catalog[5], catalog[7], ...catalog.slice(9, 34)];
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
      [...catalog.slice(0, 8), ...catalog.slice(9, 34)].map(({ title }) => title),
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

    const accepted = [wheelBooks[0], cradle, mistborn, wheelBooks[1]];
    await expect(builder.build(7, [])).resolves.toMatchObject({
      state: 'ready',
      seeds: accepted.map(({ title }, rank) => ({ seed: { title, rank }, matched: true })),
    });
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual(accepted.map(({ title }) => title));
  });

  it('counts misses and post-match cap rejections toward the 60 attempts', async () => {
    const series = { asin: 'B000000201', name: 'The Wheel of Time', index: '1' };
    const matched = [book('First', { series: [series] }), book('Second', { series: [series] }), book('Third', { series: [series] })];
    const skipped = book('Skipped by library series');
    const remaining = Array.from({ length: 60 }, (_, index) => book(`Unmatched ${index + 1}`));
    reading.readingRows.mockResolvedValue([
      ...matched.map((title) => row(title, { rating: 5 })),
      row(skipped, { seriesName: series.name, rating: 5 }),
      ...remaining.map((title) => row(title, { rating: 4 })),
    ]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(matched.find(({ asin }) => asin === seed.audibleId) ?? null));
    titles.similarTo.mockResolvedValue([]);

    await builder.build(7, []);

    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual([...matched, ...remaining.slice(0, 57)].map(({ title }) => title));
    expect(titles.similarTo.mock.calls).toEqual(matched.slice(0, 2).map(({ asin }) => [asin, domain]));
  });

  it('counts a whole series as LitRPG when any of its finished books is', async () => {
    const fantasy = [['Science Fiction & Fantasy', 'Fantasy']];
    const science = [['Science Fiction & Fantasy', 'Science Fiction']];
    const series = Array.from({ length: 3 }, (_, index) =>
      book(index ? `Hunter ${index + 1}` : 'Hunter: A LitRPG Adventure', { genres: fantasy, authors: ['Zogarth'] }),
    );
    const other = Array.from({ length: 2 }, (_, index) => book(`Space ${index}`, { genres: science }));
    const finishedAt = new Date('2026-12-01');
    reading.readingRows.mockResolvedValue([
      ...series.map((title) => row(title, { seriesName: 'The Hunter', finishedAt })),
      ...other.map((title) => row(title, { finishedAt })),
    ]);
    titles.matchSeed.mockResolvedValue(null);
    titles.readerTitles.mockResolvedValue(new Map([...series, ...other].map((title) => [title.asin, title])));
    const picks = [book('Arena: A LitRPG Saga'), book('Space pick', { genres: science })];
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve([...series, ...other].find((entry) => entry.title === title) ?? null));
    titles.similarTo.mockResolvedValue(picks);

    const result = await builder.build(7, [], undefined, new Date('2026-12-13T00:00:00Z'));
    const genre = new Map(result.state === 'ready' ? result.picks.map(({ lane, parts }) => [lane, parts.genre]) : []);
    // Counting only the first book, which names the genre, gives about half this.
    expect(genre.get('litrpg')).toBeGreaterThan(0.8);
  });

  it('goes by the genre of late rather than by the one read more of years ago', async () => {
    const now = new Date('2026-12-13T00:00:00Z');
    const finishedLongAgo = new Date('2024-12-13');
    const science = [['Science Fiction & Fantasy', 'Science Fiction']];
    const fantasy = [['Science Fiction & Fantasy', 'Fantasy']];
    const old = Array.from({ length: 4 }, (_, index) => book(`Old ${index}`, { genres: science }));
    const recent = book('Recent', { genres: fantasy });
    const picks = [book('Science pick', { genres: science }), book('Fantasy pick', { genres: fantasy })];
    reading.readingRows.mockResolvedValue([
      ...old.map((title) => row(title, { finishedAt: finishedLongAgo })),
      row(recent, { finishedAt: new Date('2026-12-01') }),
    ]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve([...old, recent].find((entry) => entry.title === title) ?? null));
    titles.similarTo.mockResolvedValue(picks);
    titles.readerTitles.mockResolvedValue(new Map([...old, recent].map((title) => [title.asin, title])));

    const result = await builder.build(7, [], undefined, now);
    const genre = new Map(result.state === 'ready' ? result.picks.map(({ lane, parts }) => [lane, parts.genre]) : []);
    expect(genre.get('fantasy')).toBe(1);
    expect(genre.get('science_fiction')).toBeLessThan(1);
  });

  it('offers a series sold only in collections by its first one, and by its first book when there is one', async () => {
    const seed = book('Seed');
    const opener = (name: string, asin: string) =>
      book(`${name}, Books 1-3`, { collection: true, series: [{ asin, name, index: null, opens: true }] });
    const [only, both, begun] = [opener('Sylver Seeker', 'B000000301'), opener('Unsouled', 'B000000302'), opener('Chrysalis', 'B000000303')];
    const single = book('Unsouled', { series: [{ asin: 'B000000302', name: 'Unsouled', index: '1' }] });
    const begunBook = row(book('Upping the Ante', { authors: begun.authors }), { seriesName: 'Chrysalis', status: 'reading' });
    reading.readingRows.mockResolvedValue([row(seed), begunBook]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve(title === seed.title ? seed : null));
    titles.similarTo.mockResolvedValue([only, both, begun]);
    titles.firstInSeries.mockImplementation((asin) => Promise.resolve(asin === 'B000000302' ? [single] : []));

    const result = await builder.build(7, []);
    expect(result.state === 'ready' && result.picks.map(({ title }) => title.title)).toEqual([only.title, single.title]);
  });

  it('tries seeds by weight and recency as of the given day', async () => {
    const now = new Date('2026-12-13T00:00:00Z');
    const hero = book('The Hero of Ages');
    const well = book('The Well of Ascension');
    const bounceHouse = book('Operation Bounce House');
    reading.readingRows.mockResolvedValue([
      row(well, { rating: 4, finishedAt: new Date('2022-01-01') }),
      row(bounceHouse, { finishedAt: new Date('2026-12-01') }),
      row(hero, { rating: 5, finishedAt: new Date('2022-01-01') }),
    ]);
    titles.matchSeed.mockResolvedValue(hero);
    titles.similarTo.mockResolvedValue([]);

    await builder.build(7, [], undefined, now);
    expect(titles.matchSeed.mock.calls.map(([seed]) => seed.title)).toEqual([bounceHouse.title, hero.title, well.title]);
  });

  it('weighs genres by the finished books Audible knows, and builds without them when that lookup fails', async () => {
    const genres = [['Science Fiction & Fantasy', 'Fantasy']];
    const seed = book('Seed');
    const finished = book('Finished', { genres });
    const open = book('Open');
    const [fantasy, memoir] = [book('Fantasy pick', { genres }), book('Memoir pick', { genres: [['Biographies & Memoirs']] })];
    reading.readingRows.mockResolvedValue([row(seed, { finishedAt: new Date() }), row(finished), row(open, { status: 'reading' })]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve(title === seed.title ? seed : null));
    titles.similarTo.mockResolvedValue([memoir, fantasy]);
    titles.readerTitles.mockResolvedValue(new Map([[finished.asin, finished]]));
    const genreParts = async () => {
      const result = await builder.build(7, []);
      return result.state === 'ready' ? result.picks.map(({ lane, parts }) => [lane, parts.genre]) : [];
    };

    const [[, memoirPart], [, fantasyPart]] = await genreParts();
    expect(titles.readerTitles).toHaveBeenCalledExactlyOnceWith([seed.asin, finished.asin], domain);
    expect(fantasyPart).toBe(1);
    expect(memoirPart).toBeLessThan(1);

    titles.readerTitles.mockRejectedValue(new Error('Cache unavailable'));
    expect(await genreParts()).toEqual([
      ['nonfiction', 1],
      ['fantasy', 1],
    ]);
  });

  it.each([1, 0.5])('marks down titles like a book rated %s, its author, and the author of a dismissed book', async (rating) => {
    const [liked, hated] = [book('Liked'), book('Hated')];
    const [like, similar, byHated, byDismissed] = ['Plain', 'Like the hated one', 'By the same author', 'By a dismissed author'].map((title) =>
      book(title),
    );
    byHated.authors = hated.authors;
    const dismissed = { title: 'Dismissed', authors: byDismissed.authors };
    reading.readingRows.mockResolvedValue([row(liked, { rating: 5 }), row(hated, { rating })]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve([liked, hated].find((entry) => entry.title === title) ?? null));
    titles.similarTo.mockImplementation((asin) =>
      Promise.resolve(asin === hated.asin ? [similar, book('Only like the hated one')] : [like, similar, byHated, byDismissed]),
    );

    const result = await builder.build(7, [dismissed]);
    if (result.state !== 'ready') throw new Error('Not ready');
    expect(result.disliked).toMatchObject([{ seed: { title: hated.title }, matched: true }]);
    expect(result.picks.map(({ title }) => title.title)).toEqual([like, similar, byHated, byDismissed].map(({ title }) => title));
    const [plain, marked, half, less] = result.picks;
    expect(marked.parts.similar).toBeLessThan(plain.parts.similar * 0.8);
    const before = ({ parts }: typeof plain) => 45 * parts.similar + 20 * parts.genre + 15 * parts.rating + 20 * parts.curated;
    expect(half.score).toBeCloseTo(before(half) * 0.5);
    expect(less.score).toBeCloseTo(before(less) * 0.7);
  });

  it('moves on to the next book of a series when the first has no match', async () => {
    const series = { seriesName: 'North', authors: ['A. Writer'] };
    const [first, second, other] = [book('North 1'), book('North 2'), book('Other')];
    reading.readingRows.mockResolvedValue([row(first, { ...series, rating: 5 }), row(second, { ...series, rating: 4 }), row(other)]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve([second, other].find((entry) => entry.title === title) ?? null));
    titles.similarTo.mockResolvedValue([]);
    await expect(builder.build(7, [])).resolves.toMatchObject({
      seeds: [
        { seed: { title: first.title }, matched: false },
        { seed: { title: second.title, rank: 0 }, matched: true },
        { seed: { title: other.title, rank: 1 }, matched: true },
      ],
    });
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

  it('looks up only the top sixty provisional list candidates and keeps print-only nonfiction', async () => {
    const bookList = Array.from({ length: 61 }, (_, index) => book(`List book ${String(index).padStart(2, '0')}`, { language: 'english' }));
    const store = {
      current: () =>
        Promise.resolve([
          {
            listId: 'npr:2025:nonfiction',
            source: 'npr' as const,
            title: 'NPR Nonfiction',
            lane: 'nonfiction' as const,
            year: 2025,
            publishedAt: null,
            refreshedAt: new Date(),
            url: 'https://apps.npr.org/best-books/',
            books: bookList.map(({ title, authors }) => ({ title, authors, seriesName: null, seriesIndex: null })),
            details: [],
          },
        ]),
    };
    reading.readingRows.mockResolvedValue([]);
    titles.matchSeed.mockResolvedValueOnce({ ...bookList[0], adult: true }).mockResolvedValue(null);
    const built = await new DiscoverBuilderService(reading, titles, config, awards, store).build(7, []);
    expect(titles.matchSeed).toHaveBeenCalledTimes(60);
    expect(built).toMatchObject({
      state: 'ready',
      sections: [
        {
          title: 'Nonfiction from the lists',
          items: expect.arrayContaining([
            expect.objectContaining({ audibleId: null, reason: { kind: 'list', listTitle: 'NPR Nonfiction', otherListCount: 0 } }),
          ]),
        },
      ],
    });
    if (built.state === 'ready') {
      expect(built.picks).toHaveLength(60);
      expect(built.picks.some(({ title }) => title.adult)).toBe(false);
    }
  });

  it('applies a disliked sequel vote to an opening book recommended directly', async () => {
    const seed = book('Seed');
    const negative = book('Negative seed');
    const first = book('The opening book', { series: [newSeries] });
    const sequel = book('The sequel', { series: [{ ...newSeries, index: '2' }] });
    reading.readingRows.mockResolvedValue([row(seed, { rating: 5 }), row(negative, { rating: 1 })]);
    titles.matchSeed.mockResolvedValueOnce(seed).mockResolvedValueOnce(negative);
    titles.similarTo.mockResolvedValueOnce([first]).mockResolvedValueOnce([sequel]);
    titles.firstInSeries.mockResolvedValue([first]);

    await expect(builder.build(7, [])).resolves.toMatchObject({
      state: 'ready',
      picks: [{ title: first, against: [{ position: 0 }] }],
    });
  });

  it('classifies finished series by their finished volumes, excluding a newer rated unread book', async () => {
    const unread = book('The fantasy volume', { genres: [['Science Fiction & Fantasy', 'Fantasy']] });
    const otherUnread = book('A second fantasy volume', { genres: unread.genres });
    const finished = book('The science fiction volume', { genres: [['Science Fiction & Fantasy', 'Science Fiction']] });
    const rows = [
      row(unread, { seriesName: 'A Series', authors: finished.authors, status: 'unread', rating: 5 }),
      row(otherUnread, { seriesName: 'A Series', authors: finished.authors, status: 'unread', rating: 4 }),
      row(finished, { seriesName: 'A Series', finishedAt: new Date() }),
    ];
    reading.readingRows.mockResolvedValue(rows);
    titles.matchSeed.mockResolvedValueOnce(unread).mockResolvedValueOnce(finished);
    const suggestion = book('More science fiction', { genres: finished.genres });
    titles.similarTo.mockResolvedValue([suggestion]);
    titles.readerTitles.mockResolvedValue(
      new Map([
        [unread.asin, unread],
        [otherUnread.asin, otherUnread],
        [finished.asin, finished],
      ]),
    );

    const result = await builder.build(7, []);
    expect(result).toMatchObject({ state: 'ready', picks: [{ parts: { genre: 1 } }] });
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

  it('looks up first volumes four at a time across multiple groups', async () => {
    const seed = book('Seed');
    const series = Array.from({ length: 9 }, (_, index) => ({ asin: `B00000020${index}`, name: `Series ${index}`, index: '1' }));
    const firsts = series.map((entry) => book(`${entry.name} first`, { series: [entry] }));
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue(series.map((entry) => book(`${entry.name} sequel`, { series: [{ ...entry, index: '2' }] })));
    let active = 0;
    let peak = 0;
    titles.firstInSeries.mockImplementation(async (asin) => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return [firsts[series.findIndex((entry) => entry.asin === asin)]];
    });

    const result = await builder.build(7, []);
    if (result.state !== 'ready') throw new Error('Expected a ready build');
    expect(titles.firstInSeries.mock.calls).toEqual(series.map(({ asin }) => [asin, domain]));
    expect(peak).toBe(4);
    expect(result.picks.map(({ title }) => title.asin).sort()).toEqual(firsts.map(({ asin }) => asin).sort());
  });

  it('ends the build immediately on a source-wide seed failure', async () => {
    reading.readingRows.mockResolvedValue([row(book('One')), row(book('Two'))]);
    const error = new DiscoverSourceError('Too many requests', 'source', true);
    titles.matchSeed.mockRejectedValueOnce(error);

    await expect(builder.build(7, [])).rejects.toBe(error);
    expect(titles.matchSeed).toHaveBeenCalledTimes(1);
  });

  it('carries on past one seed whose lookup finds the source unavailable, and stops at two in a row', async () => {
    const books = ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => book(title));
    const suggestion = book('Suggestion');
    reading.readingRows.mockResolvedValue(books.map((title) => row(title)));
    const error = new DiscoverSourceError('HTTP 503', 'source');
    const failing = new Set(['One', 'Three']);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(books.find(({ title }) => title === seed.title) ?? null));
    titles.similarTo.mockImplementation((asin) =>
      failing.has(books.find((title) => title.asin === asin)!.title) ? Promise.reject(error) : Promise.resolve([suggestion]),
    );
    await expect(builder.build(7, [])).resolves.toMatchObject({ state: 'ready', picks: [{ title: suggestion }] });

    failing.add('Two');
    titles.similarTo.mockClear();
    await expect(builder.build(7, [])).rejects.toBe(error);
    expect(titles.similarTo).toHaveBeenCalledTimes(2);
  });

  it('marks a build whose seeds brought no suggestion at all', async () => {
    const [matched, unmatched] = [book('Matched'), book('Unmatched')];
    reading.readingRows.mockResolvedValue([row(matched), row(unmatched)]);
    titles.matchSeed.mockImplementation((seed) => Promise.resolve(seed.title === matched.title ? matched : null));
    titles.similarTo.mockResolvedValueOnce([]);
    await expect(builder.build(7, [])).resolves.toMatchObject({ state: 'ready', sections: [], noAnswers: true });

    titles.similarTo.mockResolvedValueOnce([matched]);
    expect(await builder.build(7, [])).not.toHaveProperty('noAnswers', true);
  });

  it('marks a build with no provider answers even when stored lists still give picks', async () => {
    const seed = book('Seed');
    const listed = book('Listed');
    const store = {
      current: () =>
        Promise.resolve([
          {
            listId: 'npr:2025:sff',
            source: 'npr' as const,
            title: 'NPR Sci-fi',
            lane: 'science_fiction' as const,
            year: 2025,
            publishedAt: null,
            refreshedAt: new Date(),
            url: 'https://apps.npr.org/best-books/',
            books: [{ title: listed.title, authors: listed.authors, seriesName: null, seriesIndex: null }],
            details: [],
          },
        ]),
    };
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockImplementation(({ title }) => Promise.resolve(title === seed.title ? seed : null));
    titles.similarTo.mockResolvedValue([]);
    const withLists = new DiscoverBuilderService(reading, titles, config, awards, store);
    const built = await withLists.build(7, []);
    expect(built).toMatchObject({ state: 'ready', noAnswers: true });
    if (built.state === 'ready') expect(built.picks.length).toBeGreaterThan(0);

    titles.similarTo.mockResolvedValue([book('Suggestion')]);
    expect(await withLists.build(7, [])).not.toHaveProperty('noAnswers', true);
  });

  it('counts two parts of one book that match the same title as one seed', async () => {
    const proper = book('The Final Empire');
    reading.readingRows.mockResolvedValue(['(Part 1 of 2)', '(Part 2 of 2)'].map((part) => row(proper, { title: `${proper.title} ${part}` })));
    titles.matchSeed.mockResolvedValue(proper);
    titles.similarTo.mockResolvedValue([book('Suggestion')]);
    await expect(builder.build(7, [])).resolves.toMatchObject({ picks: [{ votes: [{ position: 0 }] }] });
    expect(titles.similarTo).toHaveBeenCalledTimes(1);
  });

  it('passes a source-wide first-book failure on instead of returning short sections', async () => {
    const seed = book('Seed');
    const otherSeries = { asin: 'B000000103', name: 'Other Series', index: '2' };
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue([
      book('Sequel', { series: [{ ...newSeries, index: '2' }] }),
      book('Other Sequel', { series: [otherSeries] }),
      book('Suggestion'),
    ]);
    const error = new DiscoverSourceError('Catalog unavailable', 'source');
    titles.firstInSeries.mockRejectedValue(error);

    await expect(builder.build(7, [])).rejects.toBe(error);
    expect(titles.firstInSeries).toHaveBeenCalledTimes(2);

    titles.firstInSeries.mockReset().mockRejectedValueOnce(error).mockResolvedValueOnce([]);
    await expect(builder.build(7, [])).resolves.toMatchObject({ state: 'ready', picks: [{ title: { title: 'Suggestion' } }] });
  });

  it('stops first-volume lookups after consecutive source failures across groups', async () => {
    const seed = book('Seed');
    const series = Array.from({ length: 9 }, (_, index) => ({ asin: `B00000020${index}`, name: `Series ${index}`, index: '2' }));
    const unavailable = new DiscoverSourceError('Audible returned HTTP 503', 'source');
    reading.readingRows.mockResolvedValue([row(seed)]);
    titles.matchSeed.mockResolvedValue(seed);
    titles.similarTo.mockResolvedValue(series.map((entry) => book(`${entry.name} sequel`, { series: [entry] })));
    titles.firstInSeries.mockImplementation((asin) =>
      asin === series[3].asin || asin === series[4].asin ? Promise.reject(unavailable) : Promise.resolve([]),
    );

    await expect(builder.build(7, [])).rejects.toBe(unavailable);
    expect(titles.firstInSeries.mock.calls).toEqual(series.slice(0, 8).map(({ asin }) => [asin, domain]));
  });
});

describe('startedAnchors', () => {
  const anchor = (title: string, seriesName: string | null) => ({
    title,
    authors: ['A. Writer'],
    seriesName,
    audibleId: null,
    weight: 1,
    readingNow: false,
    activityAt: 0,
  });
  const row = (title: string, seriesName: string | null, status: 'read' | 'want_to_read') =>
    ({ title, authors: ['A. Writer'], seriesName, status }) as Parameters<typeof startedAnchors>[1][number];

  it('keeps books and series the reader opened, and drops a liked book never started', () => {
    const anchors = [anchor('The Wandering Inn', 'The Wandering Inn'), anchor('Book Two', 'Read Series'), anchor('Lone Book', null)];
    const rows = [
      row('Book One', 'Read Series', 'read'),
      row('Lone Book', null, 'read'),
      row('The Wandering Inn', 'The Wandering Inn', 'want_to_read'),
    ];
    expect(startedAnchors(anchors, rows).map(({ title }) => title)).toEqual(['Book Two', 'Lone Book']);
  });
});
