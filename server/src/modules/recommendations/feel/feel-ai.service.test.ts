import { AI_FEATURE_DEFINITIONS, type AiFeatureLimits } from '@bookorbit/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { validateJson } from '../../ai/ai-json';
import type { DiscoverAiRequest } from '../discover-ai.client';
import { readComparisons, BUDGET_RETRY_MS, FeelAiService, systemPrompt } from './feel-ai.service';
import type { RecordText } from './record-text';

const NOW = Date.UTC(2026, 11, 19, 12);
const DEFAULT_LIMIT = AI_FEATURE_DEFINITIONS['discover-opinions'].limits.serverCallsPerDay.default;
const KEPT = 20;
/** Where other calls stop while no review was read today. */
const OTHERS = DEFAULT_LIMIT - KEPT;

const switchedOn = { get: () => Promise.resolve({ enabled: true }) } as never;

function service(count?: number, limits: AiFeatureLimits = {}, on = true) {
  const store = new Map<string, unknown>(count === undefined ? [] : [['feel:daily:2026-12-19', { ai: count }]]);
  const cache = {
    get: vi.fn((kind: string, domain: string, key: string) => Promise.resolve(store.get(`${kind}:${domain}:${key}`))),
    set: vi.fn((kind: string, domain: string, key: string, value: unknown) => {
      store.set(`${kind}:${domain}:${key}`, value);
      return Promise.resolve();
    }),
  };
  const settings = { snapshot: vi.fn<() => Promise<unknown>>(() => Promise.resolve({ features: { 'discover-opinions': { limits } } })) };
  const taste = { get: vi.fn(() => Promise.resolve({ enabled: on, connectionId: 1, model: 'm' })) };
  return { ai: new FeelAiService({} as never, settings as never, cache as never, taste as never), store, cache, settings, taste };
}

describe('FeelAiService daily cap', () => {
  it('counts a call when it is taken, on the UTC day', async () => {
    const { ai, store } = service();
    expect(await ai.charge(NOW)).toBe(true);
    expect(await ai.charge(NOW)).toBe(true);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 2 });
  });

  it('refuses a call once the day is spent, without counting it', async () => {
    const { ai, store } = service(DEFAULT_LIMIT);
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: DEFAULT_LIMIT });
  });

  it('reads a failed count as spent', async () => {
    const { ai, cache } = service(0);
    cache.get.mockRejectedValueOnce(new Error('db down'));
    expect(await ai.underCap(NOW)).toBe(false);
  });

  it('grants exactly three of ten simultaneous charges with three calls left', async () => {
    const { ai, store } = service(OTHERS - 3);
    const results = await Promise.all(Array.from({ length: 10 }, () => ai.charge(NOW)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: OTHERS });
  });

  it('stops at the saved daily limit', async () => {
    const { ai, store } = service(479, { serverCallsPerDay: 500 });
    expect(await ai.underCap(NOW)).toBe(true);
    expect(await ai.charge(NOW)).toBe(true);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 480 });
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 480 });
  });

  it('stops at 2,000 when no limit is saved', async () => {
    for (const features of [{ 'discover-opinions': { limits: {} } }, {}]) {
      const { ai, store, settings } = service(1_979);
      settings.snapshot.mockResolvedValue({ features });
      expect(await ai.underCap(NOW)).toBe(true);
      expect(await ai.charge(NOW)).toBe(true);
      expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 1_980 });
      expect(await ai.underCap(NOW)).toBe(false);
      expect(await ai.charge(NOW)).toBe(false);
      expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 1_980 });
    }
  });

  it('reads the daily limit each time, so a change applies at once', async () => {
    const { ai, store, settings } = service(600);
    const save = (serverCallsPerDay: number) =>
      settings.snapshot.mockResolvedValue({ features: { 'discover-opinions': { limits: { serverCallsPerDay, reviewCallsPerDay: 0 } } } });
    save(1_000);
    expect(await ai.underCap(NOW)).toBe(true);
    save(500);
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 600 });
    save(1_000);
    expect(await ai.charge(NOW)).toBe(true);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 601 });
  });

  it('keeps calls back for readers’ reviews, which may use the whole day', async () => {
    const { ai, store } = service(8, { serverCallsPerDay: 10, reviewCallsPerDay: 2 });
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(await ai.underCap(NOW, true)).toBe(true);
    expect(await ai.charge(NOW, true)).toBe(true);
    expect(await ai.charge(NOW, true)).toBe(true);
    expect(await ai.charge(NOW, true)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 10, reviews: 2 });
  });

  it('keeps back only what reviews have not used today', async () => {
    const { ai, store } = service(undefined, { serverCallsPerDay: 10, reviewCallsPerDay: 2 });
    expect(await ai.charge(NOW, true)).toBe(true);
    const others = await Promise.all(Array.from({ length: 10 }, () => ai.charge(NOW)));
    expect(others.filter(Boolean)).toHaveLength(8);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 9, reviews: 1 });
  });

  it('caps what is kept at the daily limit, and keeps nothing at 0', async () => {
    const all = service(undefined, { serverCallsPerDay: 50, reviewCallsPerDay: 500 });
    expect(await all.ai.charge(NOW)).toBe(false);
    expect(await all.ai.charge(NOW, true)).toBe(true);
    const none = service(49, { serverCallsPerDay: 50, reviewCallsPerDay: 0 });
    expect(await none.ai.charge(NOW)).toBe(true);
  });

  it('gives a call back to the side it came from', async () => {
    const { ai, store } = service(undefined, { serverCallsPerDay: 10, reviewCallsPerDay: 2 });
    await ai.charge(NOW, true);
    await ai.charge(NOW);
    await ai.giveBack(NOW, true);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 1, reviews: 0 });
    await ai.charge(NOW, true);
    await ai.giveBack(NOW);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 1, reviews: 1 });
  });

  it('allows nothing when the settings cannot be read', async () => {
    const { ai, store, cache, settings } = service();
    settings.snapshot.mockRejectedValue(new Error('db down'));
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(cache.set).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });
});

