import { Injectable, Logger } from '@nestjs/common';
import type { AiUsageOutcome } from '@bookorbit/types';

import { readBoundedText, ResponseTooLargeError } from '../../../common/utils/bounded-response';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { ensureSafeSelfHostedUrl, selfHostedSafeRemoteHostOptions } from '../../../common/utils/self-hosted-service-url.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AI_ADAPTERS } from '../../ai/adapters';
import { bearerHeaders, EFFORT_PARAMETERS, isRecord, joinUrl, normaliseUsage, parseJson } from '../../ai/adapters/ai-adapter-common';
import type { AiAdapterUsage, AiProviderError } from '../../ai/adapters/ai-adapter.interface';
import { AiBudgetService, toMicros } from '../../ai/ai-budget.service';
import { AiConnectionService, type ResolvedAiConnection } from '../../ai/ai-connection.service';
import { isQuotaWait } from '../../ai/ai-quota.service';
import { extractJson, validateJson } from '../../ai/ai-json';
import { AiLedgerRepository } from '../../ai/ai-ledger.repository';
import { AiLimiterService } from '../../ai/ai-limiter';
import { aiMonthKey } from '../../ai/ai-month';
import { AiHttpService, type AiHttpRequest, type AiHttpResponse } from '../../ai/ai-network';
import { aiProviderTarget } from '../../ai/ai-provider-target';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { normalizeWebSettings, WEB_SETTINGS_KEY } from '../web/web-lists.settings';
import { FeelAiService, isBudgetSpent } from '../feel/feel-ai.service';
import type { MatchModel } from '../tastes/taste-settings.service';
import { unit, VECTOR_SIZE } from '../tastes/vector-math';
import { REVIEW_OUTPUT_TOKENS, REVIEW_SCHEMA, REVIEW_SYSTEM } from './my-review-prompt';

const FEATURE = 'discover-opinions';
const NO_USAGE: AiAdapterUsage = { input: 0, output: 0, cached: 0, reasoning: 0 };

/** 'failed', an unusable reply; 'refused', never to be sent as it is; 'blocked', the account or the model is refused. */
type Failure = 'waiting' | 'failed' | 'outage' | 'refused' | 'blocked';
type Attempt<T> = { status: Failure } | { status: 'ok'; value: T };
const ACCOUNT_KINDS = new Set<AiProviderError['kind']>(['auth', 'credit', 'spend-limit', 'not-api', 'endpoint-missing', 'model-missing']);
const ACCOUNT_STATUSES = new Set([401, 403, 404]);
const PASSING_STATUSES = new Set([408, 409, 425, 429]);
type Parsed<T> = { outcome: AiUsageOutcome; value?: T; usage: AiAdapterUsage };

@Injectable()
export class MyReviewAiService {
  private readonly logger = new Logger(MyReviewAiService.name);

  constructor(
    private readonly feel: FeelAiService,
    private readonly connections: AiConnectionService,
    private readonly budget: AiBudgetService,
    private readonly ledger: AiLedgerRepository,
    private readonly http: AiHttpService,
    private readonly cache: DiscoverStoreRepository,
    private readonly limiters: AiLimiterService,
  ) {}

