import type { DiscoverItem } from '@bookorbit/types';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import { AiError } from '../../ai/ai-client.types';
import type { DiscoverAiClient } from '../discover-ai.client';
import { MemoryDiscoverCache } from '../discover-cache';
import type { SavedBookReviews } from '../reviews/saved-reviews.service';
import { DiscoverOpinionsService, opinionKey } from './discover-opinions.service';
import { OpinionsSummaryService } from './opinions-summary.service';
import type { AudibleOpinions } from './opinion-sources';

type Answer = Awaited<ReturnType<DiscoverAiClient['complete']>>;

const book = { title: 'Azarinth Healer', author: 'Rhaegar' };
const reader = { id: 1 } as RequestUser;
const listener = { id: 'a1', title: 'Fun', body: 'Great voices.', ratings: { overall: 5, story: 4, performance: 5 }, submittedAt: null };
const audibleAnswer: AudibleOpinions = {
  rating: { rating: 4.5, count: 10, url: 'https://www.audible.com/pd/B1' },
  helpful: [listener],
  critical: [],
  reviews: [{ source: 'audible', kind: 'helpful', title: 'Fun', body: 'Great voices.', rating: 5, story: 4, performance: 5, submittedAt: '' }],
};
const nothing: SavedBookReviews = { hardcover: [], goodreads: [], siteRatings: [], comments: [], alsoLiked: [] };
const review = (id: string) => ({ id, text: `Written by ${id}`, rating: 4, likes: 2 });
const longReview = (id: string) => ({
  ...review(id),
  text: `${review(id).text}, and a good many more words about how the whole of the book truly reads.`,
});
const comment = (id: string) => ({ id, text: `Said by ${id}`, score: 3 });
const old = { points: ['Plot: Old.'], audibleReviews: 1, criticReviews: 0, criticTones: {} };
const fresh = ['Plot: Brisk.', 'Narration: Warm.'];
const HOUR = 60 * 60_000;

function setup({ audible = audibleAnswer as AudibleOpinions | null, saved = nothing } = {}) {
  const cache = new MemoryDiscoverCache();
  const complete = vi.fn<DiscoverAiClient['complete']>().mockResolvedValue({
    json: { points: ['Narration: Warm.', 'Plot: Brisk.'], critics: [], reddit: 'Readers push it. It is long. They warn of grind. Also more.' },
  } as Answer);
  const spend = vi.fn(() => Promise.resolve({ requests: 0, costMicros: 0 }));
  const feature: Record<string, unknown> = { enabled: true };
  const settings = {
    snapshot: vi.fn(() => Promise.resolve({ slots: { fast: { connectionId: 1, model: 'fast' } }, features: { 'discover-opinions': feature } })),
  };
  const ai = new OpinionsSummaryService(
    { complete, resolveSlot: () => Promise.resolve({ prices: null }) } as never,
    settings as never,
    { readerSpend: spend } as never,
  );
  const audibleGet = vi.fn(() => Promise.resolve(audible));
  const guardian = { enabled: false, reviews: vi.fn(() => Promise.resolve([])) };
  const forBook = vi.fn<(book: unknown, reader: RequestUser | null, region: string) => Promise<SavedBookReviews>>().mockResolvedValue(saved);
  const set = vi.spyOn(cache, 'set');
  const redditOpen = vi.fn();
  const goodreadsOpen = vi.fn();
  const openStatus = vi.fn<() => Promise<'queued' | 'unavailable' | 'later' | undefined>>().mockResolvedValue(undefined);
  const service = new DiscoverOpinionsService(
    { get: audibleGet } as never,
    guardian as never,
    { getConfig: () => Promise.resolve({ audible: { enabled: true, domain: 'com' } }) } as never,
    cache as never,
    ai,
    { forBook: () => Promise.resolve([]) } as never,
    undefined,
    { forBook } as never,
    { open: redditOpen } as never,
    { open: goodreadsOpen, openStatus } as never,
  );
  const sent = () => {
    const [{ user, system, schema }] = complete.mock.calls[0];
    return { system, schema, payload: JSON.parse(user.match(/<review_text>\n(.*)\n<\/review_text>$/u)![1]) as Record<string, unknown> };
  };
  const key = opinionKey(book);
  /** Replaces the book's summary by one saved before every source was read. */
  const makeOld = async (sourcesSavedAt?: number) => {
    await service.get(book, 1, false, reader);
    const [, , summaryKey] = set.mock.calls.find(([kind, domain]) => kind === 'opinion-summary' && domain === 'opinions')!;
    const { savedAt } = (await cache.get<{ savedAt: number }>('opinion-sources', 'com:off', key))!;
    if (sourcesSavedAt === undefined) await cache.set('opinion-summary', 'opinions', summaryKey, old);
    else (cache as unknown as { entries: Map<string, unknown> }).entries.delete(JSON.stringify(['opinion-summary', 'opinions', summaryKey]));
    await cache.set('opinion-summary', 'opinions:latest', key, { ...old, sourcesSavedAt: sourcesSavedAt ?? savedAt });
    complete.mockClear();
  };
  const open = async () => {
    const { summaryState, summary } = await service.get(book, 1, true, reader);
    return [summaryState, summary?.points];
  };
  const ask = async () => {
    const { summaryState, summary } = await service.get(book, 1, false, reader);
    return [summaryState, summary?.points];
  };
  const state = async () => (await service.savedState([book], now)).get(key);
  return {
    service,
    cache,
    complete,
    spend,
    feature,
    forBook,
    sent,
    makeOld,
    open,
    ask,
    state,
    key,
    audibleGet,
    guardian,
    settings,
    redditOpen,
    goodreadsOpen,
    openStatus,
  };
}