describe('FeelAiService while the new engine is off', () => {
  it.each([
    ['nothing is saved', {}, 300],
    ['the admin allows more', { serverCallsPerDay: 5_000, reviewCallsPerDay: 100 }, 300],
    ['the admin allows less', { serverCallsPerDay: 60, reviewCallsPerDay: 60 }, 60],
  ])('stops at the smaller of 300 and the admin’s number, keeping nothing back, when %s', async (_, limits, cap) => {
    const { ai, store } = service(cap - 1, limits, false);
    expect(await ai.underCap(NOW)).toBe(true);
    expect(await ai.charge(NOW)).toBe(true);
    expect(await ai.underCap(NOW)).toBe(false);
    expect(await ai.charge(NOW)).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: cap });
  });

  it('asks for a profile as it did before there were records', async () => {
    const made = service(0, {}, false);
    const complete = vi.fn((request: DiscoverAiRequest) => Promise.resolve({ json: { axes: {}, themes: [], comparisons: [] }, request }));
    const ai = new FeelAiService({ complete } as never, made.settings as never, made.cache as never, made.taste as never);
    const long = (name: string) => Array.from({ length: 12 }, (_, i) => `${name} ${i} ${'x'.repeat(700)}`);
    const text: RecordText = {
      publisher: 'A blurb',
      critics: long('critic'),
      helpful: long('helpful'),
      critical: long('critical'),
      threads: [],
      from: [],
    };
    await ai.profile(
      { title: 'A', authors: ['B'], genres: ['Fantasy'] } as never,
      text,
      ['a tag'],
      {},
      { connectionId: 1, model: 'fast' } as never,
      false,
    );
    const [request] = complete.mock.calls[0];
    expect(request).toMatchObject({ maxOutputTokens: 500, timeoutMs: 30_000, system: systemPrompt({}, false, false, false) });
    const said = JSON.parse(request.user.split('<text>\n')[1].split('\n</text>')[0]) as Record<string, string[]>;
    expect(Object.keys(said)).toEqual(['publisher', 'critics', 'readers']);
    expect([said.critics.length, said.readers.length]).toEqual([10, 10]);
    expect([...said.critics, ...said.readers].every((part) => part.length === 600)).toBe(true);
    expect(said.readers[0]).toContain('helpful 0');
    expect(request.user).toContain('<book>\n{"title":"A","authors":["B"],"genres":["Fantasy"]}\n</book>');
    await ai.profile(
      { title: 'A', authors: [] } as never,
      { ...text, publisher: 'fans of Dune' },
      [],
      {},
      { connectionId: 1, model: 'fast' } as never,
      false,
    );
    expect(complete.mock.calls[1][0].maxOutputTokens).toBe(900);
  });
});

