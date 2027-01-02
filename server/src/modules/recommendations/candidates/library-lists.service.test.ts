import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DAY_MS } from '../discover.constants';
import { HARDCOVER_REVIEWS } from '../feel/reader-reviews';
import type { ReadingRow } from '../pipeline/seed-selection';
import { workKey } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { DiscoverSourceError } from '../providers/discover-source';
import { tasteBooks } from '../tastes/taste-books';
import { memoryCache, readingRow } from '../tastes/testing';
import { selectPool } from '../pipeline/taste-pool';
import { LIBRARY_LISTS, LibraryListsService, listId, type DueList, type SavedLibraryList } from './library-lists.service';
import type { LibraryVolume } from './library-units';
import { AUTHOR, storeTitle as plainTitle } from './testing';

/** Each with a store ID of its own. */
const storeTitle = (title: string, change: Partial<DiscoverTitle> = {}) =>
  plainTitle(title, { asin: `B${createHash('sha256').update(title).digest('hex').slice(0, 9).toUpperCase()}`, ...change });

const NOW = new Date('2026-12-28T12:00:00Z');
const volume = (title: string, change: Partial<LibraryVolume> = {}): LibraryVolume => ({
  title,
  authors: [AUTHOR],
  seriesName: null,
  seriesIndex: null,
  audibleId: null,
  language: 'English',
  ...change,
});
const inSeries = (name: string, index: string) => ({ series: [{ asin: 'B0SERIES00', name, index }] });
const keyOf = (title: string) => workKey({ title, authors: [AUTHOR] });

interface Setup {
  library?: LibraryVolume[];
  rows?: ReadingRow[];
  /** By reader, in place of `rows`. */
  rowsOf?: Record<number, ReadingRow[]>;
  /** What the store finds by the title asked for. */
  matches?: Record<string, DiscoverTitle>;
  /** Lists by the title of the edition. */
  similar?: Record<string, DiscoverTitle[]>;
  first?: DiscoverTitle[];
  readers?: number[];
}

function setup({ library = [], rows = [], rowsOf, matches = {}, similar = {}, first = [], readers = [7] }: Setup = {}) {
  const { memory, cache } = memoryCache();
  const recentSummaries = vi.fn(() => Promise.resolve(readers.map((userId) => ({ userId }))));
  Object.assign(cache, { recentSummaries, likes: () => Promise.resolve([]), dismissals: () => Promise.resolve([]) });
  const every = [...Object.values(matches), ...first];
  const titles = {
    matchTitle: vi.fn(({ title }: { title: string }) => Promise.resolve(matches[title] ?? null)),
    similarTo: vi.fn((asin: string) => Promise.resolve(similar[every.find((title) => title.asin === asin)?.title ?? ''] ?? [])),
    firstInSeries: vi.fn(() => Promise.resolve(first)),
  };
  const asked: unknown[] = [];
  const pages = async function* (access?: unknown) {
    asked.push(access);
    await Promise.resolve();
    yield library;
  };
  const service = new LibraryListsService(
    { pages } as never,
    { readingRows: (userId: number) => Promise.resolve(rowsOf?.[userId] ?? rows) } as never,
    titles,
    cache,
    { getConfig: () => Promise.resolve({ audible: { enabled: true, domain: 'com' } }) } as never,
    { findByIdWithPermissions: () => Promise.resolve({ id: 7, contentFilters: null }) } as never,
    { findAccessibleLibraryIds: () => Promise.resolve([3]) } as never,
  );
  const lookAll = async () => {
    const wanted = await service.wanted(NOW);
    for (const list of wanted) await service.lookUp(list, 'com');
    return wanted;
  };
  const saved = (list: DueList) => memory.get<SavedLibraryList>('feel', LIBRARY_LISTS, list.id);
  const books = tasteBooks(selectPool(rows, [], NOW), rows);
  return { service, titles, memory, saved, lookAll, asked, recentSummaries, books, rows };
}

