import { setImmediate as nextStep } from 'node:timers/promises';

import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CandidateFillService, IDLE_GAP_MS } from '../candidates/candidate-fill.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DISCOVER_LIKE_BUILD_DELAY_MS, PASS_GAP_MS, REVIEWS_WAITING_BUILD_DELAY_MS } from '../discover.constants';
import { FeelWarmService } from '../feel/feel-warm.service';
import { FeelService } from '../feel/feel.service';
import { RECORD_VERSION, type BookRecord } from '../pipeline/book-record';
import { workKey } from '../pipeline/work-identity';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import { MyReviewAiService } from './my-review-ai.service';
import { hashReviewInput } from './my-review-prompt';
import { MyReviewsRepository, type ReviewPosition } from './my-reviews.repository';
import { MyReviewsService, type MyReviewEvidence } from './my-reviews.service';

const NOTE = 'The lead plans carefully and drives each decision. I found the atmosphere rather lonely. The quiet ending left me sad for days.';
const OTHER = 'It was warm and funny throughout.';
const named = { text: 'careful planning changes the stakes', letter: 'c' };
const answer = {
  confirmed: [{ index: 0, quote: 'drives each decision' }],
  contradicted: [{ index: 1, quote: 'atmosphere rather lonely' }],
  named: [{ ...named, quote: 'The lead plans carefully' }],
  moods: { sad: { value: 0.8, confidence: 0.9 } },
  characters: { drives: { value: 0.8, confidence: 0.8 }, clever: { value: 0.9, confidence: 1 } },
  moodQuotes: ['left me sad for days'],
  characterQuotes: ['I found the atmosphere'],
};
const work = { title: 'Fixture Work 301', authors: ['Fixture Author 301'] };
const record: BookRecord = {
  version: RECORD_VERSION,
  kind: 'fiction',
  about: 'A choice changes how a group works together.',
  known: 'some',
  appeal: [
    { text: 'difficult choices with lasting effects', spread: 'some', letter: 'p' },
    { text: 'a reassuring atmosphere', spread: 'some', letter: 'a' },
  ],
  putOffs: [],
  tags: [],
  subgenres: [],
  reviewsRead: 4,
};
const key = workKey(work);
const model = { connectionId: 3, model: 'fixture' };
const START = Date.parse('2026-12-29T12:00:00Z');
const MINUTE_MS = 60_000;

type Saved = Parameters<MyReviewsRepository['save']>[1];
type Input = Parameters<MyReviewsRepository['current']>[0];
type Extract = MyReviewAiService['extract'];

