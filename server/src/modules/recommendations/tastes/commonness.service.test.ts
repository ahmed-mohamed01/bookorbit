import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MemoryDiscoverCache } from '../discover-cache';
import { FEEL_PROFILES } from '../pipeline/feel';
import { workKey } from '../pipeline/work-identity';
import { BOOK_VECTORS, BookVectorsService, isCurrent, type VectorBook } from './book-vectors.service';
import { COMMONNESS_KEY, CommonnessService } from './commonness.service';
import * as phrases from './phrase-commonness';
import { rarityWeight, SAMPLE_BOOKS, sampleOrder } from './phrase-commonness';
import { chooseModel, memoryCache, record, tasteSettings, TEST_MODEL, textVector } from './testing';

vi.mock('./phrase-commonness', { spy: true });

const HOUR = 60 * 60 * 1000;

const books = (count: number, from = 0): VectorBook[] =>
  Array.from({ length: count }, (_, n) => {
    const i = n + from;
    return {
      work: { title: `Title ${i}`, authors: ['A Writer'] },
      seriesName: null,
      record: record(['well-developed characters', `only ${i}`, i % 2 ? 'funny' : `odd ${i}`], ['long'], { about: `About ${i}.` }),
    };
  });

async function setup() {
  const { memory, cache } = memoryCache();
  await chooseModel(memory);
  const client = { embed: (texts: string[]) => Promise.resolve(texts.map((text) => textVector(text, 64))) };
  const settings = tasteSettings(cache);
  const vectors = new BookVectorsService(cache, client as never, settings);
  const add = async (added: VectorBook[]) => {
    for (const { work, record: saved } of added) await memory.set('feel', FEEL_PROFILES, workKey(work), { record: saved });
    await vectors.fill(added);
  };
  const fresh = () => new CommonnessService(cache, settings);
  const weigh = async (service: CommonnessService, asked: VectorBook[]) => {
    const found = await service.forBooks(asked, await vectors.load(asked));
    return asked.map(({ work }) => found.get(workKey(work))!);
  };
  return { memory, vectors, add, fresh, weigh };
}

const sampled = async (memory: MemoryDiscoverCache) => (await memory.get<{ keys: string[]; takenAt: number; model: string }>(...COMMONNESS_KEY))!;

