import { Injectable, Logger } from '@nestjs/common';

import { readBoundedText } from '../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { safeFetch } from '../../common/utils/safe-fetch';
import { ensureSafeSelfHostedUrl, selfHostedSafeRemoteHostOptions } from '../../common/utils/self-hosted-service-url.utils';
import { AiClient } from '../ai/ai-client.service';
import type { AiRequest, AiSlotChoice, JsonSchema } from '../ai/ai-client.types';
import { validateJson } from '../ai/ai-json';
import type { AiSettingsSnapshot } from '../ai/ai-settings.service';
import { DiscoverStoreRepository } from './discover-store.repository';
import { normalizeWebSettings, WEB_SETTINGS_KEY, type DiscoverAiJob } from './web/web-lists.settings';

/** One size for every job, so Ollama never reloads the model between two of them. */
const LOCAL_CONTEXT_TOKENS = 12_288;
/** After Ollama was unreachable or too slow, so each book does not wait out the same time limit. */
const LOCAL_REST_MS = 60 * 60 * 1000;

export interface DiscoverAiRequest extends Omit<AiRequest, 'signal' | 'schema'> {
  schema: JsonSchema;
  /** Null when a reader is waiting on screen: that always goes to the faster cloud model. */
  job: DiscoverAiJob | null;
  /** For the model in AI settings. Ollama has its own limit, set by the admin. */
  timeoutMs: number;
}

interface LocalModel {
  url: string;
  model: string;
  timeoutMs: number;
}

/** Ollama answered, but not with what was asked. */
export class LocalAnswerError extends Error {
  override name = 'LocalAnswerError';
}

/**
 * Discover's AI calls: Ollama first for the jobs the admin gives it, then the Fast model in AI settings (`use`) when
 * Ollama is off, over its time limit or answers badly. Without `use`, Ollama's own error is the answer.
 */
@Injectable()
export class DiscoverAiClient {
  private readonly logger = new Logger(DiscoverAiClient.name);
  private restUntil = 0;

  constructor(
    private readonly ai: AiClient,
    private readonly cache: DiscoverStoreRepository,
  ) {}

  resolveSlot(slot: 'fast', settings: AiSettingsSnapshot): Promise<AiSlotChoice> {
    return this.ai.resolveSlot(slot, settings);
  }

  omitted(connectionId: number, model: string): Set<string> {
    return this.ai.omitted(connectionId, model);
  }

  async complete({ job, timeoutMs, ...request }: DiscoverAiRequest): Promise<{ json?: unknown }> {
    const local = job && (await this.local(job));
    if (local && !(request.use && Date.now() < this.restUntil)) {
      const startedAt = Date.now();
      await request.beforeSend?.();
      try {
        const json = await askOllama(local, request);
        this.logger.debug(`[discover.local_ai] [end] job=${job} durationMs=${Date.now() - startedAt} - Ollama answered`);
        return { json };
      } catch (error) {
        const errorClass = error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError';
        const detail = sanitizeLogValue(error instanceof Error ? error.message : 'failed');
        this.logger.warn(
          `[discover.local_ai] [fail] job=${job} durationMs=${Date.now() - startedAt} fallback=${!!request.use} errorClass=${errorClass} error="${detail}" - Ollama did not do the job`,
        );
        if (!request.use) throw error;
        if (!(error instanceof LocalAnswerError)) this.restUntil = Date.now() + LOCAL_REST_MS;
      }
    }
    if (!request.use) throw new Error('no model is set for this job');
    return this.ai.complete({ ...request, signal: AbortSignal.timeout(timeoutMs) });
  }

  private async local(job: DiscoverAiJob): Promise<LocalModel | null> {
    const saved = await this.cache.get<Record<string, unknown>>(...WEB_SETTINGS_KEY).catch(() => undefined);
    const { modelUrl, model, localJobs, localTimeoutSeconds } = normalizeWebSettings(saved);
    return modelUrl && localJobs.includes(job) ? { url: modelUrl, model, timeoutMs: localTimeoutSeconds * 1000 } : null;
  }
}

async function askOllama(
  { url, model, timeoutMs }: LocalModel,
  { schema, system, user, maxOutputTokens }: Pick<DiscoverAiRequest, 'schema' | 'system' | 'user' | 'maxOutputTokens'>,
): Promise<unknown> {
  const endpoint = `${url.replace(/\/+$/, '')}/api/chat`;
  await ensureSafeSelfHostedUrl(endpoint);
  const response = await safeFetch(
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: schema,
        options: { temperature: 0, num_ctx: LOCAL_CONTEXT_TOKENS, num_predict: maxOutputTokens },
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
      }),
    },
    { ...selfHostedSafeRemoteHostOptions(), pinResolvedAddress: true, responseTimeoutMs: timeoutMs },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Ollama answered ${response.status}`);
  }
  const content = (JSON.parse(await readBoundedText(response, 1024 * 1024)) as { message?: { content?: unknown } }).message?.content;
  let json: unknown;
  try {
    json = JSON.parse(typeof content === 'string' ? content : '');
  } catch {
    throw new LocalAnswerError('Ollama answered with no JSON');
  }
  const problem = validateJson(json, schema);
  if (problem) throw new LocalAnswerError(`Ollama's answer did not fit: ${problem}`);
  return json;
}
