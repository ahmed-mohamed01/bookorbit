import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { DiscoverMatchModels, DiscoverTasteRanking } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AI_ADAPTERS } from '../../ai/adapters';
import { bearerHeaders, isWebPage, joinUrl, parseModelList } from '../../ai/adapters/ai-adapter-common';
import type { AiAdapterTarget, AiSend } from '../../ai/adapters/ai-adapter.interface';
import { AiError, isAiError } from '../../ai/ai-client.types';
import { AiConnectionService, type ResolvedAiConnection } from '../../ai/ai-connection.service';
import { AiHttpService, type AiHttpRequest, type AiHttpResponse } from '../../ai/ai-network';
import { aiProviderTarget } from '../../ai/ai-provider-target';
import { scrubSecrets } from '../../ai/ai-scrub';
import { MatchModelClient } from './match-model.client';
import { matchModelOf, mergeSettings, TasteSettingsService } from './taste-settings.service';

const TEST_TEXT = 'BookOrbit checks the matching model';
/** A settings page should not wait longer than this on one connection. */
const LIST_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 20_000;
const SUGGESTED_MODELS = ['qwen3-embedding-8b', 'qwen3-embedding-4b'] as const;
const EMBEDDING_ID = /embed|bge-|gte-|e5-|minilm|voyage/i;

/** Lists the models that can compare books, and tests a newly chosen one before it is saved. */
@Injectable()
export class TasteModelsService {
  private readonly logger = new Logger(TasteModelsService.name);

  constructor(
    private readonly connections: AiConnectionService,
    private readonly http: AiHttpService,
    private readonly settings: TasteSettingsService,
    private readonly matchModel: MatchModelClient,
  ) {}

  async models(): Promise<DiscoverMatchModels> {
    const started = Date.now();
    this.logger.debug('[discover.match_models] [start] - listing matching models');
    const usable = (await this.connections.list()).filter(
      (connection) => connection.usable && (connection.apiType === 'openai-chat' || connection.apiType === 'openai-responses'),
    );
    const connections = await Promise.all(
      usable.map(async (connection) => ({
        id: connection.id,
        name: connection.name,
        models: await this.modelsOf(connection.id),
      })),
    );
    const suggested = suggestedOf(connections);
    this.logger.debug(
      `[discover.match_models] [end] connections=${connections.length} listed=${connections.filter(({ models }) => models !== null).length} suggested=${suggested === null ? 'none' : suggested.connectionId} durationMs=${Date.now() - started} - matching models listed`,
    );
    return { suggested, connections };
  }

  async save(change: Partial<DiscoverTasteRanking>): Promise<DiscoverTasteRanking> {
    const saved = await this.settings.read();
    const next = mergeSettings(saved, change);
    const chosen = needsTest(saved, next) ? matchModelOf(next) : null;
    if (chosen) await this.test(chosen);
    return this.settings.set(change);
  }

  private async test(use: { connectionId: number; model: string }): Promise<void> {
    const deadline = new AbortController();
    // Someone is waiting on screen, so it goes ahead of background work on the connection.
    const test = this.matchModel.embed([TEST_TEXT], use, { tries: 1, priority: 'interactive', signal: deadline.signal });
    try {
      await within(test, TEST_TIMEOUT_MS, deadline);
    } catch (error) {
      if (!isAiError(error)) throw error;
      if (error.code === 'off') return;
      throw new BadRequestException({ message: `The matching model could not be used: ${error.message}` });
    }
  }

  // This probe needs /embeddings/models, a shared 10-second deadline and null on failure, which AiConnectionTestService.listModels cannot provide.
  private async modelsOf(id: number): Promise<string[] | null> {
    const startedAt = Date.now();
    let connection: ResolvedAiConnection;
    try {
      connection = await this.connections.resolve(id);
    } catch (error) {
      this.logFailure(id, startedAt, error, []);
      return null;
    }
    const target = aiProviderTarget(connection);
    const secrets = AiConnectionService.secretsOf(target);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), LIST_TIMEOUT_MS);
    const send: AiSend = (request: AiHttpRequest) =>
      this.http.send(request, {
        networkProfile: connection.networkProfile,
        timeoutMs: Math.min(connection.timeoutMs, LIST_TIMEOUT_MS),
        signal: deadline.signal,
      });
    try {
      const embeddings = await this.embeddingModels(target, send);
      if (embeddings?.length) return embeddings;
      const catalog = await AI_ADAPTERS[connection.apiType].listModels(target, send);
      if (!catalog.listed) return null;
      const ids = catalog.models.map((model) => model.id).filter((model) => EMBEDDING_ID.test(model));
      return ids.length ? ids : null;
    } catch (error) {
      this.logFailure(id, startedAt, error, secrets);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async embeddingModels(target: AiAdapterTarget, send: AiSend): Promise<string[] | null> {
    let response: AiHttpResponse;
    try {
      response = await send({
        method: 'GET',
        url: joinUrl(target.baseUrl, '/embeddings/models'),
        headers: bearerHeaders(target.key, target.headers),
      });
    } catch {
      // A provider with no such route may still name its embedding models in the normal list.
      return null;
    }
    if (response.status < 200 || response.status >= 300 || isWebPage(response)) return null;
    const list = parseModelList(response.text);
    return list.listed ? list.models.map((model) => model.id) : null;
  }

  private logFailure(id: number, startedAt: number, error: unknown, secrets: string[]): void {
    this.logger.warn(
      `[discover.match_models] [fail] connectionId=${id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(scrubSecrets(error instanceof Error ? error.message : String(error), secrets))}" - could not list matching models`,
    );
  }
}

/** Refuses to wait past `ms` and cancels the work, so nothing is sent or charged later. */
function within<T>(promise: Promise<T>, ms: number, work: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first, so the cancelled work's own error does not become the answer.
      reject(new AiError('provider-down', `The matching model did not answer within ${ms / 1000} seconds`));
      work.abort();
    }, ms);
  });
  return Promise.race([promise, expired]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function needsTest(saved: DiscoverTasteRanking, next: DiscoverTasteRanking): boolean {
  if (!next.enabled) return false;
  if (!saved.enabled) return true;
  return (next.connectionId !== saved.connectionId || next.model !== saved.model) && matchModelOf(next) !== null;
}

function suggestedOf(connections: DiscoverMatchModels['connections']): DiscoverMatchModels['suggested'] {
  for (const name of SUGGESTED_MODELS) {
    for (const connection of connections) {
      const model = connection.models?.find((id) => modelName(id) === name);
      if (model) return { connectionId: connection.id, model };
    }
  }
  return null;
}

function modelName(id: string): string {
  const name = id.slice(id.lastIndexOf('/') + 1);
  const suffix = name.indexOf(':');
  return (suffix === -1 ? name : name.slice(0, suffix)).toLowerCase();
}