describe('CommonnessService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('weighs a phrase by how few books say the same', async () => {
    const { add, fresh, weigh } = await setup();
    const known = books(60);
    await add(known);
    const [inSample] = await weigh(fresh(), [known[1]]);
    expect(inSample.ready).toBe(true);
    const [common, rare, half] = inSample.appeal;
    expect(common).toBe(0);
    expect(rare).toBe(1);
    expect(half).toBeCloseTo(Math.log(2) / Math.log(60), 5);
    expect(inSample.putOffs).toEqual([0]);
    expect(inSample.usual.about.some((value) => value !== 0)).toBe(true);
  });

  it('counts a book outside the sample as one of the books that say it', async () => {
    const { add, fresh, weigh } = await setup();
    await add(books(60));
    const service = fresh();
    await weigh(service, books(1));
    const outside = [{ ...books(1, 500)[0], record: record(['never said', 'only 3', 'funny']) }];
    await add(outside);
    const [{ appeal }] = await weigh(service, outside);
    expect(appeal[0]).toBe(1);
    expect(appeal[1]).toBeCloseTo(rarityWeight(2, 60), 5);
    expect(appeal[2]).toBeCloseTo(rarityWeight(31, 60), 5);
  });

  it('measures the usual likeness over the sample, once, and has none under 50 books', async () => {
    const { add, fresh } = await setup();
    await add(books(49));
    expect(await fresh().scale()).toBeNull();
    await add(books(11, 49));
    const service = fresh();
    const scale = (await service.scale())!;
    expect(scale.readers.deviation).toBeGreaterThan(0);
    expect(await service.scale()).toBe(scale);
    expect(await fresh().scale()).toEqual(scale);
  });

  it('has no commonness under 50 books', async () => {
    const { add, fresh, weigh } = await setup();
    await add(books(49));
    const [found] = await weigh(fresh(), books(1));
    expect(found).toMatchObject({ ready: false, appeal: [1, 1, 1], putOffs: [1] });
    expect(found.usual.appeal.every((value) => value === 0)).toBe(true);
  });

  it('samples 400 books by hash and leaves out those with under three liked points', async () => {
    const { add, fresh, weigh, memory } = await setup();
    const thin = books(20, 1_000).map((book) => ({ ...book, record: record(['one', 'two']) }));
    await add([...books(430), ...thin]);
    await weigh(fresh(), books(1));
    const { keys } = await sampled(memory);
    expect(keys).toEqual(sampleOrder(books(430).map(({ work }) => workKey(work))).slice(0, SAMPLE_BOOKS));
  });

  it('keeps its sample over a restart until the books grow by a tenth or a week passes', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z'), toFake: ['Date'] });
    const { add, fresh, weigh, memory } = await setup();
    await add(books(500));
    const [before] = await weigh(fresh(), books(1));
    const first = await sampled(memory);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    await add(books(49, 500));
    const [after] = await weigh(fresh(), books(1));
    expect(after).toEqual(before);
    expect(await sampled(memory)).toEqual(first);

    await add(books(1, 549));
    await weigh(fresh(), books(1));
    const second = await sampled(memory);
    expect(second.takenAt).toBe(first.takenAt + 2 * HOUR);

    vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
    await weigh(fresh(), books(1));
    expect((await sampled(memory)).takenAt).toBeGreaterThan(second.takenAt);
  });

  it('samples again for another model', async () => {
    const { add, fresh, weigh, memory } = await setup();
    await add(books(60));
    const service = fresh();
    await weigh(service, books(1));
    await chooseModel(memory, 'vendor/other');
    await add(books(60));
    expect((await weigh(service, books(1)))[0].ready).toBe(true);
    expect((await sampled(memory)).model).toBe('vendor/other');
    expect(await memory.countKeys('feel', BOOK_VECTORS)).toBe(60);
  });

  it('leaves out of the sample a book whose vectors are of an older record', async () => {
    const { add, fresh, weigh, memory } = await setup();
    await add(books(60));
    const key = workKey(books(1)[0].work);
    await memory.set('feel', FEEL_PROFILES, key, { record: record(['quite', 'another', 'text']) });
    await weigh(fresh(), books(1));
    const { keys } = await sampled(memory);
    expect(keys).toHaveLength(59);
    expect(keys).not.toContain(key);
  });

  it('measures the scale once for callers that ask together', async () => {
    const { add, fresh } = await setup();
    await add(books(60));
    const service = fresh();
    await service.scale();
    const measuring = vi.mocked(phrases.booksSaying).mockClear();
    const other = fresh();
    const [first, second] = await Promise.all([other.scale(), other.scale()]);
    expect(second).toBe(first);
    expect(measuring).toHaveBeenCalledTimes(180);
  });

  it('takes what is usual from the reader’s own books once there are 50, for groups and not for fits', async () => {
    const { add, fresh, vectors } = await setup();
    const own = books(50).map((book) => ({ ...book, profile: null }));
    await add([...own, ...books(20, 100)]);
    const place = async (kind: 'forGrouping' | 'forFit', asked = own) =>
      kind === 'forFit' ? (await fresh().forFit(asked, (books) => vectors.load(books)))! : fresh().forGrouping(asked, await vectors.load(asked));
    const [groups, few, fits] = [await place('forGrouping'), await place('forGrouping', own.slice(1)), await place('forFit')];
    await add(books(200, 1_000));
    expect(await place('forGrouping')).toEqual(groups);
    expect(await place('forGrouping', own.slice(1))).not.toEqual(few);
    expect((await place('forFit')).scale).not.toEqual(fits.scale);
    expect(fits.scale).toEqual(few.scale);
  });

  it('keeps the points it has made while the sample and the record stay, but not a reader’s own', async () => {
    const { add, fresh, vectors, memory } = await setup();
    const asked = books(60).map((book) => ({ ...book, profile: null }));
    await add(asked);
    const service = fresh();
    const load = vi.fn((wanted: VectorBook[]) => vectors.load(wanted));
    const first = (await service.forFit(asked.slice(0, 3), load))!;
    expect(load.mock.lastCall![0]).toHaveLength(3);
    load.mockClear();
    expect(await service.forFit(asked.slice(0, 3), load)).toEqual(first);
    expect(load).not.toHaveBeenCalled();

    const own = { ...asked[0], phraseWeights: [1, 0, 1] };
    const mine = (await service.forFit([own], load))!.points.get(workKey(own.work))!;
    expect(mine.readers).not.toEqual(first.points.get(workKey(own.work))!.readers);
    expect((await service.forFit([asked[0]], load))!.points.get(workKey(own.work))).toEqual(first.points.get(workKey(own.work)));
    expect(load).toHaveBeenCalledOnce();

    const feltAnew = { ...asked[1], profile: { version: 1, axes: { humor: 5 }, themes: ['x'] } as never };
    expect((await service.forFit([feltAnew], load))!.points.get(workKey(feltAnew.work))).toMatchObject({ axes: { humor: 5 }, themes: ['x'] });
    expect(load).toHaveBeenCalledOnce();

    const changed = { ...asked[2], record: record(['another', 'set of', 'phrases']) };
    await memory.set('feel', FEEL_PROFILES, workKey(changed.work), { record: changed.record });
    await vectors.fill([changed]);
    await service.forFit([changed], load);
    await chooseModel(memory, 'vendor/other');
    await add(asked);
    await service.forFit([asked[0]], load);
    expect(load.mock.calls.map(([wanted]) => wanted.length)).toEqual([1, 1, 1]);
  });

  it('gives one build one sample, whatever arrives while it runs', async () => {
    const { add, fresh, vectors } = await setup();
    const asked = books(60).map((book) => ({ ...book, profile: null }));
    await add(asked);
    const service = fresh();
    const [build, load] = [service.once(), (wanted: VectorBook[]) => vectors.load(wanted)];
    const before = (await service.forFit(asked, load, build))!;
    await add(books(60, 1_000));
    expect(await service.forFit(asked, load, build)).toEqual(before);
    expect((await service.forFit(asked, load))!.scale).not.toEqual(before.scale);
  });

  it('counts a phrase again only over the books by which a new sample differs', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z'), toFake: ['Date'] });
    const { add, fresh, weigh, memory } = await setup();
    const asked = books(60);
    await add(asked);
    const service = fresh();
    await weigh(service, asked);
    const changed = { ...asked[0], record: record(['funny', 'odd 2', 'only 1']) };
    await memory.set('feel', FEEL_PROFILES, workKey(changed.work), { record: changed.record });
    await add([changed, ...books(6, 60)]);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    const counting = vi.mocked(phrases.booksSaying).mockClear();
    const again = await weigh(service, asked.slice(1));
    expect(counting.mock.calls.length).toBeGreaterThan(0);
    expect(counting.mock.calls.every(([, , sample]) => sample.length <= 7)).toBe(true);
    expect(again).toEqual(await weigh(fresh(), asked.slice(1)));
  });

  it('gives other work a turn during a long run', async () => {
    const { add, fresh, weigh } = await setup();
    await add(books(60));
    const service = fresh();
    await weigh(service, books(1));
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 60));
    let turns = 0;
    const tick = () => {
      turns++;
      timer = setImmediate(tick);
    };
    let timer = setImmediate(tick);
    await weigh(service, books(10));
    clearImmediate(timer);
    expect(turns).toBeGreaterThan(20);
  });

  describe('reader answers', () => {
    const answered = (book: VectorBook, dark: number): VectorBook => {
      const at = (value: number) => ({ value, confidence: 0.8 });
      const moods = { dark: at(dark), funny: at(1 - dark), tense: at(dark / 2), sad: at(0.3 + dark / 4) };
      return { ...book, record: { ...book.record, answers: { moods, characters: {}, suits: null } } };
    };

    it('keeps saved vectors current when answers are added to a record', async () => {
      const { add, memory, vectors } = await setup();
      const [book] = books(1);
      await add([book]);
      const row = await memory.get('feel', BOOK_VECTORS, workKey(book.work));
      const { record: after } = answered(book, 0.9);
      expect(isCurrent(row, TEST_MODEL, after)).toBe(true);
      expect((await vectors.load([{ ...book, record: after }])).size).toBe(1);
      expect(await vectors.missing([{ ...book, record: after }])).toEqual([]);
    });

    it('takes each usual answer from the sample, and none that few of its books know', async () => {
      const { add, fresh, weigh } = await setup();
      const known = books(60).map((book, i) => (i < 30 ? answered(book, i % 2 ? 0.2 : 0.6) : book));
      await add(known);
      const [{ usual }] = await weigh(fresh(), [known[0]]);
      expect(usual.answers.filter((value) => value !== null)).toHaveLength(4);
      expect(usual.answers[2]).toBeCloseTo(0.4, 5);
      expect(phrases.usualAnswers(known.slice(11, 60)).every((value) => value === null)).toBe(true);
    });

    it('uses answers given since the sample was taken, within half an hour and without reading vectors again', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z'), toFake: ['Date'] });
      const { add, fresh, vectors, memory } = await setup();
      const asked = books(60).map((book) => ({ ...book, profile: null }));
      await add(asked);
      const service = fresh();
      const load = vi.fn((wanted: VectorBook[]) => vectors.load(wanted));
      const before = (await service.forFit(asked, load))!;
      expect(before.scale).not.toHaveProperty('moods');

      const now = asked.map((book, i) => ({ ...book, ...answered(book, (i % 10) / 10) }));
      for (const { work, record: saved } of now) await memory.set('feel', FEEL_PROFILES, workKey(work), { record: saved });
      expect((await service.forFit(now, load))!.scale).toEqual(before.scale);
      vi.setSystemTime(Date.now() + HOUR / 2);
      const after = (await service.forFit(now, load))!;
      expect(after.scale.moods!.deviation).toBeGreaterThan(0);
      expect(after.scale.readers).toEqual(before.scale.readers);
      expect(after.points.get(workKey(now[0].work))!.answers!.filter(Boolean)).toHaveLength(4);
      expect(load).toHaveBeenCalledOnce();
      expect((await fresh().forFit(now, load))!.scale).toEqual(after.scale);
    });
  });
});
