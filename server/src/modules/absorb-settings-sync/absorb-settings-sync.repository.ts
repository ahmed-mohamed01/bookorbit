import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { UserPreferencesRepository } from '../user-preferences/user-preferences.repository';
import { selectAbsorbVersionsToDelete } from './absorb-settings-retention';
import { absorbSettingsVersions } from './schema/absorb-settings-versions.schema';

type Db = NodePgDatabase<typeof schema>;

export const ABSORB_SETTINGS_CATEGORY = 'absorb_settings';

const newestFirst = [desc(absorbSettingsVersions.createdAt), desc(absorbSettingsVersions.id)];
const purgeLock = sql`hashtext('absorb_settings_sync'), 0`;

function deviceLabel(value: unknown): string | null {
  return typeof value === 'string' ? Array.from(value.trim()).slice(0, 100).join('') || null : null;
}

@Injectable()
export class AbsorbSettingsSyncRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  saveVersion(userId: number, settings: Record<string, unknown>): Promise<{ bytes: number; pruned: number }> {
    const bytes = Buffer.byteLength(JSON.stringify(settings));
    const device = typeof settings.device === 'object' && settings.device !== null ? (settings.device as Record<string, unknown>) : null;

    return this.db.transaction(async (tx) => {
      await this.lockUserHistory(tx, userId);
      await new UserPreferencesRepository(tx).upsert(userId, ABSORB_SETTINGS_CATEGORY, settings);
      const now = new Date();
      await tx.insert(absorbSettingsVersions).values({
        userId,
        settings,
        deviceName: deviceLabel(device?.name),
        devicePlatform: deviceLabel(device?.platform),
        appVersion: typeof settings.appVersion === 'string' ? settings.appVersion : null,
        bytes,
        createdAt: now,
      });

      const versions = await tx
        .select({ id: absorbSettingsVersions.id, createdAt: absorbSettingsVersions.createdAt, bytes: absorbSettingsVersions.bytes })
        .from(absorbSettingsVersions)
        .where(eq(absorbSettingsVersions.userId, userId));
      const expired = selectAbsorbVersionsToDelete(versions, now);
      if (expired.length > 0) {
        await tx.delete(absorbSettingsVersions).where(and(eq(absorbSettingsVersions.userId, userId), inArray(absorbSettingsVersions.id, expired)));
      }
      return { bytes, pruned: expired.length };
    });
  }

  listVersions(userId: number) {
    const { id, createdAt, deviceName, devicePlatform, appVersion, bytes } = absorbSettingsVersions;
    return this.db
      .select({ id, createdAt, deviceName, devicePlatform, appVersion, bytes })
      .from(absorbSettingsVersions)
      .where(eq(absorbSettingsVersions.userId, userId))
      .orderBy(...newestFirst);
  }

  async findVersion(userId: number, id: number) {
    const [row] = await this.db
      .select({ settings: absorbSettingsVersions.settings, createdAt: absorbSettingsVersions.createdAt })
      .from(absorbSettingsVersions)
      .where(and(eq(absorbSettingsVersions.userId, userId), eq(absorbSettingsVersions.id, id)));
    return row;
  }

  /**
   * The last stored version mirrors the latest copy devices sync from, so it is never deleted on its own.
   * Found by ID, not time: uploads are serialized per user, and the clock can step back between two.
   */
  deleteVersion(userId: number, id: number): Promise<'deleted' | 'latest' | 'missing'> {
    return this.db.transaction(async (tx) => {
      await this.lockUserHistory(tx, userId);
      const [newest] = await tx
        .select({ id: absorbSettingsVersions.id })
        .from(absorbSettingsVersions)
        .where(eq(absorbSettingsVersions.userId, userId))
        .orderBy(desc(absorbSettingsVersions.id))
        .limit(1);
      if (newest?.id === id) return 'latest';
      const result = await tx.delete(absorbSettingsVersions).where(and(eq(absorbSettingsVersions.userId, userId), eq(absorbSettingsVersions.id, id)));
      return result.rowCount ? 'deleted' : 'missing';
    });
  }

  listStored() {
    const { userPreferences, users } = schema;
    const history = this.db
      .select({
        versions: sql<number>`count(*) over ()::int`.as('versions'),
        totalBytes: sql<number>`sum(${absorbSettingsVersions.bytes}) over ()::int`.as('total_bytes'),
        lastDevice: absorbSettingsVersions.deviceName,
      })
      .from(absorbSettingsVersions)
      .where(eq(absorbSettingsVersions.userId, userPreferences.userId))
      .orderBy(...newestFirst)
      .limit(1)
      .as('history');

    return this.db
      .select({
        userId: users.id,
        username: users.username,
        name: users.name,
        updatedAt: userPreferences.updatedAt,
        bytes: sql<number>`octet_length(${userPreferences.data}::text)::int`,
        versions: sql<number>`coalesce(${history.versions}, 0)`,
        totalBytes: sql<number>`coalesce(${history.totalBytes}, 0)`,
        lastDevice: history.lastDevice,
      })
      .from(userPreferences)
      .innerJoin(users, eq(users.id, userPreferences.userId))
      .leftJoinLateral(history, sql`true`)
      .where(eq(userPreferences.category, ABSORB_SETTINGS_CATEGORY))
      .orderBy(desc(userPreferences.updatedAt));
  }

  deleteAll(): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${purgeLock})`);
      await tx.delete(absorbSettingsVersions);
      const result = await tx.delete(schema.userPreferences).where(eq(schema.userPreferences.category, ABSORB_SETTINGS_CATEGORY));
      return result.rowCount ?? 0;
    });
  }

  deleteForUser(userId: number): Promise<number> {
    return this.db.transaction(async (tx) => {
      await this.lockUserHistory(tx, userId);
      await tx.delete(absorbSettingsVersions).where(eq(absorbSettingsVersions.userId, userId));
      const result = await tx
        .delete(schema.userPreferences)
        .where(and(eq(schema.userPreferences.userId, userId), eq(schema.userPreferences.category, ABSORB_SETTINGS_CATEGORY)));
      return result.rowCount ?? 0;
    });
  }

  private async lockUserHistory(tx: Pick<Db, 'execute' | 'select'>, userId: number): Promise<void> {
    // The shared lock lets different users write in parallel while a global purge takes the exclusive lock.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${purgeLock})`);
    await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId)).for('no key update');
  }
}
