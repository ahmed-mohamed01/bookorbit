import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { DiscoverTasteRanking } from '@bookorbit/types';

import { AiConnectionService } from '../../ai/ai-connection.service';
import { DiscoverStoreRepository } from '../discover-store.repository';

export const TASTE_SETTINGS_KEY = ['feel', 'settings', 'taste-ranking'] as const;
export const MAX_MODEL_CHARACTERS = 200;

/** The connection and model that compare books. */
export interface MatchModel {
  connectionId: number;
  model: string;
}

/** Whether picks come from the reader's tastes, and which model compares books. */
@Injectable()
export class TasteSettingsService {
  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly connections: AiConnectionService,
  ) {}

  /** A failed read answers as off. Use `read` where that would lose something. */
  get(): Promise<DiscoverTasteRanking> {
    return this.read().catch(() => readSettings(undefined));
  }

  async read(): Promise<DiscoverTasteRanking> {
    return readSettings(await this.cache.get<unknown>(...TASTE_SETTINGS_KEY));
  }

  async set(change: Partial<DiscoverTasteRanking>): Promise<DiscoverTasteRanking> {
    const saved = await this.read();
    const next = mergeSettings(saved, change);
    const usesConnection = next.connectionId;
    if (usesConnection !== null && (next.enabled || usesConnection !== saved.connectionId)) await this.checkConnection(usesConnection);
    if (next.enabled && !matchModelOf(next)) throw new BadRequestException('Choose a connection and a model before turning this on');
    await this.cache.set(...TASTE_SETTINGS_KEY, next);
    const changed = next.connectionId !== saved.connectionId || next.model !== saved.model;
    if (next.enabled !== saved.enabled || (changed && matchModelOf(next))) await this.cache.markAllDue(new Date());
    return next;
  }

  /** Null while off, whatever is chosen: everything the new engine reads or pays for passes through here. */
  async matchModel(): Promise<MatchModel | null> {
    const settings = await this.read();
    return settings.enabled ? matchModelOf(settings) : null;
  }

  private async checkConnection(id: number): Promise<void> {
    try {
      await this.connections.getRow(id);
    } catch (error) {
      if (error instanceof NotFoundException) throw new BadRequestException('This AI connection does not exist');
      throw error;
    }
  }
}

/** What a change leaves out keeps its saved value; null clears the connection or the model. */
export function mergeSettings(saved: DiscoverTasteRanking, change: Partial<DiscoverTasteRanking>): DiscoverTasteRanking {
  return {
    enabled: change.enabled ?? saved.enabled,
    connectionId: change.connectionId === undefined ? saved.connectionId : change.connectionId,
    model: change.model === undefined ? saved.model : change.model?.trim() || null,
  };
}

export function matchModelOf({ connectionId, model }: DiscoverTasteRanking): MatchModel | null {
  return connectionId !== null && model !== null ? { connectionId, model } : null;
}

function readSettings(value: unknown): DiscoverTasteRanking {
  const raw = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const connectionId = Number.isInteger(raw.connectionId) && (raw.connectionId as number) > 0 ? (raw.connectionId as number) : null;
  const text = typeof raw.model === 'string' ? raw.model.trim() : '';
  const model = text && text.length <= MAX_MODEL_CHARACTERS ? text : null;
  return { enabled: raw.enabled === true && connectionId !== null && model !== null, connectionId, model };
}
