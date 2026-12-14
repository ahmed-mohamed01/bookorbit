import type { DiscoverBrowseSettings } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverBrowseSettings } from '../schema/discover.schema';
import { normalizeSettings, type RawBrowseSettings } from './browse-settings';

@Injectable()
export class BrowseSettingsRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async get(userId: number): Promise<DiscoverBrowseSettings> {
    const { sourcesOff, awardsOff, pageSize, libraryId } = discoverBrowseSettings;
    const [row] = await this.db
      .select({ sourcesOff, awardsOff, pageSize, libraryId })
      .from(discoverBrowseSettings)
      .where(eq(discoverBrowseSettings.userId, userId));
    return normalizeSettings(row ?? null);
  }

  async save(userId: number, settings: RawBrowseSettings): Promise<DiscoverBrowseSettings> {
    const normalized = normalizeSettings(settings);
    const values = { ...normalized, updatedAt: new Date() };
    await this.db
      .insert(discoverBrowseSettings)
      .values({ userId, ...values })
      .onConflictDoUpdate({
        target: discoverBrowseSettings.userId,
        set: values,
      });
    return normalized;
  }
}
