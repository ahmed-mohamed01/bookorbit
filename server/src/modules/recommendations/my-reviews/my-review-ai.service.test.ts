import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { safeFetch } from '../../../common/utils/safe-fetch';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { AiBudgetService } from '../../ai/ai-budget.service';
import { AiError } from '../../ai/ai-client.types';
import { AiConnectionService } from '../../ai/ai-connection.service';
import { AiLedgerRepository } from '../../ai/ai-ledger.repository';
import { AiLimiterService } from '../../ai/ai-limiter';
import { AiHttpService } from '../../ai/ai-network';
import { FeelAiService } from '../feel/feel-ai.service';
import { MyReviewAiService } from './my-review-ai.service';

vi.mock('../../../common/utils/safe-fetch', async (original) => ({
  ...(await original()),
  safeFetch: vi.fn(),
}));

vi.mock('../../../common/utils/self-hosted-service-url.utils', async (original) => ({
  ...(await original()),
  ensureSafeSelfHostedUrl: vi.fn().mockResolvedValue(undefined),
}));

const REVIEW = 'The lead keeps a quiet promise despite pressure.';
const sent = () => undefined;
const PHRASE = 'promises kept under pressure';

async function setup() {
  const cache = { get: vi.fn().mockResolvedValue(undefined) };
  const budget = { checkRequest: vi.fn().mockResolvedValue(undefined) };
  const omitted = new Set<string>();
  const feel = {
    omitted: vi.fn(() => omitted),
    serverChoice: vi.fn().mockResolvedValue({ connectionId: 1, model: 'fixture', jsonMode: 'schema', prices: null }),
    charge: vi.fn().mockResolvedValue(true),
    giveBack: vi.fn().mockResolvedValue(undefined),
  };
  const response = {
    status: 200,
    headers: new Headers(),
    durationMs: 0,
    text: JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              confirmed: [],
              contradicted: [],
              named: [{ text: PHRASE, letter: 'c', quote: REVIEW }],
              moods: {},
              characters: {},
              moodQuotes: [],
              characterQuotes: [],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 22, completion_tokens: 11, total_tokens: 33 },
    }),
  };
  const http = { send: vi.fn().mockResolvedValue(response) };
  const ledger = { insert: vi.fn().mockResolvedValue(undefined) };
  const mod = await Test.createTestingModule({
    providers: [
      MyReviewAiService,
      { provide: DiscoverStoreRepository, useValue: cache },
      { provide: FeelAiService, useValue: feel },
      { provide: AiBudgetService, useValue: budget },
      { provide: AiLedgerRepository, useValue: ledger },
      { provide: AiHttpService, useValue: http },
      AiLimiterService,
      {
        provide: AiConnectionService,
        useValue: {
          resolve: () =>
            Promise.resolve({
              id: 1,
              apiType: 'openai-chat',
              baseUrl: 'https://fixture.invalid',
              key: null,
              headers: [],
              networkProfile: null,
              timeoutMs: 1_000,
              maxParallel: 1,
              requestsPerMinute: null,
            }),
        },
      },
    ],
  }).compile();
  return {
    ai: mod.get(MyReviewAiService),
    limiters: mod.get(AiLimiterService),
    http,
    ledger,
    budget,
    feel,
    omitted,
    response,
    cache,
    current: vi.fn().mockResolvedValue(true),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('MyReviewAiService', () => {
  it('takes turns with every other feature on the connection', async () => {
    const { ai, limiters, http, current } = await setup();
    const release = await limiters.for(1).acquire({ maxParallel: 1, requestsPerMinute: null });
    const markSent = vi.fn();
    const read = ai.extract(REVIEW, current, markSent);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(http.send).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    release();
    expect(await read).toMatchObject({ status: 'ok' });
    expect(markSent).toHaveBeenCalledOnce();
    expect(markSent).toHaveBeenCalledBefore(http.send);
  });

  it('holds the whole connection for as long as a 429 says', async () => {
    const { ai, limiters, http, response, current } = await setup();
    const hold = vi.spyOn(limiters.for(1), 'hold');
    http.send.mockResolvedValueOnce({ ...response, status: 429, headers: new Headers({ 'retry-after': '1' }), text: '{}' });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'outage' });
    expect(hold).toHaveBeenCalledExactlyOnceWith(1_000);
  });

  it('bills only usage counts with the existing feature and shares its daily limit', async () => {
    const { ai, http, ledger, budget, feel, current } = await setup();
    expect(await ai.extract(REVIEW, current, sent)).toMatchObject({ status: 'ok', value: { named: [{ text: PHRASE }] } });
    expect(budget.checkRequest).toHaveBeenCalledWith({ feature: 'discover-opinions', worstCaseMicros: null });
    expect(feel.charge).toHaveBeenCalledBefore(http.send);
    expect(http.send).toHaveBeenCalledOnce();
    expect(ledger.insert).toHaveBeenCalledWith(expect.objectContaining({ feature: 'discover-opinions', inputTokens: 22, outputTokens: 11 }));
    expect(JSON.stringify(ledger.insert.mock.calls)).not.toContain(REVIEW);
    expect(JSON.stringify(ledger.insert.mock.calls)).not.toContain(PHRASE);
  });

  it('gives the day its call back when consent is gone once it was charged', async () => {
    const { ai, http, feel, current } = await setup();
    current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'waiting' });
    expect(feel.giveBack).toHaveBeenCalledExactlyOnceWith(feel.charge.mock.calls[0][0], true);
    expect(feel.charge).toHaveBeenCalledWith(expect.any(Number), true);
    expect(http.send).not.toHaveBeenCalled();
  });

  it('waits before sending when the monthly budget, daily calls or consent disallow it', async () => {
    const { ai, http, ledger, budget, feel, current } = await setup();
    const markSent = vi.fn();
    budget.checkRequest.mockRejectedValueOnce(new AiError('budget', 'Spent'));
    expect(await ai.extract(REVIEW, current, markSent)).toEqual({ status: 'waiting' });
    expect(feel.charge).not.toHaveBeenCalled();
    feel.charge.mockResolvedValueOnce(false);
    expect(await ai.extract(REVIEW, current, markSent)).toEqual({ status: 'waiting' });
    current.mockResolvedValueOnce(false);
    expect(await ai.extract(REVIEW, current, markSent)).toEqual({ status: 'waiting' });
    expect(feel.charge).toHaveBeenCalledOnce();
    expect(http.send).not.toHaveBeenCalled();
    expect(markSent).not.toHaveBeenCalled();
    expect(ledger.insert).not.toHaveBeenCalled();
  });

  it('uses the record’s Ollama configuration and keeps local failures private', async () => {
    const { ai, cache, current, feel, http, ledger } = await setup();
    cache.get.mockResolvedValue({ modelUrl: 'http://localhost:11434', model: 'fixture-local', localJobs: ['feel'] });
    const local = vi.mocked(safeFetch);
    local.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              confirmed: [],
              contradicted: [],
              named: [],
              moods: {},
              characters: {},
              moodQuotes: [],
              characterQuotes: [],
            }),
          },
        }),
      ),
    );
    expect(await ai.extract(REVIEW, current, sent)).toMatchObject({ status: 'ok' });
    expect(local).toHaveBeenCalledWith('http://localhost:11434/api/chat', expect.objectContaining({ method: 'POST' }), expect.anything());
    local.mockRejectedValueOnce(new Error(REVIEW));
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'outage' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(REVIEW);
    expect(feel.charge).toHaveBeenCalledTimes(2);
    expect(http.send).not.toHaveBeenCalled();
    expect(ledger.insert).not.toHaveBeenCalled();
  });

  it('keeps a provider outage or timeout separate from an unusable response', async () => {
    const { ai, http, response, current } = await setup();
    http.send.mockResolvedValueOnce({ ...response, status: 503 }).mockRejectedValueOnce(new DOMException('Fixture timeout', 'TimeoutError'));
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'outage' });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'outage' });
  });

  it('discards echoed text from both provider errors and exceptions without sending a repair call', async () => {
    const { ai, http, ledger, response, current } = await setup();
    const logs = ['log', 'debug', 'warn', 'error'].map((level) => vi.spyOn(Logger.prototype, level as 'log').mockImplementation(() => undefined));
    http.send
      .mockResolvedValueOnce({ ...response, status: 429, text: `${REVIEW} ${PHRASE}` })
      .mockRejectedValueOnce(new Error(`${REVIEW} ${PHRASE}`))
      .mockResolvedValueOnce({
        ...response,
        text: JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: `{"${REVIEW}": "${PHRASE}"}` } }],
        }),
      });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'outage' });
    expect(await ai.embed([PHRASE], { connectionId: 1, model: 'fixture' }, current, sent)).toEqual({ status: 'outage' });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'failed' });
    expect(http.send).toHaveBeenCalledTimes(3);
    const diagnostics = JSON.stringify([...logs.map((log) => log.mock.calls), ledger.insert.mock.calls]);
    expect(diagnostics).not.toContain(REVIEW);
    expect(diagnostics).not.toContain(PHRASE);
  });

  const refusal = JSON.stringify({
    error: { message: "Unsupported value: 'temperature' does not support 0 with this model.", param: 'temperature', code: 'unsupported_value' },
  });
  const bodyOf = (http: { send: ReturnType<typeof vi.fn> }, call: number) => JSON.parse((http.send.mock.calls[call][0] as { body: string }).body);

  it('leaves out what other calls learned the model refuses', async () => {
    const { ai, http, omitted, current, feel } = await setup();
    omitted.add('temperature');
    await ai.extract(REVIEW, current, sent);
    expect(feel.omitted).toHaveBeenCalledWith(1, 'fixture');
    expect(bodyOf(http, 0)).not.toHaveProperty('temperature');
  });

  it('shares a parameter it sees refused and sends without it the next time', async () => {
    const { ai, http, response, omitted, current } = await setup();
    http.send.mockResolvedValueOnce({ ...response, status: 400, text: refusal });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: 'waiting' });
    expect(omitted).toEqual(new Set(['temperature']));
    expect(await ai.extract(REVIEW, current, sent)).toMatchObject({ status: 'ok' });
    expect(bodyOf(http, 1)).not.toHaveProperty('temperature');
  });

  it.each([
    [400, 'refused'],
    [413, 'refused'],
    [422, 'refused'],
    [401, 'blocked'],
    [402, 'blocked'],
    [403, 'blocked'],
    [404, 'blocked'],
    [408, 'outage'],
    [409, 'outage'],
    [425, 'outage'],
    [429, 'outage'],
    [500, 'outage'],
  ])('reads a %i answer as %s, for notes and vectors alike', async (status, expected) => {
    const { ai, http, response, current } = await setup();
    http.send.mockResolvedValue({ ...response, status, text: '{}' });
    expect(await ai.extract(REVIEW, current, sent)).toEqual({ status: expected });
    expect(await ai.embed([PHRASE], { connectionId: 1, model: 'fixture' }, current, sent)).toEqual({ status: expected });
  });

  it('reads vectors that cannot be read as a failed reply', async () => {
    const { ai, http, response, current } = await setup();
    http.send.mockResolvedValueOnce({ ...response, text: '{"data":[]}' });
    expect(await ai.embed([PHRASE], { connectionId: 1, model: 'fixture' }, current, sent)).toEqual({ status: 'failed' });
  });
});