describe('LibraryListsService', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  afterEach(() => void vi.useRealTimers());

  it('wants a list for every series and book, those with a reading status first', async () => {
    const rows = [readingRow('Read', { authors: [AUTHOR], status: 'read', rating: 5, ratedAt: NOW, finishedAt: NOW })];
    const { service } = setup({ rows, library: [volume('Never opened'), volume('Read')] });
    expect((await service.wanted(NOW)).map(({ unit }) => unit.volumes[0].title)).toEqual(['Read', 'Never opened']);
    expect(await setup({ library: [volume('A')], readers: [] }).service.wanted(NOW)).toEqual([]);
  });

  it('keeps the first volume’s list, and offers the first of a series in place of a later volume', async () => {
    const opener = storeTitle('Opener', inSeries('Tide', '1'));
    const { lookAll, saved, service } = setup({
      library: [volume('Ash 1', { seriesName: 'Ash', seriesIndex: '1' })],
      matches: { 'Ash 1': storeTitle('Ash 1') },
      similar: { 'Ash 1': [storeTitle('Beside'), storeTitle('Tide 3', inSeries('Tide', '3'))] },
      first: [opener],
    });
    const [list] = await lookAll();
    expect(await saved(list)).toMatchObject({
      region: 'com',
      from: { title: 'Ash 1' },
      books: [
        { key: keyOf('Beside'), place: 0 },
        { key: keyOf('Opener'), place: 1 },
      ],
    });
    expect((await service.titlesOf([keyOf('Opener')])).get(keyOf('Opener'))?.asin).toBe(opener.asin);
  });

  it('goes on to a later volume when the first has no match or an empty list', async () => {
    const ash = (index: string) => volume(`Ash ${index}`, { seriesName: 'Ash', seriesIndex: index });
    const { lookAll, saved, titles } = setup({
      library: [ash('1'), ash('2'), ash('3')],
      matches: { 'Ash 2': storeTitle('Ash 2'), 'Ash 3': storeTitle('Ash 3') },
      similar: { 'Ash 3': [storeTitle('Beside')] },
    });
    const [list] = await lookAll();
    expect((await saved(list))?.from?.title).toBe('Ash 3');
    expect(titles.similarTo).toHaveBeenCalledTimes(2);
  });

  it('takes the edition in the reader’s language for a foreign copy, by the title in square brackets', async () => {
    const english = [volume('A'), volume('B')];
    const { lookAll, saved, titles } = setup({
      library: [...english, volume('Der Weg [The Road]', { language: 'German' })],
      matches: { 'Der Weg [The Road]': storeTitle('Der Weg', { language: 'german' }), 'The Road': storeTitle('The Road') },
      similar: { 'Der Weg': [storeTitle('Falsch', { language: 'german' })], 'The Road': [storeTitle('Beside')] },
    });
    const list = (await lookAll()).find(({ unit }) => unit.volumes[0].title.startsWith('Der'))!;
    expect(await saved(list)).toMatchObject({ from: { title: 'The Road' }, books: [{ key: keyOf('Beside') }] });
    expect(titles.matchTitle).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Der Weg [The Road]' }), 'com');
  });

  it('matches again by title when most of the list is in another language', async () => {
    const german = (title: string) => storeTitle(title, { language: 'german' });
    const { lookAll, saved } = setup({
      library: [volume('The Road (Unabridged)')],
      matches: { 'The Road (Unabridged)': storeTitle('Copy'), 'The Road': storeTitle('The Road') },
      similar: { Copy: [german('Eins'), german('Zwei'), storeTitle('Drei')], 'The Road': [storeTitle('Beside')] },
    });
    const [list] = await lookAll();
    expect((await saved(list))?.from?.title).toBe('The Road');
  });

  it('is due without a list, from another store, or after two weeks, and later when there was none', async () => {
    const { service, lookAll } = setup({
      library: [volume('Listed'), volume('Unknown')],
      matches: { Listed: storeTitle('Listed') },
      similar: { Listed: [storeTitle('Beside')] },
    });
    const wanted = await lookAll();
    const due = async (days: number, region = 'com') =>
      (await service.due(wanted, region, NOW.getTime() + days * DAY_MS)).map(({ unit }) => unit.volumes[0].title).sort();
    expect(await due(1)).toEqual([]);
    expect(await due(1, 'de')).toEqual(['Listed', 'Unknown']);
    expect(await due(15)).toEqual(['Listed']);
    expect(await due(31)).toEqual(['Listed', 'Unknown']);
  });

  it('saves nothing when Audible asks for fewer requests', async () => {
    const { service, titles, saved } = setup({
      library: [volume('Listed')],
      matches: { Listed: storeTitle('Listed') },
      similar: { Listed: [storeTitle('Tide 3', inSeries('Tide', '3'))] },
    });
    titles.firstInSeries.mockRejectedValue(new DiscoverSourceError('Too many', 'source', true));
    const [list] = await service.wanted(NOW);
    await expect(service.lookUp(list, 'com')).rejects.toThrow();
    expect(await saved(list)).toBeUndefined();
  });

  it('puts books beside liked ones first, then those on several lists, and in each the ones whose saved reader reviews an AI may read', async () => {
    const good = (title: string) => readingRow(title, { authors: [AUTHOR], status: 'read', rating: 5, ratedAt: NOW, finishedAt: NOW });
    const of = (...titles: string[]) => titles.map((title) => storeTitle(title));
    const { service, lookAll, memory } = setup({
      rows: [good('L1'), good('L2')],
      library: ['L1', 'L2', 'U1', 'U2'].map((title) => volume(title)),
      matches: Object.fromEntries(['L1', 'L2', 'U1', 'U2'].map((title) => [title, storeTitle(title)])),
      similar: {
        L1: of('Once', 'Twice'),
        L2: of('Twice', 'Reviewed'),
        U1: of('Several', 'Single', 'Several reviewed'),
        U2: of('Several', 'Several reviewed'),
      },
    });
    const wanted = await lookAll();
    const saved = (text: string) => ({ reviews: [{ id: '1', text, rating: 5, likes: 0 }] });
    const long = 'A long and thoughtful opinion about the people, the place and the pace of this book.';
    for (const title of ['Reviewed', 'Several reviewed']) await memory.set('feel', HARDCOVER_REVIEWS, keyOf(title), saved(long));
    for (const title of ['Once', 'Several']) await memory.set('feel', HARDCOVER_REVIEWS, keyOf(title), saved('Loved it.'));
    await memory.set('feel', HARDCOVER_REVIEWS, keyOf('Twice'), saved(''));
    const checkPresence = vi.spyOn(memory, 'keysWithAny');
    const found: string[] = [];
    for await (const page of service.worthARecord(wanted)) found.push(...page.map(({ title }) => title.title));
    expect(found).toEqual(['Reviewed', 'Twice', 'Once', 'Several reviewed', 'Several']);
    expect(checkPresence).not.toHaveBeenCalled();
  });

  it('keys the library once for all readers and gives other work a turn between them', async () => {
    const good = (title: string) => readingRow(title, { authors: [AUTHOR], status: 'read', rating: 5, ratedAt: NOW, finishedAt: NOW });
    const events: string[] = [];
    const rowsOf = new Proxy({} as Record<number, ReturnType<typeof good>[]>, {
      get: (_, userId) => {
        events.push(`reader ${String(userId)}`);
        setImmediate(() => events.push('turn'));
        return [good('Read')];
      },
    });
    let asked = 0;
    const listed = volume('Listed', { authors: ['Somebody Else'] });
    const counted = Object.defineProperty({ ...listed }, 'title', { get: () => (asked++, listed.title), enumerable: true });
    const once = setup({ readers: [7], library: [counted], rowsOf: { 7: [good('Read')] } });
    await once.service.plan(NOW);
    const forOne = asked;
    asked = 0;
    const many = setup({ readers: [7, 8, 9], library: [counted], rowsOf });
    await many.service.plan(NOW);
    expect(events.slice(0, 5)).toEqual(['reader 7', 'turn', 'reader 8', 'turn', 'reader 9']);
    expect(forOne).toBeGreaterThan(0);
    expect(asked).toBe(forOne);
  });

  it('takes turns between readers, for their own books, their lists and the books beside them', async () => {
    const good = (title: string) => readingRow(title, { authors: [AUTHOR], status: 'read', rating: 5, ratedAt: NOW, finishedAt: NOW });
    const names = ['A1', 'A2', 'A3', 'B1', 'Both'];
    const { service, lookAll } = setup({
      readers: [7, 8],
      rowsOf: { 7: ['A1', 'A2', 'A3', 'Both'].map(good), 8: ['B1', 'Both'].map(good) },
      library: names.map((title) => volume(title)),
      matches: Object.fromEntries(names.map((title) => [title, storeTitle(title)])),
      similar: Object.fromEntries(names.map((title) => [title, [storeTitle(`Beside ${title}`)]])),
    });
    const { readers, own, lists } = await service.plan(NOW);
    expect(readers).toEqual([7, 8]);
    // They carry library text, so one queued after a switch-off must not be read.
    expect(own.every(({ book }) => book.queuedWhileOn)).toBe(true);
    const first = own.slice(0, 2).flatMap((book) => book.readers);
    expect(new Set(first)).toEqual(new Set([7, 8]));
    expect(own).toHaveLength(names.length);
    expect(own.find(({ book }) => book.title === 'Both')?.readers.sort()).toEqual([7, 8]);
    expect(own.every(({ book }) => book.own)).toBe(true);
    expect(new Set(lists.slice(0, 2).flatMap(({ likedBy }) => likedBy))).toEqual(new Set([7, 8]));
    expect(lists.find(({ unit }) => unit.volumes[0].title === 'Both')?.likedBy.sort()).toEqual([7, 8]);
    await lookAll();
    const found: string[] = [];
    for await (const page of service.worthARecord(lists)) found.push(...page.map(({ title }) => title.title));
    expect(found.indexOf('Beside B1')).toBeLessThan(3);
    expect(found).toHaveLength(names.length);
  });

  it('gives a reader the saved lists of what they may open, and asks Audible for nothing', async () => {
    const { service, lookAll, titles, asked, books, rows } = setup({
      library: [volume('Listed'), volume('Unknown')],
      matches: { Listed: storeTitle('Listed') },
      similar: { Listed: [storeTitle('Beside')] },
    });
    await lookAll();
    titles.matchTitle.mockClear();
    const lists = await service.forReader(7, rows, [], books);
    expect(lists.map(({ from, books }) => [from.title, books.length])).toEqual([['Listed', 1]]);
    expect(asked.at(-1)).toEqual({ libraryIds: [3], contentFilters: null });
    expect(titles.matchTitle).not.toHaveBeenCalled();
    expect(listId(lists[0].unit, 'en')).not.toBe(listId(lists[0].unit, 'de'));
  });
});
