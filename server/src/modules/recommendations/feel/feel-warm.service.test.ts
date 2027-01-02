import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { workKey } from '../pipeline/work-identity';
import { ANSWERS_PER_LOOK, FeelWarmService } from './feel-warm.service';

const book = { title: 'Chrysalis', authors: ['RinoZ'], description: null, genres: [], audibleId: null };
const saved = { profile: null, savedAt: 1, hardcoverAsked: true, aiPending: 'cap' };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function service(fill: ReturnType<typeof vi.fn>) {
  const feel = {
    next: vi.fn(() => Promise.resolve({ book, saved })),
    nextUnanswered: vi.fn(() => Promise.resolve(null)),
    fillNextReviews: vi.fn(() => Promise.resolve(false)),
    fill,
    matching: vi.fn(() => Promise.resolve(true)),
  };
  const cache = {
    get: vi.fn(),
    set: vi.fn(),
    claimLease: vi.fn(() => Promise.resolve(true)),
    releaseLease: vi.fn(() => Promise.resolve()),
  };
  return { warm: new FeelWarmService(feel as never, cache as never, { nodeEnv: 'development' } as never), feel, cache };
}

describe('FeelWarmService and reviews that are due', () => {
  it('fetches them once no book is due for more, before the answers', async () => {
    const { warm, feel } = service(vi.fn(() => Promise.resolve({ aiCalled: false })));
    await warm.warmNext();
    expect(feel.fillNextReviews).not.toHaveBeenCalled();
    feel.next.mockResolvedValue(null as never);
    feel.fillNextReviews.mockResolvedValueOnce(true);
    expect(await warm.warmNext()).toBe('hardcover');
    expect(feel.nextUnanswered).not.toHaveBeenCalled();
    expect(await warm.warmNext()).toBeNull();
    expect(feel.nextUnanswered).toHaveBeenCalledOnce();
  });

  it.each(['idle', 'fifth'])('ends an %s turn when the next of them cannot be read, and logs it once', async (when) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { warm, feel } = service(vi.fn(() => Promise.resolve({ aiCalled: false })));
    if (when === 'fifth') for (let turn = 0; turn < 4; turn++) await warm.warmNext();
    else feel.next.mockResolvedValue(null as never);
    feel.fillNextReviews.mockRejectedValue(new Error('query timeout'));
    expect(await warm.warmNext()).toBeNull();
    expect(feel.fillNextReviews).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.feel_warm] [fail] operation=reviews '));
  });

  it('gives them one turn in five while books are due for more, and that turn to a book when none waits', async () => {
    const fill = vi.fn(() => Promise.resolve({ aiCalled: true }));
    const { warm, feel } = service(fill);
    feel.fillNextReviews.mockResolvedValue(true);
    const turns: unknown[] = [];
    for (let turn = 0; turn < 10; turn++) turns.push(await warm.warmNext());
    expect(turns).toEqual(['ai', 'ai', 'ai', 'ai', 'hardcover', 'ai', 'ai', 'ai', 'ai', 'hardcover']);
    feel.fillNextReviews.mockResolvedValue(false);
    for (let turn = 0; turn < 5; turn++) expect(await warm.warmNext()).toBe('ai');
    expect(fill).toHaveBeenCalledTimes(13);
  });
});

