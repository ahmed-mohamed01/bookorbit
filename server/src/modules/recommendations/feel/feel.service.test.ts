import { queuedBook } from '../candidates/candidate-fill.service';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { HardcoverRequestError } from '../../metadata-fetch/providers/hardcover/hardcover.errors';
import { ProviderThrottleError } from '../../metadata-fetch/provider-throttle.error';
import { MemoryDiscoverCache } from '../discover-cache';
import { opinionKey, type OpinionWarmResult } from '../opinions/discover-opinions.service';
import type { AudibleReview, OpinionBook, OpinionSources } from '../opinions/opinion-sources';
import { mergeTags, RECORD_VERSION, type BookRecord } from '../pipeline/book-record';
import { confirmFeel, FEEL_VERSION, type FeelProfile } from '../pipeline/feel';
import type { ReaderAnswers } from '../pipeline/reader-answers';
import { workKey } from '../pipeline/work-identity';
import { DiscoverSourceError } from '../providers/discover-source';
import { utcDay } from './feel-ai.service';
import { FeelReadError, FeelService, OWN_SOURCES_DAILY_CAP, OWN_SOURCES_REST_MS, recordDue, type SavedFeel } from './feel.service';
import { HardcoverFeelClient, type HardcoverFeelAnswer } from './hardcover-feel.client';
import { HardcoverRestingError, REFUSED_REST_MS } from './hardcover-rest';
import { HARDCOVER_DUE, SAVED_REVIEWS_VERSION, type ReaderReview, type RecordSource } from './reader-reviews';
import { RecordSourcesService } from './record-sources.service';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const profile: FeelProfile = { version: FEEL_VERSION, axes: { tone: { value: 0.8, confidence: 0.9 } }, themes: [] };
const aiProfile: FeelProfile = { version: FEEL_VERSION, axes: { pace: { value: 0.7, confidence: 0.6 } }, themes: [], sources: { pace: 'ai' } };
const otherRead: FeelProfile = { version: FEEL_VERSION, axes: { pace: { value: 0.1, confidence: 0.6 } }, themes: [], sources: { pace: 'ai' } };
const book = { title: 'Chrysalis', authors: ['RinoZ'], description: 'A blurb', genres: [], audibleId: null };
const profileKey = `feel:v1:${workKey(book)}`;
const record = {
  version: RECORD_VERSION,
  kind: 'fiction',
  about: 'a',
  subgenres: [],
  appeal: [],
  putOffs: [],
  tags: [],
  known: 'well',
  reviewsRead: 6,
} as const satisfies BookRecord;

const answers: ReaderAnswers = { moods: { dark: { value: 0.9, confidence: 0.8 } }, characters: {}, suits: 'Readers after a scare.' };

interface Options {
  apiKey?: string | null;
  aiOn?: boolean;
  underCap?: boolean;
  charge?: boolean;
  leaseFree?: boolean;
  record?: BookRecord | null;
  read?: FeelProfile;
  sources?: OpinionSources;
  sourcesDue?: boolean;
  warmFails?: boolean;
  /** The fetch answers, but the old saved copy stays and is still due. */
  refreshFails?: boolean;
  /** Own-book review fetches already made today. */
  asked?: number;
  /** A model is chosen to compare books. 'unreadable': the setting cannot be read. */
  model?: boolean | 'unreadable';
  /** Answers Hardcover's requests through the real client. */
  post?: (op: string) => Promise<unknown>;
  /** What an earlier process saved. */
  from?: { store: Map<string, unknown>; waiting: MemoryDiscoverCache };
}

function service(
  saved: SavedFeel | undefined,
  {
    apiKey = 'key',
    aiOn = false,
    underCap = true,
    charge = true,
    leaseFree = true,
    record = null,
    read = aiProfile,
    sources = undefined,
    sourcesDue = false,
    warmFails = false,
    refreshFails = false,
    asked = 0,
    model = true,
    post,
    from,
  }: Options = {},
) {
  const store = from?.store ?? new Map<string, unknown>(saved ? [[profileKey, saved]] : []);
  const waiting = from?.waiting ?? new MemoryDiscoverCache();
  if (asked) store.set(`feel:own-sources:${utcDay(Date.now())}`, { asked });
  const cache = {
    get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
    getMany: vi.fn((kind: string, domain: string, keys: string[]) =>
      Promise.resolve(new Map(keys.flatMap((key) => (store.has(`${kind}:${domain}:${key}`) ? [[key, store.get(`${kind}:${domain}:${key}`)]] : [])))),
    ),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
    claimLease: vi.fn(() => Promise.resolve(leaseFree)),
    releaseLease: vi.fn(() => Promise.resolve()),
    addDue: vi.fn(waiting.addDue.bind(waiting)),
    nextDue: vi.fn(waiting.nextDue.bind(waiting)),
    putOffDue: waiting.putOffDue.bind(waiting),
    removeDue: waiting.removeDue.bind(waiting),
  };
  const hardcover = {
    apiKey: vi.fn(() => Promise.resolve(apiKey)),
    restingUntil: vi.fn(() => Promise.resolve(0)),
    feel: vi.fn<() => Promise<HardcoverFeelAnswer | null>>(() => Promise.resolve({ feel: profile, rating: { rating: 4.4, count: 900 }, tags: [] })),
  };
  const ai = {
    serverChoice: vi.fn(() => Promise.resolve(aiOn ? { connectionId: 1, model: 'fast' } : null)),
    underCap: vi.fn(() => Promise.resolve(underCap)),
    charge: vi.fn(() => Promise.resolve(charge)),
    profile: vi.fn(() => Promise.resolve({ profile: read, record })),
    answers: vi.fn<() => Promise<ReaderAnswers>>(() => Promise.resolve(answers)),
  };
  let fetched = false;
  const opinions = {
    warmListeners: vi.fn<(book: OpinionBook) => Promise<void>>(() => Promise.resolve()),
    savedSources: vi.fn(() => Promise.resolve(sourcesDue && !fetched && !refreshFails ? undefined : sources)),
    savedState: vi.fn((books: OpinionBook[]) =>
      Promise.resolve(new Map(books.map((item) => [opinionKey(item), { sourcesDue: sourcesDue && !fetched, summarized: false, needsTones: false }]))),
    ),
    warm: vi.fn<(book: OpinionBook, withSummary: boolean) => Promise<OpinionWarmResult>>(() => {
      if (warmFails) return Promise.reject(new Error('Audible is down'));
      fetched = !refreshFails;
      return Promise.resolve({ guardianAsked: true, summaryCalled: false, summaryState: 'deferred' });
    }),
  };
  const recordSources = new RecordSourcesService(cache as never, { forBook: () => Promise.resolve([]) } as never);
  const tastes = {
    matchModel: vi.fn(() =>
      model === 'unreadable' ? Promise.reject(new Error('down')) : Promise.resolve(model ? { connectionId: 2, model: 'match' } : null),
    ),
  };
  const providers = { getConfig: () => Promise.resolve({ hardcover: { enabled: true, apiKey: 'key' } }) };
  const client = post && new HardcoverFeelClient({ post } as never, providers as never, cache as never);
  const feel = new FeelService(cache as never, (client ?? hardcover) as never, ai as never, opinions as never, recordSources, tastes);
  return { waiting, feel, client, hardcover, ai, opinions, cache, store, recordSources, tastes };
}

/** What a queued book says, without the mark of having been queued while the engine was on. */
function unmarked(value: unknown): unknown {
  return value && (JSON.parse(JSON.stringify(value, (key, part: unknown) => (key === 'queuedWhileOn' ? undefined : part))) as unknown);
}

describe('FeelService ratings', () => {
  it('keeps the Hardcover rating found with the moods', async () => {
    const { feel } = service(undefined);
    await feel.fill(book, false);
    expect((await feel.ratings([book])).get(workKey(book))).toEqual({ rating: 4.4, count: 900 });
  });

  it('uses the queued profile for a rating-only fill without rereading it or charging the AI', async () => {
    const saved = { profile, savedAt: Date.now(), hardcoverAsked: true };
    const { feel, hardcover, ai, cache } = service(saved);
    await feel.queue([book]);
    const next = await feel.next();
    expect(unmarked(next)).toEqual({ book, saved });
    await feel.fill(next!.book, true, next!.saved);
    expect(cache.get).not.toHaveBeenCalledWith('feel', 'v1', workKey(book));
    expect(hardcover.feel).toHaveBeenCalledWith(next!.book, 'key', false);
    expect(ai.charge).not.toHaveBeenCalled();
    expect(ai.profile).not.toHaveBeenCalled();
    expect((await feel.ratings([book])).get(workKey(book))?.rating).toBe(4.4);
  });

  it("doesn't queue a profiled book for a rating while Hardcover is off", async () => {
    const { feel } = service({ profile, savedAt: Date.now(), hardcoverAsked: false }, { apiKey: null });
    expect(await feel.queue([book])).toBe(0);
  });

  it('reads the moods of a profile the AI read while Hardcover was off, keeping that read', async () => {
    const aiOnly: FeelProfile = { ...aiProfile, aiLeads: true };
    const { feel, hardcover, ai, store } = service(
      { profile: aiOnly, savedAt: Date.now(), hardcoverAsked: false, record, recordAt: Date.now() },
      { aiOn: true },
    );
    expect(await feel.queue([book])).toBe(1);
    await feel.fill(book, true);
    expect(hardcover.feel).toHaveBeenCalledWith(book, 'key');
    expect(ai.profile).not.toHaveBeenCalled();
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.hardcoverAsked).toBe(true);
    expect(saved.profile?.sources).toEqual({ pace: 'ai', tone: 'hardcover' });
    expect(saved.record).toEqual(record);
  });
});

describe('FeelService AI reads', () => {
  it('asks for no record while no matching model is chosen, and writes it once one is', async () => {
    const { feel, ai, store, tastes } = service(undefined, { aiOn: true, model: false });
    ai.profile.mockResolvedValueOnce({ profile: aiProfile, record: undefined as never });
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledExactlyOnceWith(book, expect.anything(), expect.anything(), {}, expect.anything(), false);
    expect(store.get(profileKey)).not.toHaveProperty('record');
    expect(store.get(profileKey)).not.toHaveProperty('recordAt');
    tastes.matchModel.mockResolvedValue({ connectionId: 2, model: 'match' });
    expect(await feel.queue([book])).toBe(1);
  });

  it('saves a profile filled once the cap is spent as waiting for the AI, with Hardcover still read', async () => {
    const { feel, ai, hardcover, store } = service(undefined, { aiOn: true, charge: false });
    const result = await feel.fill(book, true);
    expect(hardcover.feel).toHaveBeenCalled();
    expect(ai.profile).not.toHaveBeenCalled();
    expect(result).toMatchObject({ aiCalled: false, aiPending: 'cap' });
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'cap', hardcoverAsked: true });
  });

  it('marks a profile filled with the AI off as waiting for it', async () => {
    const { feel, store } = service(undefined);
    await feel.fill(book, true);
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'off' });
  });

  it('treats a profile waiting for the AI as due only while the AI is on and under the cap', async () => {
    const pending: SavedFeel = { profile, savedAt: Date.now(), hardcoverAsked: true, rating: null, aiPending: 'cap' };
    expect(await service(pending, { aiOn: true, underCap: false }).feel.queue([book])).toBe(0);
    expect(await service(pending, { aiOn: false }).feel.queue([book])).toBe(0);
    expect(await service(pending, { aiOn: true }).feel.queue([book])).toBe(1);
  });

  it('skips a waiting book in the queue while the cap is spent, rather than filling it again', async () => {
    const pending: SavedFeel = { profile, savedAt: Date.now(), hardcoverAsked: true, rating: null, aiPending: 'cap' };
    const { feel, store } = service(pending, { aiOn: true, underCap: false });
    store.set('feel:queue:next', [book]);
    expect(await feel.next()).toBeNull();
  });

  it('reads a waiting profile with the AI once it can, and clears the mark', async () => {
    const { feel, ai, store } = service({ profile, savedAt: Date.now(), hardcoverAsked: true, rating: null, aiPending: 'cap' }, { aiOn: true });
    const result = await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalled();
    expect(result.aiPending).toBeNull();
    expect((store.get(profileKey) as SavedFeel).aiPending).toBeUndefined();
  });

  it('charges the daily cap before the AI call, so a failed call still counts and nothing is saved', async () => {
    const { feel, ai, store } = service(undefined, { aiOn: true });
    ai.profile.mockRejectedValueOnce(new Error('timeout'));
    await expect(feel.fill(book, true)).rejects.toThrow('timeout');
    expect(ai.charge).toHaveBeenCalledTimes(1);
    expect(ai.charge.mock.invocationCallOrder[0]).toBeLessThan(ai.profile.mock.invocationCallOrder[0]);
    expect(store.has(profileKey)).toBe(false);
  });

  it('rests the AI for an hour after an outage, so a dead key does not spend the daily cap', async () => {
    vi.useFakeTimers();
    try {
      const { feel, ai, store } = service(undefined, { aiOn: true });
      ai.profile.mockRejectedValueOnce(new AiError('provider-auth', 'key refused'));
      await expect(feel.fill(book, true)).rejects.toThrow();

      const other = { ...book, title: 'Another Book' };
      expect(await feel.fill(other, true)).toMatchObject({ aiCalled: false, aiPending: 'off' });
      expect(await feel.queue([other])).toBe(0);
      expect(ai.charge).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(60 * 60 * 1000 + 1);
      expect(await feel.queue([other])).toBe(1);
      expect(await feel.fill(other, true)).toMatchObject({ aiCalled: true, aiPending: null });
      expect((store.get(`feel:v1:${workKey(other)}`) as SavedFeel).aiPending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps asking after one book gets an unreadable answer', async () => {
    const { feel, ai } = service(undefined, { aiOn: true });
    ai.profile.mockRejectedValueOnce(new Error('bad answer'));
    await expect(feel.fill(book, true)).rejects.toThrow('bad answer');
    expect(await feel.fill(book, true)).toMatchObject({ aiCalled: true });
  });
});