  async extract(prompt: string, current: () => Promise<boolean>, sent: () => void): Promise<Attempt<unknown>> {
    const choice = await this.feel.serverChoice();
    if (!choice) return { status: 'waiting' };
    const local = normalizeWebSettings(await this.cache.get<Record<string, unknown>>(...WEB_SETTINGS_KEY));
    const ready = async () => {
      const now = Date.now();
      if (!(await current()) || !(await this.feel.charge(now, true))) return false;
      if (await current()) return true;
      await this.feel.giveBack(now, true);
      return false;
    };
    if (local.modelUrl && local.localJobs.includes('feel')) {
      return this.extractLocal(prompt, local.modelUrl, local.model, local.localTimeoutSeconds * 1000, ready, sent);
    }
    const connection = await this.connections.resolve(choice.connectionId);
    const adapter = AI_ADAPTERS[connection.apiType];
    const maxOutputTokens = Math.min(REVIEW_OUTPUT_TOKENS, choice.maxOutputTokens ?? REVIEW_OUTPUT_TOKENS);
    const inputTokens = tokensOf(REVIEW_SYSTEM + prompt + JSON.stringify(REVIEW_SCHEMA));
    const ceiling = choice.prices ? toMicros((inputTokens * choice.prices.input + maxOutputTokens * choice.prices.output) / 1_000_000) : null;
    // As the other feel calls do: what the model refused before is left out, but never a level the admin chose.
    const omitted = this.feel.omitted(choice.connectionId, choice.model);
    const omit = choice.effort ? new Set([...omitted].filter((parameter) => !EFFORT_PARAMETERS.has(parameter))) : new Set(omitted);
    const request = adapter.buildRequest(aiProviderTarget(connection), {
      model: choice.model,
      system: REVIEW_SYSTEM,
      messages: [{ role: 'user', content: prompt }],
      json: choice.jsonMode === 'auto' ? (connection.jsonSupport ?? 'schema') : choice.jsonMode,
      schema: REVIEW_SCHEMA,
      maxOutputTokens,
      effort: choice.effort ?? 'none',
      effortChosen: choice.effort !== undefined,
      omit,
    });
    return this.send(
      { ...connection, id: choice.connectionId },
      choice.model,
      request,
      ceiling,
      ready,
      sent,
      (response) => {
        const reply = adapter.parseResponse(response);
        if (!reply) return { outcome: 'invalid-json', usage: NO_USAGE };
        const usage = reply.usageReported ? reply.usage : { ...NO_USAGE, input: inputTokens, output: tokensOf(reply.text) };
        if (reply.finish !== 'stop') return { outcome: reply.finish, usage };
        const value = readReply(reply.text);
        return value === undefined ? { outcome: 'invalid-json', usage } : { outcome: 'ok', usage, value };
      },
      choice.prices,
      (parameter) => {
        if (omit.has(parameter) || (choice.effort && EFFORT_PARAMETERS.has(parameter))) return false;
        omitted.add(parameter);
        return true;
      },
      !!choice.effort,
    );
  }

