import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { safeFetch } from '../../common/utils/safe-fetch';
import { DiscoverAiClient, LocalAnswerError, type DiscoverAiRequest } from './discover-ai.client';

vi.mock('../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

const fetchMock = vi.mocked(safeFetch);
const SETTINGS = { modelUrl: 'http://127.0.0.1:11434', model: 'qwen3:8b', localJobs: ['reviews'], localTimeoutSeconds: 60 };
const request = (fields: Partial<DiscoverAiRequest> = {}): DiscoverAiRequest => ({
  job: 'reviews',
  feature: 'discover-opinions',
  slot: 'fast',
  use: { slot: 'fast', connectionId: 1, model: 'glm' } as never,
  user: 'text',
  maxOutputTokens: 100,
  timeoutMs: 1_000,
  schema: { type: 'object', properties: { points: { type: 'array' } }, required: ['points'] },
  ...fields,
});
const answer =
  (content: string, status = 200) =>
  () =>
    Promise.resolve(new Response(JSON.stringify({ message: { content } }), { status }));

function setup(settings: object | undefined = SETTINGS) {
  const ai = { complete: vi.fn(() => Promise.resolve({ json: { points: ['cloud'] } })) };
  return { ai, client: new DiscoverAiClient(ai as never, { get: vi.fn(() => Promise.resolve(settings)) } as never) };
}

describe('DiscoverAiClient', () => {
  beforeEach(() => {
    for (const level of ['debug', 'warn'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    fetchMock.mockReset().mockImplementation(answer('{"points":["local"]}'));
  });
  afterEach(() => vi.restoreAllMocks());

  it('gives the admin’s chosen jobs to Ollama, and every other job to the Fast model', async () => {
    const { ai, client } = setup();
    expect((await client.complete(request())).json).toEqual({ points: ['local'] });
    expect(ai.complete).not.toHaveBeenCalled();
    for (const job of ['feel', null] as const) expect((await client.complete(request({ job }))).json).toEqual({ points: ['cloud'] });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('says a request is going out before it asks Ollama', async () => {
    const beforeSend = vi.fn(() => {
      expect(fetchMock).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    await setup().client.complete(request({ beforeSend }));
    expect(beforeSend).toHaveBeenCalledOnce();
  });

  it('uses the Fast model when no Ollama is set', async () => {
    const { client } = setup({ ...SETTINGS, modelUrl: null });
    expect((await client.complete(request())).json).toEqual({ points: ['cloud'] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves a slow or missing Ollama alone for an hour', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    const { client } = setup();
    expect((await client.complete(request())).json).toEqual({ points: ['cloud'] });
    expect((await client.complete(request())).json).toEqual({ points: ['cloud'] });
    expect(fetchMock).toHaveBeenCalledOnce();
    clock.mockReturnValue(start + 61 * 60_000);
    expect((await client.complete(request())).json).toEqual({ points: ['local'] });
  });

  it.each(['not json', '{"other":1}'])('hands over only the one job when Ollama answers %s', async (content) => {
    fetchMock.mockImplementationOnce(answer(content));
    const { client } = setup();
    expect((await client.complete(request())).json).toEqual({ points: ['cloud'] });
    expect((await client.complete(request())).json).toEqual({ points: ['local'] });
  });

  it('passes on Ollama’s own error, and keeps asking it, when there is no Fast model', async () => {
    fetchMock.mockImplementationOnce(answer('not json')).mockImplementationOnce(answer('', 500));
    const { ai, client } = setup();
    await expect(client.complete(request({ use: undefined }))).rejects.toBeInstanceOf(LocalAnswerError);
    await expect(client.complete(request({ use: undefined }))).rejects.toThrow('500');
    expect((await client.complete(request({ use: undefined }))).json).toEqual({ points: ['local'] });
    expect(ai.complete).not.toHaveBeenCalled();
  });
});