describe('FeelService strict reads', () => {
  it('lets a failed read through, where the soft reads answer with nothing', async () => {
    const { feel, cache } = service(undefined);
    cache.getMany.mockRejectedValue(new Error('database down'));
    await expect(feel.recordsStrict([book])).rejects.toThrow(FeelReadError);
    await expect(feel.profilesStrict([book])).rejects.toThrow('database down');
    expect((await feel.records([book])).size).toBe(0);
    expect((await feel.profiles([book])).size).toBe(0);
  });
});

describe('FeelService records', () => {
  const old = { profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: true, rating: null };

  it('counts an entry saved before records as due, once the AI can read', () => {
    expect(recordDue(old, NOW)).toBe(true);
    expect(recordDue({ ...old, record, recordAt: NOW }, NOW)).toBe(false);
    expect(recordDue({ ...old, record: { ...record, version: 0 } }, NOW)).toBe(true);
  });

  describe('written as version 1', () => {
    const first = { ...old, record: { ...record, version: 1 }, recordAt: NOW };

    it('is due now, however fresh, and not shown', async () => {
      expect(RECORD_VERSION).toBe(2);
      expect(recordDue(first, NOW)).toBe(true);
      const { feel } = service(first, { aiOn: true });
      expect((await feel.records([book])).size).toBe(0);
      expect(await feel.queue([book])).toBe(1);
    });

    it('is replaced by the new one', async () => {
      const { feel, store } = service(first, { aiOn: true, record });
      await feel.fill(book, true);
      expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, record: { version: 2 } });
    });

    it('keeps the profile when the rewrite fails, gives nothing or has no call left', async () => {
      const failing = service(first, { aiOn: true });
      failing.ai.profile.mockRejectedValue(new Error('timeout'));
      await expect(failing.feel.fill(book, true)).rejects.toThrow('timeout');
      expect(failing.store.get(profileKey)).toEqual(first);

      for (const options of [{ record: null }, { charge: false }]) {
        const { feel, store } = service(first, { aiOn: true, read: otherRead, ...options });
        await feel.fill(book, true);
        expect(store.get(profileKey)).toMatchObject({ profile: aiProfile });
        expect((await feel.profiles([book])).size).toBe(1);
      }
    });
  });

  it('retries a blurb-only record after seven days, not before', () => {
    const blurb = { ...old, record: { ...record, known: 'blurb' as const }, recordAt: NOW };
    expect(recordDue(blurb, NOW + 6 * DAY)).toBe(false);
    expect(recordDue(blurb, NOW + 7 * DAY)).toBe(true);
  });

  it('saves the record the AI wrote', async () => {
    const { feel, store } = service(old, { aiOn: true, charge: true, record });
    await feel.fill(book, true);
    expect(store.get(`feel:v1:${workKey(book)}`)).toMatchObject({ profile: aiProfile, record, recordAt: expect.any(Number) });
  });

  it('keeps a saved Hardcover rating when a refill finds no Hardcover match', async () => {
    const saved = { profile: aiProfile, savedAt: NOW, hardcoverAsked: true, rating: { rating: 4.1, count: 50 } };
    const { feel, hardcover, ai, store } = service(saved, { aiOn: true, record });
    hardcover.feel.mockResolvedValueOnce(null);
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, rating: { rating: 4.1, count: 50 }, record });
  });

  it('keeps a saved Hardcover rating when a book the AI had not read finds no Hardcover match', async () => {
    const saved = { profile: null, savedAt: NOW, hardcoverAsked: true, rating: { rating: 4.1, count: 50 }, aiPending: 'cap' as const };
    const { feel, hardcover, ai, store } = service(saved, { aiOn: true, record });
    hardcover.feel.mockResolvedValueOnce(null);
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, rating: { rating: 4.1, count: 50 }, record });
    expect(store.get(profileKey)).not.toHaveProperty('aiPending');
  });

  it('keeps a saved profile when the daily cap refuses the refill', async () => {
    const { feel, store, ai } = service(old, { aiOn: true, charge: false, record });
    const result = await feel.fill(book, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(result).toMatchObject({ aiCalled: false, aiPending: 'cap' });
    const saved = store.get(`feel:v1:${workKey(book)}`) as SavedFeel;
    expect(saved.profile).toEqual(aiProfile);
    expect(saved.aiPending).toBeUndefined();
  });

  it('writes the record for a book the AI read while Hardcover was off, with Hardcover still off', async () => {
    const { feel, store, ai } = service(
      { profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: false },
      { apiKey: null, aiOn: true, charge: true, record },
    );
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(store.get(`feel:v1:${workKey(book)}`)).toMatchObject({ record });
  });

  it('spends no AI call on a blurb retry while there are still no reviews', async () => {
    const blurb = { ...old, record: { ...record, known: 'blurb' as const }, recordAt: NOW - 8 * DAY };
    const { feel, ai, store } = service(blurb, { aiOn: true, charge: true, record });
    const filled = await feel.fill(book, true);
    expect(filled.aiCalled).toBe(false);
    expect(ai.charge).not.toHaveBeenCalled();
    expect((store.get(`feel:v1:${workKey(book)}`) as SavedFeel).recordAt).toBeGreaterThan(blurb.recordAt);
  });

  it('lists only records of the current version', async () => {
    const { feel } = service({ ...old, record: { ...record, version: 0 } }, {});
    expect((await feel.records([book])).size).toBe(0);
  });

  it('saves the fresh rating when the daily cap refuses a refill', async () => {
    const entry = { profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: true };
    const { feel, store } = service(entry, { aiOn: true, charge: false });
    await feel.fill(book, true);
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.profile).toEqual(aiProfile);
    expect(saved.rating).toEqual({ rating: 4.4, count: 900 });
    expect(saved.aiPending).toBeUndefined();
    expect(saved.savedAt).toBe(entry.savedAt);
  });

  it('waits seven days after finding no text on a book the AI has never read', async () => {
    const { feel, ai, store } = service(undefined, { aiOn: true });
    await feel.fill({ ...book, description: null }, true);
    expect(ai.charge).not.toHaveBeenCalled();
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved).toMatchObject({ aiPending: 'text', record: null, recordAt: expect.any(Number) });
    expect(recordDue(saved, Date.now())).toBe(false);
    expect(recordDue(saved, Date.now() + 7 * DAY)).toBe(true);
  });

  it('keeps a saved AI profile when no text is available for a refill', async () => {
    const { feel, ai, store } = service(old, { aiOn: true });
    const result = await feel.fill({ ...book, description: null }, true);
    expect(ai.charge).not.toHaveBeenCalled();
    expect(ai.profile).not.toHaveBeenCalled();
    expect(result).toMatchObject({ aiCalled: false, aiPending: 'text' });
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.profile).toEqual(aiProfile);
    expect(saved.aiPending).toBeUndefined();
    expect(saved.record).toBeNull();
    expect(saved.recordAt).toEqual(expect.any(Number));
  });

  it('carries the record and its timestamp when the AI is off', async () => {
    const { feel, store } = service({
      profile,
      savedAt: NOW,
      hardcoverAsked: true,
      rating: null,
      aiPending: 'cap',
      record: null,
      recordAt: NOW - DAY,
    });
    await feel.fill(book, true);
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'off', record: null, recordAt: NOW - DAY });
  });

  it('asks the AI to replace a blurb record from an older version', async () => {
    const { feel, ai } = service({ ...old, record: { ...record, known: 'blurb', version: 0 }, recordAt: NOW - 8 * DAY }, { aiOn: true });
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
  });

  it('asks the AI to read a book that is still waiting for its first read', async () => {
    const { feel, ai } = service(
      { profile: null, savedAt: NOW - 8 * DAY, hardcoverAsked: true, rating: null, aiPending: 'text', record: null, recordAt: NOW - 8 * DAY },
      { aiOn: true },
    );
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
  });

  it('leaves the stored entry unchanged if an AI call fails during a refill', async () => {
    const { feel, ai, store } = service(old, { aiOn: true });
    ai.profile.mockRejectedValueOnce(new Error('timeout'));
    await expect(feel.fill(book, true)).rejects.toThrow('timeout');
    expect(store.get(profileKey)).toEqual(old);
  });

  it('leaves a saved entry untouched when the answer breaks the schema', async () => {
    const { feel, ai, store } = service(old, { aiOn: true });
    const error = new AiError('invalid-json', 'The reply did not match the expected JSON after one repair');
    ai.profile.mockRejectedValueOnce(error);
    await expect(feel.fill(book, true)).rejects.toBe(error);
    expect(store.get(profileKey)).toEqual(old);
    await expect(feel.queue([book])).resolves.toBe(0);
    await expect(feel.fill(book, true)).resolves.toMatchObject({ aiCalled: true });
    expect(ai.profile).toHaveBeenCalledTimes(2);
  });

  it("does not merge Hardcover's moods twice", async () => {
    const merged = confirmFeel(aiProfile, profile)!;
    const { feel, store } = service({ ...old, profile: merged }, { apiKey: 'key', aiOn: true, read: otherRead, record });
    await feel.fill(book, true);
    expect((store.get(profileKey) as SavedFeel).profile).toEqual(merged);
  });

  it('waits a day before trying a failed record again', async () => {
    vi.useFakeTimers();
    try {
      const { feel, ai, store } = service(old, { aiOn: true });
      const error = new AiError('invalid-json', 'The reply did not match the expected JSON');
      ai.profile.mockRejectedValueOnce(error);
      await expect(feel.fill(book, true)).rejects.toBe(error);
      await expect(feel.queue([book])).resolves.toBe(0);
      store.set('feel:queue:next', [book]);
      await expect(feel.next()).resolves.toBeNull();

      vi.advanceTimersByTime(DAY);
      await expect(feel.queue([book])).resolves.toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an outage does not pause the record', async () => {
    vi.useFakeTimers();
    try {
      const { feel, ai } = service(old, { aiOn: true });
      const error = new AiError('provider-auth', 'key refused');
      ai.profile.mockRejectedValueOnce(error);
      await expect(feel.fill(book, true)).rejects.toBe(error);
      await expect(feel.queue([book])).resolves.toBe(0);

      vi.advanceTimersByTime(60 * 60 * 1000 + 1);
      await expect(feel.queue([book])).resolves.toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed first read waits a day too, as the background fill would offer it again each pass', async () => {
    const { feel, ai } = service({ ...old, aiPending: 'off' }, { aiOn: true });
    const error = new Error('timeout');
    ai.profile.mockRejectedValueOnce(error);
    await expect(feel.fill(book, true)).rejects.toBe(error);
    await expect(feel.queue([book])).resolves.toBe(0);
  });

  it('queues new profiles before books due only for a record', async () => {
    const a = { ...book, title: 'Book A' };
    const b = { ...book, title: 'Book B' };
    const c = { ...book, title: 'Book C' };
    const { feel, store } = service(undefined, { aiOn: true });
    store.set(`feel:v1:${workKey(a)}`, old);
    store.set(`feel:v1:${workKey(c)}`, old);

    await expect(feel.queue([a, b, c])).resolves.toBe(3);
    expect(unmarked(store.get('feel:queue:next'))).toEqual([b, a, c]);
  });

  it('puts books queued last behind all that wait, and drops those the full queue has no room for', async () => {
    const waiting = Array.from({ length: 999 }, (_, i) => ({ ...book, title: `Waiting ${i}` }));
    const offered = ['Offered A', 'Offered B', 'Waiting 0'].map((title) => ({ ...book, title, description: 'Other blurb' }));
    const { feel, store } = service(undefined, { aiOn: true });
    store.set('feel:queue:next', waiting);
    expect(await feel.queue(offered, { last: true })).toBe(3);
    expect(unmarked(store.get('feel:queue:next'))).toEqual([...waiting, offered[0]]);
  });

  it("queues the reader's own books before every other book, whatever they are due for", async () => {
    const pick = { ...book, title: 'A New Pick' };
    const ownRecordOnly = { ...book, title: 'Read Long Ago', own: true as const };
    const { feel, store } = service(undefined, { aiOn: true });
    store.set(`feel:v1:${workKey(ownRecordOnly)}`, { profile: aiProfile, savedAt: NOW, hardcoverAsked: true, rating: null });
    expect(await feel.queue([pick, ownRecordOnly])).toBe(2);
    expect((store.get('feel:queue:next') as { title: string }[]).map(({ title }) => title)).toEqual(['Read Long Ago', 'A New Pick']);
  });

  it("keeps a waiting own book's mark and blurb when a later build offers it as a pick", async () => {
    const waiting = { ...book, description: 'Library blurb', own: true as const };
    const { feel, store } = service(undefined, { aiOn: true });
    store.set('feel:queue:next', [waiting]);
    expect(await feel.queue([{ ...book, description: 'Pick blurb' }])).toBe(1);
    expect(store.get('feel:queue:next')).toEqual([waiting]);
  });

  it("keeps waiting own books ahead of a later build's picks", async () => {
    const olderPick = { ...book, title: 'An Older Pick' };
    const waitingOwn = { ...book, title: 'Read Long Ago', own: true as const };
    const newPick = { ...book, title: 'A New Pick' };
    const { feel, store } = service(undefined, { aiOn: true });
    store.set('feel:queue:next', [olderPick, waitingOwn]);
    expect(await feel.queue([newPick])).toBe(1);
    expect(unmarked(store.get('feel:queue:next'))).toEqual([waitingOwn, newPick, olderPick]);
  });

  it('sends merged Hardcover tags and book genres to the AI', async () => {
    const { feel, hardcover, ai } = service(undefined, { aiOn: true });
    const tags = ['Cozy', 'fantasy'];
    const taggedBook = { ...book, genres: ['Fantasy', 'Slice of Life'] };
    hardcover.feel.mockResolvedValueOnce({ feel: profile, rating: null, tags });
    const expected = mergeTags(tags, taggedBook.genres);
    expect(expected).toEqual(['cozy', 'fantasy', 'slice of life']);

    await feel.fill(taggedBook, true);
    expect(ai.profile).toHaveBeenCalledWith(taggedBook, expect.anything(), expected, {}, expect.anything(), true);
  });

  it('keeps the sliders the AI gave before a refill', async () => {
    const { feel, ai, store } = service(old, { aiOn: true, read: otherRead, record });
    const result = await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ aiCalled: true, aiPending: null });
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.profile).toEqual(aiProfile);
    expect(saved).toMatchObject({ record, savedAt: old.savedAt, rating: { rating: 4.4, count: 900 } });
  });

  it('adds moods during a refill of a read made while Hardcover was off', async () => {
    const { feel, store } = service({ profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: false }, { aiOn: true, read: otherRead, record });
    await feel.fill(book, true);
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.profile?.axes.pace?.value).toBe(0.7);
    expect(saved.profile?.axes.tone).toBeDefined();
    expect(saved).toMatchObject({ hardcoverAsked: true, rating: { rating: 4.4, count: 900 }, record });
  });

  it('keeps a saved AI profile when the AI goes off', async () => {
    const { feel, store } = service(old, { aiOn: false });
    expect(await feel.fill(book, true)).toMatchObject({ aiCalled: false, aiPending: 'off' });
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.profile).toEqual(aiProfile);
    expect(saved.aiPending).toBeUndefined();
    expect(saved.rating).toEqual({ rating: 4.4, count: 900 });
  });

  it('adds moods to a saved read from before Hardcover was on when the cap refuses a refill', async () => {
    const { feel, ai, store } = service({ profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: false }, { aiOn: true, charge: false });
    expect((await feel.fill(book, true)).aiPending).toBe('cap');
    expect(ai.profile).not.toHaveBeenCalled();
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved).toMatchObject({ hardcoverAsked: true, rating: { rating: 4.4, count: 900 } });
    expect(saved.profile?.axes.pace).toBeDefined();
    expect(saved.profile?.axes.tone).toBeDefined();
    expect(saved.aiPending).toBeUndefined();
  });

  it('queues a Hardcover-only entry when Hardcover returns after a fill with it off', async () => {
    const { feel, hardcover, store } = service(
      { profile, savedAt: NOW, hardcoverAsked: true, rating: { rating: 4, count: 10 }, aiPending: 'off' },
      { apiKey: null, aiOn: true },
    );
    await feel.fill(book, true);
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved).not.toHaveProperty('rating');
    expect(saved.hardcoverAsked).toBe(false);
    hardcover.apiKey.mockResolvedValue('key');
    expect(await feel.queue([book])).toBe(1);
  });

  it('skips the AI on a blurb retry even when there are no sliders', async () => {
    const blurb = {
      profile: null,
      savedAt: NOW - 8 * DAY,
      hardcoverAsked: true,
      rating: null,
      record: { ...record, known: 'blurb' },
      recordAt: NOW - 8 * DAY,
    } satisfies SavedFeel;
    const { feel, ai, store } = service(blurb, { aiOn: true });
    expect((await feel.fill(book, true)).aiCalled).toBe(false);
    expect(ai.charge).not.toHaveBeenCalled();
    expect((store.get(profileKey) as SavedFeel).recordAt).toBeGreaterThan(blurb.recordAt);
  });

  describe('saved blurb record', () => {
    const saved = {
      profile: aiProfile,
      savedAt: NOW - 8 * DAY,
      hardcoverAsked: true,
      rating: null,
      record: { ...record, known: 'blurb' as const, reviewsRead: 0 },
      recordAt: NOW - 8 * DAY,
    };

    it("keeps a saved record when today's AI calls are spent", async () => {
      const sources: OpinionSources = {
        audible: {
          rating: null,
          helpful: [{ id: 'h1', title: 'Review', body: 'A reader review', ratings: { overall: 5, story: 5, performance: 5 }, submittedAt: null }],
          critical: [],
        },
        critics: [],
      };
      const { feel, ai, store } = service(saved, { aiOn: true, charge: false, sources });
      await feel.fill(book, true);
      expect(ai.charge).toHaveBeenCalled();
      expect(ai.profile).not.toHaveBeenCalled();
      expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, record: saved.record, recordAt: saved.recordAt });
      expect(store.get(profileKey)).not.toHaveProperty('aiPending');
    });

    it('keeps a saved record when the AI is off', async () => {
      const { feel, ai, store } = service(saved, { aiOn: false });
      await feel.fill(book, true);
      expect(ai.profile).not.toHaveBeenCalled();
      expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, record: saved.record, recordAt: saved.recordAt });
    });
  });

  it('keeps a saved current record when the AI answers without a usable record', async () => {
    const blurb = { ...old, record: { ...record, known: 'blurb' as const }, recordAt: NOW - 8 * DAY };
    const sources: OpinionSources = {
      audible: {
        rating: null,
        helpful: [{ id: 'h1', title: 'Review', body: 'A reader review', ratings: { overall: 5, story: 5, performance: 5 }, submittedAt: null }],
        critical: [],
      },
      critics: [],
    };
    const { feel, ai, store } = service(blurb, { aiOn: true, record: null, sources });
    await feel.fill(book, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.record).toEqual({ ...blurb.record, from: ['audible'] });
    expect(saved.recordAt).toBeGreaterThan(blurb.recordAt);
  });
});