  private async extractLocal(
    prompt: string,
    url: string,
    model: string,
    configuredTimeoutMs: number,
    ready: () => Promise<boolean>,
    sent: () => void,
  ): Promise<Attempt<unknown>> {
    const endpoint = joinUrl(url, '/api/chat');
    await ensureSafeSelfHostedUrl(endpoint);
    if (!(await this.budgetAllows(null)) || !(await ready())) return { status: 'waiting' };
    const start = Date.now();
    const timeoutMs = Math.min(configuredTimeoutMs, 60_000);
    this.logger.debug('[discover.my_review_ai_local] [start] - reading private review evidence');
    let outcome: AiUsageOutcome = 'error:provider-down';
    let refusal: Failure | undefined;
    try {
      sent();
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
            format: REVIEW_SCHEMA,
            options: { temperature: 0, num_ctx: 12_288, num_predict: REVIEW_OUTPUT_TOKENS },
            messages: [
              { role: 'system', content: REVIEW_SYSTEM },
              { role: 'user', content: prompt },
            ],
          }),
        },
        { ...selfHostedSafeRemoteHostOptions(), pinResolvedAddress: true, responseTimeoutMs: timeoutMs },
      );
      if (!response.ok) {
        refusal = refusalOf(response.status);
        await response.body?.cancel();
        throw new Error('Local review request failed');
      }
      const text = await readBoundedText(response, 1024 * 1024);
      outcome = 'invalid-json';
      const body = parseJson(text);
      const content = isRecord(body) && isRecord(body.message) ? body.message.content : undefined;
      const value = typeof content === 'string' ? readReply(content) : undefined;
      if (value === undefined) throw new Error('Local review response could not be read');
      this.logger.debug(`[discover.my_review_ai_local] [end] durationMs=${Date.now() - start} - private review evidence read`);
      return { status: 'ok', value };
    } catch (error) {
      if (error instanceof ResponseTooLargeError) outcome = 'invalid-json';
      this.logger.warn(
        `[discover.my_review_ai_local] [fail] durationMs=${Date.now() - start} errorClass=AiError error="${outcome}" - private request failed`,
      );
      return { status: refusal ?? attemptStatus(outcome) };
    }
  }

  async embed(
    texts: string[],
    { connectionId, model }: MatchModel,
    current: () => Promise<boolean>,
    sent: () => void,
  ): Promise<Attempt<Float32Array[]>> {
    const connection = await this.connections.resolve(connectionId);
    if (connection.apiType !== 'openai-chat' && connection.apiType !== 'openai-responses') return { status: 'waiting' };
    const target = aiProviderTarget(connection);
    const request: AiHttpRequest = {
      method: 'POST',
      url: joinUrl(target.baseUrl, '/embeddings'),
      headers: bearerHeaders(target.key, target.headers),
      body: JSON.stringify({ model, input: texts, encoding_format: 'float' }),
    };
    return this.send(
      { ...connection, id: connectionId },
      model,
      request,
      null,
      async () => !!(await this.feel.serverChoice()) && (await current()),
      sent,
      (response) => {
        const body = parseJson(response.text);
        const rawUsage = isRecord(body) && isRecord(body.usage) ? body.usage : null;
        const usage = rawUsage
          ? (normaliseUsage(rawUsage) ?? { ...NO_USAGE, input: tokensOf(texts.join('')) })
          : { ...NO_USAGE, input: tokensOf(texts.join('')) };
        const input = rawUsage?.total_tokens;
        if (!usage.input && typeof input === 'number' && Number.isFinite(input) && input >= 0) usage.input = input;
        const cost = rawUsage?.estimated_cost;
        if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) usage.cost = cost;
        const vectors = readVectors(body, texts.length);
        return vectors ? { outcome: 'ok', usage, value: vectors } : { outcome: 'invalid-json', usage };
      },
    );
  }

  /*
   * The ordinary AI clients can log provider diagnostics or retry with the provider's reply.
   * A private review gets one attempt and the only diagnostics retained are fixed outcomes and counts.
   */
  private async send<T>(
    connection: ResolvedAiConnection & { id: number },
    model: string,
    request: AiHttpRequest,
    worstCaseMicros: number | null,
    ready: () => Promise<boolean>,
    sent: () => void,
    parse: (response: AiHttpResponse) => Parsed<T>,
    prices?: { input: number; output: number } | null,
    learn?: (parameter: string) => boolean,
    effortChosen = false,
  ): Promise<Attempt<T>> {
    const limiter = this.limiters.for(connection.id);
    const release = await limiter.acquire(connection);
    try {
      if (!(await this.budgetAllows(worstCaseMicros)) || !(await ready())) return { status: 'waiting' };
      const at = new Date();
      this.logger.debug(`[discover.my_review_ai] [start] connectionId=${connection.id} - reading private review evidence`);
      let parsed: Parsed<T>;
      let received = false;
      let refusal: Failure | undefined;
      try {
        sent();
        const response = await this.http.send(request, {
          networkProfile: connection.networkProfile,
          timeoutMs: Math.min(connection.timeoutMs, 60_000),
        });
        received = response.status >= 200 && response.status < 300;
        if (response.status === 429) {
          const { resetAfterSeconds, retryAfterSeconds } = AI_ADAPTERS[connection.apiType].parseError(response);
          const wait = resetAfterSeconds ?? retryAfterSeconds;
          if (wait !== undefined && !isQuotaWait(wait)) limiter.hold(wait * 1000);
        }
        if (!received) {
          const error = AI_ADAPTERS[connection.apiType].parseError(response);
          if (error.kind === 'bad-parameter' && error.parameter) {
            if (effortChosen && EFFORT_PARAMETERS.has(error.parameter)) refusal = 'blocked';
            else if (learn?.(error.parameter)) refusal = 'waiting';
            else refusal = 'refused';
          } else refusal = refusalOf(response.status, error.kind);
        }
        parsed = received ? parse(response) : { outcome: response.status === 429 ? 'rate-limited' : 'error:provider-down', usage: NO_USAGE };
      } catch {
        parsed = { outcome: received ? 'invalid-json' : 'error:provider-down', usage: NO_USAGE };
      }
      const { outcome, usage, value } = parsed;
      const durationMs = Date.now() - at.getTime();
      const cost = usage.cost ?? (prices ? (usage.input * prices.input + usage.output * prices.output) / 1_000_000 : null);
      try {
        await this.ledger.insert({
          at,
          month: aiMonthKey(at),
          feature: FEATURE,
          slot: 'fast',
          connectionId: connection.id,
          model,
          inputTokens: usage.input,
          outputTokens: usage.output,
          reasoningTokens: usage.reasoning,
          cachedTokens: usage.cached,
          costMicros: cost === null ? null : toMicros(cost),
          durationMs,
          outcome,
          jobId: null,
          attempt: 1,
          userId: null,
        });
      } catch {
        this.logFailure(connection.id, durationMs, 'Usage could not be recorded');
      }
      if (outcome === 'ok') {
        this.logger.debug(
          `[discover.my_review_ai] [end] connectionId=${connection.id} durationMs=${durationMs} input=${usage.input} output=${usage.output} - private review evidence read`,
        );
        return { status: 'ok', value: value as T };
      }
      this.logFailure(connection.id, durationMs, outcome);
      return { status: refusal ?? attemptStatus(outcome) };
    } finally {
      release();
    }
  }

  private async budgetAllows(worstCaseMicros: number | null): Promise<boolean> {
    try {
      await this.budget.checkRequest({ feature: FEATURE, worstCaseMicros });
      return true;
    } catch (error) {
      if (isBudgetSpent(error)) return false;
      throw error;
    }
  }

  private logFailure(connectionId: number, durationMs: number, outcome: string): void {
    this.logger.warn(
      `[discover.my_review_ai] [fail] connectionId=${connectionId} durationMs=${durationMs} errorClass=AiError error="${sanitizeLogValue(outcome)}" - private request failed`,
    );
  }
}

