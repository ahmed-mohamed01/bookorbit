import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NewAiUsageRow } from '../../../db/schema';
import { AiError } from '../../ai/ai-client.types';
import { AiLimiterService } from '../../ai/ai-limiter';
import { AiNetworkError, type AiHttpOptions, type AiHttpRequest, type AiHttpResponse } from '../../ai/ai-network';
import { MatchModelClient } from './match-model.client';
import { chooseModel, memoryCache, tasteSettings, TEST_MODEL, textVector } from './testing';
import { dot } from './vector-math';

const KEY = 'sk-test-matching-key-000000001';

function answer(body: unknown, status = 200, headers: Record<string, string> = {}): AiHttpResponse {
  return { status, headers: new Headers({ 'content-type': 'application/json', ...headers }), text: JSON.stringify(body), durationMs: 5 };
}

function inputOf(request: AiHttpRequest): string[] {
  return (JSON.parse(request.body!) as { input: string[] }).input;
}

function vectorsFor(texts: string[], size = 1024) {
  return {
    data: texts.map((text, index) => ({ index, embedding: [...textVector(text, size)].map((value) => value * 3) })),
    usage: { prompt_tokens: texts.length * 4, total_tokens: texts.length * 4, estimated_cost: 0.00002 },
  };
}

async function setup({ connection = {}, enabled = true }: { connection?: object; enabled?: boolean } = {}) {
  const { memory, cache } = memoryCache();
  await chooseModel(memory);
  const rows: NewAiUsageRow[] = [];
  const send = vi.fn((request: AiHttpRequest, options: AiHttpOptions) => {
    void options;
    return Promise.resolve(answer(vectorsFor(inputOf(request))));
  });
  const checkRequest = vi.fn(() => Promise.resolve());
  const resolved = {
    id: 1,
    apiType: 'openai-chat',
    baseUrl: 'https://models.example/v1/',
    key: KEY,
    headers: [],
    networkProfile: null,
    timeoutMs: 9_000,
    maxParallel: 8,
    requestsPerMinute: null,
    ...connection,
  };
  const limiters = new AiLimiterService();
  const client = new MatchModelClient(
    tasteSettings(cache),
    { resolve: () => Promise.resolve(resolved) } as never,
    { snapshot: () => Promise.resolve({ features: { 'discover-opinions': { enabled } } }) } as never,
    { checkRequest } as never,
    {
      insert: (row: NewAiUsageRow) => {
        rows.push(row);
        return Promise.resolve();
      },
    } as never,
    { send } as never,
    limiters,
  );
  client.retryDelayMs = 0;
  return { client, send, rows, checkRequest, memory, limiters };
}