async function setup() {
  const notes = new Map<string, ReviewPosition & { note: string; order: number }>();
  let order = 0;
  const data = new Map<string, Saved>();
  const due = new Map<number, Date>();
  const keepEarlierDue = (userId: number, at: Date) => {
    const previous = due.get(userId);
    if (!previous || at < previous) due.set(userId, at);
  };
  const pref = new Map<number, { enabled: boolean; generation: number }>();
  const preference = (userId: number) => pref.get(userId) ?? { enabled: true, generation: 0 };
  const unshown = new Set<number>();
  const notesFor = (userId: number, note: string | null, bookId = 8) => {
    const id = `${userId}:${bookId}`;
    if (note === null) notes.delete(id);
    else notes.set(id, { userId, bookId, note, order: ++order });
    data.delete(id);
  };
  notesFor(1, NOTE);
  const toRow = ({ userId, bookId, note }: ReviewPosition & { note: string }) => {
    const saved = data.get(`${userId}:${bookId}`);
    return {
      userId,
      bookId,
      note,
      generation: preference(userId).generation,
      ...work,
      seriesName: null,
      description: null,
      audibleId: null,
      goodreadsId: null,
      savedKey: saved?.workKey,
      recordHash: saved?.recordHash,
      reviewHash: saved?.reviewHash,
      extraction: saved?.extraction ?? null,
      vectorModel: saved?.vectorModel ?? null,
    };
  };
  const repo = {
    preference: vi.fn((userId: number) => Promise.resolve({ enabled: preference(userId).enabled, shown: !unshown.has(userId) })),
    markShown: vi.fn((userId: number) => {
      unshown.delete(userId);
      return Promise.resolve();
    }),
    setEnabled: vi.fn((userId: number, enabled: boolean) => {
      const before = preference(userId);
      if (before.enabled !== enabled) pref.set(userId, { enabled, generation: before.generation + 1 });
      if (!enabled) for (const [id, row] of data) if (row.userId === userId) data.delete(id);
      return Promise.resolve();
    }),
    current: vi.fn(({ userId, bookId, generation, reviewHash }: Input) => {
      const note = notes.get(`${userId}:${bookId}`)?.note;
      const current = preference(userId);
      return Promise.resolve(current.enabled && current.generation === generation && note !== undefined && hashReviewInput(note) === reviewHash);
    }),
    save: vi.fn(async (generation: number, row: Saved) => {
      if (!(await repo.current({ ...row, generation }))) return false;
      data.set(`${row.userId}:${row.bookId}`, { ...data.get(`${row.userId}:${row.bookId}`), ...row });
      keepEarlierDue(row.userId, new Date(Date.now() + REVIEWS_WAITING_BUILD_DELAY_MS));
      return true;
    }),
    scan: vi.fn((after: ReviewPosition, limit: number, reader?: number) =>
      Promise.resolve(
        [...notes.values()]
          .filter(({ userId, bookId }) => {
            const pastCursor = userId > after.userId || (userId === after.userId && bookId > after.bookId);
            return pastCursor && (reader === undefined || reader === userId) && preference(userId).enabled;
          })
          .sort((a, b) => a.userId - b.userId || a.bookId - b.bookId)
          .slice(0, limit)
          .map(toRow),
      ),
    ),
    scanUnread: vi.fn((limit: number) =>
      Promise.resolve(
        [...notes.values()]
          .filter(({ userId, bookId }) => preference(userId).enabled && !data.has(`${userId}:${bookId}`))
          .sort((a, b) => b.order - a.order)
          .slice(0, limit)
          .map(toRow),
      ),
    ),
    readPage: vi.fn((userId: number, after: number, limit: number) =>
      Promise.resolve(
        [...data.values()]
          .filter((row) => row.userId === userId && row.bookId > after && preference(userId).enabled && row.extraction)
          .sort((a, b) => a.bookId - b.bookId)
          .slice(0, limit),
      ),
    ),
  };
  const ai = {
    extract: vi.fn<Extract>().mockResolvedValue({ status: 'ok', value: answer }),
    embed: vi.fn<MyReviewAiService['embed']>().mockResolvedValue({ status: 'ok', value: [Float32Array.of(1, 0)] }),
  };
  const feel = {
    aiOn: vi.fn().mockResolvedValue(true),
    aiReady: vi.fn().mockResolvedValue(true),
    restAi: vi.fn(),
    budgetLeft: vi.fn().mockResolvedValue(true),
    records: vi.fn().mockResolvedValue(new Map([[key, record]])),
    queue: vi.fn<FeelService['queue']>().mockResolvedValue(1),
    next: vi.fn().mockResolvedValue(null),
    nextUnanswered: vi.fn().mockResolvedValue(null),
    takeProgress: vi.fn(() => ({ hardcover: 0, records: 0, answers: 0 })),
  };
  const leases = new Map<string, number>();
  const queuedAt = new Map<string, number>();
  const cache = {
    claimLease: vi.fn((_kind: string, _domain: string, key: string, now: Date, until: Date) => {
      if ((leases.get(key) ?? 0) > now.getTime()) return Promise.resolve(false);
      leases.set(key, until.getTime());
      return Promise.resolve(true);
    }),
    releaseLease: vi.fn((_kind: string, _domain: string, key: string, held: Date, next: Date) => {
      if (leases.get(key) === held.getTime()) leases.set(key, next.getTime());
      return Promise.resolve();
    }),
    getMany: vi.fn(() => Promise.resolve(queuedAt)),
    setMany: vi.fn((_kind: string, _domain: string, values: Map<string, number>) => {
      for (const [key, value] of values) queuedAt.set(key, value);
      return Promise.resolve();
    }),
    markDue: vi.fn((userId: number, at: Date) => {
      keepEarlierDue(userId, at);
      return Promise.resolve();
    }),
  };
  const ranking = { get: vi.fn().mockResolvedValue({ enabled: true }), matchModel: vi.fn().mockResolvedValue(model) };
  const withSend = <T extends { status: string }>(sent: () => void, attempt: (markSent: () => void) => Promise<T>) => {
    let called = false;
    return attempt(() => {
      called = true;
      sent();
    }).then((result) => {
      if (!called && result.status !== 'waiting') sent();
      return result;
    });
  };
  const reviewAi: Pick<MyReviewAiService, 'extract' | 'embed'> = {
    extract: (prompt, current, sent) => withSend(sent, (markSent) => ai.extract(prompt, current, markSent)),
    embed: (texts, model, current, sent) => withSend(sent, (markSent) => ai.embed(texts, model, current, markSent)),
  };
  const context = await Test.createTestingModule({
    providers: [
      MyReviewsService,
      { provide: MyReviewsRepository, useValue: repo },
      { provide: MyReviewAiService, useValue: reviewAi },
      { provide: FeelService, useValue: feel },
      { provide: TasteSettingsService, useValue: ranking },
      { provide: DiscoverStoreRepository, useValue: cache },
    ],
  }).compile();
  const service = context.get(MyReviewsService);
  const read = async (userId: number) => {
    const rows: MyReviewEvidence[] = [];
    for await (const row of service.readForUser(userId)) rows.push(row);
    return rows;
  };
  return { service, repo, ai, feel, data, notesFor, read, cache, due, ranking, leases, unshown };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => vi.restoreAllMocks());

