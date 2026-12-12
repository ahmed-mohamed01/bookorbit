import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { applySchemaStatements, findMissingTables, splitSchemaStatements } from '../../../common/utils/schema-bootstrap.utils';
import { DB } from '../../../db';
import { DISCOVER_SCHEMA_SQL } from './discover-schema';

@Injectable()
export class DiscoverSchemaBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(DiscoverSchemaBootstrap.name);

  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async onApplicationBootstrap(): Promise<void> {
    const startedAt = Date.now();
    try {
      const missing = await findMissingTables(this.db, ['discover_provider_cache', 'discover_user_state', 'discover_dismissals', 'discover_awards']);
      await applySchemaStatements(this.db, splitSchemaStatements(DISCOVER_SCHEMA_SQL));
      if (missing.length) {
        this.logger.log(
          `[discover.schema_bootstrap] [end] durationMs=${Date.now() - startedAt} tablesCreated=${missing.length} - schema bootstrap completed`,
        );
      }
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `[discover.schema_bootstrap] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - schema bootstrap failed`,
      );
      throw error;
    }
  }
}
