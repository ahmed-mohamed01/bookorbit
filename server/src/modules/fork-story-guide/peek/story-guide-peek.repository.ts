import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import * as schema from '../../../db/schema';

export interface PeekFileRow {
  fileId: number;
  bookId: number;
  format: string | null;
}

@Injectable()
export class StoryGuidePeekRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  /**
   * Content files whose text built series position `position` in the lineage of the guide built from
   * `fileId`'s text, so the earlier book's anchors index the same sections. Lowest book first, as the
   * series seed picks it.
   */
  async lineageFiles(fileId: number, position: number): Promise<PeekFileRow[]> {
    const { rows } = await this.db.execute<{ file_id: number; book_id: number; format: string | null }>(sql`
      SELECT f.id AS file_id, f.book_id, f.format
      FROM book_file_texts cur
      JOIN fork_story_guide_series_state me ON me.subject_key = cur.text_key
      JOIN fork_story_guide_series_state ss ON ss.subject_key = ANY(me.lineage) AND ss.position = ${position} AND ss.series_id = me.series_id
      JOIN book_file_texts ft ON ft.text_key = ss.subject_key AND ft.outcome = 'ready'
      JOIN book_files f ON f.id = ft.file_id AND f.role = 'content'
      WHERE cur.file_id = ${fileId}
      ORDER BY f.book_id, f.id
      LIMIT 10
    `);
    return rows.map((row) => ({ fileId: row.file_id, bookId: row.book_id, format: row.format }));
  }
}
