import { ConflictException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { AbsorbSettingsSyncAdminState, AbsorbSettingsSyncDocument, AbsorbSettingsSyncVersionList } from '@bookorbit/types';
import { DrizzleQueryError } from 'drizzle-orm';

import type { RequestUser } from '../../common/types/request-user';
import { postgresErrorCode } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { UserPreferencesRepository } from '../user-preferences/user-preferences.repository';
import { ABSORB_SETTINGS_CATEGORY, AbsorbSettingsSyncRepository } from './absorb-settings-sync.repository';

export const ABSORB_SETTINGS_SYNC_ENABLED_KEY = 'fork_absorb_settings_sync_enabled';
export const ABSORB_SETTINGS_SYNC_DISABLED_CODE = 'ABSORB_SETTINGS_SYNC_DISABLED';

/** The id column is a 32-bit integer; a larger value would fail the query. */
function isVersionId(id: number): boolean {
  return id > 0 && id <= 2_147_483_647;
}

/** One JSON settings blob per user for the Absorb app, kept in `user_preferences` under its own category. */
@Injectable()
export class AbsorbSettingsSyncService {
  private readonly logger = new Logger(AbsorbSettingsSyncService.name);

  constructor(
    private readonly appSettings: AppSettingsService,
    private readonly preferences: UserPreferencesRepository,
    private readonly repository: AbsorbSettingsSyncRepository,
  ) {}

  async isEnabled(): Promise<boolean> {
    return (await this.appSettings.getValue(ABSORB_SETTINGS_SYNC_ENABLED_KEY)) === 'true';
  }

  async get(userId: number): Promise<AbsorbSettingsSyncDocument> {
    await this.assertEnabled();
    const row = await this.preferences.findByCategory(userId, ABSORB_SETTINGS_CATEGORY);
    if (!row) throw new NotFoundException('No Lectern settings are stored for this user');
    return { settings: row.data as Record<string, unknown>, updatedAt: row.updatedAt.toISOString() };
  }

  async put(userId: number, settings: Record<string, unknown>): Promise<void> {
    await this.assertEnabled();
    await this.logged('absorb_settings_sync.put', `userId=${userId}`, async () => {
      const { bytes, pruned } = await this.repository.saveVersion(userId, settings);
      return `bytes=${bytes} pruned=${pruned}`;
    });
  }

  async listVersions(userId: number): Promise<AbsorbSettingsSyncVersionList> {
    await this.assertEnabled();
    const rows = await this.repository.listVersions(userId);
    return { versions: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })) };
  }

  async getVersion(userId: number, id: number): Promise<AbsorbSettingsSyncDocument> {
    await this.assertEnabled();
    const row = isVersionId(id) ? await this.repository.findVersion(userId, id) : undefined;
    if (!row) throw new NotFoundException('No such Lectern settings version');
    return { settings: row.settings, updatedAt: row.createdAt.toISOString() };
  }

  async deleteVersion(userId: number, id: number): Promise<void> {
    await this.assertEnabled();
    let outcome = 'missing' as Awaited<ReturnType<AbsorbSettingsSyncRepository['deleteVersion']>>;
    if (isVersionId(id)) {
      await this.logged('absorb_settings_sync.delete_version', `userId=${userId} versionId=${id}`, async () => {
        outcome = await this.repository.deleteVersion(userId, id);
        return `outcome=${outcome}`;
      });
    }
    if (outcome === 'latest') throw new ConflictException('The latest Lectern settings copy cannot be deleted');
    if (outcome === 'missing') throw new NotFoundException('No such Lectern settings version');
  }

  async getAdminState(): Promise<AbsorbSettingsSyncAdminState> {
    const [enabled, rows] = await Promise.all([this.isEnabled(), this.repository.listStored()]);
    return { enabled, users: rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })) };
  }

  async setEnabled(user: RequestUser, enabled: boolean): Promise<AbsorbSettingsSyncAdminState> {
    await this.logged('absorb_settings_sync.set_enabled', `actorId=${user.id} enabled=${enabled}`, async () => {
      await this.appSettings.setValue(ABSORB_SETTINGS_SYNC_ENABLED_KEY, enabled ? 'true' : 'false');
      return `enabled=${enabled}`;
    });
    return this.getAdminState();
  }

  async purgeUser(user: RequestUser, userId: number): Promise<void> {
    await this.logged('absorb_settings_sync.purge_user', `actorId=${user.id} userId=${userId}`, async () => {
      const deleted = await this.repository.deleteForUser(userId);
      return `deleted=${deleted}`;
    });
  }

  async purgeAll(user: RequestUser): Promise<{ deleted: number }> {
    let deleted = 0;
    await this.logged('absorb_settings_sync.purge_all', `actorId=${user.id}`, async () => {
      deleted = await this.repository.deleteAll();
      return `deleted=${deleted}`;
    });
    return { deleted };
  }

  private async assertEnabled(): Promise<void> {
    if (await this.isEnabled()) return;
    throw new ForbiddenException({ message: 'Lectern settings sync is turned off on this server', errorCode: ABSORB_SETTINGS_SYNC_DISABLED_CODE });
  }

  private async logged(event: string, ids: string, run: () => Promise<string>): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] ${ids} - started`);
    try {
      const outcome = await run();
      this.logger.log(`[${event}] [end] ${ids} durationMs=${Date.now() - startedAt} ${outcome} - completed`);
    } catch (error) {
      const message =
        error instanceof DrizzleQueryError
          ? `Database query failed (SQLSTATE ${postgresErrorCode(error) ?? 'unknown'})`
          : error instanceof Error
            ? error.message
            : String(error);
      const errorClass = error instanceof Error ? error.constructor.name : typeof error;
      this.logger.error(
        `[${event}] [fail] ${ids} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - failed`,
      );
      // Drizzle includes bound settings values in its error, which the global exception filter logs.
      throw error instanceof DrizzleQueryError ? new InternalServerErrorException() : error;
    }
  }
}