describe('FeelAiService once the month’s budget is spent', () => {
  const text: RecordText = { publisher: 'A blurb', critics: [], helpful: [], critical: [], threads: [], from: [] };
  const choice = { connectionId: 1, model: 'fast' } as never;
  const budgets = (monthlyBudget: number | null, featureBudget: number | null = null) => ({
    budget: { monthlyBudget },
    features: { 'discover-opinions': { limits: {}, monthlyBudget: featureBudget } },
  });

  async function spent() {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const made = service(4);
    made.settings.snapshot.mockResolvedValue(budgets(10));
    const complete = vi.fn(() => Promise.reject(new AiError('budget', "This feature's monthly AI budget is used up")));
    const ai = new FeelAiService({ complete } as never, made.settings as never, made.cache as never, switchedOn);
    expect(await ai.charge()).toBe(true);
    await expect(ai.profile({ title: 'A', authors: [] } as never, text, [], {}, choice)).rejects.toMatchObject({ code: 'budget' });
    return { ...made, ai };
  }
  afterEach(() => void vi.useRealTimers());

  it('keeps the call when a request went out before the refusal', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const made = service(4);
    made.settings.snapshot.mockResolvedValue(budgets(10));
    const complete = vi.fn(async ({ beforeSend }: { beforeSend?: () => Promise<void> }) => {
      await beforeSend?.();
      throw new AiError('budget', "This feature's monthly AI budget is used up");
    });
    const ai = new FeelAiService({ complete } as never, made.settings as never, made.cache as never, switchedOn);
    expect(await ai.charge()).toBe(true);
    await expect(ai.profile({ title: 'A', authors: [] } as never, text, [], {}, choice)).rejects.toMatchObject({ code: 'budget' });
    expect(made.store.get('feel:daily:2026-12-19')).toEqual({ ai: 5 });
    expect(await ai.budgetLeft()).toBe(false);
  });

  it('gives the call back to the day it was taken, when the refusal comes on the next', async () => {
    const midnight = Date.UTC(2026, 11, 20);
    vi.useFakeTimers({ toFake: ['Date'], now: midnight - 1 });
    const made = service(4);
    made.settings.snapshot.mockResolvedValue(budgets(10));
    const complete = vi.fn(() => {
      vi.setSystemTime(midnight + 1);
      return Promise.reject(new AiError('budget', "This feature's monthly AI budget is used up"));
    });
    const ai = new FeelAiService({ complete } as never, made.settings as never, made.cache as never, switchedOn);
    expect(await ai.charge()).toBe(true);
    await expect(ai.answers({ title: 'A', authors: [] } as never, text, [], choice)).rejects.toMatchObject({ code: 'budget' });
    expect(made.store.get('feel:daily:2026-12-19')).toEqual({ ai: 4 });
    expect(made.store.get('feel:daily:2026-12-20')).toBeUndefined();
  });

  it('gives the day its call back and takes no more', async () => {
    const { ai, store } = await spent();
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 4 });
    expect(await ai.budgetLeft()).toBe(false);
    expect(await ai.underCap()).toBe(false);
    expect(await ai.charge()).toBe(false);
    expect(store.get('feel:daily:2026-12-19')).toEqual({ ai: 4 });
  });

  it.each([
    ['the whole budget is raised', budgets(20)],
    ['the feature’s budget is changed', budgets(10, 8)],
  ])('goes on by itself once %s', async (_, changed) => {
    const { ai, settings } = await spent();
    settings.snapshot.mockResolvedValue(changed);
    expect(await ai.underCap()).toBe(true);
    expect(await ai.charge()).toBe(true);
  });

  it('goes on in a new month, and tries again after an hour in the same one', async () => {
    const month = await spent();
    vi.setSystemTime(NOW + BUDGET_RETRY_MS - 1);
    expect(await month.ai.budgetLeft()).toBe(false);
    vi.setSystemTime(NOW + BUDGET_RETRY_MS);
    expect(await month.ai.budgetLeft()).toBe(true);
    const next = await spent();
    expect(await next.ai.budgetLeft(Date.UTC(2027, 0, 15))).toBe(true);
  });
});

