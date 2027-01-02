import { Injectable, Logger } from '@nestjs/common';
import type { AiErrorCode, AiUsageOutcome } from '@bookorbit/types';

import { chunk, mapWithConcurrency } from '../../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { bearerHeaders, isRecord, isWebPage, joinUrl, normaliseUsage, parseJson, parseOpenAiStyleError } from '../../ai/adapters/ai-adapter-common';
import type { AiAdapterTarget, AiProviderError, AiProviderErrorKind } from '../../ai/adapters/ai-adapter.interface';
import { AiBudgetService, toMicros } from '../../ai/ai-budget.service';
import { AiError } from '../../ai/ai-client.types';
import { AiConnectionService, type ResolvedAiConnection } from '../../ai/ai-connection.service';
import { AiLedgerRepository } from '../../ai/ai-ledger.repository';
import { AiLimiterService, type AiConnectionLimiter, type AiLimiterPriority } from '../../ai/ai-limiter';
import { aiMonthKey } from '../../ai/ai-month';
import { AiHttpService, AiNetworkError, type AiHttpResponse } from '../../ai/ai-network';
import { aiProviderTarget } from '../../ai/ai-provider-target';
import { isQuotaWait } from '../../ai/ai-quota.service';
import { scrubSecrets } from '../../ai/ai-scrub';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { TasteSettingsService, type MatchModel } from './taste-settings.service';
import { unit, VECTOR_SIZE } from './vector-math';

const FEATURE = 'discover-opinions';
const SLOT = 'fast';
/** The AI module reads replies up to 8 MB, and 64 vectors of 4096 numbers written out take about 5. */
export const MATCH_BATCH_SIZE = 64;
export const MATCH_PARALLEL = 4;
const TRIES = 2;
const RETRY_DELAY_MS = 5_000;

const ERROR_CODES: Partial<Record<AiProviderErrorKind, AiErrorCode>> = {
  auth: 'provider-auth',
  credit: 'provider-auth',
  'spend-limit': 'provider-auth',
  'model-missing': 'model-missing',
  'endpoint-missing': 'provider-down',
  'not-api': 'provider-down',
  'context-length': 'too-long',
  'rate-limited': 'provider-down',
  server: 'provider-down',
};

/** The reply was over the size the AI module reads, so the same texts must be asked for in smaller batches. */
class ReplyTooLargeError extends Error {
  override name = 'ReplyTooLargeError';
}

interface Run {
  connectionId: number;
  model: string;
  connection: ResolvedAiConnection;
  target: AiAdapterTarget;
  secrets: string[];
}

interface Usage {
  input: number;
  cost: number | null;
}

type Attempted = { vectors: Float32Array[] } | { retry: AiError; delayMs: number };

export interface EmbedOptions {
  /** How many times one batch may be asked before it fails. */
  tries?: number;
  /** Place in the connection's queue; `background` when left out. */
  priority?: AiLimiterPriority;
  /** Aborting it drops a request still waiting and cancels one in flight. */
  signal?: AbortSignal;
}

const NO_USAGE: Usage = { input: 0, cost: null };

/** Turns texts into vectors with the matching model, on an OpenAI-compatible connection from AI settings. */
@Injectable()
export class MatchModelClient {
  private readonly logger = new Logger(MatchModelClient.name);
  /** Overridden in tests. */
  retryDelayMs = RETRY_DELAY_MS;

  constructor(
    private readonly tastes: TasteSettingsService,
    private readonly connections: AiConnectionService,
    private readonly settings: AiSettingsService,
    private readonly budget: AiBudgetService,
    private readonly ledger: AiLedgerRepository,
    private readonly http: AiHttpService,
    private readonly limiters: AiLimiterService,
  ) {}

