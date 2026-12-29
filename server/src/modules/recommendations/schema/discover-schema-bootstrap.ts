import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'drizzle-orm';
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
      const missing = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bookorbit.discover.schema'))`);
        const tables = await findMissingTables(tx, [
          'discover_provider_cache',
          'discover_user_state',
          'discover_dismissals',
          'discover_browse_settings',
          'discover_awards',
          'discover_award_years',
          'discover_lists',
          'discover_list_budget',
          'discover_reddit_reads',
          'discover_tier_import',
          'discover_tier_series',
          'discover_tier_ratings',
          'discover_exposures',
          'discover_likes',
          'discover_latest_seen',
          'discover_latest_state',
          'discover_latest_opens',
          'discover_saved_books',
          'discover_saved_lists',
          'discover_tastes',
          'discover_my_review_settings',
          'discover_my_reviews',
        ]);
        await applySchemaStatements(tx, splitSchemaStatements(DISCOVER_SCHEMA_SQL));
        return tables;
      });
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
