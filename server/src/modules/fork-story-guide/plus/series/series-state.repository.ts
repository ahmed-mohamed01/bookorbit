import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { gunzipSync } from 'node:zlib';
import { STORY_GUIDE_FEATURE } from '@bookorbit/types';
import { applySchemaStatements, splitSchemaStatements } from '../../../../common/utils/schema-bootstrap.utils';
import { DB } from '../../../../db';
import * as schema from '../../../../db/schema';
import { aiArtifacts, aiJobSteps, bookMetadata } from '../../../../db/schema';
import type { ClosingState, MainVolume } from './series-state';

export const MAX_CLOSING_BYTES = 8 * 1024 * 1024;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS fork_story_guide_series_state (
  subject_key varchar(128) PRIMARY KEY,
  artifact_sha256 varchar(64) NOT NULL,
  series_id integer NOT NULL,
  position numeric NOT NULL,
  role varchar(4) NOT NULL CHECK (role IN ('main', 'side')),
  prev_subject_key varchar(128),
  closing bytea NOT NULL,
  size integer NOT NULL CHECK (size > 0 AND size <= 8388608),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fork_story_guide_series_state ADD COLUMN IF NOT EXISTS lineage text[];
CREATE INDEX IF NOT EXISTS fork_story_guide_series_state_order_idx
  ON fork_story_guide_series_state (series_id, position DESC, subject_key) WHERE role = 'main';
`;

export interface StoredClosing {
  lineage: string[];
  volume: MainVolume;
  size: number;
  compressed: string;
}

@Injectable()
export class SeriesStateRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase<typeof schema>) {}

  bootstrap(): Promise<void> {
    return applySchemaStatements(this.db, splitSchemaStatements(SCHEMA));
  }

  async volume(bookId: number) {
    const [row] = await this.db
      .select({ seriesId: bookMetadata.seriesId, seriesIndex: bookMetadata.seriesIndex, seriesUnit: bookMetadata.seriesUnit })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId));
    return row;
  }

  async unpublishedJobs(seriesId: number): Promise<string[]> {
    const { rows } = await this.db.execute<{ job_id: string }>(sql`
      SELECT a.job_id
      FROM ai_artifacts a
      JOIN ai_jobs j ON j.id = a.job_id AND j.status = 'completed'
      WHERE a.feature = ${STORY_GUIDE_FEATURE}
        AND EXISTS (
          SELECT 1 FROM book_file_texts ft
          JOIN book_files f ON f.id = ft.file_id
          JOIN book_metadata m ON m.book_id = f.book_id
          WHERE ft.text_key = a.subject_key AND m.series_id = ${seriesId}
        )
        AND EXISTS (
          SELECT 1 FROM ai_job_steps s
          WHERE s.job_id = a.job_id AND s.feature = a.feature AND s.subject_key = a.subject_key
            AND s.step = 'closing' AND s.unit = 'book'
        )
        AND NOT EXISTS (
          SELECT 1 FROM fork_story_guide_series_state ss
          WHERE ss.subject_key = a.subject_key AND ss.artifact_sha256 = a.sha256
        )
      ORDER BY a.built_at DESC, a.subject_key
      LIMIT 20
    `);
    return rows.map(({ job_id }) => job_id);
  }

  async nearest(
    seriesId: number,
    position: number,
    subjectKey: string,
  ): Promise<{ subjectKey: string; state: ClosingState; indexClash: boolean } | undefined> {
    const { rows } = await this.db.execute<{ subject_key: string; closing: Buffer; index_clash: boolean }>(sql`
      SELECT ss.subject_key, ss.closing, count(*) OVER (PARTITION BY ss.position) > 1 AS index_clash
      FROM fork_story_guide_series_state ss
      JOIN ai_artifacts a ON a.feature = ${STORY_GUIDE_FEATURE} AND a.subject_key = ss.subject_key AND a.sha256 = ss.artifact_sha256
      JOIN LATERAL (
        SELECT m.book_id FROM book_file_texts ft
        JOIN book_files f ON f.id = ft.file_id
        JOIN book_metadata m ON m.book_id = f.book_id
        WHERE ft.text_key = ss.subject_key AND m.series_id = ss.series_id
          AND (m.series_unit IS NULL OR m.series_unit = 'volume')
          AND CASE WHEN m.series_index ~ '^[0-9]+(\\.0+)?$' THEN m.series_index::numeric = ss.position ELSE false END
        ORDER BY m.book_id
        LIMIT 1
      ) b ON true
      WHERE ss.series_id = ${seriesId} AND ss.position < ${position} AND ss.role = 'main' AND ss.subject_key <> ${subjectKey}
      AND ((ss.lineage IS NULL AND ss.prev_subject_key IS NULL) OR NOT (${subjectKey} = ANY(ss.lineage)))
      ORDER BY ss.position DESC, b.book_id, ss.subject_key
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return undefined;
    const state = JSON.parse(gunzipSync(row.closing, { maxOutputLength: MAX_CLOSING_BYTES }).toString('utf8')) as ClosingState;
    if (state.v !== 1) return undefined;
    state.lineage ??= [row.subject_key];
    return { subjectKey: row.subject_key, state, indexClash: row.index_clash };
  }

  async publish(feature: string, jobId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [artifact] = await tx
        .select({ subjectKey: aiArtifacts.subjectKey, sha256: aiArtifacts.sha256 })
        .from(aiArtifacts)
        .where(and(eq(aiArtifacts.feature, feature), eq(aiArtifacts.jobId, jobId)))
        .limit(1)
        .for('update');
      if (!artifact) return false;
      const [step] = await tx
        .select({ result: aiJobSteps.result })
        .from(aiJobSteps)
        .where(
          and(
            eq(aiJobSteps.feature, feature),
            eq(aiJobSteps.subjectKey, artifact.subjectKey),
            eq(aiJobSteps.jobId, jobId),
            eq(aiJobSteps.step, 'closing'),
            eq(aiJobSteps.unit, 'book'),
          ),
        )
        .limit(1);
      const result = step?.result as StoredClosing | undefined;
      if (!result?.compressed || !result.lineage?.includes(artifact.subjectKey)) return false;
      const { volume, compressed, size, lineage } = result;
      const closing = Buffer.from(compressed, 'base64');
      await tx.execute(sql`
        INSERT INTO fork_story_guide_series_state (subject_key, artifact_sha256, series_id, position, role, prev_subject_key, closing, size, lineage)
        VALUES (${artifact.subjectKey}, ${artifact.sha256}, ${volume.seriesId}, ${volume.position}, ${volume.role}, ${volume.prev}, ${closing}, ${size}, ${sql.param(lineage)})
        ON CONFLICT (subject_key) DO UPDATE SET
          artifact_sha256 = excluded.artifact_sha256, series_id = excluded.series_id, position = excluded.position,
          role = excluded.role, prev_subject_key = excluded.prev_subject_key, closing = excluded.closing,
          size = excluded.size, lineage = excluded.lineage, created_at = now()
      `);
      return true;
    });
  }
}