describe('FeelWarmService and waiting Goodreads pages', () => {
  function withReviews(nodeEnv = 'development') {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const feel = {
      next: vi.fn(() => Promise.resolve(null)),
      nextUnanswered: vi.fn(() => Promise.resolve(null)),
      fillNextReviews: vi.fn(() => Promise.resolve(false)),
      queue: vi.fn(() => Promise.resolve(1)),
      matching: vi.fn(() => Promise.resolve(true)),
    };
    const cache = { claimLease: vi.fn(() => Promise.resolve(false)), releaseLease: vi.fn(() => Promise.resolve()) };
    const reviews = { resume: vi.fn<(onSaved: (saved: typeof book) => Promise<void>) => void>() };
    return { warm: new FeelWarmService(feel as never, cache as never, { nodeEnv } as never, reviews as never), feel, cache, reviews };
  }

  it('resumes them each minute, also when another process holds the turn, and queues each book', async () => {
    const { warm, feel, cache, reviews } = withReviews();
    await warm.tick();
    await warm.tick();
    expect(reviews.resume).toHaveBeenCalledTimes(2);
    expect(reviews.resume.mock.invocationCallOrder[0]).toBeLessThan(cache.claimLease.mock.invocationCallOrder[0]);
    await reviews.resume.mock.calls[0][0](book);
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith([{ ...book, own: true }], { behindOwn: true });
  });

  it('resumes Goodreads for opened books while no matching model is chosen', async () => {
    const { warm, feel, reviews } = withReviews();
    feel.matching.mockResolvedValue(false);
    await warm.tick();
    expect(reviews.resume).toHaveBeenCalledOnce();
  });

  it('resumes them while a long turn runs', async () => {
    const { warm, cache, reviews } = withReviews();
    const lease = Promise.withResolvers<boolean>();
    cache.claimLease.mockReturnValueOnce(lease.promise);
    const first = warm.tick();
    await warm.tick();
    expect(reviews.resume).toHaveBeenCalledTimes(2);
    lease.resolve(false);
    await first;
  });

  it('goes on with the feel turn when that fails', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { warm, cache, reviews } = withReviews();
    reviews.resume.mockImplementation(() => {
      throw new Error('broken');
    });
    await warm.tick();
    expect(cache.claimLease).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('operation=resume_reviews'));
  });

  it('resumes critic pages too, also when the Goodreads pages cannot be', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, cache, reviews } = withReviews();
    const critics = { resume: vi.fn<(onSaved: (saved: typeof book) => Promise<void>) => void>() };
    reviews.resume.mockImplementation(() => {
      throw new Error('broken');
    });
    await new FeelWarmService(feel as never, cache as never, { nodeEnv: 'development' } as never, reviews as never, critics as never).tick();
    expect(critics.resume).toHaveBeenCalledTimes(1);
    await critics.resume.mock.calls[0][0](book);
    expect(feel.queue).toHaveBeenCalledExactlyOnceWith([book]);
  });

  it('resumes Reddit reviews when tastes are off and another process is warming feel', async () => {
    const { feel, cache } = withReviews();
    feel.matching.mockResolvedValue(false);
    const reddit = { resume: vi.fn(), fillOwn: vi.fn().mockResolvedValue(undefined) };
    const warm = new FeelWarmService(
      feel as never,
      cache as never,
      { nodeEnv: 'development' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      reddit,
    );
    await warm.tick();
    expect(reddit.resume).toHaveBeenCalledOnce();
    expect(reddit.fillOwn).toHaveBeenCalledOnce();
    expect(reddit.resume.mock.invocationCallOrder[0]).toBeLessThan(cache.claimLease.mock.invocationCallOrder[0]);
  });

  it('starts a candidate pass each minute, whoever holds the turn', async () => {
    const { feel, cache } = withReviews();
    const candidates = { resume: vi.fn() };
    await new FeelWarmService(feel as never, cache as never, { nodeEnv: 'development' } as never, undefined, undefined, candidates).tick();
    expect(candidates.resume).toHaveBeenCalledOnce();
  });

  it('starts a private review wake without waiting for it and handles a rejection', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, cache } = withReviews();
    const pending = Promise.withResolvers<void>();
    const myReviews = { read: vi.fn().mockReturnValue(pending.promise) };
    const warm = new FeelWarmService(
      feel as never,
      cache as never,
      { nodeEnv: 'development' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      myReviews,
    );
    await warm.tick();
    expect(myReviews.read).toHaveBeenCalledOnce();
    expect(cache.claimLease).toHaveBeenCalledOnce();

    pending.reject(new Error('private text'));
    await warm.tick();
    expect(cache.claimLease).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('operation=read_private_reviews'));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private text');
  });

  it('leaves them alone in tests', async () => {
    const { warm, reviews } = withReviews('test');
    await warm.tick();
    expect(reviews.resume).not.toHaveBeenCalled();
  });
});

