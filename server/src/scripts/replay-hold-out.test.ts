import { describe, expect, it, vi } from 'vitest';

import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';
import type { TasteBook } from '../modules/recommendations/tastes/taste-books';
import type { SavedTaste } from '../modules/recommendations/tastes/taste-identity';
import { readingRow, record } from '../modules/recommendations/tastes/testing';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import { assertReplayDatabase, replayPoolConfig } from './replay-database';
import { heldOutSeries, isHidden, rated, readerBefore, tasteOf, tastesBefore } from './replay-folds';
import { liveAudible, onlyAudible } from './replay-lookups';
import { isNamed, pairChecks, placeSummary, readChecks, readKind, rowChecks, type ShownBook } from './replay-measures';
import { SavedAnswers } from './replay-saved';
import { offlineAudible } from './replay-ways';

const day = (text: string) => new Date(`${text}T00:00:00Z`);

function liked(title: string, change: Partial<TasteBook> = {}): TasteBook {
  const work = { title, authors: ['A Writer'] };
  return { ...work, key: workKey(work), seriesName: null, audibleId: null, verdict: 1, weight: 1, volumes: 1, top: false, row: null, ...change };
}

function taste(name: string, core: TasteBook[], also: TasteBook[] = []): SavedTaste {
  const near = (books: TasteBook[]) =>
    books.map(({ key, title, authors, seriesName, audibleId }) => ({ key, title, authors, seriesName, audibleId, nearness: 1 }));
  return { id: name, name, shares: '', strength: 1, core: near(core), also: near(also), hidden: false, namedFor: [] };
}

describe('replay database guard', () => {
  it.each([
    'postgres://user:secret@localhost:5432/bookorbit',
    'postgres://user:secret@localhost:5433/bookorbit_discover_replay',
    'postgres://user:secret@db.example.com:5432/bookorbit_discover_replay',
    'postgres://user:secret@localhost:5432/bookorbit_discover_replay?host=db.example.com',
    'postgres://user:secret@localhost/bookorbit_discover_replay',
  ])('refuses %s without naming the login', (url) => {
    expect(() => replayPoolConfig(url)).toThrow(/^This script reads only the test copy: bookorbit_discover_replay on localhost:5432\.$/);
  });

  it('reads the test copy only', async () => {
    const config = replayPoolConfig('postgres://user:secret@localhost:5432/bookorbit_discover_replay');
    expect(config.options).toBe('-c default_transaction_read_only=on');
    const answer = (name: string, read_only: string) => ({ query: vi.fn().mockResolvedValue({ rows: [{ name, read_only }] }) }) as never;
    await expect(assertReplayDatabase(answer('bookorbit_discover_replay', 'on'))).resolves.toBeUndefined();
    await expect(assertReplayDatabase(answer('bookorbit_discover_replay', 'off'))).rejects.toThrow();
    await expect(assertReplayDatabase(answer('bookorbit', 'on'))).rejects.toThrow();
  });
});

describe('a rating for one run', () => {
  const rows = [readingRow('Road 1: A Long Title', { rating: 2, enjoyment: 3 }), readingRow('Road 1'), readingRow('Other')];

  it('goes to the book of that name alone, and leaves the saved rows as they are', () => {
    expect(rated(rows, 'road 1=10').map(({ rating }) => rating)).toEqual([2, 5, null]);
    expect(rated(rows, 'Road 1: a=9')[0]).toMatchObject({ rating: 4.5, enjoyment: null });
    expect(rows.map(({ rating }) => rating)).toEqual([2, null, null]);
    for (const wrong of ['Nowhere=10', 'Road 1=11', 'Road 1']) expect(() => rated(rows, wrong)).toThrow();
  });
});

