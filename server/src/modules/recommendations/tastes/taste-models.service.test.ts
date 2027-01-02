import { BadRequestException, Logger } from '@nestjs/common';
import type { AiConnection } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import { AiError } from '../../ai/ai-client.types';
import { AiConnectionLimiter } from '../../ai/ai-limiter';
import type { ResolvedAiConnection } from '../../ai/ai-connection.service';
import type { AiHttpOptions, AiHttpRequest, AiHttpResponse } from '../../ai/ai-network';
import { MatchModelClient } from './match-model.client';
import { TasteModelsService } from './taste-models.service';

const OFF = { enabled: false, connectionId: null, model: null };

function answer(body: unknown, status = 200): AiHttpResponse {
  return { status, headers: new Headers({ 'content-type': 'application/json' }), text: JSON.stringify(body), durationMs: 5 };
}

function connection(id: number, name: string, apiType = 'openai-chat', usable = true): AiConnection {
  return { id, name, apiType, usable } as AiConnection;
}

function resolved(id: number, apiType = 'openai-chat', timeoutMs = 120_000): ResolvedAiConnection {
  return {
    id,
    name: `Connection ${id}`,
    apiType,
    baseUrl: `https://api${id}.example/v1/`,
    key: `sk-test-matching-key-00000000${id}`,
    headers: [],
    networkProfile: null,
    timeoutMs,
    maxParallel: 8,
    requestsPerMinute: null,
    jsonSupport: null,
  } as ResolvedAiConnection;
}

function setup(
  options: {
    connections?: AiConnection[];
    resolve?: (id: number) => Promise<ResolvedAiConnection>;
    send?: (request: AiHttpRequest, choices: AiHttpOptions) => Promise<AiHttpResponse>;
    saved?: { enabled: boolean; connectionId: number | null; model: string | null };
  } = {},
) {
  const rows = options.connections ?? [];
  const settings = {
    read: vi.fn(() => Promise.resolve(options.saved ?? OFF)),
    set: vi.fn((change: object) => Promise.resolve({ ...(options.saved ?? OFF), ...change })),
  };
  const matchModel = { embed: vi.fn(() => Promise.resolve([])) };
  const resolve = vi.fn(options.resolve ?? ((id: number) => Promise.resolve(resolved(id))));
  const send = vi.fn(options.send ?? (() => Promise.resolve(answer({ data: [] }))));
  const service = new TasteModelsService(
    { list: () => Promise.resolve(rows), resolve } as never,
    { send } as never,
    settings as never,
    matchModel as never,
  );
  return { service, settings, matchModel, resolve, send };
}

/** The real client and limiter, on a connection that takes one request at a time. */
function setupBusy(send: (request: AiHttpRequest, options: AiHttpOptions) => Promise<AiHttpResponse>) {
  const limiter = new AiConnectionLimiter();
  const connection = { ...resolved(1), maxParallel: 1 };
  const connections = { resolve: () => Promise.resolve(connection) };
  const insert = vi.fn(() => Promise.resolve());
  const client = new MatchModelClient(
    {} as never,
    connections as never,
    { snapshot: () => Promise.resolve({ features: { 'discover-opinions': { enabled: true } } }) } as never,
    { checkRequest: () => Promise.resolve() } as never,
    { insert } as never,
    { send } as never,
    { for: () => limiter } as never,
  );
  const set = vi.fn((change: object) => Promise.resolve(change));
  const service = new TasteModelsService(connections as never, {} as never, { read: () => Promise.resolve(OFF), set } as never, client);
  const saving = () => service.save({ enabled: true, connectionId: 1, model: 'vendor/embed' }).catch((caught: unknown) => caught);
  return { limiter, connection, set, insert, saving };
}