describe('FeelWarmService', () => {
  it('passes the saved profile to fill and leaves the daily AI count to it', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { warm, cache, feel } = service(vi.fn(() => Promise.resolve({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null })));
    expect(await warm.warmNext()).toBe('ai');
    expect(feel.fill).toHaveBeenCalledWith(book, true, saved);
    expect(cache.set).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(expect.stringContaining(`[discover.feel_warm] [end] workKey=${workKey(book)} `));
  });

  it('logs a failed fill with the book', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { warm } = service(vi.fn(() => Promise.reject(new Error('timeout'))));
    expect(await warm.warmNext()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.feel_warm] [fail] workKey=${workKey(book)} operation=fill`));
  });

  it("fills books back to back until the turn's time is used", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    let inFlight = 0;
    let mostInFlight = 0;
    let calls = 0;
    const fill = vi.fn(async () => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await Promise.resolve();
      vi.setSystemTime(Date.now() + 10_000);
      inFlight -= 1;
      calls += 1;
      return { hardcoverAsked: true, aiCalled: calls !== 3, aiPending: null, profile: null };
    });
    const { warm, cache } = service(fill);
    await warm.tick();
    expect(fill).toHaveBeenCalledTimes(5);
    expect(mostInFlight).toBe(1);
    expect(cache.claimLease).toHaveBeenCalledTimes(1);
    expect(cache.releaseLease).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledWith('[discover.feel_warm] [end] operation=turn durationMs=50000 filled=5 ai=4 - Feel warm-up turn ended');
  });

  it('fills one book a minute while the new engine is off', async () => {
    const fill = vi.fn(() => Promise.resolve({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null }));
    const { warm, feel } = service(fill);
    feel.matching.mockResolvedValue(false);
    await warm.tick();
    expect(fill).toHaveBeenCalledOnce();
  });

  it('ends the turn when nothing is due', async () => {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { warm, cache, feel } = service(vi.fn(() => Promise.resolve({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null })));
    feel.next
      .mockResolvedValueOnce({ book, saved })
      .mockResolvedValueOnce({ book, saved })
      .mockResolvedValueOnce(null as never);
    await warm.tick();
    expect(feel.fill).toHaveBeenCalledTimes(2);
    expect(feel.next).toHaveBeenCalledTimes(3);
    expect(cache.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('logs no turn line when nothing was due', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const { warm, cache, feel } = service(vi.fn());
    feel.next.mockResolvedValue(null as never);
    await warm.tick();
    expect(debug).not.toHaveBeenCalledWith(expect.stringContaining('operation=turn'));
    expect(cache.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('ends the turn after a failed fill', async () => {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fill = vi
      .fn()
      .mockResolvedValueOnce({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null })
      .mockRejectedValueOnce(new Error('timeout'));
    const { warm, cache, feel } = service(fill);
    await warm.tick();
    expect(fill).toHaveBeenCalledTimes(2);
    expect(feel.next).toHaveBeenCalledTimes(2);
    expect(cache.releaseLease).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[discover.feel_warm] [fail] workKey=${workKey(book)} operation=fill`));
  });
});