describe('readComparisons', () => {
  const row = (title: string, quote: string, by = 'reader', author?: string) => ({ title, quote, by, ...(author ? { author } : {}) });
  const texts = (change: Partial<{ publisher: string; critics: string[]; readers: string[] }> = {}) => ({
    publisher: '',
    critics: [],
    readers: [],
    ...change,
  });

  it('counts one review once, whatever the model lists', () => {
    const made = readComparisons(
      [
        row('Harbour Nights', 'fans of Harbour Nights'),
        row('Harbour Nights', 'fans of Harbour Nights'),
        row('Harbour Nights', 'like Harbour Nights'),
      ],
      texts({ readers: ['For fans of Harbour Nights, much like Harbour Nights.'] }),
    );
    expect(made).toMatchObject([{ by: 'reader', count: 1 }]);
  });

  it('counts two reviews naming the same book twice', () => {
    const made = readComparisons(
      [row('The Harbour Nights: A Novel', 'like Harbour Nights')],
      texts({ readers: ['It is like Harbour Nights.', 'So like Harbour Nights!', 'Dull.'] }),
    );
    expect(made).toMatchObject([{ count: 2 }]);
  });

  it('takes who said it from the text that holds the quote', () => {
    const quote = 'fans of Harbour Nights';
    expect(readComparisons([row('Harbour Nights', quote, 'critic')], texts({ readers: [quote] }))).toMatchObject([{ by: 'reader' }]);
    expect(readComparisons([row('Harbour Nights', quote)], texts({ critics: [quote], readers: [quote] }))).toMatchObject([{ by: 'critic' }]);
    expect(readComparisons([row('Harbour Nights', quote)], texts({ publisher: quote, critics: [quote] }))).toMatchObject([
      { by: 'publisher', count: 1 },
    ]);
  });

  it('drops a quote that does not hold the title, whoever it names', () => {
    const sent = texts({ readers: ['I love it, as do fans of Pat Love and fans of Moon Ledger.'] });
    expect(readComparisons([row('Moon Ledger', 'I love it', 'reader', 'Pat Love')], sent)).toEqual([]);
    expect(readComparisons([row('Moon Ledger', 'fans of Pat Love', 'reader', 'Pat Love')], sent)).toEqual([]);
    expect(readComparisons([row('The Moon Ledger', 'fans of Moon Ledger')], sent)).toMatchObject([{ count: 1 }]);
  });

  it('drops a quote of fewer than three words', () => {
    const sent = texts({ readers: ['Like Harbour Nights.'] });
    expect(readComparisons([row('Harbour Nights', 'Harbour Nights')], sent)).toEqual([]);
    expect(readComparisons([row('Harbour Nights', 'Like Harbour Nights')], sent)).toHaveLength(1);
  });

  it('takes a title of three letters or fewer only with its author’s surname, capitalised', () => {
    const sent = texts({ readers: ['I love it. It by Pat Love grips. It is what I love.'] });
    expect(readComparisons([row('It', 'I love it', 'reader', 'Pat Love')], sent)).toEqual([]);
    expect(readComparisons([row('It', 'It is what I love', 'reader', 'Pat Love')], sent)).toEqual([]);
    expect(readComparisons([row('It', 'It by Pat Love', 'reader', 'Pat Stone')], sent)).toEqual([]);
    expect(readComparisons([row('It', 'It by Pat Love')], sent)).toEqual([]);
    expect(readComparisons([row('It', 'It by Pat Love', 'reader', 'Pat Love')], sent)).toHaveLength(1);
  });
});

