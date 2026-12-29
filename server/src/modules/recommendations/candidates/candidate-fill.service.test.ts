import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DAY_MS, DISCOVER_RETRY_MS, PASS_GAP_MS } from '../discover.constants';
import type { QueuedFeelBook } from '../feel/feel.service';
import type { BookRecord } from '../pipeline/book-record';
import { workKey, type WorkRef } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { DiscoverSourceError } from '../providers/discover-source';
import { BookVectorsService } from '../tastes/book-vectors.service';
import { TASTE_SETTINGS_KEY } from '../tastes/taste-settings.service';
import { chooseModel, TEST_MODEL, memoryCache, record, tasteSettings, textVector } from '../tastes/testing';
import { CandidateFillService, IDLE_GAP_MS, LISTS_PER_PASS, QUEUED_PER_PASS, TITLES_PER_PASS, VECTORS_PER_PASS } from './candidate-fill.service';
import type { DueList, OwnBook } from './library-lists.service';
import { CANDIDATE_TITLES, CandidateTitles, type SavedCandidate } from './candidate-titles.service';
import { AUTHOR, awardYear, storeTitle } from './testing';

vi.mock('node:timers/promises', async (original) => ({ ...(await original()), setTimeout: () => Promise.resolve() }));

interface Options {
  model: boolean;
  audible: boolean;
  /** Whether an admin set the AI up, and whether it takes calls now. */
  ai: boolean;
  ready: boolean;
  budget: boolean;
  library: object;
  readyBuilds: object;
}

const NOW = new Date('2026-12-28T12:00:00Z').getTime();
const keyOf = (title: string) => workKey({ title, authors: [AUTHOR] });

const DEFAULTS = { model: true, audible: true, ai: true, ready: true, budget: true };

async function setup(titles: string[], options: Partial<Options> = {}) {
  const { model, audible, library, readyBuilds, ...state } = { ...DEFAULTS, ...options };
  const { memory, cache } = memoryCache();
  if (model) await chooseModel(memory);
  let audibleRestsUntil = 0;
  const claimLease = vi.fn((...[, , key, now, until]: [string, string, string, Date, Date]) => {
    if (key === 'candidates') return Promise.resolve(true);
    if (audibleRestsUntil > now.getTime()) return Promise.resolve(false);
    audibleRestsUntil = until.getTime();
    return Promise.resolve(true);
  });
  const releaseLease = vi.fn((...lease: [string, string, string, Date, Date]) => (void lease, Promise.resolve()));
  Object.assign(cache, { claimLease, releaseLease });
  const records = new Map<string, BookRecord>();
  const retried = new Set<string>();
  const feel = {
    aiOn: () => Promise.resolve(state.ai),
    aiReady: () => Promise.resolve(state.ready && state.budget),
    budgetLeft: () => Promise.resolve(state.budget),
    takeProgress: () => ({ hardcover: 3, records: 2, answers: 1 }),
    records: (works: WorkRef[]) =>
      Promise.resolve(new Map(works.flatMap((work) => (records.has(workKey(work)) ? [[workKey(work), records.get(workKey(work))!] as const] : [])))),
    candidatesDue: (works: WorkRef[]) => Promise.resolve(new Set(works.map(workKey).filter((key) => !records.has(key) || retried.has(key)))),
    queue: vi.fn((books: QueuedFeelBook[], options?: { last?: boolean; behindOwn?: boolean }) => (void options, Promise.resolve(books.length))),
  };
  const settings = tasteSettings(cache);
  const embed = vi.fn((texts: string[]) => Promise.resolve(texts.map((text) => textVector(text, 16))));
  const vectors = new BookVectorsService(cache, { embed } as never, settings);
  const catalog = vi.fn(() => Promise.resolve([awardYear('hugo', 2026, titles)]));
  const candidates = new CandidateTitles(
    { latestCatalog: catalog, historyCatalog: () => Promise.resolve([]) } as never,
    { browse: () => Promise.resolve([]) } as never,
    cache,
    feel as never,
  );
  const store = {
    matchTitle: vi.fn((work: WorkRef, domain: string): Promise<DiscoverTitle | null> => (void domain, Promise.resolve(storeTitle(work.title)))),
    firstInSeries: vi.fn((asin: string): Promise<DiscoverTitle[]> => (void asin, Promise.resolve([]))),
  };
  const config = { audible: { enabled: audible, domain: 'com' } };
  const restarted = () =>
    new CandidateFillService(
      candidates,
      store as never,
      feel as never,
      vectors,
      settings,
      { getConfig: () => Promise.resolve(config) } as never,
      cache,
      library as never,
      readyBuilds as never,
    );
  const fill = restarted();
  const saved = (title: string) => memory.get<SavedCandidate>('feel', CANDIDATE_TITLES, keyOf(title));
  const gap = () => {
    const [, , , , next] = releaseLease.mock.calls.at(-1)!;
    return next.getTime() - Date.now();
  };
  const passes = () => claimLease.mock.calls.filter(([, , key]) => key === 'candidates').length;
  return {
    memory,
    fill,
    restarted,
    state,
    passes,
    store,
    feel,
    records,
    retried,
    embed,
    saved,
    gap,
    claimLease,
    releaseLease,
    catalog,
    config,
    vectors,
  };
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `Book ${i}x`);