let now: number;
beforeEach(() => {
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());

describe('the reviews of every source', () => {
  it('opens Goodreads only on a reader request and shows status only without reviews', async () => {
    const { service, forBook, goodreadsOpen, openStatus } = setup({ saved: { ...nothing, ownGoodreadsIds: ['55'] } });
    await service.warm(book, false);
    expect(goodreadsOpen).not.toHaveBeenCalled();
    openStatus.mockResolvedValueOnce('queued').mockResolvedValueOnce('unavailable').mockResolvedValue(undefined);
    expect(await service.get(book, 1, true, reader)).toMatchObject({ goodreads: 'queued' });
    expect(goodreadsOpen).toHaveBeenCalledExactlyOnceWith(book, ['55']);
    expect(await service.get(book, 1, true, reader)).toMatchObject({ goodreads: 'unavailable' });
    expect(await service.get(book, 1, true, reader)).not.toHaveProperty('goodreads');
    forBook.mockResolvedValue({ ...nothing, goodreads: [review('g1')] });
    expect(await service.get(book, 1, true, reader)).not.toHaveProperty('goodreads');
  });

  it('carries saved Goodreads reviews and their state in a recheck, and asks for nothing', async () => {
    const { service, forBook, goodreadsOpen, openStatus, redditOpen, complete } = setup({ saved: { ...nothing, ownGoodreadsIds: ['55'] } });
    openStatus.mockResolvedValueOnce('queued').mockResolvedValueOnce('later').mockResolvedValue(undefined);
    expect(await service.recheckCritics(book, reader)).toMatchObject({ siteReviews: [], goodreads: 'queued' });
    expect(openStatus).toHaveBeenCalledExactlyOnceWith(book, ['55']);
    const later = await service.recheckCritics(book, reader);
    expect(later).toMatchObject({ goodreadsLater: true });
    expect(later).not.toHaveProperty('goodreads');
    expect(await service.recheckCritics(book, reader)).not.toHaveProperty('goodreadsLater');
    forBook.mockResolvedValue({ ...nothing, goodreads: [review('g1')] });
    expect((await service.recheckCritics(book, reader)).siteReviews).toMatchObject([{ source: 'goodreads', id: 'g1' }]);
    expect(forBook).toHaveBeenLastCalledWith(book, reader, expect.any(String));
    for (const call of [goodreadsOpen, redditOpen, complete]) expect(call).not.toHaveBeenCalled();
  });

  it('never takes a failed read of the Goodreads state for no reviews', async () => {
    const { service, openStatus } = setup();
    openStatus.mockRejectedValue(new Error('down'));
    expect(await service.get(book, 1, true, reader)).toMatchObject({ goodreadsLater: true });
    const checked = await service.recheckCritics(book, reader);
    expect(checked).toMatchObject({ goodreads: 'queued' });
    expect(checked).not.toHaveProperty('goodreadsLater');
  });

  it('says on an open that Goodreads is not in yet', async () => {
    const { service, openStatus } = setup();
    openStatus.mockResolvedValue('later');
    const answer = await service.get(book, 1, true, reader);
    expect(answer).toMatchObject({ goodreadsLater: true });
    expect(answer).not.toHaveProperty('goodreads');
  });

  it('starts the Reddit lookup on a reader’s open and keeps the warm path quiet', async () => {
    const { service, redditOpen, forBook } = setup();
    await service.warm(book, false);
    expect(redditOpen).not.toHaveBeenCalled();
    redditOpen.mockReturnValue(new Promise(() => undefined));
    expect((await service.get(book, 1, true, reader)).reddit).toBeNull();
    expect(redditOpen).toHaveBeenCalledExactlyOnceWith(book);
    forBook.mockResolvedValue({ ...nothing, comments: [comment('later')] });
    expect((await service.get(book, 1, true, reader)).reddit?.otherComments).toEqual([comment('later')]);
  });

  it("keeps the answer of older apps, and never puts another site's review in `reviews`", async () => {
    const { siteReviews, siteRatings, reddit, ...older } = await setup().service.get(book, 1, true, reader);
    expect({ siteReviews, siteRatings, reddit }).toEqual({ siteReviews: [], siteRatings: [], reddit: null });
    expect(older).toEqual({
      audible: audibleAnswer.rating,
      critics: [],
      reviews: audibleAnswer.reviews,
      readers: null,
      criticTone: null,
      summary: null,
      summaryState: 'deferred',
    });

    const full = await setup({
      saved: { ...nothing, hardcover: [review('h')], goodreads: [review('g')], siteRatings: [{ source: 'amazon', rating: 4.1, count: null }] },
    }).service.get(book, 1, true, reader);
    expect(full.reviews).toEqual(older.reviews);
    expect(full.readers).toEqual(older.readers);
    expect(full.siteReviews).toEqual([
      { source: 'hardcover', id: 'h', body: 'Written by h', rating: 4, likes: 2 },
      { source: 'goodreads', id: 'g', body: 'Written by g', rating: 4, likes: 2 },
    ]);
    expect(full.siteRatings).toEqual([{ source: 'amazon', rating: 4.1, count: null }]);
  });

  it("gives Amazon's summary apart from the reviews, with its address only on a known Amazon site", async () => {
    const answer = (url: string) =>
      setup({ saved: { ...nothing, amazonSummary: { text: 'Readers like it.', url } } }).service.get(book, 1, true, reader);
    expect(await setup().service.get(book, 1, true, reader)).not.toHaveProperty('siteSummaries');
    const known = await answer('https://www.amazon.co.uk/dp/B000000001');
    expect(known.siteSummaries).toEqual([{ source: 'amazon', text: 'Readers like it.', url: 'https://www.amazon.co.uk/dp/B000000001' }]);
    expect(known.siteReviews).toEqual([]);
    for (const url of ['http://www.amazon.com/dp/B000000001', 'https://amazon.test/dp/B000000001', 'javascript:alert(1)', 'not an address']) {
      expect((await answer(url)).siteSummaries).toEqual([{ source: 'amazon', text: 'Readers like it.', url: null }]);
    }
  });

  it("shows Amazon's summary without control or direction characters", async () => {
    const amazonSummary = { text: 'Readers\u0007 like \u202eit.', url: 'https://www.amazon.com/dp/B000000001' };
    const answer = await setup({ saved: { ...nothing, amazonSummary } }).service.get(book, 1, true, reader);
    expect(answer.siteSummaries?.[0].text).toBe('Readers like it.');
  });

  it("never sends Amazon's summary to the AI", async () => {
    const { service, sent } = setup({
      saved: {
        ...nothing,
        hardcover: [longReview('h')],
        amazonSummary: { text: 'Invented Amazon words', url: 'https://www.amazon.com/dp/B000000001' },
      },
    });
    await service.get(book, 1, false, reader);
    expect(JSON.stringify(sent())).not.toContain('Invented Amazon words');
  });

  it('writes one summary from all of them, narration last, with three sentences on Reddit', async () => {
    const alsoLiked = [{ book: { workKey: 'w' } as DiscoverItem, threads: 2 }];
    const { service, complete, forBook, sent } = setup({ saved: { ...nothing, hardcover: [longReview('h')], comments: [comment('c')], alsoLiked } });
    const answer = await service.get(book, 1, false, reader);
    expect(complete).toHaveBeenCalledOnce();
    expect(sent().payload).toMatchObject({
      hardcover: ['Rated 4 out of 5\nWritten by h, and a good many more words about how the whole of the book truly reads.'],
      reddit: ['Said by c'],
    });
    expect(sent().system).toContain('Hardcover reader reviews (hardcover), Reddit comments (reddit). Mention no other source.');
    expect(sent().system).toContain('leave out, from everything you write, a comment that is not about this book');
    expect(sent().schema).toMatchObject({ required: ['points', 'critics', 'reddit'] });
    expect(answer.summary).toEqual({
      points: fresh,
      audibleReviews: 1,
      criticReviews: 0,
      sources: { audible: 1, hardcover: 1, goodreads: 0, reddit: 1, critics: 0 },
    });
    expect(answer.reddit).toEqual({
      summary: 'Readers push it. It is long. They warn of grind.',
      threads: [],
      otherComments: [{ id: 'c', text: 'Said by c', score: 3 }],
      alsoLiked,
    });
    expect((await service.get(book, 1, true, reader)).reddit?.summary).toBe(answer.reddit?.summary);
    forBook.mockResolvedValue({ ...nothing, alsoLiked });
    expect((await service.get(book, 1, true, reader)).reddit).toEqual({ summary: null, threads: [], otherComments: [], alsoLiked });
  });

  it('summarizes a book with only Reddit text, without a narration point', async () => {
    const { service, sent } = setup({ audible: null, saved: { ...nothing, comments: [comment('c')] } });
    const answer = await service.get(book, 1, false, reader);
    expect(answer).toMatchObject({ summaryState: 'ready', summary: { points: ['Plot: Brisk.'], audibleReviews: 0, criticReviews: 0 } });
    expect(answer.reddit?.summary).toBeTruthy();
    expect(sent().system).toContain('give no point about narration');
  });

  it('asks for no Reddit words when no comment is sent, and takes none', async () => {
    const { service, cache, sent, key } = setup();
    expect((await service.get(book, 1, false, reader)).reddit).toBeNull();
    expect(sent().schema).toMatchObject({ required: ['points', 'critics'] });
    expect(await cache.get('opinion-summary', 'opinions:latest', key)).toMatchObject({ reddit: null });
  });

  it('sends the books liked alongside without any comment, which is no Reddit text to summarize', async () => {
    const alsoLiked = [{ book: { workKey: 'w' } as DiscoverItem, threads: 2 }];
    const reddit = { summary: null, threads: [], otherComments: [], alsoLiked };
    const { service, cache, forBook, ask, open, sent, complete, key } = setup();
    await ask();
    forBook.mockResolvedValue({ ...nothing, alsoLiked });
    expect(await service.get(book, 1, true, reader)).toMatchObject({ summaryState: 'ready', reddit });
    expect((await service.get(book, 1, false, reader)).reddit).toEqual(reddit);
    expect(await open()).toEqual(['ready', fresh]);
    expect(complete).toHaveBeenCalledOnce();
    expect(sent().payload).not.toHaveProperty('reddit');
    expect(await cache.get('opinion-summary', 'opinions:latest', key)).toMatchObject({ read: ['audible'] });

    const alone = await setup({ audible: null, saved: { ...nothing, alsoLiked } }).service.get(book, 1, false, reader);
    expect(alone).toMatchObject({ summaryState: 'nothing', summary: null, reddit });
  });

  it('records a source as read though its texts were cut, and counts those sent', async () => {
    const { service, cache, key, open } = setup({
      saved: {
        ...nothing,
        hardcover: Array.from({ length: 60 }, (_, index) => ({ ...review(`h${index}`), text: 'Long word '.repeat(200) })),
        comments: [comment('c')],
      },
    });
    const { summary } = await service.get(book, 1, false, reader);
    expect(summary!.sources!.hardcover).toBeGreaterThan(20);
    expect(summary!.sources!.hardcover).toBeLessThan(60);
    expect(await cache.get('opinion-summary', 'opinions:latest', key)).toMatchObject({ read: ['audible', 'hardcover', 'reddit'] });
    expect((await open())[0]).toBe('ready');
  });

  it('tells the saved reviews who asks, and the server asks for no reader', async () => {
    const { service, forBook } = setup();
    await service.get(book, 1, true, reader);
    expect(forBook).toHaveBeenLastCalledWith(book, reader, 'com');
    await service.warm(book, true);
    expect(forBook).toHaveBeenLastCalledWith(book, null, 'com');
  });
});

describe('a summary that read Goodreads', () => {
  it('is kept from readers who cannot open the book', async () => {
    const { service, forBook, complete } = setup();
    forBook.mockImplementation((_book, who) => Promise.resolve(who?.id === 1 ? { ...nothing, goodreads: [review('g')] } : nothing));
    complete.mockResolvedValueOnce({ json: { points: ['Plot: Goodreads differs.'], critics: [] } } as Answer);
    expect((await service.get(book, 1, false, reader)).summary?.sources?.goodreads).toBe(1);

    const other = { id: 2 } as RequestUser;
    expect(await service.get(book, 2, true, other)).toMatchObject({ siteReviews: [], summary: null, summaryState: 'deferred' });
    expect((await service.get(book, 2, false, other)).summary).toMatchObject({ points: fresh, sources: { goodreads: 0 } });
    expect((await service.get(book, 1, false, reader)).summary?.points).toEqual(['Plot: Goodreads differs.']);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('is written once over the shared one, which stays on show until then', async () => {
    const { service, forBook, complete } = setup();
    await service.warm(book, true);
    forBook.mockResolvedValue({ ...nothing, goodreads: [review('g')] });
    expect(await service.get(book, 1, true, reader)).toMatchObject({ summaryState: 'deferred', summary: { sources: { goodreads: 0 } } });
    expect(complete).toHaveBeenCalledOnce();
    expect((await service.get(book, 1, false, reader)).summary?.sources?.goodreads).toBe(1);
    expect(await service.get(book, 1, true, reader)).toMatchObject({ summaryState: 'ready', summary: { sources: { goodreads: 1 } } });
    await service.get(book, 1, false, reader);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('leaves the shared one ready for every other reader, before and after it is written', async () => {
    const { service, forBook, complete, state } = setup();
    await service.warm(book, true);
    forBook.mockImplementation((_book, who) => Promise.resolve(who?.id === 1 ? { ...nothing, goodreads: [review('g')] } : nothing));
    complete.mockResolvedValueOnce({ json: { points: ['Plot: Goodreads differs.'], critics: [] } } as Answer);
    const other = { id: 2 } as RequestUser;
    const shared = { summaryState: 'ready', summary: { points: fresh, sources: { goodreads: 0 } } };
    const deferred = await service.get(book, 1, true, reader);
    expect(deferred.summaryState).toBe('deferred');
    expect(await service.get(book, 2, true, other)).toMatchObject(shared);
    expect((await service.get(book, 1, false, reader)).summary?.points).toEqual(['Plot: Goodreads differs.']);
    for (const skip of [true, false, true]) expect(await service.get(book, 2, skip, other)).toMatchObject(shared);
    expect(await service.get(book, 1, true, reader)).toMatchObject({ summaryState: 'ready', summary: { points: ['Plot: Goodreads differs.'] } });
    expect(await service.warm(book, true)).toMatchObject({ summaryCalled: false, summaryState: 'ready' });
    expect(await state()).toMatchObject({ summarized: true });
    expect(complete).toHaveBeenCalledTimes(2);
  });
});

describe('a summary saved before every source was read', () => {
  it('is sent as deferred with its text on summary=skip, and rewritten once by the next request', async () => {
    const { service, makeOld, open, ask, complete } = setup();
    await makeOld();
    expect(await open()).toEqual(['deferred', old.points]);
    expect((await service.get(book, 1, true, reader)).summary).not.toHaveProperty('sources');
    expect(complete).not.toHaveBeenCalled();

    expect(await ask()).toEqual(['ready', fresh]);
    expect(await open()).toEqual(['ready', fresh]);
    expect(await ask()).toEqual(['ready', fresh]);
    expect((await service.get(book, 2, false, { id: 2 } as RequestUser)).summary?.points).toEqual(fresh);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('is treated the same when the reviews changed since it was written', async () => {
    const { makeOld, open, ask, complete } = setup();
    await makeOld(1);
    expect(await open()).toEqual(['deferred', old.points]);
    expect(await ask()).toEqual(['ready', fresh]);
    expect(await open()).toEqual(['ready', fresh]);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('is left alone by the warm-up, and a deferred answer does not make it due there', async () => {
    const { service, makeOld, open, state, complete } = setup({ saved: { ...nothing, comments: [comment('c')] } });
    await makeOld();
    expect(await service.warm(book, true)).toMatchObject({ summaryCalled: false, summaryState: 'ready' });
    expect(await service.warm(book, false)).toMatchObject({ summaryCalled: false, summaryState: 'ready' });
    expect(await open()).toEqual(['deferred', old.points]);
    expect(await state()).toEqual({ sourcesDue: false, summarized: true, needsTones: false });
    expect(complete).not.toHaveBeenCalled();
  });

  it.each(['invalid-json', 'budget', 'slot-empty'] as const)(
    'is ready with its old text after a rewrite ends in %s, until the hour is over',
    async (code) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { makeOld, open, ask, state, complete } = setup();
      await makeOld();
      complete.mockRejectedValueOnce(new AiError(code, 'test failure'));
      expect(await open()).toEqual(['deferred', old.points]);
      expect(await ask()).toEqual(['ready', old.points]);
      expect(String(warn.mock.calls[0][0])).toMatch(/^\[discover\.opinions_summary\] \[fail\] userId=1 rewrite=version durationMs=\d+ /);
      now += HOUR - 1;
      expect(await open()).toEqual(['ready', old.points]);
      expect(await ask()).toEqual(['ready', old.points]);
      expect(complete).toHaveBeenCalledOnce();
      expect(await state()).toMatchObject({ summarized: true });
      now += 2;
      expect(await open()).toEqual(['deferred', old.points]);
      expect(await ask()).toEqual(['ready', fresh]);
    },
  );

  it("is ready with its old text while the reader's own allowance is spent, and still deferred for another reader", async () => {
    const { service, makeOld, open, ask, complete, feature, spend } = setup();
    await makeOld();
    feature.readerRequestsPerMonth = 1;
    spend.mockResolvedValue({ requests: 1, costMicros: 0 });
    expect(await open()).toEqual(['ready', old.points]);
    expect(await ask()).toEqual(['ready', old.points]);
    expect(complete).not.toHaveBeenCalled();
    spend.mockResolvedValue({ requests: 0, costMicros: 0 });
    expect(await service.get(book, 2, true, { id: 2 } as RequestUser)).toMatchObject({ summaryState: 'deferred', summary: { points: old.points } });
  });
});

describe('a current summary when a source has its first text', () => {
  const site = {
    hardcover: { ...nothing, hardcover: [longReview('h')] },
    goodreads: { ...nothing, goodreads: [review('g')] },
    reddit: { ...nothing, comments: [comment('c')] },
  };

  it.each(['hardcover', 'goodreads', 'reddit'] as const)(
    'is deferred with its text for %s, then ready though the AI said nothing of it',
    async (kind) => {
      const { forBook, open, ask, complete } = setup();
      await ask();
      expect(await open()).toEqual(['ready', fresh]);
      forBook.mockResolvedValue(site[kind]);
      expect(await open()).toEqual(['deferred', fresh]);
      expect(complete).toHaveBeenCalledOnce();
      complete.mockResolvedValueOnce({ json: { points: ['Plot: Still brisk.'], critics: [], reddit: '' } } as Answer);
      expect(await ask()).toEqual(['ready', ['Plot: Still brisk.']]);
      expect(await open()).toEqual(['ready', ['Plot: Still brisk.']]);
      expect(await ask()).toEqual(['ready', ['Plot: Still brisk.']]);
      expect(complete).toHaveBeenCalledTimes(2);
    },
  );

  it('is deferred too when the reviews changed since it was written', async () => {
    const { cache, forBook, open, ask, key, audibleGet, service, complete } = setup();
    await ask();
    audibleGet.mockResolvedValue({ ...audibleAnswer, helpful: [{ ...listener, id: 'a2' }] });
    now += 31 * 24 * HOUR;
    await service.warm(book, false);
    expect(await cache.get('opinion-sources', 'com:off', key)).toMatchObject({ savedAt: now });
    expect(await open()).toEqual(['ready', fresh]);
    forBook.mockResolvedValue(site.reddit);
    expect(await open()).toEqual(['deferred', fresh]);
    expect(await ask()).toEqual(['ready', fresh]);
    expect(await open()).toEqual(['ready', fresh]);
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('is ready with its text for an hour after a failed rewrite, and while the allowance is spent', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { forBook, open, ask, complete, feature, spend } = setup();
    await ask();
    forBook.mockResolvedValue(site.reddit);
    feature.readerRequestsPerMonth = 1;
    spend.mockResolvedValue({ requests: 1, costMicros: 0 });
    expect(await open()).toEqual(['ready', fresh]);
    expect(await ask()).toEqual(['ready', fresh]);
    spend.mockResolvedValue({ requests: 0, costMicros: 0 });
    expect(await open()).toEqual(['deferred', fresh]);
    complete.mockRejectedValueOnce(new AiError('budget', 'cap reached'));
    expect(await ask()).toEqual(['ready', fresh]);
    now += HOUR - 1;
    expect(await open()).toEqual(['ready', fresh]);
    expect(await ask()).toEqual(['ready', fresh]);
    expect(complete).toHaveBeenCalledTimes(2);
    now += 2;
    expect(await open()).toEqual(['deferred', fresh]);
  });

  it('is ready when the allowance cannot be read on skip, which does not hold back the next request', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { forBook, open, ask, complete, feature, spend } = setup();
    await ask();
    forBook.mockResolvedValue(site.reddit);
    feature.readerRequestsPerMonth = 5;
    spend.mockRejectedValueOnce(new Error('database away'));
    expect(await open()).toEqual(['ready', fresh]);
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[discover\.opinions_summary\] \[fail\] userId=1 operation=allowance /);
    expect(await open()).toEqual(['deferred', fresh]);
    await ask();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('is written on request right after the settings could not be read on skip', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { open, ask, settings } = setup();
    settings.snapshot.mockRejectedValueOnce(new Error('database away'));
    expect(await open()).toEqual(['failed', undefined]);
    expect(await ask()).toEqual(['ready', fresh]);
  });

  it('is left alone by the warm-up', async () => {
    const { service, forBook, open, ask, state, complete } = setup();
    await ask();
    forBook.mockResolvedValue(site.reddit);
    expect(await open()).toEqual(['deferred', fresh]);
    expect(await service.warm(book, true)).toMatchObject({ summaryCalled: false, summaryState: 'ready' });
    expect(await state()).toEqual({ sourcesDue: false, summarized: true, needsTones: false });
    expect(complete).toHaveBeenCalledOnce();
  });
});

it('writes a new summary for the first text of a source, not for one more review or comment', async () => {
  const { service, forBook, open, complete } = setup();
  await service.get(book, 1, false, reader);
  forBook.mockResolvedValue({ ...nothing, comments: [comment('1')] });
  expect(await open()).toEqual(['deferred', fresh]);
  await service.get(book, 1, false, reader);
  expect(complete).toHaveBeenCalledTimes(2);
  for (let count = 2; count <= 6; count++) {
    forBook.mockResolvedValue({ ...nothing, comments: Array.from({ length: count }, (_, index) => comment(String(index))) });
    expect(await open()).toEqual(['ready', fresh]);
    await service.get(book, 1, false, reader);
  }
  expect(complete).toHaveBeenCalledTimes(2);
  // The comments are gone when Hardcover joins, and are no new source when they are back.
  forBook.mockResolvedValue({ ...nothing, hardcover: [longReview('h')] });
  await service.get(book, 1, false, reader);
  forBook.mockResolvedValue({ ...nothing, hardcover: [longReview('h')], comments: [comment('1')] });
  await service.get(book, 1, false, reader);
  await service.get(book, 1, false, reader);
  expect(complete).toHaveBeenCalledTimes(3);
});

it('drops a saved wrong Guardian match without a request, keeps a good one, and has the summary that read it rewritten', async () => {
  const lantern = { title: "Traveller's Lantern to the Harbour", author: 'Rosa Quill' };
  const { service, cache, complete, guardian, audibleGet } = setup();
  const key = opinionKey(lantern);
  const critic = (id: string, excerpt: string) => ({
    excerpt,
    review: {
      source: 'guardian',
      title: `Round-up ${id}`,
      url: `https://www.theguardian.com/${id}`,
      stars: null,
      publishedAt: '2011-03-26',
      excerpt: null,
    },
  });
  const wrong = critic('wrong', 'The Number Nine, by Ivo Marsh (Lowtide, £8.99) The answer in Rosa Quill’s Traveller’s Lantern to the Harbour.');
  const good = critic('good', 'Traveller’s Lantern to the Harbour, by Rosa Quill (Lowtide, £7) A delight.');
  await cache.set('opinion-sources', 'com:off', key, { audible: audibleAnswer, critics: [wrong, good], savedAt: now, version: 3 });
  await cache.set('opinion-summary', 'opinions:latest', key, { ...old, criticReviews: 2, sourcesSavedAt: now });

  const skipped = await service.get(lantern, 1, true, reader);
  expect(skipped.critics.map(({ url }) => url)).toEqual(['https://www.theguardian.com/good']);
  expect(skipped).toMatchObject({ summaryState: 'deferred', summary: { points: old.points } });
  expect((await service.savedSources(lantern))?.critics).toEqual([good]);
  expect(complete).not.toHaveBeenCalled();

  expect((await service.get(lantern, 1, false, reader)).summary).toMatchObject({ points: fresh, criticReviews: 1 });
  expect(complete.mock.calls[0][0].user).not.toContain('Number Nine');
  expect(guardian.reviews).not.toHaveBeenCalled();
  expect(audibleGet).not.toHaveBeenCalled();

  now += 31 * 24 * HOUR;
  await service.warm(lantern, false);
  expect(await cache.get('opinion-sources', 'com:off', key)).toMatchObject({ critics: [good], savedAt: now });
});