  /** One vector of length 1 for each text, in order. `use` holds a longer job to the model it began with. */
  async embed(texts: string[], use?: MatchModel, options: EmbedOptions = {}): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const run = await this.prepare(use ?? (await this.tastes.matchModel()));
    let failed = false;
    const vectors = await mapWithConcurrency(chunk(texts, MATCH_BATCH_SIZE), MATCH_PARALLEL, async (batch) => {
      // The whole call fails with the first batch, so nothing more is paid for.
      if (failed) return [];
      try {
        return await this.batch(run, batch, options);
      } catch (error) {
        failed = true;
        throw error;
      }
    });
    return vectors.flat();
  }

  private async prepare(use: MatchModel | null): Promise<Run> {
    if (!use) throw new AiError('slot-empty', 'No matching model is chosen for Discover');
    await this.checkSwitch();
    const connection = await this.connections.resolve(use.connectionId);
    if (connection.apiType !== 'openai-chat' && connection.apiType !== 'openai-responses') {
      throw new AiError('bad-request', 'The matching model needs a connection with an OpenAI-compatible API type', {
        connectionId: use.connectionId,
      });
    }
    const target = aiProviderTarget(connection);
    return { ...use, connection, target, secrets: AiConnectionService.secretsOf(target) };
  }

  private async checkSwitch(): Promise<void> {
    const { features } = await this.settings.snapshot();
    if (!features[FEATURE]?.enabled) throw new AiError('off', 'This AI feature is turned off');
  }

  private async batch(run: Run, texts: string[], options: EmbedOptions): Promise<Float32Array[]> {
    try {
      return await this.request(run, texts, options);
    } catch (error) {
      if (!(error instanceof ReplyTooLargeError)) throw error;
      if (texts.length === 1) throw new AiError('provider-down', error.message, { connectionId: run.connectionId, failure: 'provider-error' });
      const half = Math.ceil(texts.length / 2);
      return [...(await this.batch(run, texts.slice(0, half), options)), ...(await this.batch(run, texts.slice(half), options))];
    }
  }

  private async request(run: Run, texts: string[], options: EmbedOptions): Promise<Float32Array[]> {
    const tries = options.tries ?? TRIES;
    for (let number = 1; ; number++) {
      await this.checkSwitch();
      await this.budget.checkRequest({ feature: FEATURE, worstCaseMicros: null });
      const result = await this.attempt(run, texts, number, options);
      if ('vectors' in result) return result.vectors;
      if (number >= tries) throw result.retry;
      if (result.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
    }
  }

  private async attempt(run: Run, texts: string[], number: number, { priority, signal }: EmbedOptions): Promise<Attempted> {
    const { connection, connectionId, model, target } = run;
    const limiter = this.limiters.for(connectionId);
    const release = await limiter.acquire(connection, signal, priority);
    const at = new Date();
    const record = (outcome: AiUsageOutcome, usage: Usage, detail = '') => this.record(run, at, number, texts.length, outcome, usage, detail);
    let response: AiHttpResponse;
    try {
      response = await this.http.send(
        {
          method: 'POST',
          url: joinUrl(target.baseUrl, '/embeddings'),
          headers: bearerHeaders(target.key, target.headers),
          body: JSON.stringify({ model, input: texts, encoding_format: 'float' }),
        },
        { networkProfile: connection.networkProfile, timeoutMs: connection.timeoutMs, signal },
      );
    } catch (error) {
      if (!(error instanceof AiNetworkError)) throw error;
      const message = scrubSecrets(error.message, run.secrets);
      await record(error.failure === 'timeout' ? 'timeout' : 'error:provider-down', NO_USAGE, message);
      // `provider-error` is how the AI module's reader reports a reply over its size limit.
      if (error.failure === 'provider-error') throw new ReplyTooLargeError(message);
      const failure = new AiError('provider-down', message, { connectionId, failure: error.failure });
      if (error.failure === 'timeout' || error.failure === 'unreachable') return { retry: failure, delayMs: this.retryDelayMs };
      throw failure;
    } finally {
      release();
    }

    if (response.status < 200 || response.status >= 300 || isWebPage(response)) {
      return this.providerError(run, limiter, errorOf(response), record);
    }
    const body = parseJson(response.text);
    const usage = usageOf(body);
    const vectors = readVectors(body, texts.length);
    if (typeof vectors === 'string') {
      await record('error:provider-down', usage, vectors);
      throw new AiError('provider-down', vectors, { connectionId, failure: 'provider-error' });
    }
    await record('ok', usage);
    return { vectors };
  }

  private async providerError(
    run: Run,
    limiter: AiConnectionLimiter,
    error: AiProviderError,
    record: (outcome: AiUsageOutcome, usage: Usage, detail: string) => Promise<void>,
  ): Promise<Attempted> {
    const { connectionId } = run;
    const message = scrubSecrets(error.message, run.secrets);
    const code = ERROR_CODES[error.kind] ?? 'bad-request';
    await record(error.kind === 'rate-limited' ? 'rate-limited' : `error:${code}`, NO_USAGE, message);
    const failure = new AiError(code, `The provider answered ${error.status}: ${message}`, { connectionId, providerMessage: message });
    if (error.kind !== 'rate-limited' && error.kind !== 'server') throw failure;

    const wait = error.resetAfterSeconds ?? error.retryAfterSeconds;
    if (wait === undefined) return { retry: failure, delayMs: this.retryDelayMs };
    if (isQuotaWait(wait)) {
      throw new AiError('quota', "The provider's quota is used up", { connectionId, providerMessage: message, retryAfterSeconds: wait });
    }
    limiter.hold(wait * 1000);
    return { retry: failure, delayMs: 0 };
  }

  private async record(run: Run, at: Date, attempt: number, texts: number, outcome: AiUsageOutcome, usage: Usage, detail: string): Promise<void> {
    const { connectionId, model } = run;
    const durationMs = Math.max(0, Date.now() - at.getTime());
    try {
      await this.ledger.insert({
        at,
        month: aiMonthKey(at),
        feature: FEATURE,
        slot: SLOT,
        connectionId,
        model,
        inputTokens: usage.input,
        outputTokens: 0,
        reasoningTokens: 0,
        cachedTokens: 0,
        costMicros: usage.cost === null ? null : toMicros(usage.cost),
        durationMs,
        outcome,
        jobId: null,
        attempt,
        userId: null,
      });
    } catch (error) {
      this.logger.error(
        `[discover.match_embed] [fail] connectionId=${connectionId} durationMs=${durationMs} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - Could not record usage`,
      );
    }
    const line = `connectionId=${connectionId} model="${sanitizeLogValue(model)}" texts=${texts} attempt=${attempt} durationMs=${durationMs} outcome=${outcome}`;
    if (outcome === 'ok') this.logger.debug(`[discover.match_embed] [end] ${line} input=${usage.input} - texts embedded`);
    else this.logger.warn(`[discover.match_embed] [fail] ${line} errorClass=AiError error="${sanitizeLogValue(detail)}" - Could not embed texts`);
  }
}