function attemptStatus(outcome: AiUsageOutcome): 'outage' | 'failed' {
  return outcome === 'rate-limited' || outcome === 'timeout' || outcome.startsWith('error:') ? 'outage' : 'failed';
}

/** Undefined for a failure that passes by itself. */
function refusalOf(status: number, kind?: AiProviderError['kind']): Failure | undefined {
  if (kind === 'rate-limited') return undefined;
  if ((kind && ACCOUNT_KINDS.has(kind)) || ACCOUNT_STATUSES.has(status)) return 'blocked';
  return status >= 400 && status < 500 && !PASSING_STATUSES.has(status) ? 'refused' : undefined;
}

function readReply(text: string): unknown {
  const extracted = extractJson(text);
  return extracted.ok && validateJson(extracted.value, REVIEW_SCHEMA) === null ? extracted.value : undefined;
}

function tokensOf(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

function readVectors(body: unknown, count: number): Float32Array[] | null {
  if (!isRecord(body) || !Array.isArray(body.data) || body.data.length !== count) return null;
  const vectors: Float32Array[] = [];
  for (const [index, item] of body.data.entries()) {
    if (!isRecord(item) || item.index !== index || !Array.isArray(item.embedding)) return null;
    if (!item.embedding.every((value: unknown) => typeof value === 'number' && Number.isFinite(value))) return null;
    const vector = unit(Float32Array.from(item.embedding.slice(0, VECTOR_SIZE) as number[]));
    if (!vector || (vectors.length && vector.length !== vectors[0].length)) return null;
    vectors.push(vector);
  }
  return vectors;
}