describe('TasteModelsService', () => {
  describe('the test on a busy connection', () => {
    it('goes ahead of queued background work', async () => {
      vi.useFakeTimers();
      try {
        const send = vi.fn(() => Promise.resolve(answer({ data: [{ index: 0, embedding: [1, 0] }] })));
        const { limiter, connection, set, saving } = setupBusy(send);
        const job = async () => {
          const release = await limiter.acquire(connection);
          await new Promise((resolve) => setTimeout(resolve, 8_000));
          release();
        };
        void Promise.all([job(), job(), job()]);

        const result = saving();
        await vi.advanceTimersByTimeAsync(20_000);
        await result;
        expect(set).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(30_000);
      } finally {
        vi.useRealTimers();
      }
    });

    it('sends and records nothing once the time is up while it still waits', async () => {
      vi.useFakeTimers();
      try {
        const send = vi.fn(() => Promise.resolve(answer({ data: [] })));
        const { limiter, connection, set, insert, saving } = setupBusy(send);
        const release = await limiter.acquire(connection);

        const result = saving();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(await result).toBeInstanceOf(BadRequestException);
        expect(limiter.waiting).toBe(0);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(send).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels a request still unanswered when the time is up', async () => {
      vi.useFakeTimers();
      try {
        let signal: AbortSignal | undefined;
        const { set, saving } = setupBusy((_, options) => {
          signal = options.signal;
          return new Promise(() => undefined);
        });

        const result = saving();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(((await result) as Error).message).toContain('20 seconds');
        expect(signal?.aborted).toBe(true);
        expect(set).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('models', () => {
    it('logs the elapsed time when a connection cannot be resolved', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      vi.useFakeTimers();
      try {
        const { service } = setup({
          connections: [connection(1, 'Alpha')],
          resolve: () => {
            vi.advanceTimersByTime(42);
            return Promise.reject(new Error('connection unavailable'));
          },
        });

        await expect(service.models()).resolves.toMatchObject({ connections: [{ id: 1, models: null }] });
        expect(warn).toHaveBeenCalledExactlyOnceWith(
          '[discover.match_models] [fail] connectionId=1 durationMs=42 errorClass=Error error="connection unavailable" - could not list matching models',
        );
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
      }
    });

    it('asks each usable OpenAI connection for its embeddings list and keeps the providers’ spelling', async () => {
      const send = vi.fn((request: AiHttpRequest) => {
        if (request.url === 'https://api1.example/v1/embeddings/models') return Promise.resolve(answer({ data: [{ id: 'vendor/embed-a' }] }));
        if (request.url === 'https://api2.example/v1/embeddings/models') return Promise.resolve(answer({}, 404));
        if (request.url === 'https://api2.example/v1/models')
          return Promise.resolve(answer({ data: [{ id: 'text-embedding-3-small' }, { id: 'bge-large' }, { id: 'chat-model' }] }));
        return Promise.reject(new Error(`unexpected ${request.url}`));
      });
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Beta')],
        send,
      });

      expect(await service.models()).toEqual({
        suggested: null,
        connections: [
          { id: 1, name: 'Alpha', models: ['vendor/embed-a'] },
          { id: 2, name: 'Beta', models: ['text-embedding-3-small', 'bge-large'] },
        ],
      });
    });

    it('uses the normal model list when the embeddings list is empty', async () => {
      const send = vi.fn((request: AiHttpRequest) =>
        Promise.resolve(
          request.url.endsWith('/embeddings/models')
            ? answer({ data: [] })
            : answer({ data: [{ id: 'text-embedding-3-small' }, { id: 'chat-model' }] }),
        ),
      );
      const { service } = setup({ connections: [connection(1, 'Alpha')], send });

      const { connections } = await service.models();
      expect(connections[0].models).toEqual(['text-embedding-3-small']);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://api1.example/v1/models' }), expect.anything());
    });

    it('keeps only embedding ids from a normal model list', async () => {
      const ids = ['text-embedding-3-large', 'bge-small', 'gte-base', 'e5-large', 'all-minilm', 'voyage-3', 'chat-model', 'gpt-6'];
      const send = vi.fn((request: AiHttpRequest) =>
        Promise.resolve(request.url.endsWith('/embeddings/models') ? answer({}, 405) : answer({ data: ids.map((id) => ({ id })) })),
      );
      const { service } = setup({ connections: [connection(1, 'Alpha')], send });

      const { connections } = await service.models();
      expect(connections[0].models).toEqual(['text-embedding-3-large', 'bge-small', 'gte-base', 'e5-large', 'all-minilm', 'voyage-3']);
    });

    it('answers null for a connection that lists nothing usable and leaves out other API types', async () => {
      const send = vi.fn(() => Promise.resolve(answer({}, 404)));
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Anthropic', 'anthropic-messages'), connection(3, 'Old', 'unknown', false)],
        send,
      });

      expect(await service.models()).toEqual({
        suggested: null,
        connections: [{ id: 1, name: 'Alpha', models: null }],
      });
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('asks the connections at the same time, each at most ten seconds', async () => {
      let running = 0;
      let most = 0;
      const waits: Array<() => void> = [];
      const send = vi.fn(async (request: AiHttpRequest) => {
        most = Math.max(most, ++running);
        await new Promise<void>((resolve) => waits.push(resolve));
        running--;
        return answer({ data: [{ id: `model-${request.url}` }] });
      });
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Beta')],
        resolve: (id) => Promise.resolve(resolved(id, 'openai-chat', id === 1 ? 120_000 : 3_000)),
        send,
      });

      const answerPromise = service.models();
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(most).toBe(2);
      waits.forEach((release) => release());
      await answerPromise;

      for (const [, options] of send.mock.calls) expect(options.timeoutMs).toBeLessThanOrEqual(10_000);
      expect(send.mock.calls.map(([, options]) => options.timeoutMs).sort((a, b) => a - b)).toEqual([3_000, 10_000]);
    });

    it('never fails the answer because one connection does', async () => {
      const send = vi.fn((request: AiHttpRequest) => {
        if (request.url.startsWith('https://api2.example')) return Promise.reject(new Error('provider is down'));
        return Promise.resolve(answer({ data: [{ id: 'vendor/embed-a' }] }));
      });
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Beta')],
        resolve: (id) => (id === 2 ? Promise.reject(new Error('key unreadable')) : Promise.resolve(resolved(id))),
        send,
      });

      expect(await service.models()).toEqual({
        suggested: null,
        connections: [
          { id: 1, name: 'Alpha', models: ['vendor/embed-a'] },
          { id: 2, name: 'Beta', models: null },
        ],
      });
    });

    it('suggests the first connection with the large qwen model, before a smaller one listed earlier', async () => {
      const send = vi.fn((request: AiHttpRequest) => {
        const id = request.url.includes('api1') ? 'vendor/qwen3-embedding-4b' : 'vendor/qwen3-embedding-8b';
        return Promise.resolve(answer({ data: [{ id }] }));
      });
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Beta')],
        send,
      });

      expect((await service.models()).suggested).toEqual({ connectionId: 2, model: 'vendor/qwen3-embedding-8b' });
    });

    it('matches the name after the last slash, in any case, without a suffix, and sends it as the provider spells it', async () => {
      const send = vi.fn((request: AiHttpRequest) => {
        const id = request.url.includes('api1') ? 'Qwen/Qwen3-Embedding-8B:free' : 'qwen3-embedding-8b';
        return Promise.resolve(answer({ data: [{ id }] }));
      });
      const { service } = setup({
        connections: [connection(1, 'Alpha'), connection(2, 'Beta')],
        send,
      });

      expect((await service.models()).suggested).toEqual({ connectionId: 1, model: 'Qwen/Qwen3-Embedding-8B:free' });
    });

    it('suggests the 4b model when no connection lists the 8b one, and nothing otherwise', async () => {
      const withSmall = setup({
        connections: [connection(1, 'Alpha')],
        send: () => Promise.resolve(answer({ data: [{ id: 'qwen/qwen3-embedding-4b' }] })),
      });
      expect((await withSmall.service.models()).suggested).toEqual({ connectionId: 1, model: 'qwen/qwen3-embedding-4b' });

      const withOther = setup({
        connections: [connection(1, 'Alpha')],
        send: () => Promise.resolve(answer({ data: [{ id: 'text-embedding-3-small' }] })),
      });
      expect((await withOther.service.models()).suggested).toBeNull();
    });
  });

  describe('save', () => {
    const CHOSEN = { enabled: true, connectionId: 1, model: 'vendor/embed' };

    it('embeds one short text with the chosen model before turning it on', async () => {
      const { service, matchModel, settings } = setup();

      await service.save(CHOSEN);

      const [texts, use] = matchModel.embed.mock.calls[0] as [string[], object];
      expect(texts).toHaveLength(1);
      expect(texts[0].length).toBeLessThan(100);
      expect(use).toEqual({ connectionId: 1, model: 'vendor/embed' });
      expect(settings.set).toHaveBeenCalledExactlyOnceWith(CHOSEN);
    });

    it('tests a changed complete choice while it stays on', async () => {
      const { service, matchModel } = setup({ saved: { enabled: true, connectionId: 1, model: 'vendor/embed' } });

      await service.save({ model: 'vendor/embed-2' });

      expect(matchModel.embed).toHaveBeenCalledWith(
        [expect.any(String)],
        { connectionId: 1, model: 'vendor/embed-2' },
        expect.objectContaining({ tries: 1, priority: 'interactive' }),
      );
    });

    it('tests when it was off even if the choice did not change', async () => {
      const { service, matchModel } = setup({ saved: { enabled: false, connectionId: 1, model: 'vendor/embed' } });

      await service.save({ enabled: true });

      expect(matchModel.embed).toHaveBeenCalledWith(
        [expect.any(String)],
        { connectionId: 1, model: 'vendor/embed' },
        expect.objectContaining({ tries: 1, priority: 'interactive' }),
      );
    });

    it('never tests turning it off, an unchanged request, a choice made while off, or an incomplete choice', async () => {
      const cases: Array<[{ enabled: boolean; connectionId: number | null; model: string | null }, object]> = [
        [{ enabled: true, connectionId: 1, model: 'vendor/embed' }, { enabled: false }],
        [{ enabled: true, connectionId: 1, model: 'vendor/embed' }, {}],
        [{ enabled: true, connectionId: 1, model: 'vendor/embed' }, { model: 'vendor/embed' }],
        [OFF, { connectionId: 1, model: 'vendor/embed' }],
        [{ enabled: true, connectionId: 1, model: 'vendor/embed' }, { connectionId: null }],
      ];
      for (const [saved, change] of cases) {
        const { service, matchModel, settings } = setup({ saved });
        await service.save(change);
        expect(matchModel.embed).not.toHaveBeenCalled();
        expect(settings.set).toHaveBeenCalledExactlyOnceWith(change);
      }
    });

    it('saves without the test while the AI feature is off', async () => {
      const { service, matchModel, settings } = setup();
      matchModel.embed.mockRejectedValue(new AiError('off', 'This AI feature is turned off'));

      await expect(service.save(CHOSEN)).resolves.toEqual(CHOSEN);
      expect(settings.set).toHaveBeenCalledExactlyOnceWith(CHOSEN);
    });

    it('answers 400 with the provider’s reason and saves nothing when the test fails', async () => {
      const { service, matchModel, settings } = setup();
      matchModel.embed.mockRejectedValue(new AiError('provider-auth', 'The provider answered 401: the key is wrong'));

      const error = await service.save(CHOSEN).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as Error).message).toContain('the key is wrong');
      expect(settings.set).not.toHaveBeenCalled();
    });

    it('gives the test twenty seconds in all, one try, and saves nothing after a late answer', async () => {
      vi.useFakeTimers();
      try {
        const { service, matchModel, settings } = setup();
        let finish!: (vectors: Float32Array[]) => void;
        matchModel.embed.mockReturnValue(
          new Promise((resolve) => {
            finish = resolve;
          }),
        );

        const saving = service.save(CHOSEN).catch((caught: unknown) => caught);
        await vi.advanceTimersByTimeAsync(19_999);
        expect(settings.set).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        const error = await saving;
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toContain('20 seconds');
        expect(matchModel.embed).toHaveBeenCalledExactlyOnceWith(
          [expect.any(String)],
          { connectionId: 1, model: 'vendor/embed' },
          expect.objectContaining({ tries: 1, priority: 'interactive' }),
        );
        expect(settings.set).not.toHaveBeenCalled();

        finish([]);
        await vi.advanceTimersByTimeAsync(0);
        expect(settings.set).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
