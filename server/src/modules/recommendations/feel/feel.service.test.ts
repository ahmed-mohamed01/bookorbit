import { describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { FEEL_VERSION, type FeelProfile } from '../pipeline/feel';
import { workKey } from '../pipeline/work-identity';
import { FeelService, type SavedFeel } from './feel.service';

const profile: FeelProfile = { version: FEEL_VERSION, axes: { tone: { value: 0.8, confidence: 0.9 } }, themes: [] };
const aiProfile: FeelProfile = { version: FEEL_VERSION, axes: { pace: { value: 0.7, confidence: 0.6 } }, themes: [], sources: { pace: 'ai' } };
const book = { title: 'Chrysalis', authors: ['RinoZ'], description: 'A blurb', genres: [], audibleId: null };
const profileKey = `feel:v1:${workKey(book)}`;

interface Options {
  apiKey?: string | null;
  aiOn?: boolean;
  underCap?: boolean;
  charge?: boolean;
  leaseFree?: boolean;
}

function service(saved: SavedFeel | undefined, { apiKey = 'key', aiOn = false, underCap = true, charge = true, leaseFree = true }: Options = {}) {
  const store = new Map<string, unknown>(saved ? [[profileKey, saved]] : []);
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
  };
  const hardcover = {
    apiKey: vi.fn(() => Promise.resolve(apiKey)),
    feel: vi.fn(() => Promise.resolve({ feel: profile, rating: { rating: 4.4, count: 900 } })),
  };
  const ai = {
    serverChoice: vi.fn(() => Promise.resolve(aiOn ? { connectionId: 1, model: 'fast' } : null)),
    underCap: vi.fn(() => Promise.resolve(underCap)),
    charge: vi.fn(() => Promise.resolve(charge)),
    profile: vi.fn(() => Promise.resolve(aiProfile)),
  };
  const opinions = { savedSources: vi.fn(() => Promise.resolve(undefined)) };
  return { feel: new FeelService(cache as never, hardcover as never, ai as never, opinions as never), hardcover, ai, cache, store };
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
    expect(next).toEqual({ book, saved });
    await feel.fill(next!.book, true, next!.saved);
    expect(cache.get).not.toHaveBeenCalledWith('feel', 'v1', workKey(book));
    expect(hardcover.feel).toHaveBeenCalledWith(book, 'key', false);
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
    const { feel, hardcover, ai, store } = service({ profile: aiOnly, savedAt: Date.now(), hardcoverAsked: false }, { aiOn: true });
    expect(await feel.queue([book])).toBe(1);
    await feel.fill(book, true);
    expect(hardcover.feel).toHaveBeenCalledWith(book, 'key');
    expect(ai.profile).not.toHaveBeenCalled();
    const saved = store.get(profileKey) as SavedFeel;
    expect(saved.hardcoverAsked).toBe(true);
    expect(saved.profile?.sources).toEqual({ pace: 'ai', tone: 'hardcover' });
  });
});

describe('FeelService AI reads', () => {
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
});
