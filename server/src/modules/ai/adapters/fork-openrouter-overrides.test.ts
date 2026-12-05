import { afterEach, describe, expect, it } from 'vitest';

import type { AiAdapterRequest } from './ai-adapter.interface';
import { applyOpenRouterOverrides, setOpenRouterOverrides } from './fork-openrouter-overrides';
import { OpenAiChatAdapter } from './openai-chat.adapter';

const adapter = new OpenAiChatAdapter();
const target = { baseUrl: 'https://openrouter.ai/api/v1', key: null, headers: [] };
const model = 'example/model';
const request: AiAdapterRequest = {
  model,
  system: 'Return a result.',
  messages: [{ role: 'user', content: 'Sample input' }],
  json: 'schema',
  schema: { type: 'object', properties: {}, additionalProperties: false },
  maxOutputTokens: 800,
  effort: 'minimal',
  effortChosen: true,
  omit: new Set(),
};

function build(overrides: Partial<AiAdapterRequest> = {}, baseUrl = target.baseUrl) {
  return adapter.buildRequest({ ...target, baseUrl }, { ...request, ...overrides });
}

describe('OpenRouter request overrides', () => {
  afterEach(() => setOpenRouterOverrides());

  it('preserves the unconfigured request exactly', () => {
    expect(build({ model: `${model}:floor` })).toMatchInlineSnapshot(`
      {
        "body": "{"model":"example/model:floor","messages":[{"role":"system","content":"Return a result."},{"role":"user","content":"Sample input"}],"stream":false,"max_tokens":800,"temperature":0,"response_format":{"type":"json_schema","json_schema":{"name":"reply","schema":{"type":"object","properties":{},"additionalProperties":false},"strict":true}},"provider":{"require_parameters":true},"reasoning":{"effort":"minimal"},"usage":{"include":true}}",
        "headers": {
          "accept": "application/json",
          "content-type": "application/json",
        },
        "method": "POST",
        "url": "https://openrouter.ai/api/v1/chat/completions",
      }
    `);
  });

  it('merges provider keys and keeps the schema requirement', () => {
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'], allow_fallbacks: true } } });

    expect(JSON.parse(build().body!)).toMatchObject({
      provider: { require_parameters: true, order: ['example-provider'], allow_fallbacks: true },
    });
  });

  it('honors the adapter omitting provider on retry', () => {
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'] } } });

    expect(JSON.parse(build({ omit: new Set(['provider']) }).body!)).not.toHaveProperty('provider');
  });

  it('leaves supplied reasoning untouched when reasoning is omitted', () => {
    const reasoning = { effort: 'minimal' };
    const body = { model, reasoning };
    setOpenRouterOverrides({ [model]: { reasoning: { max_tokens: 256 } } });

    applyOpenRouterOverrides(body, new Set(['reasoning']));
    expect(body.reasoning).toBe(reasoning);
  });

  it('looks up the base model while sending the requested variant', () => {
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'] } } });

    expect(JSON.parse(build({ model: `${model}:floor` }).body!)).toMatchObject({
      model: `${model}:floor`,
      provider: { order: ['example-provider'] },
    });
  });

  it('leaves unknown models unchanged', () => {
    const unknown = { model: 'example/other:floor' };
    const baseline = build(unknown);
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'] }, reasoning: { max_tokens: 256 } } });

    expect(build(unknown)).toEqual(baseline);
  });

  it('leaves other URLs unchanged', () => {
    const baseUrl = 'https://example.test/openrouter.ai/api/v1';
    const baseline = build({}, baseUrl);
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'] }, reasoning: { max_tokens: 256 } } });

    expect(build({}, baseUrl)).toEqual(baseline);
  });

  it('replaces reasoning only when the adapter sends it', () => {
    setOpenRouterOverrides({ [model]: { reasoning: { max_tokens: 256 } } });

    expect(JSON.parse(build().body!).reasoning).toEqual({ max_tokens: 256 });
    expect(JSON.parse(build({ effortChosen: false }).body!)).not.toHaveProperty('reasoning');
    expect(JSON.parse(build({ omit: new Set(['reasoning']) }).body!)).not.toHaveProperty('reasoning');
  });

  it('preserves the effort decision made before adding provider routing', () => {
    setOpenRouterOverrides({ [model]: { provider: { order: ['example-provider'] } } });

    expect(JSON.parse(build({ json: 'json', effortChosen: false }).body!)).toMatchObject({
      provider: { order: ['example-provider'] },
      reasoning_effort: 'minimal',
    });
  });
});