async function setupTicks() {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
  const fixture = await setup();
  const { ai, repo, feel, ranking, service, cache } = fixture;
  const claim = cache.claimLease.getMockImplementation()!;
  cache.claimLease.mockImplementation(async (...args) => {
    await nextStep();
    return claim(...args);
  });
  const scan = repo.scan.getMockImplementation()!;
  repo.scan.mockImplementation(async (...args) => {
    await nextStep();
    return scan(...args);
  });
  const unread = repo.scanUnread.getMockImplementation()!;
  repo.scanUnread.mockImplementation(async (...args) => {
    await nextStep();
    return unread(...args);
  });
  const requests: number[] = [];
  ai.extract.mockImplementation(async (_prompt, current, sent) => {
    await nextStep();
    if (!(await current())) return { status: 'waiting' };
    sent();
    requests.push(Date.now());
    return { status: 'ok', value: answer };
  });
  ai.embed.mockImplementation(async (_texts, _model, current, sent) => {
    await nextStep();
    if (!(await current())) return { status: 'waiting' };
    sent();
    requests.push(Date.now());
    return { status: 'ok', value: [Float32Array.of(1, 0)] };
  });
  const catalog = vi.fn(() => nextStep([]));
  const config = {
    getConfig: vi.fn(() => nextStep({ audible: { enabled: true, domain: 'audible.com' } })),
  };
  const candidates = new CandidateFillService(
    { catalog, saved: () => nextStep(new Map()), pages: () => [] } as never,
    {} as never,
    feel as never,
    { missing: () => nextStep([]) } as never,
    ranking as never,
    config as never,
    cache as never,
  );
  const warm = new FeelWarmService(
    feel as never,
    cache as never,
    { nodeEnv: 'development' },
    undefined,
    undefined,
    candidates,
    undefined,
    undefined,
    service,
  );
  const candidateTurn = vi.spyOn(candidates, 'turn');
  const wake = vi.spyOn(service, 'read');
  const tick = async (minute: number) => {
    clock.mockReturnValue(START + minute * MINUTE_MS);
    await warm.tick();
    await Promise.all([candidateTurn.mock.results.at(-1)!.value, wake.mock.results.at(-1)!.value]);
  };
  const rotations = () => repo.scan.mock.calls.filter(([, , reader]) => reader === undefined);
  const expectRequestCap = () => {
    for (const at of requests) expect(requests.filter((request) => request >= at && request < at + PASS_GAP_MS).length).toBeLessThanOrEqual(4);
  };
  return { ...fixture, tick, rotations, requests, expectRequestCap, config, catalog };
}