describe("FeelService own books' reviews", () => {
  const review = (id: string): AudibleReview => ({
    id,
    title: 'Review',
    body: `A reader review ${id}`,
    ratings: { overall: 5, story: 5, performance: 5 },
    submittedAt: null,
  });
  const own = { ...book, own: true as const };
  const reviewed: OpinionSources = { audible: { rating: null, helpful: [review('h1')], critical: [review('c1')], reviews: [] }, critics: [] };
  const nothingFound: OpinionSources = { audible: null, critics: [] };
  const count = (store: Map<string, unknown>) => (store.get(`feel:own-sources:${utcDay(Date.now())}`) as { asked: number } | undefined)?.asked ?? 0;

  it("fetches an own book's reviews before the AI reads it", async () => {
    const { feel, ai, opinions, store } = service(undefined, { aiOn: true, sourcesDue: true, sources: reviewed, record });
    await feel.fill(own, true);
    expect(opinions.warm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: own.title }), false);
    expect(opinions.warm.mock.invocationCallOrder[0]).toBeLessThan(ai.profile.mock.invocationCallOrder[0]);
    expect(ai.profile).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ helpful: [expect.stringContaining('h1')] }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      true,
    );
    expect(count(store)).toBe(1);
  });
  it('does not fetch when the sources are saved and fresh', async () => {
    const { feel, ai, opinions, store } = service(undefined, { aiOn: true, sources: reviewed, record });
    await feel.fill(own, true);
    expect(opinions.warm).not.toHaveBeenCalled();
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(count(store)).toBe(0);
  });
  it('does not fetch for a pick', async () => {
    const { feel, opinions } = service(undefined, { aiOn: true, sourcesDue: true, record });
    await feel.fill(book, true);
    expect(opinions.savedState).not.toHaveBeenCalled();
    expect(opinions.warm).not.toHaveBeenCalled();
  });
  it('does not fetch while the AI is off', async () => {
    const { feel, opinions } = service(undefined, { aiOn: false, sourcesDue: true });
    await feel.fill(own, true);
    expect(opinions.warm).not.toHaveBeenCalled();
  });
  it('leaves the book waiting when the fetch fails, without asking the AI', async () => {
    const { feel, ai, store } = service(undefined, { aiOn: true, sourcesDue: true, warmFails: true });
    const filled = await feel.fill(own, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(filled).toMatchObject({ aiCalled: false, aiPending: 'cap', hardcoverAsked: true });
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'cap', rating: { rating: 4.4, count: 900 } });
    expect(count(store)).toBe(1);
  });
  it('leaves the book waiting when the fetch saves nothing', async () => {
    const { feel, ai } = service(undefined, { aiOn: true, sourcesDue: true, sources: undefined });
    expect((await feel.fill(own, true)).aiPending).toBe('cap');
    expect(ai.profile).not.toHaveBeenCalled();
  });
  it('rests an hour after a failed fetch, then asks again', async () => {
    vi.useFakeTimers();
    // Noon, so the hour's rest cannot cross into the next day's count.
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    try {
      const another = { ...own, title: 'Another Own Book' };
      const { feel, opinions, store } = service(undefined, { aiOn: true, sourcesDue: true, warmFails: true });
      await feel.fill(own, true);
      await feel.fill(another, true);
      expect(opinions.warm).toHaveBeenCalledTimes(1);
      expect(count(store)).toBe(1);

      vi.advanceTimersByTime(OWN_SOURCES_REST_MS);
      await feel.fill(another, true);
      expect(opinions.warm).toHaveBeenCalledTimes(2);
      expect(count(store)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('holds a waiting own book in the queue while fetches rest, and hands it out after', async () => {
    vi.useFakeTimers();
    try {
      const waiting = { profile: null, savedAt: Date.now(), hardcoverAsked: true, rating: null, aiPending: 'cap' as const };
      const another = { ...own, title: 'Another Own Book' };
      const { feel, store } = service(undefined, { aiOn: true, sourcesDue: true, warmFails: true });
      await feel.fill(another, true);
      store.set(profileKey, waiting);
      store.set('feel:queue:next', [own]);
      await expect(feel.next()).resolves.toBeNull();
      expect(store.get('feel:queue:next')).toEqual([own]);

      vi.advanceTimersByTime(OWN_SOURCES_REST_MS);
      expect((await feel.next())?.book.title).toBe(own.title);
    } finally {
      vi.useRealTimers();
    }
  });
  it("holds a new own book once today's fetches are spent", async () => {
    const { feel, store } = service(undefined, { aiOn: true, asked: OWN_SOURCES_DAILY_CAP });
    store.set('feel:queue:next', [own]);
    await expect(feel.next()).resolves.toBeNull();
    expect(store.get('feel:queue:next')).toEqual([own]);
  });
  it('stops fetching at the daily limit', async () => {
    const { feel, ai, opinions, store } = service(undefined, { aiOn: true, sourcesDue: true, sources: reviewed, asked: OWN_SOURCES_DAILY_CAP });
    expect((await feel.fill(own, true)).aiPending).toBe('cap');
    expect(opinions.warm).not.toHaveBeenCalled();
    expect(ai.profile).not.toHaveBeenCalled();
    expect(count(store)).toBe(OWN_SOURCES_DAILY_CAP);
  });
  it('keeps a profile and record the AI has read when the fetch is refused', async () => {
    const saved = {
      profile: aiProfile,
      savedAt: NOW - 8 * DAY,
      hardcoverAsked: true,
      rating: null,
      record: { ...record, known: 'blurb' as const, reviewsRead: 0 },
      recordAt: NOW - 8 * DAY,
    };
    const { feel, ai, store } = service(saved, { aiOn: true, sourcesDue: true, asked: OWN_SOURCES_DAILY_CAP });
    await feel.fill(own, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, record: { known: 'blurb' } });
    expect(store.get(profileKey)).not.toHaveProperty('aiPending');
  });
  it('reads from the blurb once when the fetch finds nothing', async () => {
    const { feel, ai, store } = service(undefined, {
      aiOn: true,
      sourcesDue: true,
      sources: nothingFound,
      record: { ...record, known: 'blurb', reviewsRead: 0 },
    });
    await feel.fill(own, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(store.get(profileKey)).toMatchObject({ record: { known: 'blurb' } });
  });
  it('replaces a blurb record once reviews arrive', async () => {
    const saved = {
      profile: aiProfile,
      savedAt: NOW - 8 * DAY,
      hardcoverAsked: true,
      rating: null,
      record: { ...record, known: 'blurb' as const, reviewsRead: 0 },
      recordAt: NOW - 8 * DAY,
    };
    const { feel, ai, store } = service(saved, {
      aiOn: true,
      sourcesDue: true,
      sources: reviewed,
      record: { ...record, known: 'some', reviewsRead: 2 },
    });
    await feel.fill(own, true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(store.get(profileKey)).toMatchObject({ record: { known: 'some' } });
  });
  it("holds a waiting own book once today's fetches are spent, and still hands out a waiting pick", async () => {
    const waiting = { profile: null, savedAt: NOW, hardcoverAsked: true, rating: null, aiPending: 'cap' as const };
    const pick = { ...book, title: 'A Waiting Pick' };
    const later = { ...book, title: 'A Later Pick' };
    const { feel, store } = service(undefined, { aiOn: true, asked: OWN_SOURCES_DAILY_CAP });
    store.set(profileKey, waiting);
    store.set(`feel:v1:${workKey(pick)}`, waiting);
    store.set('feel:queue:next', [own, pick, later]);
    expect((await feel.next())?.book.title).toBe('A Waiting Pick');
    expect(store.get('feel:queue:next')).toEqual([own, later]);
  });

  it('reads saved reviews when their refresh fails, and rests', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { feel, ai, opinions } = service(undefined, { aiOn: true, sourcesDue: true, refreshFails: true, sources: reviewed, record });
      await feel.fill(own, true);
      expect(ai.profile).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[discover\.feel_sources\] \[fail\] .*errorClass=SourcesNotRefreshed /));

      await feel.fill({ ...own, title: 'Another Own Book' }, true);
      expect(opinions.warm).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('leaves the book waiting when a refresh fails and the saved copy has no reviews', async () => {
    const { feel, ai } = service(undefined, { aiOn: true, sourcesDue: true, refreshFails: true, sources: nothingFound });
    expect((await feel.fill(own, true)).aiPending).toBe('cap');
    expect(ai.profile).not.toHaveBeenCalled();
  });

  it("keeps a waiting book's Hardcover profile and rating when Hardcover is off and its fetch is refused", async () => {
    const rating = { rating: 4.4, count: 900 };
    const { feel, ai, store } = service(
      { profile, savedAt: NOW - DAY, hardcoverAsked: true, rating, aiPending: 'cap', record, recordAt: NOW - DAY },
      { apiKey: null, aiOn: true, sourcesDue: true, asked: OWN_SOURCES_DAILY_CAP },
    );
    await feel.fill(own, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(store.get(profileKey)).toMatchObject({ profile, rating, hardcoverAsked: true, aiPending: 'cap', record, recordAt: NOW - DAY });
  });

  it('starts the rest when the fetch fails, not when it began', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    try {
      const { feel, opinions } = service(undefined, { aiOn: true, sourcesDue: true });
      opinions.warm.mockImplementation(() => {
        vi.advanceTimersByTime(60_000);
        return Promise.reject(new Error('Audible is down'));
      });
      await feel.fill(own, true);
      vi.advanceTimersByTime(OWN_SOURCES_REST_MS - 1);
      await feel.fill({ ...own, title: 'Another Own Book' }, true);
      expect(opinions.warm).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("FeelService Hardcover readers' reviews", () => {
  const own = { ...book, own: true as const };
  const reviewsKey = `feel:hardcover-reviews:${workKey(book)}`;
  const told = (name: string) => `${name}, and a good many more words about how the whole of the book reads.`;
  const reviews: ReaderReview[] = [
    { id: '1', text: told('Loved the colony building'), rating: 4.5, likes: 9 },
    { id: '2', text: told('Too many stat screens'), rating: 2, likes: 1 },
  ];
  const answer: HardcoverFeelAnswer = { feel: profile, rating: { rating: 4.4, count: 900 }, tags: [] };
  const sentText = (ai: { profile: { mock: { calls: unknown[][] } } }) => ai.profile.mock.calls[0][1];

  it("puts the reviews just fetched in an own book's record text", async () => {
    const { feel, hardcover, ai, store } = service(undefined, { aiOn: true, record });
    hardcover.feel.mockResolvedValueOnce({ ...answer, reviews });
    await feel.fill(own, true);
    expect(store.get(reviewsKey)).toEqual({ savedAt: expect.any(Number), reviews, version: SAVED_REVIEWS_VERSION });
    expect(sentText(ai)).toMatchObject({
      helpful: [expect.stringContaining('Loved the colony building')],
      critical: [expect.stringContaining('Too many stat screens')],
      from: ['hardcover'],
    });
  });

  it('keeps and reads reviews saved earlier when the review query failed', async () => {
    const { feel, ai, store } = service(undefined, { aiOn: true, record });
    const saved = { savedAt: NOW - DAY, reviews };
    store.set(reviewsKey, saved);
    await feel.fill(own, true);
    expect(store.get(reviewsKey)).toBe(saved);
    expect(sentText(ai)).toMatchObject({ from: ['hardcover'] });
  });

  it('writes a blurb-only record again once Hardcover has reviews', async () => {
    const blurb: SavedFeel = {
      profile: aiProfile,
      savedAt: NOW - 8 * DAY,
      hardcoverAsked: true,
      rating: null,
      record: { ...record, known: 'blurb', reviewsRead: 0 },
      recordAt: NOW - 8 * DAY,
    };
    const { feel, hardcover, ai } = service(blurb, { aiOn: true, record });
    hardcover.feel.mockResolvedValueOnce({ ...answer, reviews });
    expect((await feel.fill(book, true)).aiCalled).toBe(true);
    expect(ai.profile).toHaveBeenCalledTimes(1);
  });

  it('still waits for a refused refresh when only Hardcover has reviews', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { feel, hardcover, ai } = service(undefined, {
        aiOn: true,
        sourcesDue: true,
        refreshFails: true,
        sources: { audible: null, critics: [] },
      });
      hardcover.feel.mockResolvedValueOnce({ ...answer, reviews });
      expect((await feel.fill(own, true)).aiPending).toBe('cap');
      expect(ai.profile).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('fills the book when the reviews cannot be saved', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { feel, hardcover, cache, store } = service(undefined, { aiOn: true, record });
      hardcover.feel.mockResolvedValueOnce({ ...answer, reviews });
      cache.set.mockRejectedValueOnce(new Error('database is down'));
      await feel.fill(book, true);
      expect(store.has(reviewsKey)).toBe(false);
      expect(store.get(profileKey)).toMatchObject({ record });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('FeelService text saved after a record was written', () => {
  const own = { ...book, own: true as const, goodreadsId: '7' };
  const reviews: ReaderReview[] = [
    { id: '1', text: 'Loved the colony building, and a good many more words about how the whole of the book reads.', rating: 5, likes: 9 },
  ];
  const written: SavedFeel = {
    profile: aiProfile,
    savedAt: NOW - 2 * DAY,
    hardcoverAsked: true,
    rating: null,
    record: { ...record, from: ['audible'] },
    recordAt: NOW - 2 * DAY,
  };
  const pageKey = 'feel:goodreads-page:7';
  const page = { savedAt: NOW, genres: ['LitRPG'], reviews };
  const withPage = (saved: SavedFeel, value: unknown = page) => {
    const made = service(saved, { aiOn: true });
    made.store.set(pageKey, value);
    made.ai.profile.mockImplementation(((_: unknown, text: { from: RecordSource[] }) =>
      Promise.resolve({ profile: aiProfile, record: { ...record, from: text.from } })) as never);
    return made;
  };

  it("makes an own book due once its record lacks a source with text, and nobody else's", async () => {
    expect(await withPage(written).feel.queue([own])).toBe(1);
    expect(await withPage({ ...written, record }).feel.queue([own])).toBe(1);
    expect(await withPage(written).feel.queue([{ ...own, own: undefined }])).toBe(0);
    expect(await withPage({ ...written, record: { ...record, from: ['goodreads'] } }).feel.queue([own])).toBe(0);
    expect(await withPage(written, { ...page, reviews: [] }).feel.queue([own])).toBe(0);
  });

  it('waits a day after the last write', async () => {
    expect(await withPage({ ...written, recordAt: Date.now() - DAY + 60_000 }).feel.queue([own])).toBe(0);
    expect(await withPage({ ...written, recordAt: Date.now() - DAY }).feel.queue([own])).toBe(1);
  });

  it('writes the record again once, with every saved source, and not the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { feel, ai, store, hardcover } = withPage(written);
      store.set(`feel:hardcover-reviews:${workKey(own)}`, { savedAt: NOW, reviews });
      expect(await feel.queue([own])).toBe(1);
      const next = await feel.next();
      expect(unmarked(next?.book)).toEqual(own);
      hardcover.feel.mockResolvedValueOnce({ feel: profile, rating: null, tags: ['cozy'] });
      await feel.fill(next!.book, true, next!.saved);
      expect((store.get(profileKey) as SavedFeel).record?.from).toEqual(['hardcover', 'goodreads']);
      expect(unmarked(ai.profile.mock.calls[0])).toEqual([own, expect.anything(), ['cozy', 'litrpg'], {}, expect.anything(), true]);

      vi.setSystemTime(Date.now() + DAY + 1);
      expect(await feel.queue([own])).toBe(0);
      expect(ai.profile).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the record again once for saved Reddit comments, and not the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { feel, ai, store } = withPage(written, { ...page, genres: [], reviews: [] });
      store.set(`feel:thread-words:${workKey(own)}`, { comments: [{ id: 'c1', text: 'Try Chrysalis', score: 9 }] });
      expect(await feel.queue([own])).toBe(1);
      const next = await feel.next();
      await feel.fill(next!.book, true, next!.saved);
      expect(unmarked(ai.profile.mock.calls[0])).toEqual([
        own,
        expect.objectContaining({ threads: ['Try Chrysalis'] }),
        [],
        {},
        expect.anything(),
        true,
      ]);
      expect((store.get(profileKey) as SavedFeel).record?.from).toEqual(['reddit']);

      vi.setSystemTime(Date.now() + DAY + 1);
      expect(await feel.queue([own])).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the record when a rewrite gives none, and is due again only for text not offered then', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { feel, ai, store } = withPage(written);
      ai.profile.mockResolvedValue({ profile: aiProfile, record: null });
      await feel.fill(own, true);
      expect(ai.profile).toHaveBeenCalledTimes(1);
      expect((store.get(profileKey) as SavedFeel).record).toEqual({ ...record, from: ['audible', 'goodreads'] });

      vi.setSystemTime(Date.now() + DAY + 1);
      expect(await feel.queue([own])).toBe(0);
      store.set(`feel:hardcover-reviews:${workKey(own)}`, { savedAt: NOW, reviews });
      expect(await feel.queue([own])).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a record read from reviews when a rewrite is left with only the publisher', async () => {
    const { feel, ai, store } = withPage(written);
    ai.profile.mockResolvedValue({ profile: aiProfile, record: { ...record, known: 'blurb', reviewsRead: 3 } });
    await feel.fill(own, true);
    expect((store.get(profileKey) as SavedFeel).record).toMatchObject({ ...record, from: ['audible', 'goodreads'] });
  });

  it('pauses the rewrite for a day after it failed, and keeps the saved record', async () => {
    const { feel, ai, store } = withPage(written);
    ai.profile.mockRejectedValueOnce(new Error('bad answer'));
    await expect(feel.fill(own, true)).rejects.toThrow('bad answer');
    expect(await feel.queue([own])).toBe(0);
    expect(store.get(profileKey)).toEqual(written);
  });

  it('is not due from thread talk alone while the record knows only the blurb', async () => {
    const queued = async (known: BookRecord['known']) => {
      const { feel, recordSources } = service({ ...written, record: { ...record, known, from: [] } }, { aiOn: true });
      vi.spyOn(recordSources, 'withText').mockResolvedValue(new Map([[workKey(own), ['reddit']]]));
      return feel.queue([own]);
    };
    expect(await queued('blurb')).toBe(0);
    expect(await queued('some')).toBe(1);
  });

  it('asks for saved text in bulk, for own books only', async () => {
    const { feel, recordSources, store } = service(undefined, { aiOn: true });
    const withText = vi.spyOn(recordSources, 'withText');
    const books = Array.from({ length: 40 }, (_, i) => ({ ...own, title: `Own ${i}` }));
    const pick = { ...book, title: 'Pick' };
    for (const item of [...books, pick]) store.set(`feel:v1:${workKey(item)}`, written);
    expect(await feel.queue([...books, pick])).toBe(0);
    expect(withText.mock.calls).toEqual([[books]]);

    withText.mockClear();
    store.set('feel:queue:next', [...books, pick]);
    expect(await feel.next()).toBeNull();
    expect(withText.mock.calls).toEqual([[books.slice(0, 32)], [books.slice(32)]]);
  });
});

describe('FeelService records of own books whose Audible answer awaits its ID check', () => {
  const own = { ...book, own: true as const, audibleId: 'B01NAE4H74' };
  const written: SavedFeel = {
    profile: aiProfile,
    savedAt: NOW - 2 * DAY,
    hardcoverAsked: true,
    rating: null,
    record: { ...record, from: ['goodreads'] },
    recordAt: NOW - 2 * DAY,
  };
  const listened: AudibleReview = {
    id: 'h1',
    title: 'Good',
    body: 'A fine listen',
    ratings: { overall: 5, story: 5, performance: 5 },
    submittedAt: null,
  };
  const found: OpinionSources = { audible: { rating: null, helpful: [listened], critical: [], reviews: [] }, critics: [] };
  const critic: OpinionSources['critics'][number] = {
    excerpt: 'A critic liked it',
    review: { source: 'guardian', title: 'Review', url: 'https://g.test/1', byline: null, stars: null, publishedAt: '', excerpt: null },
  };
  const awaiting = (saved: SavedFeel, sources: OpinionSources, options: Options = {}) => {
    const made = service(saved, { aiOn: true, sourcesDue: true, sources, ...options });
    const { savedState } = made.opinions;
    const plain = savedState.getMockImplementation()!;
    savedState.mockImplementation(async (books) => {
      const states = await plain(books);
      for (const [key, state] of states) states.set(key, { ...state, ...(state.sourcesDue ? { idCheckDue: true } : {}) });
      return states;
    });
    made.ai.profile.mockImplementation(((_: unknown, text: { from: RecordSource[] }) =>
      Promise.resolve({ profile: aiProfile, record: { ...record, from: text.from } })) as never);
    const run = async () => {
      if (!(await made.feel.queue([own]))) return false;
      const next = await made.feel.next();
      if (next) await made.feel.fill(next.book, true, next.saved);
      return next !== null;
    };
    return { ...made, run };
  };

  it('fetches once and writes the record again from the reviews it brought', async () => {
    const { run, opinions, ai, store } = awaiting(written, found);
    expect(await run()).toBe(true);
    expect(opinions.warm).toHaveBeenCalledOnce();
    expect(ai.profile).toHaveBeenCalledOnce();
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.record?.from).toEqual(['audible']);
    expect(saved.newReviews).toBeUndefined();
    expect(store.get(`feel:own-sources:${utcDay(Date.now())}`)).toEqual({ asked: 1 });
    expect(await run()).toBe(false);
  });

  it('asks neither the AI nor Hardcover when the fetch brought nothing', async () => {
    const { run, opinions, ai, hardcover, store } = awaiting(written, { audible: null, critics: [] });
    expect(await run()).toBe(true);
    expect(opinions.warm).toHaveBeenCalledOnce();
    expect(ai.charge).not.toHaveBeenCalled();
    expect(hardcover.feel).not.toHaveBeenCalled();
    expect(store.get(profileKey)).toEqual(written);
    expect(await run()).toBe(false);
  });

  it.each<[string, OpinionSources, Options]>([
    ['kept a copy with a critic review', { audible: null, critics: [critic] }, { refreshFails: true }],
    ['kept a copy without reviews', { audible: null, critics: [] }, { refreshFails: true }],
    ['threw', found, { warmFails: true }],
  ])('is not queued again for a day after the fetch %s', async (_label, sources, options) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { run, opinions, ai, store } = awaiting(written, sources, options);
      expect(await run()).toBe(true);
      vi.setSystemTime(Date.now() + 2 * OWN_SOURCES_REST_MS);
      expect(await run()).toBe(false);
      expect(opinions.warm).toHaveBeenCalledOnce();
      expect(ai.charge).not.toHaveBeenCalled();
      expect(store.get(profileKey)).toEqual(written);
      vi.setSystemTime(Date.now() + DAY);
      expect(await run()).toBe(true);
      expect(opinions.warm).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('keeps the new reviews for the next day when the AI fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { run, feel, opinions, ai } = awaiting(written, found);
      ai.profile.mockRejectedValueOnce(new Error('bad answer'));
      await expect(run()).rejects.toThrow('bad answer');
      expect(await feel.queue([own])).toBe(0);
      vi.setSystemTime(Date.now() + DAY + 1);
      expect(await run()).toBe(true);
      expect(ai.profile).toHaveBeenCalledTimes(2);
      expect(opinions.warm).toHaveBeenCalledOnce();
      vi.setSystemTime(Date.now() + DAY + 1);
      expect(await run()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the daily cap and for a day since the last write, and is only for own books', async () => {
    const capped = awaiting(written, found, { asked: OWN_SOURCES_DAILY_CAP });
    expect(await capped.run()).toBe(false);
    expect(capped.opinions.warm).not.toHaveBeenCalled();
    expect(await awaiting({ ...written, recordAt: Date.now() - DAY + 60_000 }, found).run()).toBe(false);
    expect(await awaiting(written, found).feel.queue([{ ...own, own: undefined }])).toBe(0);
    expect(await awaiting(written, found, { aiOn: false }).feel.queue([own])).toBe(0);
  });
});

describe('FeelService queue lease', () => {
  it('probes 32 profiles at a time under the lease and stops at the first due book', async () => {
    const { feel, cache, store, ai } = service(undefined, { aiOn: true, underCap: false });
    const queued = Array.from({ length: 1_000 }, (_, index) => ({ ...book, title: `Queued book ${index}` }));
    const keys = queued.map(workKey);
    for (const key of keys.slice(0, 33)) {
      store.set(`feel:v1:${key}`, { profile, savedAt: Date.now(), hardcoverAsked: true, rating: null, aiPending: 'cap' });
    }
    store.set('feel:queue:next', queued);

    const next = await feel.next();
    expect(next).toEqual({ book: queued[33], saved: null });
    expect(cache.getMany.mock.calls).toEqual([
      ['feel', 'v1', keys.slice(0, 32)],
      ['feel', 'v1', keys.slice(32, 64)],
    ]);
    expect(store.get('feel:queue:next')).toEqual(queued.slice(34));
    expect(ai.underCap).toHaveBeenCalledOnce();
    expect(cache.claimLease.mock.invocationCallOrder[0]).toBeLessThan(cache.getMany.mock.invocationCallOrder[0]);
    expect(cache.getMany.mock.invocationCallOrder[1]).toBeLessThan(cache.set.mock.invocationCallOrder[0]);
    expect(cache.set.mock.invocationCallOrder[0]).toBeLessThan(cache.releaseLease.mock.invocationCallOrder[0]);

    await feel.fill(next!.book, false, next!.saved);
    expect(cache.get).not.toHaveBeenCalledWith('feel', 'v1', keys[33]);
  });

  it('leaves the queue alone while a build holds it', async () => {
    const { feel, cache, store } = service(undefined, { leaseFree: false });
    store.set('feel:queue:next', [book]);
    expect(await feel.next()).toBeNull();
    expect(cache.set).not.toHaveBeenCalled();
    expect(store.get('feel:queue:next')).toEqual([book]);
  });

  it('gives up queueing without writing when the warm-up keeps the queue', async () => {
    const { feel, cache } = service(undefined, { leaseFree: false });
    expect(await feel.queue([book])).toBe(0);
    expect(cache.claimLease).toHaveBeenCalledTimes(5);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('holds the lease for the read and the write, and releases it', async () => {
    const { feel, cache } = service(undefined);
    expect(await feel.queue([book])).toBe(1);
    expect(cache.claimLease).toHaveBeenCalledWith('feel', 'lease', 'queue', expect.any(Date), expect.any(Date));
    expect(cache.releaseLease).toHaveBeenCalledTimes(1);
    expect(cache.claimLease.mock.invocationCallOrder[0]).toBeLessThan(cache.set.mock.invocationCallOrder[0]);
    expect(cache.set.mock.invocationCallOrder[0]).toBeLessThan(cache.releaseLease.mock.invocationCallOrder[0]);
  });

  it('keeps the queue while the AI rests after an outage, and goes on after', async () => {
    vi.useFakeTimers();
    try {
      const { feel, ai, cache, store } = service(undefined, { aiOn: true });
      ai.profile.mockRejectedValueOnce(new AiError('provider-auth', 'key refused'));
      await expect(feel.fill(book, true)).rejects.toThrow();
      const queued = [
        { ...book, title: 'First Queued' },
        { ...book, title: 'Second Queued' },
      ];
      store.set('feel:queue:next', queued);
      expect(await feel.next()).toBeNull();
      expect(store.get('feel:queue:next')).toEqual(queued);
      expect(cache.claimLease).not.toHaveBeenCalled();

      vi.advanceTimersByTime(60 * 60 * 1000);
      expect((await feel.next())?.book.title).toBe('First Queued');
      expect(store.get('feel:queue:next')).toEqual(queued.slice(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not rewrite the queue when every book in it is held', async () => {
    const { feel, cache, store } = service(undefined, { aiOn: true, asked: OWN_SOURCES_DAILY_CAP });
    const queued = [
      { ...book, own: true as const },
      { ...book, title: 'Another Own Book', own: true as const },
    ];
    store.set('feel:queue:next', queued);
    expect(await feel.next()).toBeNull();
    expect(cache.set).not.toHaveBeenCalledWith('feel', 'queue', 'next', expect.anything());
    expect(store.get('feel:queue:next')).toEqual(queued);
  });

  it('empties the queue when no book in it is due', async () => {
    const { feel, store } = service({ profile, savedAt: NOW, hardcoverAsked: true, rating: null, record, recordAt: NOW });
    store.set('feel:queue:next', [book]);
    expect(await feel.next()).toBeNull();
    expect(store.get('feel:queue:next')).toEqual([]);
  });
});

describe('FeelService candidates', () => {
  const candidate = { ...book, audibleId: 'B0CANDIDAT', candidate: true as const };
  const blurbed: SavedFeel = { profile, savedAt: NOW, hardcoverAsked: true, rating: null, record: { ...record, known: 'blurb' }, recordAt: NOW };

  it('asks Audible alone for its reviews before the AI reads it', async () => {
    const { feel, opinions, ai, store } = service(undefined, { aiOn: true, record });
    await feel.fill(candidate, true);
    expect(opinions.warmListeners).toHaveBeenCalledExactlyOnceWith({ title: 'Chrysalis', author: 'RinoZ', audibleId: 'B0CANDIDAT' });
    expect(opinions.warm).not.toHaveBeenCalled();
    expect(opinions.warmListeners.mock.invocationCallOrder[0]).toBeLessThan(ai.profile.mock.invocationCallOrder[0]);
    expect((store.get(profileKey) as SavedFeel).listenersAt).toBeGreaterThanOrEqual(NOW);
  });

  it('writes the record from what there is when Audible fails', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { feel, opinions, store } = service(undefined, { aiOn: true, record });
    opinions.warmListeners.mockRejectedValue(new Error('Audible is down'));
    await feel.fill(candidate, true);
    expect(store.get(profileKey)).toMatchObject({ record, listenersAt: expect.any(Number) as number });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.feel_sources] [fail]'));
    warn.mockRestore();
  });

  it('asks nothing while the AI cannot read, nor for a book that is no candidate', async () => {
    const off = service(undefined, { aiOn: false });
    await off.feel.fill(candidate, true);
    expect(off.opinions.warmListeners).not.toHaveBeenCalled();
    const plain = service(undefined, { aiOn: true });
    await plain.feel.fill(book, true);
    expect(plain.opinions.warmListeners).not.toHaveBeenCalled();
  });

  it('is due without a record, and with a blurb once its reviews were last asked for 30 days ago', async () => {
    const due = async (saved?: SavedFeel) => (await service(saved).feel.candidatesDue([book], NOW)).size;
    expect(await due()).toBe(1);
    expect(await due(blurbed)).toBe(1);
    expect(await due({ ...blurbed, listenersAt: NOW - 29 * DAY })).toBe(0);
    expect(await due({ ...blurbed, listenersAt: NOW - 30 * DAY })).toBe(1);
    expect(await due({ ...blurbed, record })).toBe(0);
  });

  it('keeps the mark on a book that already waits without it', async () => {
    const { feel, store } = service(undefined, { aiOn: true });
    await feel.queue([book]);
    await feel.queue([candidate], { last: true });
    expect(unmarked(store.get('feel:queue:next'))).toEqual([{ ...book, candidate: true }]);
  });
});

describe('FeelService reader answers', () => {
  const settled: SavedFeel = { profile, savedAt: NOW, hardcoverAsked: true, rating: null, record: { ...record, tags: ['cozy'] }, recordAt: NOW };
  const waitingFor = (store: Map<string, unknown>) => (store.get('feel:queue:answers') as (typeof book)[] | undefined)?.map(({ title }) => title);
  const titled = (title: string, change = {}) => ({ ...book, title, ...change });

  it('adds them to a saved record and changes nothing else, with one of the day’s calls', async () => {
    const { feel, ai, store, hardcover, opinions } = service(settled, { aiOn: true });
    expect(await feel.fillAnswers(book)).toBe(true);
    expect(store.get(profileKey)).toEqual({ ...settled, record: { ...settled.record, answers } });
    expect(ai.answers).toHaveBeenCalledExactlyOnceWith(book, expect.objectContaining({ publisher: 'A blurb' }), ['cozy'], expect.anything());
    expect(ai.charge).toHaveBeenCalledOnce();
    expect(ai.charge.mock.invocationCallOrder[0]).toBeLessThan(ai.answers.mock.invocationCallOrder[0]);
    for (const outside of [hardcover.feel, opinions.warm, opinions.warmListeners, ai.profile]) expect(outside).not.toHaveBeenCalled();
    expect(await feel.fillAnswers(book)).toBe(false);
    expect(ai.answers).toHaveBeenCalledOnce();
  });

  it('asks nothing once the calls are spent, and nothing of a book without a current record', async () => {
    const spent = service(settled, { aiOn: true, charge: false });
    expect(await spent.feel.fillAnswers(book)).toBe(false);
    const old = service({ ...settled, record: { ...record, version: 1 } }, { aiOn: true });
    expect(await old.feel.fillAnswers(book)).toBe(false);
    for (const { ai } of [spent, old]) expect(ai.answers).not.toHaveBeenCalled();
  });

  it('leaves out a record known only by a blurb, until it is written again from reviews', async () => {
    const { feel, ai, store } = service({ ...settled, record: { ...record, known: 'blurb' } }, { aiOn: true });
    expect(await feel.queueAnswers([book])).toBe(0);
    await feel.queue([book]);
    expect(waitingFor(store)).toBeUndefined();
    store.set('feel:queue:answers', [book]);
    expect(await feel.nextUnanswered()).toBeNull();
    expect(await feel.fillAnswers(book)).toBe(false);
    expect(ai.charge).not.toHaveBeenCalled();
    store.set(profileKey, { ...settled, record: { ...record, known: 'some' } });
    expect(await feel.queueAnswers([book])).toBe(1);
  });

  it('keeps a record written again while the AI answered, and what else was saved meanwhile', async () => {
    const { feel, ai, store } = service(settled, { aiOn: true });
    const rewritten = { ...settled, record: { ...record, about: 'new' } };
    ai.answers.mockImplementationOnce(() => {
      store.set(profileKey, rewritten);
      return Promise.resolve(answers);
    });
    await feel.fillAnswers(book);
    expect(store.get(profileKey)).toEqual(rewritten);

    ai.answers.mockImplementationOnce(() => {
      store.set(profileKey, { ...rewritten, rating: { rating: 4, count: 9 } });
      return Promise.resolve(answers);
    });
    await feel.fillAnswers(book);
    expect(store.get(profileKey)).toEqual({ ...rewritten, rating: { rating: 4, count: 9 }, record: { ...rewritten.record, answers } });
  });

  describe('of a record just written', () => {
    const saved = (store: Map<string, unknown>) => store.get(profileKey) as SavedFeel;

    it('asks for them in a second charged call, once the record is saved', async () => {
      const { feel, ai, store } = service(undefined, { aiOn: true, record });
      ai.answers.mockImplementationOnce(() => {
        expect(saved(store).record).toEqual(record);
        return Promise.resolve(answers);
      });
      expect(await feel.fill(book, true)).toMatchObject({ aiCalled: true });
      expect(saved(store)).toMatchObject({ profile: { axes: aiProfile.axes }, record: { ...record, answers } });
      expect(ai.charge).toHaveBeenCalledTimes(2);
    });

    it('keeps the record without them when the calls are spent, for the answers fill to take later', async () => {
      const { feel, ai, store } = service(undefined, { aiOn: true, record });
      ai.charge.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await feel.fill(book, true);
      expect(saved(store).record).toEqual(record);
      expect(ai.answers).not.toHaveBeenCalled();
      expect(await feel.queueAnswers([book])).toBe(1);
    });

    it('keeps the record and ends well when the second call fails', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { feel, ai, store } = service(undefined, { aiOn: true, record });
      ai.answers.mockRejectedValueOnce(new Error('timeout'));
      expect(await feel.fill(book, true)).toMatchObject({ aiCalled: true, aiPending: null });
      expect(saved(store).record).toEqual(record);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.answers_fill] [fail]'));
      warn.mockRestore();
    });

    it('asks for none when the record is a blurb’s or none was written', async () => {
      for (const written of [{ ...record, known: 'blurb' as const }, null]) {
        const { feel, ai } = service(undefined, { aiOn: true, record: written });
        await feel.fill(book, true);
        expect(ai.charge).toHaveBeenCalledOnce();
        expect(ai.answers).not.toHaveBeenCalled();
      }
    });
  });

  it('waits a day after a failure or without text, and does not hold back the record', async () => {
    vi.useFakeTimers();
    try {
      const failing = service(settled, { aiOn: true });
      failing.ai.answers.mockRejectedValueOnce(new Error('timeout'));
      await expect(failing.feel.fillAnswers(book)).rejects.toThrow('timeout');
      const silent = service(settled, { aiOn: true });
      const wordless = { ...book, description: null };
      expect(await silent.feel.fillAnswers(wordless)).toBe(false);
      expect(silent.ai.charge).not.toHaveBeenCalled();
      for (const { feel, store } of [failing, silent]) {
        expect(await feel.queueAnswers([book])).toBe(0);
        store.set(profileKey, { ...settled, record: { ...record, version: 1 } });
        expect(await feel.queue([book])).toBe(1);
        store.set(profileKey, settled);
      }
      vi.advanceTimersByTime(DAY);
      for (const { feel } of [failing, silent]) expect(await feel.queueAnswers([book])).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rests the AI after an outage', async () => {
    const { feel, ai } = service(settled, { aiOn: true });
    ai.answers.mockRejectedValueOnce(new AiError('provider-auth', 'key refused'));
    await feel.queueAnswers([book]);
    await expect(feel.fillAnswers(book)).rejects.toThrow();
    expect(await feel.nextUnanswered()).toBeNull();
    expect(await feel.aiReady()).toBe(false);
  });

  it('queues them apart from books due for more, own books first in their order', async () => {
    const { feel, store } = service(undefined, { aiOn: true });
    const [liked, second, pick, candidate] = [
      titled('Liked', { own: true }),
      titled('Second', { own: true }),
      titled('Pick'),
      titled('Candidate', { candidate: true }),
    ];
    for (const known of [liked, second, pick, candidate]) store.set(`feel:v1:${workKey(known)}`, settled);
    expect(await feel.queueAnswers([candidate])).toBe(1);
    expect(await feel.queue([titled('Unknown'), liked, second, pick])).toBe(1);
    expect((store.get('feel:queue:next') as (typeof book)[]).map(({ title }) => title)).toEqual(['Unknown']);
    expect(waitingFor(store)).toEqual(['Liked', 'Second', 'Candidate', 'Pick']);

    store.set(`feel:v1:${workKey(liked)}`, { ...settled, record: { ...record, answers } });
    expect((await feel.nextUnanswered())?.title).toBe('Second');
    expect(waitingFor(store)).toEqual(['Candidate', 'Pick']);
  });

  it('is not due again once answered, and leaves the list alone while the AI cannot be asked', async () => {
    const done = service({ ...settled, record: { ...record, answers: { moods: {}, characters: {}, suits: null } } }, { aiOn: true });
    expect(await done.feel.queueAnswers([book])).toBe(0);
    done.store.set('feel:queue:answers', [book]);
    expect(await done.feel.nextUnanswered()).toBeNull();
    expect(waitingFor(done.store)).toEqual([]);

    const capped = service(settled, { aiOn: true, underCap: false });
    await capped.feel.queueAnswers([book]);
    expect(await capped.feel.nextUnanswered()).toBeNull();
    expect(waitingFor(capped.store)).toEqual(['Chrysalis']);
  });
});

describe('FeelService once the month’s budget is spent', () => {
  const spent = new AiError('budget', "This feature's monthly AI budget is used up");
  const other = { ...book, title: 'Another' };

  it('neither fails nor pauses the book, keeps what Hardcover gave, and goes on with the next', async () => {
    const { feel, ai, hardcover, store } = service(undefined, { aiOn: true, record });
    hardcover.feel.mockResolvedValue({ feel: profile, rating: { rating: 4.4, count: 900 }, tags: ['cozy'], reviews: [] });
    await feel.queue([book, other]);
    ai.profile.mockRejectedValueOnce(spent);
    const first = await feel.next();
    expect(await feel.fill(first!.book, true, first!.saved)).toMatchObject({ aiCalled: false, aiPending: 'cap' });
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'cap', rating: { rating: 4.4 }, hardcover: { tags: ['cozy'] } });
    ai.underCap.mockResolvedValue(false);
    expect((await feel.next())?.book.title).toBe('Another');

    ai.underCap.mockResolvedValue(true);
    expect(await feel.queue([book])).toBe(1);
    await feel.fill(book, true);
    expect(hardcover.feel).toHaveBeenCalledOnce();
    expect(ai.profile).toHaveBeenLastCalledWith(
      book,
      expect.anything(),
      expect.arrayContaining(['cozy']),
      expect.anything(),
      expect.anything(),
      true,
    );
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved).toMatchObject({ record, rating: { rating: 4.4 } });
    expect(saved).not.toHaveProperty('aiPending');
    expect(saved).not.toHaveProperty('hardcover');
  });

  it('leaves the answers for later without a pause', async () => {
    const settled: SavedFeel = { profile, savedAt: NOW, hardcoverAsked: true, rating: null, record, recordAt: NOW };
    const { feel, ai } = service(settled, { aiOn: true });
    ai.answers.mockRejectedValueOnce(spent);
    expect(await feel.fillAnswers(book)).toBe(false);
    expect(await feel.queueAnswers([book])).toBe(1);
  });
});

describe('FeelService while a site takes no requests', () => {
  const at = async (run: () => Promise<void>) => {
    vi.useFakeTimers();
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  };
  const candidate = { ...book, audibleId: 'B0CANDIDAT', candidate: true as const };

  it('holds the books that need Hardcover while it rests, and hands out those that do not', async () => {
    const { feel, hardcover, store } = service(undefined, { aiOn: true });
    const asked = { ...book, title: 'Asked' };
    const waiting = { ...book, title: 'Waiting' };
    store.set(`feel:v1:${workKey(asked)}`, {
      profile,
      savedAt: Date.now(),
      hardcoverAsked: true,
      rating: null,
      aiPending: 'cap',
      hardcover: { feel: null, tags: [] },
    });
    await feel.queue([waiting, asked]);
    hardcover.restingUntil.mockResolvedValue(Date.now() + 60_000);
    expect((await feel.next())?.book.title).toBe('Asked');
    expect(await feel.next()).toBeNull();
    expect(unmarked(store.get('feel:queue:next'))).toEqual([waiting]);
    hardcover.restingUntil.mockResolvedValue(0);
    expect((await feel.next())?.book.title).toBe('Waiting');
  });

  const waiting = { ...book, title: 'Waiting' };
  const queuedTitles = (store: Map<string, unknown>) => (store.get('feel:queue:next') as { title: string }[]).map(({ title }) => title);

  it.each([
    ['throttles it', new ProviderThrottleError(60)],
    ['refuses the key', new HardcoverRequestError('feel', 401)],
    ['rests before it is asked', new HardcoverRestingError()],
  ])('puts a book behind the others each time Hardcover %s', async (_, error) => {
    const { feel, hardcover, store } = service(undefined);
    await feel.queue([book, waiting]);
    for (let time = 0; time < 3; time++) {
      const taken = await feel.next();
      hardcover.feel.mockRejectedValueOnce(error);
      await expect(feel.fill(taken!.book, true, taken!.saved)).rejects.toBe(error);
    }
    expect(queuedTitles(store)).toEqual(['Waiting', 'Chrysalis']);
  });

  it('asks once more, behind the others, about a book whose own request failed, then sets it aside', async () => {
    const { feel, hardcover, store } = service(undefined);
    await feel.queue([book, waiting]);
    const error = new HardcoverRequestError('feel', 200);
    await feel.next();
    hardcover.feel.mockRejectedValueOnce(error);
    await expect(feel.fill(book, true)).rejects.toBe(error);
    expect(queuedTitles(store)).toEqual(['Waiting', 'Chrysalis']);

    await feel.next();
    await feel.fill(waiting, true);
    expect((await feel.next())?.book.title).toBe('Chrysalis');
    hardcover.feel.mockRejectedValueOnce(error);
    await expect(feel.fill(book, true)).rejects.toBe(error);
    expect(queuedTitles(store)).toEqual([]);
    expect(await feel.queue([book])).toBe(0);
  });

  it('sets aside for a day the one book Hardcover fails for twice in a row', () =>
    at(async () => {
      const { feel, hardcover } = service(undefined);
      hardcover.feel.mockRejectedValue(new HardcoverRequestError('feel', 500));
      await expect(feel.fill(book, true)).rejects.toThrow();
      expect(await feel.queue([book])).toBe(1);
      await expect(feel.fill(book, true)).rejects.toThrow();
      expect(await feel.queue([book])).toBe(0);
      vi.advanceTimersByTime(DAY);
      expect(await feel.queue([book])).toBe(1);
    }));

  it('asks Audible for no candidate’s reviews for an hour, and writes no record from the blurb meanwhile', () =>
    at(async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { feel, opinions, ai, store } = service(undefined, { aiOn: true, record });
      opinions.warmListeners.mockRejectedValueOnce(new DiscoverSourceError('slow down', 'source', true));
      for (const title of ['Chrysalis', 'Second']) await feel.fill({ ...candidate, title }, true);
      expect(opinions.warmListeners).toHaveBeenCalledOnce();
      expect(ai.profile).not.toHaveBeenCalled();
      expect(store.get(profileKey)).toMatchObject({ aiPending: 'cap' });
      expect(store.get(profileKey)).not.toHaveProperty('listenersAt');
      expect(await feel.queue([candidate])).toBe(0);
      vi.advanceTimersByTime(REFUSED_REST_MS);
      expect(await feel.queue([candidate])).toBe(1);
      await feel.fill(candidate, true);
      expect(store.get(profileKey)).toMatchObject({ record });
      warn.mockRestore();
    }));
});

describe('FeelService and a review query Hardcover does not answer', () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const text = 'A long and thoughtful opinion about the people, the place and the slow middle of this very long book.';
  const titled = (title: string) => ({ ...book, title });

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['warn', 'log', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A Hardcover that holds every book asked for. `state.error` is how its review query fails; it may choose by call. */
  function world(options: Options = {}) {
    const state: { error?: unknown; next: unknown[]; missing?: boolean; hang?: () => void } = { next: [] };
    const ops: string[] = [];
    const post = (op: string, _query?: string, variables?: { q?: string }) => {
      ops.push(op);
      const title = (variables?.q ?? '').replace(/ RinoZ$/, '');
      if (op === 'discover-feel-search' && state.missing) return Promise.resolve({ data: { search: { results: { hits: [] } } } });
      if (op === 'discover-feel-search')
        return Promise.resolve({ data: { search: { results: { hits: [{ document: { id: '7', title, author_names: ['RinoZ'] } }] } } } });
      if (op === 'discover-feel-tags') return Promise.resolve({ data: { books: [{ id: 7, cached_tags: { Mood: [{ tag: 'dark', count: 20 }] } }] } });
      if (state.hang) {
        state.hang();
        return new Promise<never>(() => undefined);
      }
      const error = state.next.length ? state.next.shift() : state.error;
      if (error) return Promise.reject(error as Error);
      return Promise.resolve({ data: { liked: [{ id: 1, rating: 5, likes_count: 2, review_raw: text }], disliked: [] } });
    };
    const made = service(undefined, { aiOn: true, record, ...options, post });
    const marked = () => made.waiting.nextDue('feel', HARDCOVER_DUE, new Date(Date.now() + 365 * DAY));
    const count = (op: string) => ops.filter((asked) => asked === `discover-${op}`).length;
    const reviewsOf = (title: string) => made.store.get(`feel:hardcover-reviews:${workKey(titled(title))}`);
    const profileOf = (title: string) => made.store.get(`feel:v1:${workKey(titled(title))}`) as SavedFeel | undefined;
    /** As the warm-up does: the books due, then the reviews that are. */
    const turn = async () => {
      for (;;) {
        const next = await made.feel.next();
        if (!next) break;
        if (!(await made.feel.fill(next.book, true, next.saved).catch(() => null))) return;
      }
      while (await made.feel.fillNextReviews());
    };
    const turns = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += MINUTE) {
        await turn();
        vi.advanceTimersByTime(MINUTE);
      }
    };
    return { ...made, state, marked, count, reviewsOf, profileOf, turn, turns };
  }

  it.each([
    ['throttled', () => new ProviderThrottleError()],
    ['answered with a 503', () => new HardcoverRequestError('op', 503)],
  ])('never saves a book without its reviews because the query was %s, however often', async (_, error) => {
    const { feel, state, turns, profileOf, reviewsOf } = world();
    state.error = error();
    await feel.queue([book]);
    await turns(5 * HOUR);
    expect(profileOf(book.title)).toBeUndefined();
    state.error = undefined;
    await turns(HOUR + MINUTE);
    expect(reviewsOf(book.title)).toMatchObject({ reviews: [{ text }] });
    expect(profileOf(book.title)).toBeDefined();
  });

  it('saves a book whose reviews fail by themselves at once, and fetches them without its moods again', async () => {
    const { feel, state, turn, count, reviewsOf, profileOf } = world();
    state.next = [new HardcoverRequestError('op', 200)];
    await feel.queue([book]);
    await turn();
    expect(profileOf(book.title)).toMatchObject({ hardcoverAsked: true, record });
    expect(reviewsOf(book.title)).toMatchObject({ reviews: [{ text }] });
    expect([count('feel-search'), count('feel-tags'), count('reader-reviews')]).toEqual([1, 1, 2]);
  });

  it('fetches the reviews of the books filled while only the review query rested, with one request each', async () => {
    const { feel, cache, state, marked, turn, count, reviewsOf, profileOf } = world();
    state.next = [new HardcoverRequestError('op', 403)];
    const titles = ['One', 'Two', 'Three'];
    await feel.queue(titles.map(titled));
    await turn();
    expect([count('feel-search'), count('feel-tags'), count('reader-reviews')]).toEqual([3, 3, 1]);

    vi.advanceTimersByTime(HOUR - 1);
    cache.nextDue.mockClear();
    expect(await feel.fillNextReviews()).toBe(false);
    expect(cache.nextDue).not.toHaveBeenCalled();
    expect(count('reader-reviews')).toBe(1);
    vi.advanceTimersByTime(1);
    await turn();
    for (const title of titles) {
      expect(reviewsOf(title)).toMatchObject({ reviews: [{ text }] });
      expect(profileOf(title)).toMatchObject({ hardcoverAsked: true, record });
    }
    expect([count('feel-search'), count('feel-tags'), count('reader-reviews')]).toEqual([3, 3, 4]);
    expect(await marked()).toBeUndefined();
  });

  it('fills 1,100 books during a refusal and then brings the reviews of each', async () => {
    const { feel, state, turn, turns, reviewsOf } = world();
    state.error = new HardcoverRequestError('op', 403);
    const titles = Array.from({ length: 1_100 }, (_, index) => `Volume ${index}`);
    for (let start = 0; start < titles.length; start += 100) {
      await feel.queue(titles.slice(start, start + 100).map(titled));
      await turn();
    }
    await turns(DAY);
    state.error = undefined;
    await turns(HOUR + MINUTE);
    expect(titles.filter((title) => !reviewsOf(title))).toEqual([]);
  });

  it('serves 10,000 waiting books, the oldest first, with one request each', async () => {
    const { feel, cache, marked, count, reviewsOf } = world();
    const titles = Array.from({ length: 10_000 }, (_, index) => `Volume ${index}`);
    const start = Date.now();
    for (const [index, title] of titles.entries())
      await cache.addDue('feel', HARDCOVER_DUE, workKey(titled(title)), { book: { title, authors: book.authors }, id: 7 }, new Date(start - index));
    await feel.fillNextReviews();
    expect(reviewsOf('Volume 9999')).toBeDefined();
    while (await feel.fillNextReviews());
    expect(titles.filter((title) => !reviewsOf(title))).toEqual([]);
    expect(count('reader-reviews')).toBe(10_000);
    expect(await marked()).toBeUndefined();
  }, 60_000);

  it.each([
    ['is unreachable', null],
    ['answers 500', 500],
  ])('loses no book while the review query %s for 70 minutes, and asks once in 5', async (_, status) => {
    const { feel, state, turns, count, reviewsOf } = world();
    state.error = new HardcoverRequestError('op', status);
    const titles = Array.from({ length: 10 }, (_value, index) => `Volume ${index}`);
    await feel.queue(titles.map(titled));
    await turns(70 * MINUTE);
    expect(count('feel-tags')).toBe(10);
    expect(count('reader-reviews')).toBe(14);
    state.error = undefined;
    await turns(6 * MINUTE);
    expect(titles.filter((title) => !reviewsOf(title))).toEqual([]);
  });

  it('asks about a book that fails by itself later each time, up to once a week, and never ends it', async () => {
    const { feel, state, marked, turns, count, reviewsOf } = world();
    state.error = new HardcoverRequestError('op', 200);
    await feel.queue([book]);
    const asked: number[] = [];
    for (let hour = 0; hour < 40 * 24; hour++) {
      const before = count('reader-reviews');
      await turns(MINUTE);
      if (count('reader-reviews') > before && !reviewsOf(book.title)) asked.push(hour);
      vi.advanceTimersByTime(HOUR - MINUTE);
    }
    expect(asked.slice(1).map((hour, index) => hour - asked[index])).toEqual([1, 4, 16, 64, 168, 168, 168, 168, 168]);
    expect(reviewsOf(book.title)).toBeUndefined();
    expect(await marked()).toBeDefined();
    state.error = undefined;
    vi.advanceTimersByTime(7 * DAY);
    await turns(MINUTE);
    expect(reviewsOf(book.title)).toMatchObject({ reviews: [{ text }] });
  });

  it('puts a book it met an outage with behind the others', async () => {
    const { cache, feel, state, reviewsOf } = world();
    for (const [index, title] of ['First', 'Second'].entries())
      await cache.addDue('feel', HARDCOVER_DUE, workKey(titled(title)), { book: { title, authors: book.authors }, id: 7 }, new Date(index));
    state.next = [new HardcoverRequestError('op', null)];
    expect(await feel.fillNextReviews()).toBe(true);
    vi.advanceTimersByTime(5 * MINUTE);
    await feel.fillNextReviews();
    expect([reviewsOf('First'), reviewsOf('Second')]).toEqual([undefined, expect.anything()]);
  });

  it.each([
    ['answered', undefined],
    ['not had', undefined],
    ['failed', new HardcoverRequestError('op', 200)],
    ['met with an outage', new HardcoverRequestError('op', null)],
  ])('does not ask twice for a %s book whose row has the key of older title rules', async (how, error) => {
    const { cache, feel, state, marked, count, reviewsOf } = world();
    const old = { id: 'old', text, rating: 4, likes: 1 };
    await cache.addDue(
      'feel',
      HARDCOVER_DUE,
      'older rules',
      { book: { title: 'First', authors: book.authors }, id: how === 'not had' ? undefined : 7 },
      new Date(0),
    );
    await cache.addDue('feel', HARDCOVER_DUE, workKey(titled('Second')), { book: { title: 'Second', authors: book.authors }, id: 7 }, new Date(1));
    if (how === 'not had') {
      await cache.set('feel', 'hardcover-reviews', workKey(titled('First')), { savedAt: 1, reviews: [old] });
      state.missing = true;
    }
    state.next = [error];
    expect(await feel.fillNextReviews()).toBe(true);
    if (how === 'not had') expect(reviewsOf('First')).toMatchObject({ reviews: [old] });
    vi.advanceTimersByTime(5 * MINUTE);
    expect(await feel.fillNextReviews()).toBe(true);
    expect(reviewsOf('Second')).toBeDefined();
    if (how !== 'not had') expect(count('reader-reviews')).toBe(2);
    if (error) expect((await marked())?.key).toBe('older rules');
    else expect(await marked()).toBeUndefined();
  });

  it('puts off also the row under the current key', async () => {
    const { cache, feel, state } = world();
    const row = { book: { title: 'First', authors: book.authors }, id: 7 };
    await cache.addDue('feel', HARDCOVER_DUE, 'older rules', row, new Date(0));
    await cache.addDue('feel', HARDCOVER_DUE, workKey(titled('First')), row, new Date(1));
    state.next = [new HardcoverRequestError('op', 200)];
    await feel.fillNextReviews();
    expect(await feel.fillNextReviews()).toBe(false);
  });

  /** Hours between the requests for a book whose review query times out each time, while `others` a day are answered. */
  async function gaps(others: boolean) {
    const { cache, feel, state, marked } = world();
    await cache.addDue('feel', HARDCOVER_DUE, workKey(book), { book: { title: book.title, authors: book.authors }, id: 7 }, new Date());
    const asked: number[] = [];
    for (let minute = 0; minute < 30 * 24 * 60; minute += 5) {
      state.next = [new HardcoverRequestError('op', null)];
      if (await feel.fillNextReviews()) asked.push(minute);
      vi.advanceTimersByTime(5 * MINUTE);
      state.next = [];
      if (others) await feel.fill(titled(`Other ${minute}`), false);
    }
    expect(await marked()).toBeDefined();
    return asked.slice(1).map((minute, index) => minute - asked[index]);
  }

  it('asks later each time for a book that times out a fifth time while others are answered, and never ends it', async () => {
    const week = 7 * 24 * 60;
    expect(await gaps(true)).toEqual([5, 5, 5, 5, 60, 240, 960, 3840, week, week, week]);
  });

  it('does not count an outage in which nothing is answered', async () => {
    expect(new Set(await gaps(false))).toEqual(new Set([5]));
  });

  it('does not let a book that fails by itself hold up the others', async () => {
    const { cache, feel, state, turn, reviewsOf } = world();
    for (const [index, title] of ['Bad', 'Good'].entries())
      await cache.addDue('feel', HARDCOVER_DUE, workKey(titled(title)), { book: { title, authors: book.authors }, id: 7 }, new Date(index));
    state.next = [new HardcoverRequestError('op', 200)];
    await turn();
    expect(reviewsOf('Good')).toBeDefined();
    expect(reviewsOf('Bad')).toBeUndefined();
    vi.advanceTimersByTime(HOUR);
    await feel.fillNextReviews();
    expect(reviewsOf('Bad')).toBeDefined();
  });

  it('brings the reviews after the server stopped in the middle of their request', async () => {
    const before = world();
    before.state.next = [new HardcoverRequestError('op', 403)];
    await before.feel.queue([book]);
    await before.turn();
    vi.advanceTimersByTime(HOUR);
    let asking = false;
    before.state.hang = () => (asking = true);
    void before.feel.fillNextReviews();
    await vi.waitFor(() => expect(asking).toBe(true));

    const after = world({ from: before });
    await after.turn();
    expect(after.reviewsOf(book.title)).toMatchObject({ reviews: [{ text }] });
    expect([after.count('feel-search'), after.count('reader-reviews')]).toEqual([0, 1]);
  });

  it('marks the book before its moods are saved, so that a stop or a busy queue between the two loses nothing', async () => {
    const { feel, cache, store, state, marked } = world({ leaseFree: false });
    state.next = [new HardcoverRequestError('op', 403)];
    cache.set.mockImplementation((kind, domain, key, value) => {
      if (domain === 'v1') return Promise.reject(new Error('stopped'));
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    });
    await expect(feel.fill(book, true)).rejects.toThrow('stopped');
    expect(await marked()).toMatchObject({ value: { id: 7 } });
  });

  it('makes one test request an hour for a key that may never read reviews, and fills every book', async () => {
    const { feel, state, turns, count, profileOf } = world();
    state.error = new HardcoverRequestError('op', 403);
    const titles = Array.from({ length: 40 }, (_, index) => `Volume ${index}`);
    await feel.queue(titles.slice(0, 20).map(titled));
    await turns(5 * HOUR);
    await feel.queue(titles.slice(20).map(titled));
    await turns(5 * HOUR);
    expect(titles.every((title) => profileOf(title)?.hardcoverAsked)).toBe(true);
    expect([count('feel-search'), count('feel-tags')]).toEqual([40, 40]);
    expect(count('reader-reviews')).toBeLessThanOrEqual(10);
    expect(count('reader-reviews')).toBeGreaterThanOrEqual(9);
  });

  it('asks for no reviews that an open has saved meanwhile', async () => {
    const { feel, state, marked, turn, count, recordSources } = world();
    state.next = [new HardcoverRequestError('op', 403)];
    await feel.queue([book]);
    await turn();
    await recordSources.saveHardcover(book, []);
    expect(await marked()).toBeUndefined();
    vi.advanceTimersByTime(HOUR);
    await turn();
    expect(count('reader-reviews')).toBe(1);
  });

  it('searches for a waiting book without an ID, and ends the wait of one Hardcover does not have, keeping its saved reviews', async () => {
    const { feel, cache, state, store, marked, count, reviewsOf } = world();
    const key = workKey(book);
    store.set(`feel:hardcover-reviews:${key}`, { savedAt: 1, reviews: [{ id: 'old', text, rating: 4, likes: 1 }] });
    await cache.addDue('feel', HARDCOVER_DUE, key, { book: { title: book.title, authors: book.authors } }, new Date());
    state.missing = true;
    expect(await feel.fillNextReviews()).toBe(true);
    expect(reviewsOf(book.title)).toMatchObject({ savedAt: Date.now(), reviews: [{ id: 'old' }] });
    expect([count('feel-search'), count('reader-reviews')]).toEqual([1, 0]);
    expect(await marked()).toBeUndefined();
  });

  it('ends the wait of a book the fill learns Hardcover does not have', async () => {
    const { feel, cache, state, marked } = world();
    await cache.addDue('feel', HARDCOVER_DUE, workKey(book), { book: { title: book.title, authors: book.authors } }, new Date());
    state.missing = true;
    await feel.fill(book, true);
    expect(await marked()).toBeUndefined();
  });

  it('keeps the wait when the reviews could not be saved', async () => {
    const { feel, cache, marked } = world();
    await cache.addDue('feel', HARDCOVER_DUE, workKey(book), { book: { title: book.title, authors: book.authors }, id: 7 }, new Date());
    cache.set.mockRejectedValueOnce(new Error('full'));
    expect(await feel.fillNextReviews()).toBe(true);
    expect(await marked()).toBeDefined();
  });

  it('asks Hardcover for nothing again once the AI can read a marked book', async () => {
    const { feel, ai, state, marked, turn, count, profileOf } = world({ charge: false });
    state.error = new HardcoverRequestError('op', 403);
    await feel.queue([book]);
    await turn();
    expect(profileOf(book.title)).toMatchObject({ aiPending: 'cap' });
    ai.charge.mockResolvedValue(true);
    await feel.queue([book]);
    await turn();
    expect(profileOf(book.title)).toMatchObject({ record });
    expect(await marked()).toBeDefined();
    expect([count('feel-search'), count('feel-tags'), count('reader-reviews')]).toEqual([1, 1, 1]);
  });
});

describe('FeelService progress', () => {
  it('counts what was done since it was last asked', async () => {
    const { feel } = service(undefined, { aiOn: true, record });
    await feel.fill(book, true);
    expect(feel.takeProgress()).toEqual({ hardcover: 1, records: 1, answers: expect.any(Number) as number });
    expect(feel.takeProgress()).toEqual({ hardcover: 0, records: 0, answers: 0 });
  });
});

describe('FeelService with no matching model chosen', () => {
  const read: SavedFeel = { profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: true, rating: null };
  const unanswered: SavedFeel = { ...read, record, recordAt: NOW };
  const own = { ...book, own: true as const, candidate: true as const };

  it.each([false, 'unreadable' as const])('queues nothing for a record or answers (model %s)', async (model) => {
    const bare = service(read, { aiOn: true, model });
    expect(await bare.feel.queue([book, own])).toBe(0);
    expect(await bare.feel.next()).toBeNull();
    const answered = service(unanswered, { aiOn: true, model });
    expect(await answered.feel.queue([book])).toBe(0);
    expect(await answered.feel.queueAnswers([book])).toBe(0);
    expect(answered.store.has('feel:queue:answers')).toBe(false);
    answered.store.set('feel:queue:answers', [book]);
    expect(await answered.feel.nextUnanswered()).toBeNull();
  });

  it('reads the setting once for a queue of many books', async () => {
    const { feel, tastes } = service(read, { aiOn: true });
    await feel.queue([book, { ...book, title: 'Another' }]);
    expect(tastes.matchModel).toHaveBeenCalledTimes(1);
  });

  it('still reads a new book, keeping the record of that call, with no second call or extra reviews', async () => {
    const { feel, ai, opinions, hardcover, store } = service(undefined, { aiOn: true, sourcesDue: true, record, model: false });
    expect(await feel.queue([own])).toBe(1);
    const next = await feel.next();
    await feel.fill(next!.book, true, next!.saved);
    expect(ai.profile).toHaveBeenCalledTimes(1);
    expect(ai.answers).not.toHaveBeenCalled();
    expect(opinions.warm).not.toHaveBeenCalled();
    expect(opinions.warmListeners).not.toHaveBeenCalled();
    expect(hardcover.feel).toHaveBeenCalledWith(own, 'key', true, false);
    expect(store.get(profileKey)).toMatchObject({ profile: aiProfile, record });
  });

  it('only fetches the rating a saved profile lacks', async () => {
    const { feel, ai, hardcover } = service({ profile: aiProfile, savedAt: NOW - DAY, hardcoverAsked: true }, { aiOn: true, record, model: false });
    await feel.fill(book, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(hardcover.feel).toHaveBeenCalledWith(book, 'key', false);
  });
});

describe('FeelService while the new engine is off', () => {
  const candidate = { ...book, title: 'A Candidate', candidate: true as const };
  const titled = (books: unknown) => (books as { title: string; queuedWhileOn?: true }[]).map(({ title, queuedWhileOn }) => [title, !!queuedWhileOn]);

  it('passes over everything queued while it was on, own books included, without reading or losing it', async () => {
    const { feel, store, ai, tastes, hardcover } = service(undefined, { aiOn: true });
    await feel.queue([{ ...book, title: 'My Own', own: true, description: 'Library blurb' }, candidate]);
    tastes.matchModel.mockResolvedValue(null);
    await feel.queue([{ ...book, title: 'A Pick' }]);
    expect(await feel.next()).toMatchObject({ book: { title: 'A Pick' } });
    expect(await feel.next()).toBeNull();
    expect(titled(store.get('feel:queue:next'))).toEqual([
      ['My Own', true],
      ['A Candidate', true],
    ]);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(hardcover.feel).not.toHaveBeenCalled();
    tastes.matchModel.mockResolvedValue({ connectionId: 2, model: 'match' });
    expect(await feel.next()).toMatchObject({ book: { title: 'My Own', description: 'Library blurb' } });
    expect(await feel.next()).toMatchObject({ book: { title: 'A Candidate', candidate: true } });
  });

  it('keeps what waits from while it was on behind all that can be read, so it takes no room from a build', async () => {
    const { feel, store, tastes } = service(undefined, { aiOn: true });
    const titles = (name: string, count: number, extra: object = {}) =>
      Array.from({ length: count }, (_, i) => ({ ...book, title: `${name} ${i}`, ...extra }));
    await feel.queue(titles('On', 1_000, { own: true }));
    tastes.matchModel.mockResolvedValue(null);
    await feel.queue([...titles('Mine', 2, { own: true }), ...titles('Pick', 3)]);
    const queued = titled(store.get('feel:queue:next'));
    expect(queued).toHaveLength(1_000);
    expect(queued.slice(0, 5)).toEqual(['Mine 0', 'Mine 1', 'Pick 0', 'Pick 1', 'Pick 2'].map((title) => [title, false]));
    expect(queued.slice(5, 7)).toEqual([
      ['On 0', true],
      ['On 1', true],
    ]);
  });

  it('counts as switched off only when the setting says so, not when it cannot be read', async () => {
    const { feel, tastes } = service(undefined, { aiOn: true });
    expect(await feel.switchedOff()).toBe(false);
    tastes.matchModel.mockResolvedValue(null);
    expect(await feel.switchedOff()).toBe(true);
    tastes.matchModel.mockRejectedValue(new Error('store failed'));
    expect(await feel.switchedOff()).toBe(false);
  });

  it('reads nothing a candidate pass queues just as the switch goes off, until it is on again', async () => {
    const { feel, ai, tastes } = service(undefined, { aiOn: true });
    const page = [queuedBook({ work: { title: 'Listed', authors: ['RinoZ'] }, title: { description: 'A blurb', genres: [], asin: '' } } as never)];
    tastes.matchModel.mockResolvedValue(null);
    await feel.queue(page, { last: true });
    expect(await feel.next()).toBeNull();
    expect(ai.profile).not.toHaveBeenCalled();
    tastes.matchModel.mockResolvedValue({ connectionId: 2, model: 'match' });
    expect(await feel.next()).toMatchObject({ book: { title: 'Listed', candidate: true } });
  });

  it('reads a waiting book as a build offers it while off, and not as it was queued while on', async () => {
    const { feel, store, tastes } = service(undefined, { aiOn: true });
    const own = { ...book, title: 'My Own', own: true as const };
    await feel.queue([{ ...own, description: 'Library blurb', goodreadsId: '7' }, candidate]);
    tastes.matchModel.mockResolvedValue(null);
    await feel.queue([own, { ...book, title: 'A Candidate' }]);
    expect(store.get('feel:queue:next')).toEqual([own, { ...book, title: 'A Candidate' }]);
    // A reviews fill begun while it was on hands its book back later: what the build offered stays.
    await feel.queue([{ ...own, description: 'Library blurb', queuedWhileOn: true }]);
    expect(store.get('feel:queue:next')).toEqual([own, { ...book, title: 'A Candidate' }]);
  });

  const sources = {
    critics: [{ review: { source: 'guardian' }, excerpt: 'A fine book.' }],
    listeners: [],
    checkedAt: '2026-12-01T00:00:00.000Z',
    audible: {
      audibleId: 'B000000001',
      helpful: [{ id: '1', title: 'Loved', body: 'It.', ratings: {} }],
      critical: [{ id: '2', title: 'No', body: 'Slow.', ratings: {} }],
    },
  } as unknown as OpinionSources;

  it('gives the AI the text it did before there were records', async () => {
    const { feel, ai, opinions, recordSources } = service(undefined, { aiOn: true, model: false, sources });
    const more = vi.spyOn(recordSources, 'forBook');
    await feel.fill(book, true);
    expect(opinions.savedSources).toHaveBeenCalledExactlyOnceWith(expect.anything());
    expect(more).not.toHaveBeenCalled();
    expect(ai.profile).toHaveBeenCalledExactlyOnceWith(
      book,
      { publisher: 'A blurb', critics: ['A fine book.'], helpful: ['Loved\nIt.'], critical: ['No\nSlow.'], threads: [], from: [] },
      [],
      {},
      expect.anything(),
      false,
    );
  });

  it('writes nothing about a record for a book it has no text on', async () => {
    const { feel, store, ai } = service(undefined, { aiOn: true, model: false });
    await feel.fill({ ...book, description: null }, true);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(store.get(profileKey)).toMatchObject({ aiPending: 'text' });
    expect(store.get(profileKey)).not.toHaveProperty('record');
    expect(store.get(profileKey)).not.toHaveProperty('recordAt');
  });

  it('asks the AI nothing for a saved record after being off and on again', async () => {
    const saved = { profile: aiProfile, savedAt: NOW, hardcoverAsked: true, rating: null, record: { ...record, answers }, recordAt: NOW };
    const { feel, ai, store, tastes } = service(saved, { aiOn: true, model: false });
    expect(await feel.queue([book])).toBe(0);
    tastes.matchModel.mockResolvedValue({ connectionId: 2, model: 'match' });
    expect(await feel.queue([book])).toBe(0);
    expect(await feel.queueAnswers([book])).toBe(0);
    expect(ai.profile).not.toHaveBeenCalled();
    expect(ai.answers).not.toHaveBeenCalled();
    expect(store.get(profileKey)).toEqual(saved);
  });

  it('stops before the AI is asked when switched off during a fill', async () => {
    const { feel, ai, tastes, opinions } = service(undefined, { aiOn: true });
    opinions.savedSources.mockImplementationOnce(() => {
      tastes.matchModel.mockResolvedValue(null);
      return Promise.resolve(sources);
    });
    expect(await feel.fill(book, true)).toMatchObject({ aiCalled: false });
    expect(ai.charge).not.toHaveBeenCalled();
    expect(ai.profile).not.toHaveBeenCalled();
  });

  it('stops before asking the reader’s questions when switched off meanwhile', async () => {
    const saved = { profile: aiProfile, savedAt: NOW, hardcoverAsked: true, rating: null, record, recordAt: NOW };
    const { feel, ai, tastes, opinions } = service(saved, { aiOn: true });
    opinions.savedSources.mockImplementationOnce(() => {
      tastes.matchModel.mockResolvedValue(null);
      return Promise.resolve(sources);
    });
    expect(await feel.fillAnswers(book)).toBe(false);
    expect(ai.charge).not.toHaveBeenCalled();
    expect(ai.answers).not.toHaveBeenCalled();
  });
});