describe('MatchModelClient', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks the connection for the texts and writes one ledger row with the cost it reports', async () => {
    const { client, send, rows, checkRequest } = await setup();
    const vectors = await client.embed(['one', 'two']);
    expect(send).toHaveBeenCalledOnce();
    const [request, options] = send.mock.calls[0];
    expect(request).toMatchObject({ method: 'POST', url: 'https://models.example/v1/embeddings' });
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(request.body!)).toEqual({ model: TEST_MODEL, input: ['one', 'two'], encoding_format: 'float' });
    expect(options.timeoutMs).toBe(9_000);
    expect(checkRequest).toHaveBeenCalledExactlyOnceWith({ feature: 'discover-opinions', worstCaseMicros: null });
    expect(vectors.map((vector) => dot(vector, vector))).toEqual([expect.closeTo(1, 5), expect.closeTo(1, 5)]);
    expect(dot(vectors[1], textVector('two'))).toBeCloseTo(1, 5);
    expect(rows).toEqual([
      expect.objectContaining({
        feature: 'discover-opinions',
        slot: 'fast',
        connectionId: 1,
        model: TEST_MODEL,
        inputTokens: 8,
        outputTokens: 0,
        costMicros: 20,
        outcome: 'ok',
        attempt: 1,
        userId: null,
      }),
    ]);
  });

  it('keeps the first 1024 numbers, at length 1, and an unreported cost as unknown', async () => {
    const { client, send, rows } = await setup();
    send.mockImplementation((request) => Promise.resolve(answer({ ...vectorsFor(inputOf(request), 2560), usage: { prompt_tokens: 3 } })));
    const [vector] = await client.embed(['one']);
    expect(vector).toHaveLength(1024);
    expect(dot(vector, vector)).toBeCloseTo(1, 5);
    expect(rows[0]).toMatchObject({ inputTokens: 3, costMicros: null });
  });

  it('sends 64 texts at a time, at most four requests at once, and keeps their order', async () => {
    const { client, send, rows } = await setup();
    let running = 0;
    let most = 0;
    send.mockImplementation(async (request) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return answer(vectorsFor(inputOf(request), 8));
    });
    const texts = Array.from({ length: 64 * 7 + 10 }, (_, i) => `text ${i}`);
    const vectors = await client.embed(texts);
    expect(send.mock.calls.map(([request]) => inputOf(request).length)).toEqual([64, 64, 64, 64, 64, 64, 64, 10]);
    expect(most).toBe(4);
    expect(rows).toHaveLength(8);
    expect(vectors).toHaveLength(texts.length);
    for (const i of [0, 64, 300, texts.length - 1]) expect(dot(vectors[i], textVector(texts[i], 8))).toBeCloseTo(1, 5);
  });

  it('asks again in halves when a reply is over the size limit', async () => {
    const { client, send } = await setup();
    send.mockImplementation((request) =>
      inputOf(request).length > 40
        ? Promise.reject(new AiNetworkError('provider-error', 'The provider sent more than 8 MB'))
        : Promise.resolve(answer(vectorsFor(inputOf(request), 8))),
    );
    const texts = Array.from({ length: 64 }, (_, i) => `text ${i}`);
    const vectors = await client.embed(texts);
    expect(send.mock.calls.map(([request]) => inputOf(request).length)).toEqual([64, 32, 32]);
    expect(dot(vectors[63], textVector(texts[63], 8))).toBeCloseTo(1, 5);
  });

  it.each([
    ['too few vectors', (texts: string[]) => vectorsFor(texts.slice(1))],
    ['vectors out of order', (texts: string[]) => ({ ...vectorsFor(texts), data: vectorsFor(texts).data.reverse() })],
    ['a number that is not finite', () => ({ data: [0, 1].map((index) => ({ index, embedding: [1, null] })), usage: { prompt_tokens: 8 } })],
    ['no vectors', () => ({ usage: { prompt_tokens: 8 } })],
  ])('fails on a reply with %s, without asking again, and still counts what it used', async (_, body) => {
    const { client, send, rows } = await setup();
    send.mockImplementation((request) => Promise.resolve(answer(body(inputOf(request)))));
    await expect(client.embed(['one', 'two'])).rejects.toMatchObject({ code: 'provider-down' });
    expect(send).toHaveBeenCalledOnce();
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe('error:provider-down');
    expect(rows[0].inputTokens).toBeGreaterThan(0);
  });

  it.each([
    ['503', () => Promise.resolve(answer({ error: { message: 'busy' } }, 503))],
    ['429', () => Promise.resolve(answer({ error: { message: 'slow down' } }, 429))],
    ['a network error', () => Promise.reject(new AiNetworkError('unreachable', 'gone'))],
  ])('tries once more after %s', async (_, fail) => {
    const { client, send, rows } = await setup();
    send.mockImplementationOnce(fail);
    expect(await client.embed(['one'])).toHaveLength(1);
    expect(rows.map(({ attempt }) => attempt)).toEqual([1, 2]);

    send.mockClear();
    send.mockImplementation(fail);
    await expect(client.embed(['one'])).rejects.toMatchObject({ code: 'provider-down' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('waits as long as Retry-After says', async () => {
    const { client, send } = await setup();
    send.mockResolvedValueOnce(answer({ error: { message: 'slow down' } }, 429, { 'retry-after': '1' }));
    const startedAt = Date.now();
    await client.embed(['one']);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(950);
  });

  it('sends the matching model test once when the provider is unreachable', async () => {
    const { client, send, rows } = await setup();
    send.mockRejectedValue(new AiNetworkError('unreachable', 'gone'));

    await expect(client.embed(['one'], undefined, { tries: 1 })).rejects.toMatchObject({ code: 'provider-down' });
    expect(send).toHaveBeenCalledOnce();
    expect(rows.map(({ attempt }) => attempt)).toEqual([1]);
  });

  it('takes turns with every other feature on the connection', async () => {
    const { client, send, limiters } = await setup({ connection: { maxParallel: 1 } });
    const release = await limiters.for(1).acquire({ maxParallel: 1, requestsPerMinute: null });
    const embedded = client.embed(['one']);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(send).not.toHaveBeenCalled();
    release();
    await embedded;
    expect(send).toHaveBeenCalledOnce();
  });

  it('does not repeat a refused key, and keeps the key out of the error', async () => {
    const { client, send } = await setup();
    send.mockResolvedValue(answer({ error: { message: `Bad key ${KEY}` } }, 401));
    const error = await client.embed(['one']).catch((reason: unknown) => reason as AiError);
    expect(error).toMatchObject({ code: 'provider-auth' });
    expect((error as AiError).message).not.toContain(KEY);
    expect(send).toHaveBeenCalledOnce();
  });

  it('sends nothing over the budget, while the feature is off, or without a model', async () => {
    const over = await setup();
    over.checkRequest.mockRejectedValue(new AiError('budget', 'used up'));
    await expect(over.client.embed(['one'])).rejects.toMatchObject({ code: 'budget' });
    const off = await setup({ enabled: false });
    await expect(off.client.embed(['one'])).rejects.toMatchObject({ code: 'off' });
    const none = await setup();
    await none.memory.set('feel', 'settings', 'taste-ranking', null);
    await expect(none.client.embed(['one'])).rejects.toMatchObject({ code: 'slot-empty' });
    for (const { send, rows } of [over, off, none]) {
      expect(send).not.toHaveBeenCalled();
      expect(rows).toEqual([]);
    }
  });

  it('refuses a connection that is not OpenAI-compatible', async () => {
    const { client, send } = await setup({ connection: { apiType: 'anthropic-messages' } });
    await expect(client.embed(['one'])).rejects.toThrow('OpenAI-compatible');
    expect(send).not.toHaveBeenCalled();
  });
});