function errorOf(response: AiHttpResponse): AiProviderError {
  return isWebPage(response) && response.status < 400
    ? { kind: 'not-api', status: response.status, message: 'This URL answered with a web page, not an API' }
    : parseOpenAiStyleError(response);
}

function usageOf(body: unknown): Usage {
  if (!isRecord(body) || !isRecord(body.usage)) return NO_USAGE;
  const { estimated_cost: estimated, total_tokens: total } = body.usage;
  const usage = normaliseUsage(body.usage);
  return {
    input: usage?.input ?? (typeof total === 'number' && Number.isFinite(total) ? total : 0),
    cost: typeof estimated === 'number' && Number.isFinite(estimated) ? estimated : (usage?.cost ?? null),
  };
}

/** The vectors of a reply in the order asked, or what is wrong with it. */
function readVectors(body: unknown, count: number): Float32Array[] | string {
  if (!isRecord(body) || !Array.isArray(body.data)) return 'The matching model sent a reply that could not be read';
  const data = body.data as unknown[];
  if (data.length !== count) return `The matching model sent ${data.length} vectors for ${count} texts`;
  const vectors: Float32Array[] = [];
  for (const [index, item] of data.entries()) {
    if (!isRecord(item) || !Array.isArray(item.embedding)) return 'The matching model sent a reply that could not be read';
    if (item.index !== index) return 'The matching model sent its vectors out of order';
    const values = item.embedding as unknown[];
    if (!values.every((value) => typeof value === 'number' && Number.isFinite(value)))
      return 'The matching model sent a vector that is not all numbers';
    const vector = unit(Float32Array.from((values as number[]).slice(0, VECTOR_SIZE)));
    if (!vector) return 'The matching model sent an empty vector';
    if (vectors.length && vector.length !== vectors[0].length) return 'The matching model sent vectors of different lengths';
    vectors.push(vector);
  }
  return vectors;
}