describe('FeelWarmService reader answers', () => {
  const HOUR = 60 * 60_000;
  const titled = (count: number, name: string) =>
    Array.from({ length: count }, (_, i) => {
      const title = { asin: `B0${name}${i}`, title: `${name} ${i}`, authors: ['A Writer'], description: null, genres: [] };
      return { work: { title: title.title, authors: title.authors }, title };
    });

  function answering(pages: ReturnType<typeof titled>[], withoutAnswers: (title: string) => boolean = () => true) {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const waiting: { title: string }[] = [];
    const feel = {
      next: vi.fn<() => Promise<unknown>>(() => Promise.resolve(null)),
      fillNextReviews: vi.fn(() => Promise.resolve(false)),
      nextUnanswered: vi.fn(() => Promise.resolve(waiting.shift() ?? null)),
      aiReady: vi.fn(() => Promise.resolve(true)),
      matching: vi.fn(() => Promise.resolve(true)),
      queueAnswers: vi.fn((books: { title: string }[]) => {
        const due = books.filter(({ title }) => withoutAnswers(title));
        waiting.push(...due);
        return Promise.resolve(due.length);
      }),
      fill: vi.fn(() => Promise.resolve({ hardcoverAsked: true, aiCalled: true, aiPending: null, profile: null })),
      fillAnswers: vi.fn<(asked: { title: string }) => Promise<boolean>>(() => Promise.resolve(true)),
    };
    const titles = {
      catalog: vi.fn(() => Promise.resolve([])),
      saved: vi.fn(() => Promise.resolve(new Map())),
      pages: vi.fn(async function* () {
        yield* await Promise.resolve(pages);
      }),
    };
    const library = {
      wanted: vi.fn(() => Promise.resolve([])),
      worthARecord: vi.fn(async function* () {
        yield await Promise.resolve(titled(1, 'Listed'));
      }),
    };
    const app = { nodeEnv: 'development' };
    const args = [feel, {}, app, undefined, undefined, undefined, titles, library] as never[];
    const warm = new FeelWarmService(...(args as unknown as ConstructorParameters<typeof FeelWarmService>));
    return { warm, feel, titles, waiting };
  }

  it('asks them only when no book is due for more', async () => {
    const { warm, feel, waiting } = answering([]);
    waiting.push({ ...book, title: 'Liked' });
    feel.next.mockResolvedValueOnce({ book, saved });
    expect(await warm.warmNext()).toBe('ai');
    expect(feel.fill).toHaveBeenCalledOnce();
    expect(feel.fillAnswers).not.toHaveBeenCalled();
    expect(await warm.warmNext()).toBe('ai');
    expect(feel.fillAnswers.mock.lastCall![0].title).toBe('Liked');
    expect(feel.queueAnswers).not.toHaveBeenCalled();
  });

  it('goes on to candidates once no reader’s book waits, those on the library’s lists first', async () => {
    const { warm, feel } = answering([titled(2, 'Award')]);
    for (let i = 0; i < 3; i++) expect(await warm.warmNext()).toBe('ai');
    expect(feel.fillAnswers.mock.calls.map(([asked]) => asked.title)).toEqual(['Listed 0', 'Award 0', 'Award 1']);
    expect(feel.queueAnswers.mock.calls[1][0][0]).toMatchObject({ candidate: true });
  });

  it('stops looking once enough are queued, and looks again only when they are done', async () => {
    const { warm, titles, feel, waiting } = answering([titled(ANSWERS_PER_LOOK, 'Award'), titled(1, 'Late')]);
    await warm.warmNext();
    expect(feel.queueAnswers).toHaveBeenCalledTimes(2);
    await warm.warmNext();
    expect(titles.catalog).toHaveBeenCalledOnce();
    waiting.length = 0;
    await warm.warmNext();
    expect(titles.catalog).toHaveBeenCalledTimes(2);
  });

  it('looks once an hour while none lacks them, and not while the AI cannot be asked', async () => {
    vi.useFakeTimers();
    const { warm, titles, feel } = answering([titled(3, 'Award')], () => false);
    feel.aiReady.mockResolvedValueOnce(false);
    for (let i = 0; i < 3; i++) expect(await warm.warmNext()).toBeNull();
    expect(titles.catalog).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(HOUR);
    await warm.warmNext();
    expect(titles.catalog).toHaveBeenCalledTimes(2);
  });

  it('looks through no candidates while no matching model is chosen', async () => {
    const { warm, titles, feel } = answering([titled(2, 'Award')]);
    feel.matching.mockResolvedValue(false);
    expect(await warm.warmNext()).toBeNull();
    expect(titles.catalog).not.toHaveBeenCalled();
  });

  it('logs a failed call and a failed look', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { warm, feel, titles } = answering([]);
    feel.fillAnswers.mockRejectedValueOnce(new Error('timeout'));
    titles.catalog.mockRejectedValueOnce(new Error('db down'));
    expect(await warm.warmNext()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('operation=queue_answers'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('operation=answers'));
  });
});
