import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { applySchemaStatements, findMissingTables, splitSchemaStatements } from '../../common/utils/schema-bootstrap.utils';
import { DB } from '../../db';
import { ABSORB_SETTINGS_VERSIONS_SCHEMA_SQL } from './schema/absorb-settings-versions-schema';

@Injectable()
export class AbsorbSettingsSyncSchemaBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AbsorbSettingsSyncSchemaBootstrapService.name);

  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async onApplicationBootstrap(): Promise<void> {
    const startedAt = Date.now();
    try {
      const missing = await findMissingTables(this.db, ['absorb_settings_versions']);
      await applySchemaStatements(this.db, splitSchemaStatements(ABSORB_SETTINGS_VERSIONS_SCHEMA_SQL));
      if (missing.length > 0) {
        this.logger.log(
          `[absorb_settings_sync.schema_bootstrap] [end] durationMs=${Date.now() - startedAt} tablesCreated=${missing.length} - schema bootstrap completed`,
        );
      }
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `[absorb_settings_sync.schema_bootstrap] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - schema bootstrap failed`,
      );
      throw error;
    }
  }
}
