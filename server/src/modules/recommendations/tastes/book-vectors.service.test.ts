import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { workKey } from '../pipeline/work-identity';
import { BOOK_VECTORS, BookVectorsService, type VectorBook } from './book-vectors.service';
import { MATCH_PARALLEL } from './match-model.client';
import { TASTE_SETTINGS_KEY } from './taste-settings.service';
import { chooseModel, memoryCache, record, TEST_MODEL, tasteSettings, textVector } from './testing';
import { dot, packVectors, unpackVectors } from './vector-math';

const book = (title: string, change: Partial<VectorBook> = {}): VectorBook => ({
  work: { title, authors: ['A Writer'] },
  seriesName: null,
  record: record([`${title} moves fast`, 'funny'], ['long'], { about: `${title} is about a heist.` }),
  ...change,
});

async function setup() {
  const { memory, cache } = memoryCache();
  await chooseModel(memory);
  const embed = vi.fn((texts: string[]) => Promise.resolve(texts.map((text) => textVector(text))));
  return { memory, embed, service: new BookVectorsService(cache, { embed } as never, tasteSettings(cache)) };
}

describe('BookVectorsService switched off during a fill', () => {
  it('sends no request after the one in hand, and keeps what that one brought', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { memory, embed, service } = await setup();
    embed.mockImplementation((texts: string[]) =>
      memory.set(...TASTE_SETTINGS_KEY, { enabled: false, connectionId: 1, model: TEST_MODEL }).then(() => texts.map((text) => textVector(text))),
    );
    const books = Array.from({ length: 80 }, (_, i) => book(`Book ${i}x`));
    const result = await service.fill(books);
    expect(embed.mock.calls.length).toBeLessThanOrEqual(MATCH_PARALLEL);
    expect(result.saved).toBeGreaterThan(0);
    expect(result.saved + result.failed).toBe(80);
  });
});