describe('hidden series', () => {
  const series = { seriesName: 'The Long Road' };
  const rows = [
    readingRow('Road 1', { ...series, startedAt: day('2026-03-01'), finishedAt: day('2026-03-09') }),
    readingRow('Road 2', { ...series, firstSessionAt: day('2026-05-01') }),
    readingRow('Early', { startedAt: day('2026-01-01'), finishedAt: day('2026-01-05'), ratedAt: day('2026-06-01'), rating: 5 }),
    readingRow('Slow', { startedAt: day('2026-02-01'), finishedAt: day('2026-04-01') }),
    readingRow('Later', { finishedAt: day('2026-04-02') }),
    readingRow('Undated', { rating: 4 }),
  ];
  const books = [liked('Road 1', series), liked('Early'), liked('Later'), liked('Undated'), liked('Slow', { verdict: -1 })];

  it('takes each liked series once, by its first start, newest first', () => {
    const { held, undated } = heldOutSeries(books, rows, 2);
    expect(held.map(({ book, startedAt }) => [book.title, startedAt])).toEqual([
      ['Later', day('2026-04-02')],
      ['Road 1', day('2026-03-01')],
    ]);
    expect(undated).toBe(1);
  });

  it('leaves the reader as they were when they began it', () => {
    const hidden = heldOutSeries(books, rows, 5).held.find(({ book }) => book.title === 'Road 1')!;
    const like = (title: string, at: string, seriesName: string | null = null) => ({
      title,
      authors: ['A Writer'],
      workKey: title,
      seriesName,
      audibleId: null,
      createdAt: day(at),
    });
    const before = readerBefore(
      {
        rows,
        liked: [like('Old', '2026-02-01'), like('New', '2026-03-02'), like('Road 3', '2026-02-01', 'The Long Road')],
        dismissed: [],
        requests: [],
      },
      hidden,
    );
    expect(before.rows.map(({ title }) => title)).toEqual(['Early']);
    expect(before.rows[0]).toMatchObject({ rating: null, ratedAt: null });
    expect(before.liked.map(({ title }) => title)).toEqual(['Old']);
    expect(isHidden(hidden, { title: 'Road 1', authors: ['A Writer'] })).toBe(true);
    expect(isHidden(hidden, { title: 'Another', authors: ['A Writer'], seriesName: 'Long Road' })).toBe(true);
  });

  it('takes the hidden and later books out of the saved tastes', () => {
    const [road, early, later] = [liked('Road 1', series), liked('Early'), liked('Later')];
    const saved = {
      tastes: [taste('One', [road, early], [later]), taste('Two', [later])],
      alone: [later],
      unknown: [],
      judged: [road.key, early.key],
      builtAt: day('2026-06-01'),
    };
    const left = tastesBefore(saved, { rows: [readingRow('Early')], liked: [] })!;
    expect(left.tastes.map(({ name, core, also }) => [name, core.map(({ title }) => title), also])).toEqual([['One', ['Early'], []]]);
    expect(left.alone).toEqual([]);
    expect(left.judged).toEqual([early.key]);
    expect(tasteOf(saved.tastes, later)?.name).toBe('Two');
  });
});

describe('replay measures', () => {
  it('counts a series without a place as last', () => {
    expect(placeSummary([1, 40, null, null])).toEqual({ series: 4, placed: 2, middle: null, top20: 0.25, top50: 0.5, meanReciprocal: 1.025 / 4 });
    expect(placeSummary([4, 30, null]).middle).toBe(30);
    expect(placeSummary([])).toMatchObject({ series: 0, middle: null, meanReciprocal: 0 });
  });

  const checks = readChecks({
    names: { Cradle: ['Unsouled'] },
    together: [['Cradle', 'Farm']],
    apart: [['Cradle', 'Space']],
    inNoRow: ['Dissonance'],
    periodPieceGenres: ['Historical Fiction'],
  });

  it('refuses a checks file of another shape', () => {
    expect(() => readChecks({ together: [['One']] })).toThrow('checks file');
  });

  it('knows a book by its whole title or series only', () => {
    expect(isNamed({ title: 'Dissonance: A Novel' }, ['Dissonance'])).toBe(true);
    expect(isNamed({ title: 'Cognitive Dissonance' }, ['Dissonance'])).toBe(false);
    expect(isNamed({ title: 'Blackflame', seriesName: 'Cradle Series' }, ['Cradle'])).toBe(true);
  });

  it('checks which books share a taste', () => {
    const [cradle, farm, space] = [liked('Unsouled'), liked('Farm'), liked('Space')];
    const shared = pairChecks(checks, [taste('One', [cradle], [farm]), taste('Two', [space])]);
    expect(shared.map(({ pass }) => pass)).toEqual([true, true]);
    expect(pairChecks(checks, [taste('One', [cradle, space])]).map(({ pass }) => pass)).toEqual([false, false]);
    expect(pairChecks(checks, [])[1]).toMatchObject({ pass: true, detail: expect.stringContaining('nothing to compare') as string });
  });

  const store = (...genres: string[][]) => ({ title: 'A Book', subtitle: null, description: null, series: [], genres }) as unknown as DiscoverTitle;
  const shown = (row: string, change: Partial<ShownBook> = {}): ShownBook => ({
    row,
    rowTitle: row,
    title: 'A Book',
    seriesName: null,
    won: false,
    store: store(),
    record: null,
    fits: true,
    ...change,
  });
  const ids = { tastePrefix: 'taste:', highly: 'highly', outside: 'outside' };

  it('names the books that fail a row check', () => {
    const past = store(['Literature & Fiction', 'Historical Fiction']);
    const failed = (books: ShownBook[]) => rowChecks(checks, books, ids).flatMap(({ pass, detail }) => (pass ? [] : [detail]));
    expect(failed([shown('taste:1'), shown('highly'), shown('outside', { fits: false }), shown('taste:1', { store: past })])).toEqual([]);
    expect(
      failed([
        shown('for_you', { title: 'Dissonance' }),
        shown('outside', { title: 'Fits' }),
        shown('highly', { title: 'Unfit', fits: false }),
        shown('taste:1', { title: 'Old Days', store: past, won: true }),
      ]),
    ).toEqual(['Dissonance (for_you)', 'Fits (outside)', 'Unfit (highly)', 'Old Days (taste:1)']);
  });

  it('tells the kinds of book the reader reads', () => {
    const kind = (genres: string[][], change: Partial<ShownBook> = {}) => readKind(shown('row', { store: store(...genres), ...change }));
    expect(kind([['Science Fiction & Fantasy', 'Fantasy']])).toBe('read');
    expect(kind([['Mystery, Thriller & Suspense', 'Mystery', 'Cozy']])).toBe('unread');
    expect(
      kind([
        ['Mystery, Thriller & Suspense', 'Thriller & Suspense'],
        ['Literature & Fiction', 'Genre Fiction'],
      ]),
    ).toBe('read');
    expect(kind([['Romance', 'Contemporary']], { record: record(['Funny'], [], { subgenres: ['paranormal fantasy'] }) })).toBe('read');
    expect(kind([['History', 'Europe']], { fits: false })).toBe('unread');
    expect(kind([['History', 'Europe']], { fits: true })).toBe('read');
    expect(kind([])).toBe('unknown');
  });
});