describe('CandidateFillService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    for (const level of ['debug', 'log', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for nothing while the engine is off, though a model is chosen, and starts at the next tick once on', async () => {
    const { fill, store, feel, embed, gap, memory } = await setup(['A', 'B'], { model: false });
    await memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL });
    await fill.turn();
    expect(store.matchTitle).not.toHaveBeenCalled();
    expect(feel.queue).not.toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
    expect(gap()).toBeLessThanOrEqual(0);
  });

  it('stops before the next book or request when switched off during a pass', async () => {
    const { fill, store, embed, memory } = await setup(numbered(5));
    const off = () => memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL });
    store.matchTitle.mockImplementation(async ({ title }) => {
      await off();
      return storeTitle(title);
    });
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledOnce();
    expect(embed).not.toHaveBeenCalled();
  });

  it('looks up a small number of titles a pass and goes on with the rest in the next', async () => {
    const { fill, store, gap } = await setup(numbered(TITLES_PER_PASS + 3));
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(TITLES_PER_PASS);
    expect(gap()).toBe(PASS_GAP_MS);
    await fill.turn();
    expect(new Set(store.matchTitle.mock.calls.map(([{ title }]) => title)).size).toBe(TITLES_PER_PASS + 3);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(TITLES_PER_PASS + 3);
  });

  it('queues books without a record last, as nobody’s own, under the title their record is looked up by', async () => {
    const { fill, store, feel, records } = await setup(['Listed Name', 'Known']);
    store.matchTitle.mockImplementation(({ title }) => Promise.resolve(storeTitle(title === 'Known' ? title : 'Store Name', { asin: 'B00000000A' })));
    records.set(keyOf('Known'), record(['fine']));
    await fill.turn();
    await fill.turn();
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith(
      [
        {
          title: 'Store Name',
          authors: [AUTHOR],
          description: 'Blurb of Store Name',
          genres: ['Fantasy', 'Epic'],
          audibleId: 'B00000000A',
          candidate: true,
          queuedWhileOn: true,
        },
      ],
      { last: true },
    );
    records.set(keyOf('Store Name'), record(['fine']));
    await fill.turn();
    expect(feel.queue).toHaveBeenCalledOnce();
  });

  it('offers a book known by its blurb again once its reviews may be asked for again', async () => {
    const { fill, feel, records, retried } = await setup(['Blurbed']);
    records.set(keyOf('Blurbed'), record(['fine'], [], { known: 'blurb' }));
    await fill.turn();
    await fill.turn();
    expect(feel.queue).not.toHaveBeenCalled();
    retried.add(keyOf('Blurbed'));
    await fill.turn();
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ title: 'Blurbed', candidate: true })], { last: true });
  });

  it('keeps a limited number waiting, passing over those the queue does not take', async () => {
    const count = QUEUED_PER_PASS + 60;
    const { fill, feel } = await setup(numbered(count));
    for (let i = 0; i < Math.ceil(count / TITLES_PER_PASS); i++) await fill.turn();
    feel.queue.mockClear();
    await fill.turn();
    expect(feel.queue.mock.calls.map(([books]) => books.length)).toEqual([QUEUED_PER_PASS]);
    feel.queue.mockClear();
    feel.queue.mockResolvedValueOnce(0);
    await fill.turn();
    expect(feel.queue.mock.calls.map(([books]) => books.length)).toEqual([QUEUED_PER_PASS, 60]);
  });

  it('saves vectors for books that have a record and none, some a pass, and then rests longer', async () => {
    const titles = numbered(VECTORS_PER_PASS + 20);
    const { fill, records, embed, gap } = await setup(titles);
    for (const title of titles) records.set(keyOf(title), record([`praise of ${title}`]));
    for (let i = 0; i < 5; i++) await fill.turn();
    embed.mockClear();
    await fill.turn();
    expect(embed).not.toHaveBeenCalled();
    expect(gap()).toBe(IDLE_GAP_MS);
    for (const title of titles) records.set(keyOf(title), record([`new praise of ${title}`]));
    await fill.turn();
    expect(embed.mock.calls.flatMap(([texts]) => texts)).toHaveLength(VECTORS_PER_PASS * 2);
    expect(gap()).toBe(PASS_GAP_MS);
  });

  it('offers the first of a series for a later volume, by its most rated edition', async () => {
    const { fill, store, saved } = await setup(['Second', 'Lost', 'First']);
    const series = (index: string, asin: string | null = 'B00000000S') => ({ series: [{ asin, name: 'Ash', index }] });
    store.matchTitle.mockImplementation(({ title }) =>
      Promise.resolve(storeTitle(title, title === 'Second' ? series('2') : title === 'Lost' ? series('3', null) : series('1'))),
    );
    store.firstInSeries.mockResolvedValue([
      storeTitle('Ash One (Dramatized Adaptation)', { ratingCount: 900 }),
      storeTitle('Ash One, a rare edition', { ratingCount: 5 }),
      storeTitle('Ash One', { ratingCount: 500 }),
    ]);
    await fill.turn();
    expect((await saved('Second'))?.title?.title).toBe('Ash One');
    expect((await saved('First'))?.title?.title).toBe('First');
    expect((await saved('Lost'))?.title).toBeNull();
    expect(store.firstInSeries).toHaveBeenCalledExactlyOnceWith('B00000000S', expect.any(String));
  });

  it('asks again for a book Audible lacks after 30 days, and for every book after a change of store', async () => {
    const { fill, store, saved, config } = await setup(['Missing', 'Adult', 'Found']);
    store.matchTitle.mockImplementation(({ title }) => Promise.resolve(title === 'Missing' ? null : storeTitle(title, { adult: title === 'Adult' })));
    const asked = async () => {
      store.matchTitle.mockClear();
      await fill.turn();
      return store.matchTitle.mock.calls.map(([{ title }]) => title).sort();
    };
    expect(await asked()).toHaveLength(3);
    expect(await saved('Missing')).toMatchObject({ title: null, checkedAt: NOW });
    vi.setSystemTime(NOW + 29 * DAY_MS);
    expect(await asked()).toEqual([]);
    vi.setSystemTime(NOW + 30 * DAY_MS);
    expect(await asked()).toEqual(['Adult', 'Missing']);
    config.audible.domain = 'co.uk';
    expect(await asked()).toHaveLength(3);
  });

  it('saves nothing for a failed lookup, and tries that book again a day later', async () => {
    const { fill, store, saved } = await setup(['Broken', 'Fine']);
    store.matchTitle.mockImplementation(({ title }) =>
      title === 'Broken' ? Promise.reject(new DiscoverSourceError('Audible said "no"', 'lookup')) : Promise.resolve(storeTitle(title)),
    );
    await fill.turn();
    expect(await saved('Broken')).toBeUndefined();
    expect(await saved('Fine')).toBeDefined();
    expect(vi.mocked(Logger.prototype.warn)).toHaveBeenCalledWith(
      expect.stringMatching(/^\[discover\.candidates\] \[fail\] .*error="Audible said \\"no\\""/),
    );
    store.matchTitle.mockClear();
    await fill.turn();
    expect(store.matchTitle).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + DAY_MS);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledOnce();
  });

  it.each([
    ['Audible is down for it', new DiscoverSourceError('down', 'source')],
    ['of anything else', new Error('odd answer')],
  ])('sets one book aside for a day when %s, and goes on', async (_, error) => {
    const { fill, store, saved, gap } = await setup(numbered(3));
    store.matchTitle.mockRejectedValueOnce(error);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(3);
    expect(await saved('Book 0x')).toBeUndefined();
    expect(await saved('Book 2x')).toBeDefined();
    expect(gap()).toBe(PASS_GAP_MS);
    store.matchTitle.mockClear();
    await fill.turn();
    expect(store.matchTitle).not.toHaveBeenCalled();
    vi.setSystemTime(NOW + DAY_MS);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledOnce();
  });

  it('leaves Audible alone for an hour after five failures in a row, not after five in all', async () => {
    const { fill, store, gap } = await setup(numbered(20));
    const down = new DiscoverSourceError('down', 'source');
    for (let i = 0; i < 4; i++) store.matchTitle.mockRejectedValueOnce(down);
    store.matchTitle.mockResolvedValueOnce(storeTitle('Book 4x')).mockRejectedValue(down);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(10);
    expect(gap()).toBe(PASS_GAP_MS);
    vi.setSystemTime(NOW + DISCOVER_RETRY_MS - 1);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(10);
    vi.setSystemTime(NOW + DISCOVER_RETRY_MS);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(15);
  });

  it('stops its lookups at once when Audible asks for fewer requests, blames no book for it, and goes on with the rest', async () => {
    const { fill, store, feel, gap } = await setup(numbered(5));
    store.matchTitle.mockResolvedValueOnce(storeTitle('Book 0x')).mockRejectedValueOnce(new DiscoverSourceError('slow down', 'source', true));
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(2);
    expect(gap()).toBe(PASS_GAP_MS);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(2);
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ title: 'Book 0x' })], { last: true });
    vi.setSystemTime(NOW + DISCOVER_RETRY_MS);
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledTimes(6);
  });

  it.each([
    ['no matching model is chosen', { model: false }],
    ['Discover is off', { audible: false }],
    ['the AI is off', { ai: false }],
  ])('does nothing while %s', async (_, options) => {
    const { fill, catalog, releaseLease } = await setup(['Book'], options);
    await fill.turn();
    expect(catalog).not.toHaveBeenCalled();
    expect(releaseLease).toHaveBeenCalledOnce();
  });

  it('runs one pass at a time, in this process and among others', async () => {
    const { fill, claimLease, catalog, passes } = await setup(['Book']);
    await Promise.all([fill.turn(), fill.turn()]);
    expect(passes()).toBe(1);
    claimLease.mockResolvedValueOnce(false);
    await fill.turn();
    expect(catalog).toHaveBeenCalledOnce();
  });

  it('gives the lease back after an unexpected failure, and never throws', async () => {
    const { fill, catalog, releaseLease, gap } = await setup(['Book']);
    catalog.mockRejectedValueOnce(new Error('no database'));
    await fill.turn();
    expect(releaseLease).toHaveBeenCalledOnce();
    expect(gap()).toBe(PASS_GAP_MS);
    expect(vi.mocked(Logger.prototype.warn)).toHaveBeenCalledWith(expect.stringContaining('operation=pass'));
  });

  it('asks for some library lists a pass, and queues the books on them before award books, reviewed ones first', async () => {
    const lists = Array.from(
      { length: LISTS_PER_PASS + 5 },
      (_, i) => ({ id: `list ${i}`, likedBy: i < 3 ? [7] : [] }) as Partial<DueList> as DueList,
    );
    const done = new Set<string>();
    const lookUp = vi.fn(({ id }: DueList) => Promise.resolve(!!done.add(id)));
    const library = {
      plan: () => Promise.resolve({ readers: [7], own: [], lists }),
      due: (wanted: DueList[]) => Promise.resolve(wanted.filter(({ id }) => !done.has(id))),
      lookUp,
      worthARecord: async function* () {
        yield await Promise.resolve(['Beside'].map((title) => ({ work: { title, authors: [AUTHOR] }, title: storeTitle(title) })));
      },
      reviewedFirst: (keys: string[]) => Promise.resolve([...keys].sort((a) => (a === keyOf('Reviewed') ? -1 : 1))),
    };
    const { fill, feel, gap } = await setup(['Award', 'Reviewed'], { library });
    await fill.turn();
    expect(lookUp).toHaveBeenCalledTimes(LISTS_PER_PASS);
    feel.queue.mockClear();
    await fill.turn();
    expect(feel.queue.mock.calls.flatMap(([books]) => books.map(({ title }) => title))).toEqual(['Beside', 'Reviewed', 'Award']);
    expect(lookUp).toHaveBeenCalledTimes(lists.length);
    done.clear();
    lookUp.mockRejectedValueOnce(new DiscoverSourceError('slow down', 'source', true));
    feel.queue.mockClear();
    await fill.turn();
    expect(lookUp).toHaveBeenCalledTimes(lists.length + 1);
    expect(feel.queue).toHaveBeenCalled();
    expect(gap()).toBe(PASS_GAP_MS);
  });

  it('stops at shutdown and frees the lease at once', async () => {
    const { fill, store, releaseLease, feel, passes } = await setup(numbered(5));
    store.matchTitle.mockImplementationOnce(async ({ title }) => {
      await fill.onModuleDestroy();
      return storeTitle(title);
    });
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledOnce();
    expect(feel.queue).not.toHaveBeenCalled();
    expect(releaseLease).toHaveBeenCalledOnce();
    expect(releaseLease.mock.calls[0][4].getTime()).toBe(NOW);
    await fill.turn();
    expect(passes()).toBe(1);
  });

  const ownBook = (title: string, readers = [7]): OwnBook => ({
    book: { title, authors: [AUTHOR], description: null, genres: [], audibleId: null, own: true },
    seriesName: null,
    readers,
  });
  const libraryOf = (own: OwnBook[], beside: string[] = []) => ({
    plan: () => Promise.resolve({ readers: [7, 8], own, lists: [] }),
    due: () => Promise.resolve([]),
    worthARecord: async function* () {
      yield await Promise.resolve(beside.map((title) => ({ work: { title, authors: [AUTHOR] }, title: storeTitle(title) })));
    },
    reviewedFirst: (keys: string[]) => Promise.resolve(keys),
  });

  it('queues the readers’ own books first, behind own books that wait, and never again as candidates', async () => {
    const { fill, feel, records } = await setup([], { library: libraryOf([ownBook('Mine'), ownBook('Done')], ['Mine', 'Beside']) });
    records.set(keyOf('Done'), record(['fine'], [], { answers: undefined }));
    await fill.turn();
    const queued = feel.queue.mock.calls.map(([books, options]) => [books.map(({ title }) => title), options]);
    expect(queued[0]).toEqual([expect.arrayContaining(['Mine']), { behindOwn: true }]);
    expect(queued[1]).toEqual([['Beside'], { last: true }]);
  });

  it('goes on with titles, lists and queueing while the budget is spent, and saves vectors once there is room', async () => {
    const { fill, state, store, feel, records, embed, gap } = await setup(['New'], {
      budget: false,
      library: libraryOf([ownBook('Mine')], ['Beside']),
    });
    records.set(keyOf('Beside'), record(['praise']));
    await fill.turn();
    expect(store.matchTitle).toHaveBeenCalledOnce();
    expect(feel.queue).toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
    expect(gap()).toBe(PASS_GAP_MS);
    state.budget = true;
    await fill.turn();
    expect(embed).toHaveBeenCalled();
  });

  it('saves vectors while the day’s calls are spent, as they are not among them', async () => {
    const { fill, records, embed } = await setup([], { ready: false, library: libraryOf([], ['Beside']) });
    records.set(keyOf('Beside'), record(['praise']));
    await fill.turn();
    expect(embed).toHaveBeenCalled();
  });

  it('tells what became ready, once, by whose book it is', async () => {
    const add = vi.fn(() => Promise.resolve(0));
    const library = libraryOf([ownBook('Mine'), ownBook('Shared', [7, 8])], ['Beside']);
    const { fill, records } = await setup([], { library, readyBuilds: { add } });
    for (const title of ['Mine', 'Shared', 'Beside']) records.set(keyOf(title), record([`praise of ${title}`]));
    await fill.turn();
    expect(add).toHaveBeenCalledExactlyOnceWith(
      [7, 8],
      new Map([
        [7, 2],
        [8, 1],
      ]),
      1,
      NOW,
    );
    await fill.turn();
    expect(add).toHaveBeenCalledOnce();
  });

  it('goes on from what is saved after a restart, and asks for nothing twice', async () => {
    const first = await setup(numbered(TITLES_PER_PASS + 3));
    await first.fill.turn();
    const again = first.restarted();
    await again.turn();
    await again.turn();
    expect(first.store.matchTitle).toHaveBeenCalledTimes(TITLES_PER_PASS + 3);
  });

  it('logs one line with what each step did and what is left', async () => {
    const { fill } = await setup(numbered(TITLES_PER_PASS + 3), { library: libraryOf([ownBook('Mine')], ['Beside']) });
    await fill.turn();
    const lines = vi
      .mocked(Logger.prototype.log)
      .mock.calls.map(([line]) => String(line))
      .filter((line) => line.startsWith('[discover.candidates]'));
    expect(lines).toEqual([
      '[discover.candidates] [end] durationMs=0 readers=2 own=1 candidates=43 lists=0 listsEmpty=0 listsLeft=0 titles=40 titlesMissing=0 titlesLeft=3 ' +
        'failed=0 hardcover=3 queuedOwn=1 queued=1 records=2 recordsLeft=2 answers=1 answersLeft=0 vectors=0 vectorsLeft=0 builds=0 ai=ready audible=ok ' +
        '- candidate pass finished',
    ]);
  });
});