describe('BookVectorsService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps a vector within 0.001 of itself through one byte a number', () => {
    const vectors = ['one', 'two', 'three'].map((text) => textVector(text));
    const read = unpackVectors(packVectors(vectors), 3)!;
    for (const [i, vector] of vectors.entries()) {
      expect(dot(vector, read[i])).toBeGreaterThan(0.999);
      expect(dot(read[i], read[i])).toBeCloseTo(1, 5);
    }
    expect(unpackVectors(packVectors(vectors), 5)).toBeNull();
  });

  it('saves each book once, with its own name hidden, and gives its vectors back in order', async () => {
    const { service, embed } = await setup();
    const books = [book('Red Rising'), book('Blackout')];
    expect(await service.fill(books)).toEqual({ books: 2, due: 2, saved: 2, refused: 0, failed: 0 });
    expect(embed.mock.calls[0][0].slice(0, 4)).toEqual(['this book moves fast', 'funny', 'long', 'this book is about a heist.']);
    const loaded = (await service.load(books)).get(workKey(books[1].work))!;
    expect([loaded.appeal.length, loaded.putOffs.length]).toEqual([2, 1]);
    expect(dot(loaded.appeal[1], textVector('funny'))).toBeGreaterThan(0.999);
    expect(dot(loaded.putOffs[0], textVector('long'))).toBeGreaterThan(0.999);
    expect(dot(loaded.about, textVector('this book is about a heist.'))).toBeGreaterThan(0.999);

    embed.mockClear();
    expect(await service.fill(books)).toEqual({ books: 2, due: 0, saved: 0, refused: 0, failed: 0 });
    expect(embed).not.toHaveBeenCalled();
  });

  it('does not give the vectors of a rewritten record, and makes them again', async () => {
    const { service } = await setup();
    await service.fill([book('Red Rising')]);
    const rewritten = book('Red Rising', { record: record(['grim', 'funny'], ['long']) });
    expect((await service.load([rewritten])).size).toBe(0);
    expect((await service.fill([rewritten])).saved).toBe(1);
    expect((await service.load([rewritten])).size).toBe(1);
  });

  it('makes every vector again after the model changes', async () => {
    const { service, memory } = await setup();
    const books = [book('Red Rising')];
    await service.fill(books);
    await chooseModel(memory, 'vendor/other');
    expect((await service.load(books)).size).toBe(0);
    expect((await service.fill(books)).due).toBe(1);
    expect((await service.load(books)).size).toBe(1);
    expect(await memory.countKeys('feel', BOOK_VECTORS)).toBe(1);
  });

  it('keeps the other batches when one fails, and never splits a book', async () => {
    const { service, embed } = await setup();
    const books = Array.from({ length: 40 }, (_, i) => book(`Title ${i}`));
    embed.mockRejectedValueOnce(new Error('connection lost'));
    expect(await service.fill(books)).toEqual({ books: 40, due: 40, saved: 24, refused: 0, failed: 16 });
    expect(embed.mock.calls.map(([texts]) => texts.length)).toEqual([64, 64, 32]);
    expect((await service.load(books)).size).toBe(24);
    expect((await service.fill(books)).due).toBe(16);
  });

  describe('when the model will not take a text', () => {
    const refuse = (embed: Awaited<ReturnType<typeof setup>>['embed'], error = new AiError('bad-request', 'text refused')) =>
      embed.mockImplementation((texts: string[]) =>
        texts.some((text) => text.includes('forbidden')) ? Promise.reject(error) : Promise.resolve(texts.map((text) => textVector(text))),
      );
    const odd = (text = 'forbidden') => book('Odd', { record: record([text]) });

    it('saves every other book and leaves that one alone until its record or the model changes, or a month passes', async () => {
      const { service, embed, memory } = await setup();
      refuse(embed);
      const books = [book('Red Rising'), odd(), book('Blackout')];
      expect(await service.fill(books)).toEqual({ books: 3, due: 3, saved: 2, refused: 1, failed: 0 });
      expect([...(await service.load(books)).keys()]).toEqual([books[0], books[2]].map(({ work }) => workKey(work)));
      embed.mockClear();
      expect((await service.fill(books)).due).toBe(0);
      expect(await service.missing(books)).toEqual([]);
      expect(embed).not.toHaveBeenCalled();

      expect(await service.fill([odd('mended')])).toMatchObject({ due: 1, saved: 1 });
      await service.fill([odd()]);
      vi.useFakeTimers({ now: Date.now() + 31 * 86_400_000, toFake: ['Date'] });
      expect((await service.fill([odd()])).due).toBe(1);
      vi.useRealTimers();
      await chooseModel(memory, 'vendor/other');
      expect((await service.fill([odd()])).due).toBe(1);
    });

    it('takes a reply it cannot use for one book as a refusal of that book', async () => {
      const { service, embed } = await setup();
      refuse(embed, new AiError('provider-down', 'not all numbers', { failure: 'provider-error' }));
      expect(await service.fill([book('Red Rising'), odd()])).toMatchObject({ saved: 1, refused: 1, failed: 0 });
    });

    it('blames the model and not the books when it takes none of them', async () => {
      const { service, embed } = await setup();
      embed.mockRejectedValue(new AiError('bad-request', 'not an embedding model'));
      const books = Array.from({ length: 10 }, (_, i) => book(`Title ${i}`));
      expect(await service.fill(books)).toMatchObject({ saved: 0, refused: 0, failed: 10 });
      expect((await service.fill(books)).due).toBe(10);
    });
  });

  it('shares a row between readers whose libraries name the series apart', async () => {
    const { service, embed } = await setup();
    const named = (seriesName: string | null) => book('Unsouled', { seriesName, record: record(['peak Cradle action']) });
    await service.fill([named(null)]);
    expect((await service.fill([named('Cradle')])).saved).toBe(1);
    expect(embed.mock.lastCall![0][0]).toBe('peak this book action');
    embed.mockClear();
    for (const seriesName of ['Cradle Series', null, 'Cradle']) {
      expect((await service.fill([named(seriesName)])).due).toBe(0);
      expect((await service.load([named(seriesName)])).size).toBe(1);
    }
    expect(embed).not.toHaveBeenCalled();
  });

  it('stops asking once the model is out of reach', async () => {
    const { service, embed } = await setup();
    embed.mockRejectedValue(new AiError('budget', 'used up'));
    const books = Array.from({ length: 700 }, (_, i) => book(`Title ${i}`));
    expect(await service.fill(books)).toEqual({ books: 700, due: 700, saved: 0, refused: 0, failed: 700 });
    expect(embed.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('does nothing without a model, and passes over a damaged row', async () => {
    const { service, memory, embed } = await setup();
    const books = [book('Red Rising')];
    await service.fill(books);
    const key = workKey(books[0].work);
    const row = (await memory.get<object>('feel', BOOK_VECTORS, key))!;
    await memory.set('feel', BOOK_VECTORS, key, { ...row, points: 'AAAA' });
    expect((await service.load(books)).size).toBe(0);
    await memory.set('feel', 'settings', 'taste-ranking', null);
    embed.mockClear();
    expect((await service.fill(books)).due).toBe(0);
    expect((await service.load(books)).size).toBe(0);
    expect(embed).not.toHaveBeenCalled();
  });
});
