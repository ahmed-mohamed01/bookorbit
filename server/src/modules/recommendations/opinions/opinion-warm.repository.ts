import type { DiscoverItem, DiscoverSectionKind } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, gt, isNotNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverUserState } from '../schema/discover.schema';

interface SavedOpinionSection {
  kind: DiscoverSectionKind;
  items: Pick<DiscoverItem, 'title' | 'authors' | 'audibleId'>[];
}

/** Reads readers' saved Discover pages for the opinion warm-up. Read only. */
@Injectable()
export class OpinionWarmRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  /** The saved pages of readers who opened Discover after `viewedAfter`, most recent first. An unreadable page is skipped. */
  async savedPages(viewedAfter: Date, limit: number): Promise<SavedOpinionSection[][]> {
    const state = discoverUserState;
    const page = sql`case when pg_input_is_valid(${state.sections}, 'jsonb') then ${state.sections}::jsonb end`;
    const rows = await this.db
      .select({
        sections: sql<SavedOpinionSection[] | null>`(
          select case when jsonb_typeof(page) = 'array' then (
            select coalesce(jsonb_agg(jsonb_build_object(
              'kind', section->'kind',
              'items', (
                select coalesce(jsonb_agg(jsonb_build_object(
                  'title', item->'title', 'authors', item->'authors', 'audibleId', item->'audibleId'
                ) order by item_position), '[]'::jsonb)
                from jsonb_array_elements(case when jsonb_typeof(section->'items') = 'array' then section->'items' end)
                  with ordinality as saved_item(item, item_position)
              )
            ) order by section_position), '[]'::jsonb)
            from jsonb_array_elements(page) with ordinality as saved_section(section, section_position)
          ) end
          from (select ${page} as page) parsed
        )`,
      })
      .from(state)
      .where(and(isNotNull(state.sections), gt(state.lastViewedAt, viewedAfter)))
      .orderBy(desc(state.lastViewedAt))
      .limit(limit);
    return rows.flatMap(({ sections }) => (sections === null ? [] : [sections]));
  }
}
