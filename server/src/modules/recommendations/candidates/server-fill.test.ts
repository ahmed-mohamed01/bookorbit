import { createHash } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { FeelAiService } from '../feel/feel-ai.service';
import { FeelWarmService } from '../feel/feel-warm.service';
import { FeelService, type SavedFeel } from '../feel/feel.service';
import { RecordSourcesService } from '../feel/record-sources.service';
import { opinionKey } from '../opinions/discover-opinions.service';
import type { OpinionBook } from '../opinions/opinion-sources';
import { workKey } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { BookVectorsService } from '../tastes/book-vectors.service';
import { chooseModel, memoryCache, readingRow, tasteSettings, textVector } from '../tastes/testing';
import { CandidateFillService } from './candidate-fill.service';
import { CandidateTitles } from './candidate-titles.service';
import { LibraryListsService } from './library-lists.service';
import { AUTHOR, awardYear, storeTitle } from './testing';

vi.mock('node:timers/promises', async (original) => ({ ...(await original()), setTimeout: () => Promise.resolve() }));

const NOW = new Date('2026-12-28T12:00:00Z');
const PASS_MS = 10 * 60_000;
const LIKED = 'Slow Harbour';
const UNREAD = 'Glass Orchard';
const BESIDE = 'Paper Lighthouse';
const AWARDED = 'Copper Meadow';
const EVERY = [LIKED, UNREAD, BESIDE, AWARDED];

const keyOf = (title: string) => workKey({ title, authors: [AUTHOR] });
const asinOf = (title: string) => `B${createHash('sha256').update(title).digest('hex').slice(0, 9).toUpperCase()}`;
const store = (title: string): DiscoverTitle => storeTitle(title, { asin: asinOf(title) });

const RECORD_JSON = {
  axes: { tone: { value: 0.9, confidence: 0.9 } },
  themes: [],
  comparisons: [],
  kind: 'fiction',
  about: 'A keeper mends boats.',
  appeal: [{ text: 'gentle humour', spread: 'many', letter: 'c' }],
  putOffs: [],
  subgenres: [],
  narration: [],
};
const ANSWERS_JSON = { moods: { dark: { value: 0.1, confidence: 0.8 } }, characters: {}, suits: 'Readers after calm.' };

const isRecordCall = (system: string) => system.includes('Also return a record of the book');

