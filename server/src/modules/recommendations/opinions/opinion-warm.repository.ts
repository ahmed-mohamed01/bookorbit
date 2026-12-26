import { Inject, Injectable } from '@nestjs/common';
import { and, desc, gt, isNotNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import type { BuiltSection } from '../pipeline/pick-scoring';
import { discoverUserState } from '../schema/discover.schema';

/** Reads readers' saved Discover pages for the opinion warm-up. Read only. */
@Injectable()
export class OpinionWarmRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  /** The saved pages of readers who opened Discover after `viewedAfter`, most recent first. An unreadable page is skipped. */
  async savedPages(viewedAfter: Date, limit: number): Promise<BuiltSection[][]> {
    const state = discoverUserState;
    const rows = await this.db
      .select({ sections: state.sections })
      .from(state)
      .where(and(isNotNull(state.sections), gt(state.lastViewedAt, viewedAfter)))
      .orderBy(desc(state.lastViewedAt))
      .limit(limit);
    return rows.flatMap(({ sections }) => {
      try {
        const parsed: unknown = JSON.parse(sections ?? 'null');
        return Array.isArray(parsed) ? [parsed as BuiltSection[]] : [];
      } catch {
        return [];
      }
    });
  }
}