describe('MyReviewsService', () => {
  it('reads a new note at the next idle tick and keeps review and candidate gaps independent', async () => {
    const { tick, notesFor, ai, rotations, leases, config, catalog, expectRequestCap } = await setupTicks();
    notesFor(1, null);
    config.getConfig.mockResolvedValueOnce({ audible: { enabled: false, domain: 'audible.com' } });
    await tick(0);
    expect(leases.get('candidates')).toBe(START + PASS_GAP_MS);
    expect(rotations()).toHaveLength(1);
    for (let minute = 1; minute <= 65; minute++) {
      if (minute === 6) notesFor(1, NOTE);
      await tick(minute);
      if (minute === 5) expect(leases.get('candidates')).toBe(START + PASS_GAP_MS + IDLE_GAP_MS);
      if (minute === 6) expect(ai.extract).toHaveBeenCalledOnce();
    }
    expect(rotations()).toHaveLength(13);
    expect(config.getConfig).toHaveBeenCalledTimes(3);
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(leases.get('candidates')).toBe(START + PASS_GAP_MS + 2 * IDLE_GAP_MS);
    expectRequestCap();
  });

  it('reads a new note within two sending turns while both scans work through a backlog of 100', async () => {
    const { tick, notesFor, data, rotations, repo, requests, expectRequestCap } = await setupTicks();
    for (let bookId = 9; bookId < 108; bookId++) notesFor(1, NOTE, bookId);
    await tick(0);
    expect([...data.keys()]).toEqual(['1:8', '1:9']);
    notesFor(1, NOTE, 108);
    for (let minute = 1; minute <= 65; minute++) {
      await tick(minute);
      if (minute === 10) {
        expect(new Set(requests.slice(4)).size).toBeLessThanOrEqual(2);
        expect(data.has('1:108')).toBe(true);
      }
    }
    expect(rotations().length).toBeGreaterThan(1);
    expect(repo.scanUnread.mock.calls.length).toBeGreaterThan(1);
    expect(data.size).toBe(28);
    expectRequestCap();
  });

  it('keeps refreshing after a matching model change and reads a new note within two sending turns', async () => {
    const { tick, notesFor, ranking, feel, data, ai, requests, expectRequestCap } = await setupTicks();
    for (let bookId = 9; bookId < 28; bookId++) notesFor(1, NOTE, bookId);
    for (let minute = 0; minute <= 45; minute++) await tick(minute);
    expect(data.size).toBe(20);
    expect([...data.values()].every((row) => row.vectorModel?.model === model.model)).toBe(true);
    const changedModel = { ...model, model: 'replacement' };
    ranking.matchModel.mockResolvedValue(changedModel);
    const refreshed = () => [...data.values()].filter((row) => row.vectorModel?.model === changedModel.model).length;
    for (let minute = 46; minute <= 105; minute++) {
      if (minute === 51) notesFor(1, NOTE, 28);
      const before = refreshed();
      await tick(minute);
      if (minute % 5 === 0 && before < 21) expect(refreshed()).toBeGreaterThan(before);
      if (minute === 55) expect(data.get('1:28')?.vectorModel).toEqual(changedModel);
    }
    expect(refreshed()).toBe(21);
    expect(ai.extract).toHaveBeenCalledTimes(21);
    expect(requests.filter((at) => at >= START + 50 * MINUTE_MS)).toHaveLength(22);

    const initialHash = data.get('1:27')!.recordHash;
    feel.records.mockResolvedValue(new Map([[key, { ...record, about: 'A different description after refreshing the record.' }]]));
    for (let minute = 106; minute <= 165; minute++) await tick(minute);
    expect(data.get('1:27')?.recordHash).not.toBe(initialHash);
    expect(ai.extract).toHaveBeenCalledTimes(42);
    expectRequestCap();
  });

  it('reads two new reviews, then reads an edit when its evidence is removed', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, data, notesFor } = await setup();
    notesFor(2, NOTE);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(ai.embed).toHaveBeenCalledTimes(2);
    expect([...data.keys()]).toEqual(['1:8', '2:8']);

    notesFor(1, OTHER);
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
    expect(data.get('1:8')?.reviewHash).toBe(hashReviewInput(OTHER));
  });

  it('caps a turn at four requests and keeps both scans idle during the cooldown', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, notesFor } = await setup();
    notesFor(1, NOTE, 9);
    notesFor(1, NOTE, 10);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(ai.embed).toHaveBeenCalledTimes(2);
    repo.scan.mockClear();

    clock.mockReturnValue(START + PASS_GAP_MS - 1);
    await service.read();
    expect(repo.scanUnread).not.toHaveBeenCalled();
    expect(repo.scan).not.toHaveBeenCalled();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(ai.embed).toHaveBeenCalledTimes(2);

    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
    expect(ai.embed).toHaveBeenCalledTimes(3);
  });

  it('releases an empty wake immediately and reads a note on the next minute', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, feel, notesFor, leases } = await setup();
    const info = vi.spyOn(Logger.prototype, 'log');
    notesFor(1, null);
    await service.read();
    expect(ai.extract).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
    expect(feel.queue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(leases.get('my-reviews')).toBe(START);

    notesFor(1, NOTE);
    clock.mockReturnValue(START + 60_000);
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
  });

  it('reads an unread note under the same lease when the due rotation sends nothing', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, notesFor, cache, leases, data } = await setup();
    notesFor(1, null);
    for (let bookId = 1; bookId <= 101; bookId++) notesFor(1, 'Too short', bookId);
    notesFor(1, NOTE, 200);
    leases.set('my-reviews', START + 60_000);
    await service.read();

    clock.mockReturnValue(START + 60_000);
    await service.read();
    expect(repo.scan.mock.invocationCallOrder[0]).toBeLessThan(repo.scanUnread.mock.invocationCallOrder[0]);
    expect(cache.claimLease).toHaveBeenCalledTimes(2);
    expect(cache.releaseLease).toHaveBeenCalledOnce();
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(data.has('1:200')).toBe(true);
  });

  it('lets the next wake read unread notes after a rotation fails', async () => {
    const { service, ai, repo } = await setup();
    repo.scan.mockRejectedValueOnce(new Error('scan failed'));
    await service.read();
    expect(repo.scanUnread).not.toHaveBeenCalled();
    await service.read();
    expect(repo.scanUnread).toHaveBeenCalledOnce();
    expect(ai.extract).toHaveBeenCalledOnce();
  });

  it.each(['request limit', 'provider wait', 'monthly budget'])('finishes vectors left by a wake after hitting the %s', async (reason) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, feel, notesFor, data } = await setup();
    notesFor(1, null);
    await service.read();
    clock.mockReturnValue(START + MINUTE_MS);
    notesFor(1, NOTE, 10);
    if (reason === 'request limit') {
      notesFor(1, NOTE, 9);
      notesFor(1, NOTE);
      ai.extract.mockResolvedValueOnce({ status: 'ok', value: { ...answer, named: [] } });
    }
    if (reason === 'provider wait') ai.embed.mockResolvedValueOnce({ status: 'waiting' });
    if (reason === 'monthly budget') feel.budgetLeft.mockResolvedValueOnce(false);
    await service.read();
    expect(data.get('1:10')?.vectorModel).toBeNull();
    const extracts = ai.extract.mock.calls.length;

    clock.mockReturnValue(START + MINUTE_MS + PASS_GAP_MS);
    await service.read();
    expect(data.get('1:10')?.vectorModel).toEqual(model);
    expect(ai.extract).toHaveBeenCalledTimes(extracts);
  });

  it('scans nothing when another process holds the review lease', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, leases } = await setup();
    leases.set('my-reviews', START + 60_000);
    await service.read();
    expect(repo.scanUnread).not.toHaveBeenCalled();
    expect(repo.scan).not.toHaveBeenCalled();
    expect(ai.extract).not.toHaveBeenCalled();
  });

  it.each(['ranking off', 'AI off', 'reader off', 'daily cap', 'monthly budget'])('sends nothing on a wake with %s', async (reason) => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, ranking, feel, cache, leases } = await setup();
    if (reason === 'ranking off') ranking.get.mockResolvedValue({ enabled: false });
    if (reason === 'AI off') feel.aiOn.mockResolvedValue(false);
    if (reason === 'reader off') await service.setEnabled(1, false);
    if (reason === 'daily cap') feel.aiReady.mockResolvedValue(false);
    if (reason === 'monthly budget') ai.extract.mockResolvedValue({ status: 'waiting' });
    await service.read();
    expect(repo.save).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
    if (reason === 'monthly budget') {
      expect(ai.extract).toHaveBeenCalledTimes(2);
      expect(leases.get('my-reviews')).toBe(START);
    } else {
      expect(ai.extract).not.toHaveBeenCalled();
    }
    if (reason === 'ranking off' || reason === 'AI off') {
      expect(cache.claimLease).not.toHaveBeenCalled();
      expect(repo.scanUnread).not.toHaveBeenCalled();
    }
  });

  it('leaves the rotating cursor alone and lets rotation find an old note beyond the newest 100', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, notesFor, data } = await setup();
    notesFor(1, null);
    notesFor(1, NOTE, 200);
    for (let bookId = 1; bookId <= 101; bookId++) notesFor(1, 'Too short', bookId);

    await service.read();
    await service.read();
    expect(ai.extract).not.toHaveBeenCalled();
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(repo.scan).toHaveBeenNthCalledWith(2, { userId: 1, bookId: 100 }, 100);
    expect(data.has('1:200')).toBe(true);
  });

  it('only offers the same missing record to the queue once an hour', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, feel, ai } = await setup();
    feel.records.mockResolvedValue(new Map());
    await service.read();
    clock.mockReturnValue(START + 60_000);
    await service.read();
    expect(feel.queue).toHaveBeenCalledOnce();
    clock.mockReturnValue(START + 60 * 60_000);
    await service.read();
    expect(feel.queue).toHaveBeenCalledTimes(2);
    expect(ai.extract).not.toHaveBeenCalled();
  });

  it('offers a missing record again next minute when the queue accepted nothing', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, feel, cache, notesFor } = await setup();
    notesFor(1, null);
    await service.read();
    notesFor(1, NOTE);
    clock.mockReturnValue(START + MINUTE_MS);
    feel.records.mockResolvedValue(new Map());
    feel.queue.mockResolvedValueOnce(0);
    await service.read();
    expect(cache.setMany).not.toHaveBeenCalled();
    clock.mockReturnValue(START + 2 * MINUTE_MS);
    await service.read();
    expect(feel.queue).toHaveBeenCalledTimes(2);
    expect(cache.setMany).toHaveBeenCalledOnce();
  });

  it.each(['read marks', 'write marks', 'queue records'])('still reads ready reviews when it fails to %s', async (operation) => {
    const { service, feel, ai, repo, cache, notesFor, data } = await setup();
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    notesFor(1, NOTE, 9);
    const scan = repo.scan.getMockImplementation()!;
    repo.scan.mockImplementation(async (...args) =>
      (await scan(...args)).map((row) => (row.bookId === 9 ? { ...row, title: 'Book without a record' } : row)),
    );
    if (operation === 'read marks') cache.getMany.mockRejectedValueOnce(new Error(NOTE));
    if (operation === 'write marks') cache.setMany.mockRejectedValueOnce(new Error(NOTE));
    if (operation === 'queue records') feel.queue.mockRejectedValueOnce(new Error(NOTE));
    await service.read();
    expect(warning).toHaveBeenCalledOnce();
    expect(feel.queue).toHaveBeenCalledTimes(operation === 'read marks' ? 0 : 1);
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(data.has('1:8')).toBe(true);
  });

  it.each(['settings', 'connection', 'note lookup'])('ends a scan without holding the note when %s fails before sending', async (fault) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, feel, repo, leases, data, notesFor } = await setup();
    notesFor(1, NOTE, 9);
    const error = new Error('Dependency unavailable');
    if (fault === 'settings') feel.aiReady.mockRejectedValueOnce(error);
    if (fault === 'connection') ai.extract.mockRejectedValueOnce(error);
    if (fault === 'note lookup') {
      repo.current.mockRejectedValueOnce(error);
      ai.extract.mockImplementationOnce(async (_prompt, current) => {
        await current();
        return { status: 'waiting' };
      });
    }
    await service.read();
    expect(repo.scanUnread).not.toHaveBeenCalled();
    expect(data.size).toBe(0);
    expect(leases.get('my-reviews')).toBe(START);

    clock.mockReturnValue(START + MINUTE_MS);
    await service.read();
    expect(data.size).toBe(2);
  });

  it('gives back the lease immediately when the scan throws', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, leases } = await setup();
    repo.scan.mockRejectedValueOnce(new Error('scan failed'));
    await service.read();
    expect(leases.get('my-reviews')).toBe(START);
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
  });

  it('holds the lease through a slow pass and starts the cooldown when it ends', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, cache, leases } = await setup();
    const requested = deferred<void>();
    const reply = deferred<Awaited<ReturnType<Extract>>>();
    ai.extract.mockImplementationOnce(async () => {
      requested.resolve();
      return reply.promise;
    });
    const pass = service.read();
    await requested.promise;
    const finishedAt = START + 4 * 60_000;
    clock.mockReturnValue(finishedAt);
    expect(await cache.claimLease('feel', 'lease', 'my-reviews', new Date(finishedAt), new Date(finishedAt + 60_000))).toBe(false);

    reply.resolve({ status: 'ok', value: answer });
    await pass;
    expect(leases.get('my-reviews')).toBe(finishedAt + PASS_GAP_MS);
  });

  it('gives back the lease on shutdown and stops sending after the current step', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, notesFor, leases } = await setup();
    notesFor(2, NOTE);
    const requested = deferred<void>();
    const reply = deferred<Awaited<ReturnType<Extract>>>();
    ai.extract.mockImplementationOnce(async (_prompt, _current, sent) => {
      sent();
      requested.resolve();
      return reply.promise;
    });
    const pass = service.read();
    await requested.promise;
    expect(leases.get('my-reviews')).toBeGreaterThan(START + PASS_GAP_MS);
    await service.onModuleDestroy();
    expect(leases.get('my-reviews')).toBe(START + PASS_GAP_MS);
    reply.resolve({ status: 'ok', value: answer });
    await pass;
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('marks a newly read review once, even when the pass also saves its vectors', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache } = await setup();
    await service.read();
    expect(cache.markDue.mock.calls).toEqual([[1, new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS)]]);
  });

  it('marks a newly read edit with the shorter delay', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache, notesFor } = await setup();
    await service.read();
    cache.markDue.mockClear();
    const editedAt = START + 5 * 60 * 1000;
    clock.mockReturnValue(editedAt);
    notesFor(1, OTHER);
    await service.read();
    expect(cache.markDue.mock.calls).toEqual([[1, new Date(editedAt + DISCOVER_LIKE_BUILD_DELAY_MS)]]);
  });

  it('coalesces several passes into one due time and brings it forward on the last read', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache, due, notesFor } = await setup();
    for (const bookId of [9, 10, 11, 12]) notesFor(1, NOTE, bookId);
    const waitingDue = new Date(START + REVIEWS_WAITING_BUILD_DELAY_MS);
    await service.read();
    expect(due.get(1)).toEqual(waitingDue);
    expect(cache.markDue).not.toHaveBeenCalled();
    clock.mockReturnValue(START + 5 * 60 * 1000);
    await service.read();
    expect(due.get(1)).toEqual(waitingDue);
    expect(cache.markDue).not.toHaveBeenCalled();
    clock.mockReturnValue(START + 10 * 60 * 1000);
    await service.read();
    expect(due).toEqual(new Map([[1, new Date(START + 10 * 60 * 1000 + DISCOVER_LIKE_BUILD_DELAY_MS)]]));
    expect(cache.markDue.mock.calls).toEqual([[1, new Date(START + 10 * 60 * 1000 + DISCOVER_LIKE_BUILD_DELAY_MS)]]);
  });

  it('marks each of two readers once after the same pass', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache, notesFor } = await setup();
    notesFor(2, NOTE);
    await service.read();
    const at = new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS);
    expect(cache.markDue.mock.calls).toEqual([
      [1, at],
      [2, at],
    ]);
  });

  it('waits for an unread review beyond the current page', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache, due, notesFor } = await setup();
    for (let bookId = 9; bookId <= 107; bookId++) notesFor(1, 'Too short', bookId);
    notesFor(1, NOTE, 108);
    await service.read();
    expect(cache.markDue).not.toHaveBeenCalled();
    expect(due.get(1)).toEqual(new Date(START + REVIEWS_WAITING_BUILD_DELAY_MS));
  });

  it('does not mark a pass with no new saves', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache } = await setup();
    await service.read();
    cache.markDue.mockClear();
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(cache.markDue).not.toHaveBeenCalled();
  });

  it('keeps the saved due time after an outage when other reviews are unread', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, cache, due, notesFor } = await setup();
    notesFor(1, NOTE, 9);
    notesFor(1, NOTE, 10);
    ai.extract.mockResolvedValueOnce({ status: 'ok', value: answer }).mockResolvedValueOnce({ status: 'outage' });
    await service.read();
    expect(cache.markDue).not.toHaveBeenCalled();
    expect(due.get(1)).toEqual(new Date(START + REVIEWS_WAITING_BUILD_DELAY_MS));
  });

  it('reads past a failing newest note and holds its retries for an hour', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, data, notesFor } = await setup();
    notesFor(1, null);
    await service.read();
    notesFor(1, NOTE);
    clock.mockReturnValue(START + MINUTE_MS);
    for (let bookId = 9; bookId <= 11; bookId++) notesFor(1, NOTE, bookId);
    repo.save.mockRejectedValueOnce(new Error(NOTE));
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
    expect(ai.embed).toHaveBeenCalledOnce();
    expect(data.has('1:11')).toBe(false);
    expect(data.has('1:10')).toBe(true);
    expect(data.has('1:9')).toBe(true);
    expect(data.has('1:8')).toBe(false);

    clock.mockReturnValue(START + MINUTE_MS + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(4);
    expect(data.has('1:8')).toBe(true);
    expect(data.has('1:11')).toBe(false);

    clock.mockReturnValue(START + MINUTE_MS + IDLE_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(5);
    expect(data.has('1:11')).toBe(true);
  });

  it('schedules a rebuild once the only unread note is held back after a processing error', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, cache, due, notesFor } = await setup();
    notesFor(1, NOTE, 9);
    ai.extract.mockResolvedValueOnce({ status: 'ok', value: answer }).mockImplementationOnce((_prompt, _current, sent) => {
      sent();
      return Promise.reject(new Error(NOTE));
    });
    await service.read();
    expect(cache.markDue).toHaveBeenCalledOnce();
    expect(due.get(1)).toEqual(new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS));
  });

  it('keeps the saved due time when the unread check fails', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, repo, cache, due } = await setup();
    const scan = repo.scan.getMockImplementation()!;
    repo.scan.mockImplementation((after, limit, reader) => (reader === undefined ? scan(after, limit, reader) : Promise.reject(new Error(NOTE))));
    await service.read();
    expect(cache.markDue).not.toHaveBeenCalled();
    expect(due.get(1)).toEqual(new Date(START + REVIEWS_WAITING_BUILD_DELAY_MS));
  });

  it('does not wait for a review held back by the outage retry timer', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, cache, notesFor } = await setup();
    notesFor(1, NOTE, 9);
    ai.extract.mockResolvedValueOnce({ status: 'ok', value: answer }).mockResolvedValueOnce({ status: 'outage' });
    await service.read();
    expect(cache.markDue.mock.calls).toEqual([[1, new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS)]]);
  });

  it('logs a failed mark without leaking the review or skipping another reader', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, cache, notesFor, due } = await setup();
    notesFor(2, NOTE);
    cache.markDue.mockRejectedValueOnce(new Error(NOTE));
    await service.read();
    expect(due.get(1)).toEqual(new Date(START + REVIEWS_WAITING_BUILD_DELAY_MS));
    expect(due.get(2)).toEqual(new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('[discover.my_reviews_fill] [fail] userId=1'));
    expect(JSON.stringify(warning.mock.calls)).not.toContain(NOTE);
  });

  it('marks a rebuild with the shorter delay when switched off', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, cache } = await setup();
    await service.setEnabled(1, false);
    expect(cache.markDue.mock.calls).toEqual([[1, new Date(START + DISCOVER_LIKE_BUILD_DELAY_MS)]]);
  });

  it('does not mark a rebuild when switched back on', async () => {
    const { service, cache } = await setup();
    await service.setEnabled(1, false);
    cache.markDue.mockClear();
    await service.setEnabled(1, true);
    expect(cache.markDue).not.toHaveBeenCalled();
  });

  it('sends nothing while ranking by taste is off', async () => {
    const { service, ai, repo, ranking } = await setup();
    ranking.get.mockResolvedValue({ enabled: false });
    await service.read();
    expect(repo.scan).not.toHaveBeenCalled();
    expect(ai.extract).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('offers the switch only while ranking and the opinions AI are on', async () => {
    const { service, feel, ranking } = await setup();
    expect(await service.settings(1)).toEqual({ enabled: true, available: true, shown: true });
    feel.aiOn.mockResolvedValueOnce(false);
    expect(await service.settings(1)).toEqual({ enabled: true, available: false, shown: true });
    ranking.get.mockResolvedValue({ enabled: false });
    expect(await service.settings(1)).toEqual({ enabled: true, available: false, shown: true });
    expect(await service.setEnabled(1, false)).toEqual({ enabled: false, available: false, shown: true });
  });

  it('sends no later note once ranking is turned off', async () => {
    const { service, ai, notesFor, ranking } = await setup();
    notesFor(2, OTHER);
    const sent: boolean[] = [];
    ai.extract.mockImplementation(async (_, current) => {
      sent.push(await current());
      ranking.get.mockResolvedValue({ enabled: false });
      return { status: 'waiting' };
    });
    await service.read();
    await service.read();
    expect(sent).toEqual([true, false]);
    ranking.get.mockResolvedValue({ enabled: true });
    ai.extract.mockImplementation(async (_, current) => {
      ranking.get.mockResolvedValue({ enabled: false });
      sent.push(await current());
      return { status: 'waiting' };
    });
    await service.read();
    expect(sent).toEqual([true, false, false]);
  });

  it('extracts once per reviewed copy and repeats only for changed text or record version', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, data, notesFor, feel, read } = await setup();
    await service.read();
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(1);
    expect(ai.embed).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...data.values()])).not.toContain('left me sad');
    expect(await read(1)).toEqual([
      {
        bookId: 8,
        workKey: key,
        confirmed: [record.appeal[0].text],
        contradicted: [record.appeal[1].text],
        named: [named],
        moods: answer.moods,
        characters: answer.characters,
        vectorModel: model,
        namedVectors: [Float32Array.of(1, 0)],
      },
    ]);
    notesFor(1, OTHER);
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    feel.records.mockResolvedValue(new Map([[key, { ...record, version: record.version + 1 }]]));
    clock.mockReturnValue(START + 2 * PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
  });

  it('does not send a short note and queues an own record first when it is missing', async () => {
    const { service, ai, notesFor, feel } = await setup();
    notesFor(1, 'Four very brief words.');
    await service.read();
    expect(ai.extract).not.toHaveBeenCalled();
    expect(feel.queue).not.toHaveBeenCalled();
    notesFor(1, NOTE);
    feel.records.mockResolvedValueOnce(new Map());
    await service.read();
    expect(feel.queue).toHaveBeenCalledWith([expect.objectContaining({ title: work.title, own: true, queuedWhileOn: true })]);
    expect(ai.extract).not.toHaveBeenCalled();
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
  });

  it('waits when the daily limit or monthly budget is spent without saving a failure', async () => {
    const { service, ai, feel, repo } = await setup();
    feel.aiReady.mockResolvedValue(false);
    await service.read();
    expect(ai.extract).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
    feel.aiReady.mockResolvedValue(true);
    ai.extract.mockResolvedValueOnce({ status: 'waiting' });
    await service.read();
    expect(repo.save).not.toHaveBeenCalled();
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(repo.save).toHaveBeenCalled();
  });

  it('stops an outage pass, leaves the review due and retries it after an hour', async () => {
    const { service, ai, repo, notesFor, read } = await setup();
    const start = new Date('2026-12-29T12:00:00Z').getTime();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    notesFor(2, OTHER);
    ai.extract.mockResolvedValueOnce({ status: 'outage' });
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(repo.save).not.toHaveBeenCalled();
    expect(await read(1)).toEqual([]);
    clock.mockReturnValue(start + PASS_GAP_MS);
    await service.read();
    expect(await read(2)).toHaveLength(1);
    clock.mockReturnValue(start + 60 * 60 * 1000 - 1);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(start + 60 * 60 * 1000);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
    expect(await read(1)).toHaveLength(1);
  });

  it('marks the switch as shown for that reader only and wakes nothing', async () => {
    const { service, repo, cache, ai, unshown } = await setup();
    unshown.add(1).add(2);
    expect(await service.settings(2)).toEqual({ enabled: true, available: true, shown: false });
    expect(await service.markShown(2)).toEqual({ enabled: true, available: true, shown: true });
    expect(repo.markShown).toHaveBeenCalledExactlyOnceWith(2);
    expect(unshown).toEqual(new Set([1]));
    expect(cache.markDue).not.toHaveBeenCalled();
    expect(cache.claimLease).not.toHaveBeenCalled();
    expect(ai.extract).not.toHaveBeenCalled();
  });

  it('asks for the AI calls kept for reviews', async () => {
    const { service, feel } = await setup();
    await service.read();
    expect(feel.aiReady).toHaveBeenCalledWith(true);
  });

  it.each([
    ['a failed reply', { status: 'failed' as const }],
    ['a reply that cannot be read', { status: 'ok' as const, value: {} }],
  ])('tries %s once more after an hour and then leaves it', async (_label, reply) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, read } = await setup();
    ai.extract.mockResolvedValue(reply);
    await service.read();
    expect(repo.save).not.toHaveBeenCalled();
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(START + 60 * MINUTE_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(repo.save).toHaveBeenCalledOnce();
    expect(await read(1)).toEqual([]);
    clock.mockReturnValue(START + 180 * MINUTE_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
  });

  it('keeps the saved evidence when reading a changed record fails', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, feel, read } = await setup();
    await service.read();
    const before = await read(1);
    feel.records.mockResolvedValue(new Map([[key, { ...record, version: record.version + 1 }]]));
    ai.extract.mockResolvedValue({ status: 'failed' });
    for (const minute of [2, 62, 182]) {
      clock.mockReturnValue(START + minute * MINUTE_MS);
      await service.read();
      expect(await read(1)).toEqual(before);
    }
    expect(ai.extract).toHaveBeenCalledTimes(3);
  });

  it('stops retrying a note the provider refuses for good', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo } = await setup();
    ai.extract.mockResolvedValue({ status: 'refused' });
    await service.read();
    expect(repo.save).toHaveBeenCalledOnce();
    clock.mockReturnValue(START + 180 * MINUTE_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
  });

  it('ends the turn and rests the AI when the account is refused, keeping every note due', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, repo, feel, notesFor } = await setup();
    notesFor(2, OTHER);
    ai.extract.mockResolvedValueOnce({ status: 'blocked' });
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(feel.restAi).toHaveBeenCalledOnce();
    expect(repo.save).not.toHaveBeenCalled();
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(3);
  });

  it.each(['failed', 'refused'] as const)('stops embedding a note whose vectors %s', async (status) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, read } = await setup();
    ai.embed.mockResolvedValue({ status });
    for (const minute of [0, 2, 62, 182, 302]) {
      clock.mockReturnValue(START + minute * MINUTE_MS);
      await service.read();
    }
    expect(ai.embed).toHaveBeenCalledTimes(status === 'failed' ? 2 : 1);
    expect(ai.extract).toHaveBeenCalledOnce();
    expect((await read(1))[0]).toMatchObject({ confirmed: [record.appeal[0].text], vectorModel: model, namedVectors: null });
  });

  it('rests embeddings for an hour when their account is refused, and still reads notes', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, feel, notesFor } = await setup();
    ai.embed.mockResolvedValueOnce({ status: 'blocked' });
    await service.read();
    notesFor(2, OTHER);
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledTimes(2);
    expect(ai.embed).toHaveBeenCalledTimes(1);
    expect(feel.restAi).not.toHaveBeenCalled();
    clock.mockReturnValue(START + 62 * MINUTE_MS);
    await service.read();
    expect(ai.embed.mock.calls.length).toBeGreaterThan(1);
  });

  it('keeps readers isolated, purges on opt-out, rejects a late answer even after re-enabling, and reads again', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, cache, data, notesFor, read } = await setup();
    await service.read();
    expect(await read(2)).toEqual([]);
    await service.setEnabled(1, false);
    expect(data.has('1:8')).toBe(false);
    expect(await read(1)).toEqual([]);
    expect(cache.markDue).toHaveBeenCalledWith(1, expect.any(Date));
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
    await service.setEnabled(1, true);

    clock.mockReturnValue(START + PASS_GAP_MS);
    const sent = deferred<void>();
    const reply = deferred<Awaited<ReturnType<Extract>>>();
    ai.extract.mockImplementationOnce(async () => {
      sent.resolve();
      return reply.promise;
    });
    const pass = service.read();
    await sent.promise;
    await service.setEnabled(1, false);
    await service.setEnabled(1, true);
    reply.resolve({ status: 'ok', value: answer });
    await pass;
    expect(await read(1)).toEqual([]);
    clock.mockReturnValue(START + 2 * PASS_GAP_MS);
    await service.read();
    expect(await read(1)).toHaveLength(1);
    expect(ai.extract).toHaveBeenCalledTimes(3);

    notesFor(2, OTHER);
    clock.mockReturnValue(START + 3 * PASS_GAP_MS);
    await service.read();
    expect(await read(2)).toHaveLength(1);
    notesFor(1, null);
    await service.read();
    expect(data.has('1:8')).toBe(false);
    expect(await read(1)).toEqual([]);
    expect(await read(2)).toHaveLength(1);
  });

  it('keeps the extraction when vectors are waiting and retries only the embeddings', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(START);
    const { service, ai, read } = await setup();
    ai.embed.mockResolvedValueOnce({ status: 'waiting' });
    await service.read();
    expect((await read(1))[0].namedVectors).toBeNull();
    clock.mockReturnValue(START + PASS_GAP_MS);
    await service.read();
    expect(ai.extract).toHaveBeenCalledOnce();
    expect(ai.embed).toHaveBeenCalledTimes(2);
    expect((await read(1))[0].namedVectors).toEqual([Float32Array.of(1, 0)]);
  });

  it('keeps text and derived phrases out of exceptions and logs', async () => {
    const { service, ai, repo, read } = await setup();
    const warning = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const echoed = new Error(`${NOTE} ${named.text}`);
    ai.extract.mockRejectedValueOnce(echoed);
    await service.read();
    repo.readPage.mockRejectedValueOnce(echoed);
    await expect(read(1)).rejects.toThrow('Could not read review evidence');
    expect(warning).toHaveBeenCalledOnce();
    expect(JSON.stringify(warning.mock.calls)).not.toContain(NOTE);
    expect(JSON.stringify(warning.mock.calls)).not.toContain(named.text);
  });
});