/** The whole fill with its own services, and everything outside the server faked. `start` is a server start on what is saved. */
async function server() {
  const { memory, cache } = memoryCache();
  await chooseModel(memory);
  const leases = new Map<string, number>();
  const requestBuild = vi.fn(() => Promise.resolve(true));
  Object.assign(cache, {
    claimLease: (_kind: string, _domain: string, key: string, now: Date, until: Date) => {
      if ((leases.get(key) ?? 0) > now.getTime()) return Promise.resolve(false);
      return Promise.resolve(!!leases.set(key, until.getTime()));
    },
    releaseLease: (_kind: string, _domain: string, key: string, _held: Date, next: Date) => Promise.resolve(void leases.set(key, next.getTime())),
    recentSummaries: () => Promise.resolve([{ userId: 7 }]),
    likes: () => Promise.resolve([]),
    dismissals: () => Promise.resolve([]),
    requestBuild,
  });
  const rows = [readingRow(LIKED, { authors: [AUTHOR], rating: 5, ratedAt: NOW, finishedAt: NOW })];
  const volumes = [LIKED, UNREAD].map((title) => ({
    title,
    authors: [AUTHOR],
    seriesName: null,
    seriesIndex: null,
    audibleId: null,
    language: 'English',
  }));
  const audible = {
    matchTitle: vi.fn(({ title }: { title: string }) => Promise.resolve(EVERY.includes(title) ? store(title) : null)),
    similarTo: vi.fn((asin: string) => Promise.resolve(asin === asinOf(LIKED) ? [store(BESIDE)] : [])),
    firstInSeries: vi.fn(() => Promise.resolve([])),
  };
  const budget = { monthlyBudget: 10, spent: false };
  const complete = vi.fn(({ system }: { system: string }) =>
    budget.spent
      ? Promise.reject(new AiError('budget', "This feature's monthly AI budget is used up"))
      : Promise.resolve({ json: isRecordCall(system) ? RECORD_JSON : ANSWERS_JSON }),
  );
  const snapshot = () =>
    Promise.resolve({
      slots: { fast: { connectionId: 1, model: 'fast' } },
      budget: { monthlyBudget: budget.monthlyBudget },
      features: { 'discover-opinions': { enabled: true, limits: {}, monthlyBudget: null } },
    });
  const hardcover = {
    restingUntil: () => Promise.resolve(0),
    apiKey: () => Promise.resolve('key'),
    feel: vi.fn(() =>
      Promise.resolve({
        feel: undefined,
        rating: { rating: 4.2, count: 90 },
        tags: ['cozy'],
        reviews: [{ id: '1', text: 'Warm and funny, with a slow middle that earns its ending and people worth following.', rating: 5, likes: 2 }],
      }),
    ),
  };
  const opinions = {
    warmListeners: vi.fn(() => Promise.resolve()),
    warm: vi.fn(() => Promise.resolve({ guardianAsked: false, summaryCalled: false, summaryState: 'deferred' })),
    savedSources: () => Promise.resolve({ critics: [], listeners: [], checkedAt: NOW.toISOString() }),
    savedState: (books: OpinionBook[]) =>
      Promise.resolve(new Map(books.map((book) => [opinionKey(book), { sourcesDue: false, summarized: false, needsTones: false }]))),
  };
  const embed = vi.fn((texts: string[]) => Promise.resolve(texts.map((text) => textVector(text, 16))));

  const start = () => {
    const ai = new FeelAiService(
      { complete, resolveSlot: () => Promise.resolve({ connectionId: 1, model: 'fast' }) } as never,
      { snapshot } as never,
      cache,
      tasteSettings(cache),
    );
    const sources = new RecordSourcesService(cache, { forBook: () => Promise.resolve([]) } as never);
    const feel = new FeelService(cache, hardcover as never, ai, opinions as never, sources, {
      matchModel: () => Promise.resolve({ connectionId: 1, model: 'match' }),
    });
    const config = { getConfig: () => Promise.resolve({ audible: { enabled: true, domain: 'com' } }) } as never;
    const titles = new CandidateTitles(
      { latestCatalog: () => Promise.resolve([awardYear('hugo', 2026, [AWARDED])]), historyCatalog: () => Promise.resolve([]) } as never,
      { browse: () => Promise.resolve([]) } as never,
      cache,
      feel,
    );
    const pages = async function* () {
      yield await Promise.resolve(volumes);
    };
    const library = new LibraryListsService(
      { pages } as never,
      { readingRows: () => Promise.resolve(rows) } as never,
      audible as never,
      cache,
      config,
      { findByIdWithPermissions: () => Promise.resolve({ id: 7, contentFilters: null }) } as never,
      { findAccessibleLibraryIds: () => Promise.resolve([3]) } as never,
    );
    const settings = tasteSettings(cache);
    const vectors = new BookVectorsService(cache, { embed } as never, settings);
    const fill = new CandidateFillService(titles, audible as never, feel, vectors, settings, config, cache, library);
    const warm = new FeelWarmService(feel, cache, { nodeEnv: 'production' }, undefined, undefined, undefined, titles, library);
    /** One pass, then the feel turns until nothing is due. */
    const work = async () => {
      vi.setSystemTime(Date.now() + PASS_MS);
      await fill.turn();
      for (let turn = 0; turn < 20 && (await warm.warmNext()) !== null; turn++);
    };
    return { work, vectors };
  };
  const saved = (title: string) => memory.get<SavedFeel>('feel', 'v1', keyOf(title));
  return { start, saved, memory, audible, hardcover, opinions, complete, embed, budget };
}

describe('the server’s own fill', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    for (const level of ['debug', 'log', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('gets a liked book, one beside it and an awarded one ready by itself, though the server starts again at every pass', async () => {
    const { start, saved, audible, hardcover, complete } = await server();
    for (let pass = 0; pass < 6; pass++) await start().work();

    for (const title of [LIKED, BESIDE, AWARDED]) expect((await saved(title))?.record?.answers, title).toBeDefined();
    const vectors = start().vectors;
    const books = await Promise.all([LIKED, BESIDE, AWARDED].map(async (title) => ({ title, record: (await saved(title))!.record! })));
    const missing = await vectors.missing(books.map(({ title, record }) => ({ work: { title, authors: [AUTHOR] }, seriesName: null, record })));
    expect(missing).toEqual([]);
    expect(audible.similarTo.mock.calls.map(([asin]) => asin).sort()).toEqual([asinOf(LIKED), asinOf(UNREAD)].sort());
    expect(hardcover.feel).toHaveBeenCalledTimes(3);
    expect(complete.mock.calls.filter(([{ system }]) => isRecordCall(system))).toHaveLength(3);
  });

  it('does every step without AI while the budget is spent, and the rest once it is raised, asking no site again', async () => {
    const { start, saved, memory, hardcover, complete, embed, budget } = await server();
    budget.spent = true;
    const running = start();
    for (let pass = 0; pass < 4; pass++) await running.work();
    expect(complete).toHaveBeenCalledOnce();
    expect(embed).not.toHaveBeenCalled();
    for (const title of [LIKED, BESIDE, AWARDED]) expect(await saved(title), title).toMatchObject({ aiPending: 'cap', rating: { rating: 4.2 } });
    expect((await memory.get<{ ai: number }>('feel', 'daily', '2026-12-28'))?.ai).toBe(0);

    Object.assign(budget, { spent: false, monthlyBudget: 20 });
    for (let pass = 0; pass < 3; pass++) await running.work();
    for (const title of [LIKED, BESIDE, AWARDED]) expect((await saved(title))?.record?.answers, title).toBeDefined();
    expect(hardcover.feel).toHaveBeenCalledTimes(3);
    expect(embed).toHaveBeenCalled();
  });
});