describe('saved answers', () => {
  it('gives every read its own copy and saves nothing', async () => {
    const answers = new SavedAnswers();
    for (const key of ['b', 'a', 'c']) answers.add('feel', 'v1', key, JSON.stringify({ key }));
    const [first, second] = [await answers.get('feel', 'v1', 'a'), await answers.get('feel', 'v1', 'a')];
    expect(first).toEqual({ key: 'a' });
    expect(first).not.toBe(second);
    await answers.set();
    expect(await answers.countKeys('feel', 'v1')).toBe(3);
    expect(await answers.keysAfter('feel', 'v1', 'a', 5)).toEqual(['b', 'c']);
    expect(await answers.getMany('feel', 'v1', ['a', 'none'])).toEqual(new Map([['a', { key: 'a' }]]));
  });

  it('counts each lookup that is not saved once', async () => {
    const { client, missed } = offlineAudible();
    expect(await client.similar('B001', 'com')).toEqual([]);
    await client.similar('B001', 'com');
    await client.products(['B001', 'B002'], 'com');
    expect(missed()).toEqual({ similar: 1, products: 2 });
  });
});

describe('lookups asked of Audible', () => {
  const none = () => ({
    products: vi.fn(() => Promise.resolve([])),
    search: vi.fn(() => Promise.resolve([])),
    similar: vi.fn((): Promise<never[]> => Promise.resolve([])),
    seriesBooks: vi.fn(() => Promise.resolve([])),
  });

  it('lets only requests to the catalog out', async () => {
    const send = vi.fn(() => Promise.resolve(new Response('{}')));
    const guarded = onlyAudible(send);
    await guarded(new URL('https://api.audible.co.uk/1.0/catalog/products'));
    expect(send).toHaveBeenCalledOnce();
    for (const url of ['https://example.com/', 'http://api.audible.com/', 'https://api.audible.com.example.org/x1'])
      await expect(guarded(url)).rejects.toThrow('only ask Audible');
    expect(send).toHaveBeenCalledOnce();
  });

  it('asks once for what two builds want at the same time', async () => {
    const client = none();
    const { client: live, asked, check } = liveAudible(client);
    await Promise.all([live.similar('B001', 'com'), live.similar('B001', 'com'), live.search('A', 'B', 'com')]);
    expect(client.similar).toHaveBeenCalledOnce();
    expect(asked()).toEqual({ similar: 1, search: 1 });
    expect(check).not.toThrow();
  });

  it('asks for nothing more once Audible refuses, but goes on after a failed lookup', async () => {
    const client = none();
    const { client: live, check } = liveAudible(client);
    client.similar.mockRejectedValueOnce(new DiscoverSourceError('gone', 'lookup', false, 404));
    await expect(live.similar('B001', 'com')).rejects.toThrow('gone');
    expect(check).not.toThrow();
    client.similar.mockRejectedValueOnce(new DiscoverSourceError('HTTP 429', 'source', true));
    await expect(live.similar('B002', 'com')).rejects.toThrow('429');
    await expect(live.products(['B003'], 'com')).rejects.toThrow('429');
    expect(client.products).not.toHaveBeenCalled();
    expect(check).toThrow('Audible refused a lookup');
  });
});