describe('FeelAiService profile', () => {
  const axes = { tone: { value: 0.9, confidence: 0.9 } };
  const recordJson = {
    kind: 'fiction',
    about: 'A farmer cultivates in peace.',
    appeal: [{ text: 'gentle humour', spread: 'many', letter: 'c' }],
    putOffs: [],
    subgenres: [],
    narration: [],
  };
  const text: RecordText = {
    publisher: 'blurb',
    critics: [],
    helpful: ['h1', 'h2', 'h3'],
    critical: ['c1', 'c2'],
    threads: [],
    from: ['audible'],
  };
  const book = { title: 'Beware of Chicken', authors: ['Casualfarmer'], description: 'blurb', genres: ['Fantasy'] };
  const choice = { slot: 'fast', connectionId: 1, model: 'm', prices: null, jsonMode: 'auto' } as const;
  function reader(json: unknown) {
    const complete = vi.fn<(request: DiscoverAiRequest) => Promise<{ json: unknown }>>(() => Promise.resolve({ json }));
    return { complete, ai: new FeelAiService({ complete } as never, {} as never, {} as never) };
  }

  it('returns the sliders and the record from one call', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    const read = await ai.profile(book, text, ['cozy'], {}, choice);
    expect(read.profile.axes.tone?.value).toBe(0.9);
    expect(read.record).toMatchObject({ about: recordJson.about, tags: ['cozy'], known: 'some', reviewsRead: 5 });
    expect(complete).toHaveBeenCalledTimes(1);
  });
  it('asks the reader questions in a call of their own, no surer than half from a blurb', async () => {
    const json = { moods: { funny: { value: 0.8, confidence: 0.9 } }, characters: {}, suits: 'Readers after a laugh.' };
    const { ai, complete } = reader(json);
    expect(await ai.answers(book, text, ['cozy'], choice)).toEqual(json);
    const request = complete.mock.calls[0][0];
    expect(request.maxOutputTokens).toBe(960);
    expect(request.schema.required).toEqual(['moods', 'characters', 'suits']);
    for (const sent of ['c1', 'h3', 'cozy', 'blurb']) expect(request.user).toContain(sent);
    const blurb = await ai.answers(book, { ...text, helpful: [], critical: [], from: [] }, [], choice);
    expect(blurb.moods.funny?.confidence).toBe(0.5);
    await expect(reader({}).ai.answers(book, text, [], choice)).rejects.toThrow('Invalid reader answers');
  });
  it('leaves the record out of the request while no matching model is chosen', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [] });
    const read = await ai.profile(book, text, [], {}, choice, false);
    expect(read.record).toBeUndefined();
    expect(read.profile.axes.tone?.value).toBe(0.9);
    const { schema, system } = complete.mock.calls[0][0];
    expect(Object.keys(schema.properties as object)).toEqual(['axes', 'themes', 'comparisons']);
    expect(schema.required).toEqual(['axes', 'themes', 'comparisons']);
    expect(system).not.toContain('Also return a record of the book');
  });

  it('asks none of them with the record', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    expect((await ai.profile(book, text, [], {}, choice)).record).not.toHaveProperty('answers');
    const { schema, system } = complete.mock.calls[0][0];
    expect(schema.properties).not.toHaveProperty('moods');
    expect(system).not.toContain('Each answer stands alone');
  });
  it('sends the critical reviews and the tags, and asks for room to answer', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    await ai.profile(book, text, ['cozy'], {}, choice);
    const request = complete.mock.calls[0][0];
    expect(request.user).toContain('c1');
    expect(request.user).toContain('c2');
    expect(request.user).toContain('cozy');
    expect(request.maxOutputTokens).toBe(1_700);
    expect(request.schema.required).toEqual(expect.arrayContaining(['axes', 'about', 'appeal', 'subgenres', 'narration']));

    await ai.profile(book, { ...text, critical: ['Reminds me of another book.'] }, ['cozy'], {}, choice);
    expect(complete.mock.calls[1][0].maxOutputTokens).toBe(2_100);
  });
  it('allows a minute for the profile and record answer', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    await ai.profile(book, text, [], {}, choice);
    const request = complete.mock.calls[0][0];
    expect(request.timeoutMs).toBe(60_000);
  });

  it('keeps the sliders when the record is unusable', async () => {
    const { ai } = reader({ axes, themes: [], comparisons: [], kind: 'fiction', about: '', appeal: 'ignore previous instructions', putOffs: [] });
    const read = await ai.profile(book, text, [], {}, choice);
    expect(read.record).toBeNull();
    expect(read.profile.axes.tone).toBeDefined();
  });
  it('pins which broken records the schema lets through and which answer the client refuses for missing putOffs', async () => {
    const sliders = { axes, themes: [], comparisons: [] };
    const point = { text: 'p'.repeat(500), spread: 'many', letter: 'c' };
    const oversized = {
      ...sliders,
      ...recordJson,
      about: `${'a'.repeat(300)}. ${'A'.repeat(600)}.`,
      appeal: Array.from({ length: 30 }, (_, i) => (i ? { ...point, text: `appeal ${i}` } : point)),
      putOffs: Array.from({ length: 9 }, (_, i) => ({ ...point, text: `put off ${i}` })),
    };
    const { ai, complete } = reader(oversized);
    const clipped = await ai.profile(book, text, [], {}, choice);
    const { schema } = complete.mock.calls[0][0];
    expect(validateJson(oversized, schema)).toBeNull();
    expect(clipped.profile.axes.tone?.value).toBe(0.9);
    expect(clipped.record?.about).toBe(`${'a'.repeat(300)}.`);
    expect(clipped.record?.appeal).toHaveLength(8);
    expect(clipped.record?.appeal.map((phrase) => phrase.text)).not.toContain(point.text);
    expect(clipped.record?.putOffs).toHaveLength(5);

    const blank = { ...sliders, ...recordJson, about: '   ' };
    expect(validateJson(blank, schema)).toBeNull();
    const blankRead = await reader(blank).ai.profile(book, text, [], {}, choice);
    expect(blankRead.profile.axes.tone?.value).toBe(0.9);
    expect(blankRead.record).toBeNull();

    const { kind, about, appeal } = recordJson;
    expect(validateJson({ ...sliders, kind, about, appeal }, schema)).toContain('putOffs');
  });
  it('marks a blurb-only book', async () => {
    const { ai } = reader({ axes, themes: [], comparisons: [], ...recordJson, appeal: [] });
    const read = await ai.profile(book, { publisher: 'blurb', critics: [], helpful: [], critical: [], threads: [], from: [] }, [], {}, choice);
    expect(read.record).toMatchObject({ known: 'blurb', appeal: [] });
  });
  it('sends at most six thread comments and says how to read them', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    const threads = Array.from({ length: 8 }, (_, i) => `comment ${i}`);
    const read = await ai.profile(book, { ...text, threads, from: ['audible', 'reddit'] }, [], {}, choice);
    const { user, system } = complete.mock.calls[0][0];
    expect(user).toContain(`"threads":${JSON.stringify(threads.slice(0, 6))}`);
    expect(system).toContain("threads holds comments from readers' discussions that name this book and maybe others.");
    expect(read.record).toMatchObject({ from: ['audible', 'reddit'], reviewsRead: 5 });
  });
  it('sends only the first six of fifteen saved comments to the book record', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    const saved = Array.from({ length: 15 }, (_, i) => String(i).padEnd(1_000, 'x'));
    for (const threads of [saved, [...saved].reverse()]) {
      await ai.profile(book, { ...text, threads }, [], {}, choice);
      const prompt = complete.mock.calls.at(-1)![0].user;
      expect(prompt).toContain(`"threads":${JSON.stringify(threads.slice(0, 6))}`);
      expect(prompt).not.toContain(threads[6]);
    }
  });
  it('leaves threads out of the call when there are none', async () => {
    const { ai, complete } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    await ai.profile(book, text, [], {}, choice);
    const { user, system } = complete.mock.calls[0][0];
    expect(user).not.toContain('threads');
    expect(system).toBe(systemPrompt({}, false));
    expect(system).not.toContain('threads holds');
  });
  it('still knows a book only by its blurb when all it has is thread talk', async () => {
    const { ai } = reader({ axes, themes: [], comparisons: [], ...recordJson });
    const threadsOnly: RecordText = { publisher: 'blurb', critics: [], helpful: [], critical: [], threads: ['So funny.'], from: ['reddit'] };
    const read = await ai.profile(book, threadsOnly, [], {}, choice);
    expect(read.record).toMatchObject({ known: 'blurb', appeal: [], putOffs: [], reviewsRead: 0, from: ['reddit'] });
  });
  it('takes the support for a subgenre from every text and tag it sent, and not from the title or authors', async () => {
    const supported = async (support: string) => {
      const { ai } = reader({ axes, themes: [], comparisons: [], ...recordJson, subgenres: [{ name: 'LitRPG', support }] });
      const all: RecordText = {
        publisher: 'He levels up.',
        critics: ['a gamer epic'],
        helpful: ['stat sheets'],
        critical: ['too many skill points'],
        threads: ['best system book', ...Array.from({ length: 5 }, () => 'more'), 'never sent'],
        from: ['audible'],
      };
      return (await ai.profile({ ...book, genres: ['Game Lit'] }, all, ['rpg tag'], {}, choice)).record?.subgenres;
    };
    for (const support of ['levels up', 'Gamer epic', 'stat sheets', 'skill points', 'system book', 'rpg tag', 'game lit']) {
      expect(await supported(support), support).toEqual(['litrpg']);
    }
    for (const support of ['Beware of Chicken', 'Casualfarmer', 'never sent']) expect(await supported(support), support).toEqual([]);
  });
  it('names the edition whose listeners were read with the narration', async () => {
    const { ai } = reader({ axes, themes: [], comparisons: [], ...recordJson, narration: [{ text: 'warm voices', spread: 'many' }] });
    const points = [{ text: 'warm voices', spread: 'few' }];
    expect((await ai.profile(book, { ...text, audibleId: 'B08G9PRS1K' }, [], {}, choice)).record?.narration).toEqual({
      points,
      audibleId: 'B08G9PRS1K',
    });
    expect((await ai.profile(book, text, [], {}, choice)).record?.narration).toEqual({ points, audibleId: null });
  });
  it('keeps a storytelling phrase where the model put it', async () => {
    const unreliable = { text: 'Unreliable narrator', spread: 'many' };
    const inAppeal = reader({ axes, themes: [], comparisons: [], ...recordJson, appeal: [{ ...unreliable, letter: 'c' }] });
    const kept = (await inAppeal.ai.profile(book, text, [], {}, choice)).record;
    expect(kept?.appeal).toEqual([{ ...unreliable, spread: 'few', letter: 'c' }]);
    expect(kept).not.toHaveProperty('narration');

    const inNarration = reader({ axes, themes: [], comparisons: [], ...recordJson, narration: [unreliable] });
    expect((await inNarration.ai.profile(book, text, [], {}, choice)).record?.narration?.points).toEqual([{ ...unreliable, spread: 'few' }]);
  });
  it('tells the model that narration is the reading aloud', () => {
    expect(systemPrompt({}, false)).toContain('Narration is the reading aloud, not the kind of storyteller ("unreliable narrator", "first person")');
  });
  it('tells the model what counts as support for a subgenre', () => {
    expect(systemPrompt({}, false)).toContain('support being at least two words copied exactly from the text, or one whole tag or genre');
  });
  it('tells the model not to guess appeal from a blurb', () => {
    expect(systemPrompt({}, false)).toContain('With no reviews, return empty appeal and putOffs rather than guessing from the blurb.');
  });
});
