import { queueNeighbour, type QueueDirection, type QueueDropOutcome } from '../../common/utils/fork-queue-reorder.utils';
import type { EditionSyncProvenance, JobReorderRequest } from '@bookorbit/types';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIO_FORMAT_LIST,
  EDITION_SYNC_BOOK_LIST_PAGE_SIZE,
  type EditionSyncBookListFilter,
  EDITION_SYNC_DEFAULT_CRON,
  EDITION_SYNC_DEFAULT_RUN_HOURS,
  Permission,
  READ_ALOUD_MAX_AUDIO_FILES,
  type EditionSyncFilesChangedMode,
  type EditionSyncBookSyncMode,
  type EditionSyncInvalidatedReason,
  type EditionSyncOverride,
  type EditionSyncRunStopReason,
  type EditionSyncRunTrigger,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { escapeLikePattern } from '../../common/utils/accent-insensitive-search.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { applySchemaStatements, findMissingTables } from '../../common/utils/schema-bootstrap.utils';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  editionSyncBookIndex,
  editionSyncBookOverrides,
  editionSyncRuns,
  editionSyncSettings,
  editionSyncUserSettings,
  type EditionSyncBookIndexRow,
  type EditionSyncRunRow,
  type EditionSyncSettingsRow,
  type EditionSyncUserSettingsRow,
  type NewEditionSyncBookIndexRow,
} from './schema/edition-sync.schema';
import type {
  EditionSyncBookFileRef,
  EditionSyncBookListRow,
  EditionSyncBookListSettings,
  EditionSyncEligibility,
  EditionSyncIndexSource,
} from './edition-sync.types';

import type { ReadAloudSyncDefault } from '../book/fork-read-aloud-sync-default';
import { EDITION_SYNC_FILE_CHANGE_REASONS, EDITION_SYNC_FILES_SETTLE_MS } from './edition-sync.constants';
import type { ProvenReadAloudFile } from './edition-sync-read-aloud-hashes';

type Db = NodePgDatabase<typeof schema>;
type QueueDb = Pick<Db, 'execute' | 'insert'>;
type OverrideDb = Pick<Db, 'delete' | 'insert'>;
type QueueClaimOptions = { pinnedOnly: boolean; excludeBookIds?: readonly number[] };

const RECENT_THROUGHPUT_RUNS = 10;
/** The server switch is read on every tick, run step and resolver lookup; admin updates drop the cache. */
const SERVER_ENABLED_CACHE_MS = 5_000;
const AUDIO_FORMATS_SQL = sql.join(
  AUDIO_FORMAT_LIST.map((format) => sql`${format}`),
  sql`, `,
);

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}

/**
 * Users whose edition sync is effectively on: active, permitted (or superuser), enabled. The server
 * switch is deliberately not part of it: it pauses indexing but does not make indexes unused.
 */
function wantingUsersCte(excludeUserId?: number): SQL {
  return sql`wanting AS (
  SELECT u.id, u.is_superuser, COALESCE(s.book_sync_mode, 'all_eligible') AS book_sync_mode
  FROM users u
  LEFT JOIN edition_sync_user_settings s ON s.user_id = u.id
  WHERE COALESCE(s.enabled, true)
    AND u.active${excludeUserId === undefined ? sql`` : sql` AND u.id <> ${excludeUserId}`}
    AND (u.is_superuser OR EXISTS (
      SELECT 1 FROM user_permissions p WHERE p.user_id = u.id AND p.permission_name = ${Permission.EditionSync}
    ))
)`;
}

export const WANTING_USERS_CTE = wantingUsersCte();

/** Some wanting user with access to the book's library has it in effective scope. `b` is the book alias. */
export const WANTED_SQL = sql`EXISTS (
  SELECT 1 FROM wanting w
  LEFT JOIN edition_sync_book_overrides o ON o.user_id = w.id AND o.book_id = b.id
  WHERE (w.is_superuser OR EXISTS (SELECT 1 FROM user_library_access a WHERE a.user_id = w.id AND a.library_id = b.library_id))
    AND (o.sync_override = 'included' OR (o.sync_override IS NULL AND w.book_sync_mode = 'all_eligible'))
)`;

const BOOK_PRESENT_SQL = sql`b.status = 'present'
  AND l.organization_mode <> 'book_per_file'
  AND (jsonb_array_length(l.allowed_formats) = 0
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(l.allowed_formats) af WHERE lower(trim(af)) = 'epub'))`;

const BOOK_PLACEMENT_SQL = sql`${BOOK_PRESENT_SQL} AND NOT l.read_only`;

/**
 * One book record with a plain EPUB and an audiobook that upstream's read-aloud could process, and no
 * read-along EPUB edition yet. `b` is the book alias, `l` its library. Per-book form, for single
 * books and the small pinned set.
 */
const ELIGIBLE_FILES_SQL = sql`EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format = 'epub' AND NOT f.media_overlay_available)
  AND NOT EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format = 'epub' AND f.media_overlay_available)
  AND EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format IN (${AUDIO_FORMATS_SQL}))
  AND NOT EXISTS (
    SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format IN (${AUDIO_FORMATS_SQL})
    OFFSET ${READ_ALOUD_MAX_AUDIO_FILES} LIMIT 1
  )`;

export const ELIGIBLE_SQL = sql`${BOOK_PLACEMENT_SQL} AND ${ELIGIBLE_FILES_SQL}`;

/**
 * Set form of the file half of ELIGIBLE_SQL for whole-queue queries: one grouped pass over content
 * files. The per-book NOT EXISTS otherwise plans as a nested anti join that grows with the library.
 */
const ELIGIBLE_FILES_CTE = sql`eligible_files AS (
  SELECT f.book_id
  FROM book_files f
  WHERE f.role = 'content' AND (f.format = 'epub' OR f.format IN (${AUDIO_FORMATS_SQL}))
  GROUP BY f.book_id
  HAVING bool_or(f.format = 'epub' AND NOT f.media_overlay_available)
    AND NOT bool_or(f.format = 'epub' AND f.media_overlay_available)
    AND count(*) FILTER (WHERE f.format IN (${AUDIO_FORMATS_SQL})) BETWEEN 1 AND ${READ_ALOUD_MAX_AUDIO_FILES}
)`;

/** No row, a stale row, or a failed row someone asked to retry. `i` is the (left-joined) index row. */
export const QUEUEABLE_ROW_SQL = sql`(i.book_id IS NULL OR i.status = 'stale' OR (i.status = 'failed' AND i.retry_requested))`;

/** Pinned first (oldest pin first), then books a wanting user is reading, then newest added. */
export const QUEUE_ORDER_SQL = sql`(i.pinned_at IS NOT NULL) DESC,
  i.pinned_at ASC NULLS LAST,
  CASE WHEN i.pinned_at IS NOT NULL THEN b.id END DESC,
  EXISTS (
    SELECT 1 FROM user_book_status r JOIN wanting rw ON rw.id = r.user_id
    WHERE r.book_id = b.id AND r.status IN ('reading', 'rereading')
  ) DESC,
  b.added_at DESC,
  b.id DESC`;

/** CTEs and FROM clause of a whole-queue query; `b`, `l` and `i` are in scope for the WHERE. */
export function queueQuery(select: SQL, extraWhere?: SQL): SQL {
  return sql`WITH ${WANTING_USERS_CTE}, ${ELIGIBLE_FILES_CTE}
    SELECT ${select}
    FROM eligible_files ef
    JOIN books b ON b.id = ef.book_id
    JOIN libraries l ON l.id = b.library_id
    LEFT JOIN edition_sync_book_index i ON i.book_id = b.id
    WHERE ${QUEUEABLE_ROW_SQL} AND ${BOOK_PLACEMENT_SQL} AND ${WANTED_SQL}${extraWhere ? sql` AND ${extraWhere}` : sql``}`;
}

const QUEUE_LOCK = sql`SELECT pg_advisory_xact_lock(1651470180, 3)`;

const FILE_CHANGE_REASONS_SQL = sql.join(
  EDITION_SYNC_FILE_CHANGE_REASONS.map((reason) => sql`${reason}`),
  sql`, `,
);
export const SETTLED_PIN_SQL = sql`(i.pinned_at IS NULL OR i.retry_requested OR i.invalidated_reason IS NULL OR i.invalidated_reason NOT IN (${FILE_CHANGE_REASONS_SQL}) OR i.files_changed_at IS NULL OR i.files_changed_at <= now() - (${EDITION_SYNC_FILES_SETTLE_MS} * interval '1 millisecond'))`;

/** Index statuses behind each books-list filter; `all` has none. Drives both the page filter and the counts. */
const LIST_FILTER_STATUSES: Record<Exclude<EditionSyncBookListFilter, 'all'>, readonly string[]> = {
  problems: ['failed'],
  queued: ['queued', 'stale', 'running'],
  synced: ['ready'],
  off: ['off'],
};

function statusIn(statuses: readonly string[]): SQL {
  return sql`status IN (${sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  )})`;
}

function listFilterPredicate(filter: EditionSyncBookListFilter): SQL {
  return filter === 'all' ? sql`true` : statusIn(LIST_FILTER_STATUSES[filter]);
}

/** Limits `b` to the requester's visible libraries; null adds no filter and an empty list matches nothing. */
export function libraryFilterSql(libraryIds: readonly number[] | null): SQL {
  if (libraryIds === null) return sql``;
  if (libraryIds.length === 0) return sql`AND false`;
  return sql`AND b.library_id IN (${sql.join(
    libraryIds.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}

const LIST_FILTER_COUNTS_SQL = sql.join(
  [
    sql`count(*)::int AS "all"`,
    ...Object.entries(LIST_FILTER_STATUSES).map(
      ([filter, statuses]) => sql`count(*) FILTER (WHERE ${statusIn(statuses)})::int AS ${sql.identifier(filter)}`,
    ),
  ],
  sql`, `,
);

const FILE_REF_COLUMNS = {
  id: schema.bookFiles.id,
  bookId: schema.bookFiles.bookId,
  absolutePath: schema.bookFiles.absolutePath,
  format: schema.bookFiles.format,
  role: schema.bookFiles.role,
  sizeBytes: schema.bookFiles.sizeBytes,
  fileHash: schema.bookFiles.fileHash,
  mtime: schema.bookFiles.mtime,
  durationSeconds: schema.bookFiles.durationSeconds,
  mediaOverlayAvailable: schema.bookFiles.mediaOverlayAvailable,
};

/**
 * All SQL for the edition-sync fork tables, plus the read-only queries over upstream tables the
 * queue needs (eligibility, wanted, reading-first order) and a read-only peek at `read_aloud_jobs`.
 */
@Injectable()
export class EditionSyncRepository implements ReadAloudSyncDefault {
  private serverEnabledCache: { value: boolean; expiresAt: number } | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** `libraryIds` is the requester's visible library list from `LibraryScopeService`; null means every library. */
  async listBooks(
    user: RequestUser,
    libraryIds: readonly number[] | null,
    settings: EditionSyncBookListSettings,
    filter: EditionSyncBookListFilter,
    q: string | undefined,
    page: number,
  ) {
    const base = this.listScope(user, libraryIds, settings, q);
    const positioned =
      filter === 'queued' || filter === 'all'
        ? sql`queue_positions AS MATERIALIZED (${queueQuery(sql`b.id, row_number() OVER (ORDER BY ${QUEUE_ORDER_SQL})::int AS position`)}), positioned AS (
            SELECT s.*, CASE WHEN s.status IN ('queued', 'stale') THEN qp.position END AS queue_position
            FROM states s LEFT JOIN queue_positions qp ON qp.id = s.id
          )`
        : sql`positioned AS (SELECT s.*, NULL::int AS queue_position FROM states s)`;
    const order =
      filter === 'queued' ? sql`(s.status = 'running') DESC, s.queue_position ASC NULLS LAST, lower(s.title), s.id` : sql`lower(s.title), s.id`;
    const [items, counts] = await Promise.all([
      this.db.execute<EditionSyncBookListRow>(sql`${base}, ${positioned}, page AS (
        SELECT s.* FROM positioned s WHERE ${listFilterPredicate(filter)} ORDER BY ${order}
        LIMIT ${EDITION_SYNC_BOOK_LIST_PAGE_SIZE} OFFSET ${(page - 1) * EDITION_SYNC_BOOK_LIST_PAGE_SIZE}
      ) SELECT s.id AS "bookId", s.title, s.enabled AS "syncEnabled", s.sync_override AS "syncOverride", s.status,
        CASE WHEN s.status = 'running' THEN i.stage END AS stage,
        CASE WHEN s.status = 'running' THEN COALESCE(i.progress, 0) END AS progress,
        i.indexed_at AS "indexedAt", i.last_error AS error,
        i.error_code AS "errorCode", COALESCE(i.attempt_count, 0) AS "attemptCount", i.last_attempt_at AS "lastAttemptAt",
        CASE WHEN s.status IN ('queued', 'stale') THEN i.invalidated_reason END AS "invalidatedReason",
        s.queue_position AS "queuePosition",
        CASE WHEN s.status = 'ready' THEN i.worker_version END AS "workerVersion",
        CASE WHEN s.status = 'ready' THEN i.index_bytes::float8 END AS "indexBytes",
        CASE WHEN s.status = 'ready' THEN (i.report->'totals'->>'sentences')::int END AS sentences,
        CASE WHEN s.status = 'ready' THEN (i.report->'totals'->>'matchedSentences')::int END AS "matchedSentences",
        ARRAY(SELECT f.format FROM book_files f WHERE f.book_id = s.id AND f.role = 'content'
          GROUP BY f.format ORDER BY bool_or(f.id = b.primary_file_id) DESC,
          min(CASE WHEN f.format IN (${AUDIO_FORMATS_SQL}) THEN 0 WHEN f.format = 'epub' THEN 1 ELSE 2 END), f.format) AS formats
      FROM page s JOIN books b ON b.id = s.id
      LEFT JOIN edition_sync_book_index i ON i.book_id = s.id
      ORDER BY ${order}`),
      this.db.execute<Record<EditionSyncBookListFilter, number>>(sql`${base} SELECT ${LIST_FILTER_COUNTS_SQL} FROM states`),
    ]);
    return {
      items: rowsOf<EditionSyncBookListRow>(items),
      counts: rowsOf<Record<EditionSyncBookListFilter, number>>(counts)[0],
    };
  }

  private listScope(user: RequestUser, libraryIds: readonly number[] | null, settings: EditionSyncBookListSettings, q?: string): SQL {
    const contentFilterClauses = !user.isSuperuser && user.contentFilters ? buildContentFilterClauses(user.contentFilters, this.db) : [];
    // The content filter clauses reference the unaliased "books" table, so they run in their own scope.
    const contentFilterSql =
      contentFilterClauses.length > 0 ? sql`AND EXISTS (SELECT 1 FROM books WHERE books.id = b.id AND ${and(...contentFilterClauses)})` : sql``;
    const title = sql`COALESCE(m.title, b.folder_path)`;
    return sql`WITH ${ELIGIBLE_FILES_CTE}, scoped AS (
      SELECT b.id, ${title} AS title, o.sync_override,
        (${settings.effectiveEnabled} AND (o.sync_override = 'included' OR (o.sync_override IS NULL AND ${settings.bookSyncMode} = 'all_eligible'))
          AND COALESCE(r.mode, 'auto') <> 'disabled') IS TRUE AS enabled,
        i.status AS stored_status, i.retry_requested, i.indexed_at
      FROM eligible_files ef JOIN books b ON b.id = ef.book_id
      JOIN libraries l ON l.id = b.library_id
      LEFT JOIN book_metadata m ON m.book_id = b.id
      LEFT JOIN edition_sync_book_overrides o ON o.book_id = b.id AND o.user_id = ${user.id}
      LEFT JOIN user_book_read_aloud_sync_settings r ON r.book_id = b.id AND r.user_id = ${user.id}
      LEFT JOIN edition_sync_book_index i ON i.book_id = b.id
      WHERE ${BOOK_PLACEMENT_SQL}
        ${libraryFilterSql(libraryIds)}
        ${q ? sql`AND ${title} ILIKE ${`%${escapeLikePattern(q)}%`} ESCAPE '\\'` : sql``}
        ${contentFilterSql}
    ), states AS (
      SELECT *, CASE WHEN NOT enabled THEN 'off'
        WHEN stored_status IS NULL THEN 'queued'
        WHEN stored_status = 'failed' AND retry_requested THEN 'queued'
        WHEN stored_status = 'stale' AND indexed_at IS NULL THEN 'queued'
        ELSE stored_status END AS status FROM scoped
    )`;
  }

  async retryFailedBooks(user: RequestUser, libraryIds: readonly number[] | null, settings: EditionSyncBookListSettings, at: Date): Promise<number> {
    const result = await this.db.execute<{ retried: number }>(sql`
      ${this.listScope(user, libraryIds, settings)}, updated AS (
        UPDATE edition_sync_book_index i
        SET pinned_at = ${at}, attempt_count = 0, retry_requested = true, updated_at = ${at}
        FROM states s WHERE s.id = i.book_id AND s.status = 'failed' AND i.status = 'failed' AND NOT i.retry_requested
        RETURNING i.book_id
      ) SELECT count(*)::int AS retried FROM updated
    `);
    return rowsOf<{ retried: number }>(result)[0]?.retried ?? 0;
  }

  // Schema bootstrap

  async findMissingTables(tableNames: readonly string[]): Promise<string[]> {
    return findMissingTables(this.db, tableNames);
  }

  async applySchemaStatements(statements: readonly string[]): Promise<void> {
    return applySchemaStatements(this.db, statements);
  }

  async findUserSettings(userId: number): Promise<EditionSyncUserSettingsRow | null> {
    const [row] = await this.db.select().from(editionSyncUserSettings).where(eq(editionSyncUserSettings.userId, userId)).limit(1);
    return row ?? null;
  }

  async upsertUserSettings(
    userId: number,
    patch: { enabled?: boolean; bookSyncMode?: EditionSyncBookSyncMode },
  ): Promise<EditionSyncUserSettingsRow> {
    const set: Partial<typeof editionSyncUserSettings.$inferInsert> = { updatedAt: new Date() };
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    if (patch.bookSyncMode !== undefined) set.bookSyncMode = patch.bookSyncMode;
    const [row] = await this.db
      .insert(editionSyncUserSettings)
      .values({ userId, ...set })
      .onConflictDoUpdate({ target: editionSyncUserSettings.userId, set })
      .returning();
    return row;
  }

  async findOverride(userId: number, bookId: number): Promise<EditionSyncOverride> {
    const [row] = await this.db
      .select({ syncOverride: editionSyncBookOverrides.syncOverride })
      .from(editionSyncBookOverrides)
      .where(and(eq(editionSyncBookOverrides.userId, userId), eq(editionSyncBookOverrides.bookId, bookId)))
      .limit(1);
    return row?.syncOverride ?? null;
  }

  /** null removes the override. */
  private async setOverride(userId: number, bookId: number, override: EditionSyncOverride, db: OverrideDb): Promise<void> {
    if (override === null) {
      await db.delete(editionSyncBookOverrides).where(and(eq(editionSyncBookOverrides.userId, userId), eq(editionSyncBookOverrides.bookId, bookId)));
      return;
    }
    await db
      .insert(editionSyncBookOverrides)
      .values({ userId, bookId, syncOverride: override })
      .onConflictDoUpdate({
        target: [editionSyncBookOverrides.userId, editionSyncBookOverrides.bookId],
        set: { syncOverride: override, updatedAt: new Date() },
      });
  }

  // Admin settings (singleton row id = 1, seeded by the bootstrap)

  async findAdminSettings(): Promise<EditionSyncSettingsRow> {
    const [row] = await this.db.select().from(editionSyncSettings).where(eq(editionSyncSettings.id, 1)).limit(1);
    return (
      row ?? {
        id: 1,
        enabled: false,
        cronExpression: EDITION_SYNC_DEFAULT_CRON,
        onFilesChanged: 'next_run',
        runHours: EDITION_SYNC_DEFAULT_RUN_HOURS,
        updatedAt: new Date(0),
        updatedByUserId: null,
      }
    );
  }

  /** The one gate for the server switch, cached briefly. */
  async isServerEnabled(): Promise<boolean> {
    const now = Date.now();
    if (this.serverEnabledCache && this.serverEnabledCache.expiresAt > now) return this.serverEnabledCache.value;
    const { enabled } = await this.findAdminSettings();
    this.serverEnabledCache = { value: enabled, expiresAt: now + SERVER_ENABLED_CACHE_MS };
    return enabled;
  }

  async updateAdminSettings(
    patch: { enabled?: boolean; cronExpression?: string | null; runHours?: number; onFilesChanged?: EditionSyncFilesChangedMode },
    userId: number,
  ): Promise<EditionSyncSettingsRow> {
    const set: Partial<typeof editionSyncSettings.$inferInsert> = { updatedAt: new Date(), updatedByUserId: userId };
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    if (patch.cronExpression !== undefined) set.cronExpression = patch.cronExpression;
    if (patch.onFilesChanged != null) set.onFilesChanged = patch.onFilesChanged;
    if (patch.runHours !== undefined) set.runHours = patch.runHours;
    const [row] = await this.db
      .insert(editionSyncSettings)
      .values({ id: 1, cronExpression: EDITION_SYNC_DEFAULT_CRON, runHours: EDITION_SYNC_DEFAULT_RUN_HOURS, ...set })
      .onConflictDoUpdate({ target: editionSyncSettings.id, set })
      .returning();
    this.serverEnabledCache = null;
    return row;
  }

  // Book facts (read-only over upstream tables)

  async findEligibility(bookId: number): Promise<EditionSyncEligibility | null> {
    const result = await this.db.execute<{
      bookId: number;
      libraryId: number;
      eligible: boolean;
      readOnly: boolean;
      hasPlainEpub: boolean;
      hasAudio: boolean;
      hasReadAlong: boolean;
    }>(sql`
      SELECT b.id AS "bookId", b.library_id AS "libraryId",
        (${BOOK_PRESENT_SQL} AND ${ELIGIBLE_FILES_SQL}) AS "eligible",
        l.read_only AS "readOnly",
        EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format = 'epub' AND NOT f.media_overlay_available) AS "hasPlainEpub",
        EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format IN (${AUDIO_FORMATS_SQL})) AS "hasAudio",
        EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.role = 'content' AND f.format = 'epub' AND f.media_overlay_available) AS "hasReadAlong"
      FROM books b
      JOIN libraries l ON l.id = b.library_id
      WHERE b.id = ${bookId}
    `);
    const row = result.rows[0];
    if (!row) return null;
    return {
      bookId: row.bookId,
      libraryId: row.libraryId,
      eligible: row.eligible,
      readOnly: row.readOnly,
      hasReadAlong: row.hasReadAlong,
      hasAudio: row.hasAudio,
      editionCount: Number(row.hasPlainEpub) + Number(row.hasAudio) + Number(row.hasReadAlong),
    };
  }

  async findIndexSource(bookId: number): Promise<EditionSyncIndexSource | null> {
    const [book] = await this.db
      .select({
        bookId: schema.books.id,
        libraryId: schema.books.libraryId,
        primaryFileId: schema.books.primaryFileId,
        title: schema.bookMetadata.title,
        language: schema.bookMetadata.language,
        folderPath: schema.books.folderPath,
      })
      .from(schema.books)
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .where(eq(schema.books.id, bookId))
      .limit(1);
    if (!book) return null;

    const files = await this.db
      .select(FILE_REF_COLUMNS)
      .from(schema.bookFiles)
      .where(
        and(
          eq(schema.bookFiles.bookId, bookId),
          eq(schema.bookFiles.role, 'content'),
          inArray(schema.bookFiles.format, ['epub', ...AUDIO_FORMAT_LIST]),
        ),
      )
      .orderBy(asc(schema.bookFiles.sortOrder), asc(schema.bookFiles.id));

    const plainEpubs = files.filter((file) => file.format === 'epub' && !file.mediaOverlayAvailable);
    const epub = plainEpubs.find((file) => file.id === book.primaryFileId) ?? plainEpubs[0];
    const audio = files.filter((file) => file.format !== 'epub');
    if (!epub || audio.length === 0) return null;
    return { bookId, title: book.title ?? book.folderPath, language: book.language, libraryId: book.libraryId, epub, audio };
  }

  async findBookTitle(bookId: number): Promise<string | null> {
    const [row] = await this.db
      .select({ title: schema.bookMetadata.title, folderPath: schema.books.folderPath })
      .from(schema.books)
      .leftJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
      .where(eq(schema.books.id, bookId))
      .limit(1);
    return row ? (row.title ?? row.folderPath) : null;
  }

  async findBookFilesByIds(bookFileIds: readonly number[]): Promise<EditionSyncBookFileRef[]> {
    if (bookFileIds.length === 0) return [];
    return this.db
      .select(FILE_REF_COLUMNS)
      .from(schema.bookFiles)
      .where(inArray(schema.bookFiles.id, [...bookFileIds]));
  }

  async findBookFileIdByPath(bookId: number, absolutePath: string): Promise<number | null> {
    const [row] = await this.db
      .select({ id: schema.bookFiles.id })
      .from(schema.bookFiles)
      .where(and(eq(schema.bookFiles.bookId, bookId), eq(schema.bookFiles.absolutePath, absolutePath)))
      .limit(1);
    return row?.id ?? null;
  }

  // Index rows

  async findIndexRow(bookId: number): Promise<EditionSyncBookIndexRow | null> {
    const [row] = await this.db.select().from(editionSyncBookIndex).where(eq(editionSyncBookIndex.bookId, bookId)).limit(1);
    return row ?? null;
  }

  async findIndexRowByWorkerJobId(workerJobId: string): Promise<EditionSyncBookIndexRow | null> {
    const [row] = await this.db.select().from(editionSyncBookIndex).where(eq(editionSyncBookIndex.workerJobId, workerJobId)).limit(1);
    return row ?? null;
  }

  async upsertIndexRow(bookId: number, values: Omit<NewEditionSyncBookIndexRow, 'bookId'>, changedSince?: Date): Promise<EditionSyncBookIndexRow> {
    const set = { ...values, updatedAt: new Date() };
    const conflictSet = changedSince
      ? {
          ...set,
          invalidatedAt: sql`CASE WHEN ${editionSyncBookIndex.filesChangedAt} > ${changedSince} THEN now() ELSE NULL END`,
          invalidatedReason: null,
        }
      : set;
    const [row] = await this.db
      .insert(editionSyncBookIndex)
      .values({ bookId, ...set })
      .onConflictDoUpdate({ target: editionSyncBookIndex.bookId, set: conflictSet })
      .returning();
    return row;
  }

  async updateIndexRow(
    bookId: number,
    patch: Partial<Omit<NewEditionSyncBookIndexRow, 'bookId'>>,
    changedSince?: Date,
  ): Promise<EditionSyncBookIndexRow | null> {
    const [row] = await this.db
      .update(editionSyncBookIndex)
      .set({
        ...patch,
        updatedAt: new Date(),
        ...(changedSince
          ? {
              invalidatedAt: sql`CASE WHEN ${editionSyncBookIndex.filesChangedAt} > ${changedSince} THEN now() ELSE NULL END`,
              invalidatedReason: null,
            }
          : {}),
      })
      .where(eq(editionSyncBookIndex.bookId, bookId))
      .returning();
    return row ?? null;
  }

  async deleteUnusedIndexRow(bookId: number, expected: { status: EditionSyncBookIndexRow['status']; indexPath: string | null }): Promise<boolean> {
    const rows = await this.db
      .delete(editionSyncBookIndex)
      .where(
        and(
          eq(editionSyncBookIndex.bookId, bookId),
          eq(editionSyncBookIndex.status, expected.status),
          inArray(editionSyncBookIndex.status, ['ready', 'failed', 'stale']),
          isNull(editionSyncBookIndex.pinnedAt),
          sql`EXISTS (WITH ${WANTING_USERS_CTE} SELECT 1 FROM books b WHERE b.id = ${bookId} AND NOT ${WANTED_SQL})`,
          sql`${editionSyncBookIndex.indexPath} IS NOT DISTINCT FROM ${expected.indexPath}`,
        ),
      )
      .returning({ bookId: editionSyncBookIndex.bookId });
    return rows.length > 0;
  }

  async markStale(bookId: number, reason: EditionSyncInvalidatedReason, expectedProvenance?: EditionSyncProvenance): Promise<boolean> {
    const rows = await this.db
      .update(editionSyncBookIndex)
      .set({ status: 'stale', invalidatedAt: new Date(), invalidatedReason: reason, stage: null, progress: null, updatedAt: new Date() })
      .where(
        and(
          eq(editionSyncBookIndex.bookId, bookId),
          sql`${editionSyncBookIndex.status} <> 'running'`,
          expectedProvenance === undefined ? undefined : sql`${editionSyncBookIndex.provenance} = ${JSON.stringify(expectedProvenance)}::jsonb`,
        ),
      )
      .returning({ bookId: editionSyncBookIndex.bookId });
    return rows.length > 0;
  }

  async markRunningStale(bookId: number, reason: EditionSyncInvalidatedReason): Promise<void> {
    await this.db
      .update(editionSyncBookIndex)
      .set({ status: 'stale', invalidatedAt: new Date(), invalidatedReason: reason, stage: null, progress: null, updatedAt: new Date() })
      .where(and(eq(editionSyncBookIndex.bookId, bookId), eq(editionSyncBookIndex.status, 'running')));
  }

  /**
   * Marks the book `running` under `workerJobId` unless another claim already did. A book with no
   * row gets one. Returns null when the row is no longer queueable.
   */
  async claimIndexRow(
    bookId: number,
    workerJobId: string,
    at: Date,
    expectedFilesChangedAt: Date | null = null,
    options?: QueueClaimOptions,
  ): Promise<EditionSyncBookIndexRow | null> {
    if (!options) return this.writeClaim(this.db, bookId, workerJobId, at, expectedFilesChangedAt);
    return this.db.transaction(async (tx) => {
      await tx.execute(QUEUE_LOCK);
      if ((await this.findNextQueuedBook(options, tx))?.bookId !== bookId) return null;
      return this.writeClaim(tx, bookId, workerJobId, at, expectedFilesChangedAt);
    });
  }

  private async writeClaim(db: QueueDb, bookId: number, workerJobId: string, at: Date, expectedFilesChangedAt: Date | null) {
    const set = {
      status: 'running' as const,
      workerJobId,
      stage: null,
      progress: 0,
      lastAttemptAt: at,
      retryRequested: false,
      invalidatedAt: null,
      invalidatedReason: null,
      errorCode: null,
      lastError: null,
      failedAt: null,
      updatedAt: at,
    };
    const [row] = await db
      .insert(editionSyncBookIndex)
      .values({ bookId, ...set })
      .onConflictDoUpdate({
        target: editionSyncBookIndex.bookId,
        set,
        setWhere: sql`(${editionSyncBookIndex.status} = 'stale' OR (${editionSyncBookIndex.status} = 'failed' AND ${editionSyncBookIndex.retryRequested})) AND date_trunc('milliseconds', ${editionSyncBookIndex.filesChangedAt}) IS NOT DISTINCT FROM ${expectedFilesChangedAt}::timestamptz`,
      })
      .returning();
    return row ?? null;
  }

  async reorderTo(bookId: number, targetId: number, place: JobReorderRequest['place'], scope: SQL): Promise<QueueDropOutcome> {
    return this.db.transaction(async (tx) => {
      await tx.execute(QUEUE_LOCK);
      const enabled = await tx.execute<{ enabled: boolean }>(sql`
        SELECT enabled FROM ${editionSyncSettings} WHERE id = 1 FOR SHARE
      `);
      if (bookId === targetId || !enabled.rows[0]?.enabled) return 'skipped';
      await tx.execute(sql`
        SELECT book_id FROM edition_sync_book_index WHERE book_id IN (${bookId}, ${targetId}) ORDER BY book_id FOR UPDATE
      `);
      const { rows } = await tx.execute<{ id: number; allowed: boolean; pinned: boolean }>(sql`
        WITH ${WANTING_USERS_CTE}
        SELECT b.id, (true ${scope}) AS allowed, i.pinned_at IS NOT NULL AS pinned
        FROM books b JOIN libraries l ON l.id = b.library_id LEFT JOIN edition_sync_book_index i ON i.book_id = b.id
        WHERE b.id IN (${bookId}, ${targetId}) AND ${QUEUEABLE_ROW_SQL} AND ${SETTLED_PIN_SQL} AND ${ELIGIBLE_SQL} AND ${WANTED_SQL}
      `);
      const own = rows.find((row) => row.id === bookId);
      const target = rows.find((row) => row.id === targetId);
      if (own?.allowed === false || target?.allowed === false) return 'refused';
      if (!own || !target) return 'skipped';
      if (!target.pinned) {
        if (place !== 'before') return 'refused';
        const first = await tx.execute<{ id: number }>(sql`
          ${queueQuery(sql`b.id`, sql`i.pinned_at IS NULL ${scope}`)}
          ORDER BY ${QUEUE_ORDER_SQL} LIMIT 1
        `);
        if (first.rows[0]?.id !== targetId) return 'refused';
      }

      const pinned = await this.pinAtDrop(tx, bookId, targetId, target.pinned, place, scope);
      if (pinned !== 'spread') return pinned;
      await this.spreadPins(tx, sql`true`);
      const retried = await this.pinAtDrop(tx, bookId, targetId, target.pinned, place, scope);
      return retried === 'spread' ? 'skipped' : retried;
    });
  }

  private async pinAtDrop(
    tx: QueueDb,
    bookId: number,
    targetId: number,
    pinned: boolean,
    place: JobReorderRequest['place'],
    scope: SQL,
  ): Promise<'done' | 'skipped' | 'spread'> {
    const before = place === 'before';
    const { compare, order } = queueNeighbour(before ? 'move-up' : 'move-down');
    const neighbour = pinned
      ? sql`FROM lane q, anchor a WHERE (q.pinned_at, -q.book_id) ${compare} (a.pinned_at, -a.book_id)
          ORDER BY q.pinned_at ${order}, -q.book_id ${order}`
      : sql`FROM lane q ORDER BY q.pinned_at DESC, q.book_id ASC`;
    const edge = sql`coalesce(a.pinned_at, n.pinned_at)`;
    const offset = before && pinned ? sql`- interval '1 microsecond'` : sql`+ interval '1 microsecond'`;
    const { rows } = await tx.execute<{ spread: boolean; moved: boolean }>(sql`
      WITH ${WANTING_USERS_CTE}, lane AS NOT MATERIALIZED (
        SELECT i.book_id, i.pinned_at FROM edition_sync_book_index i
        JOIN books b ON b.id = i.book_id JOIN libraries l ON l.id = b.library_id
        WHERE i.pinned_at IS NOT NULL AND ${SETTLED_PIN_SQL} AND ${QUEUEABLE_ROW_SQL} AND ${ELIGIBLE_SQL} AND ${WANTED_SQL} ${scope}
      ), anchor AS (
        SELECT * FROM lane WHERE book_id = ${targetId}
      ), neighbour AS (
        SELECT q.* ${neighbour} LIMIT 1
      ), placement AS (
        SELECT
          coalesce(abs(extract(epoch FROM a.pinned_at - n.pinned_at)) < 0.000002, false) AS spread,
          CASE WHEN a.pinned_at IS NOT NULL AND n.pinned_at IS NOT NULL THEN a.pinned_at + (n.pinned_at - a.pinned_at) / 2
            ELSE coalesce(${edge} ${offset}, clock_timestamp()) END AS pinned_at
        FROM (VALUES (1)) base
        LEFT JOIN anchor a ON true LEFT JOIN neighbour n ON true
        WHERE n.book_id IS DISTINCT FROM ${bookId} AND (${!pinned} OR a.book_id IS NOT NULL)
      ), moved AS (
        INSERT INTO edition_sync_book_index (book_id, status, pinned_at)
        SELECT ${bookId}, 'stale', pinned_at FROM placement WHERE NOT spread
        ON CONFLICT (book_id) DO UPDATE SET pinned_at = excluded.pinned_at, updated_at = now()
        WHERE edition_sync_book_index.status = 'stale'
          OR (edition_sync_book_index.status = 'failed' AND edition_sync_book_index.retry_requested)
        RETURNING book_id
      )
      SELECT EXISTS (SELECT 1 FROM placement WHERE spread) AS spread, EXISTS (SELECT 1 FROM moved) AS moved
    `);
    return rows[0]?.moved ? 'done' : rows[0]?.spread ? 'spread' : 'skipped';
  }

  private async spreadPins(tx: QueueDb, needed: SQL): Promise<void> {
    await tx.execute(sql`
      WITH ordered AS (
        SELECT book_id,
          min(pinned_at) OVER () + (row_number() OVER (ORDER BY pinned_at, book_id DESC) * interval '2 microseconds') AS unique_at
        FROM edition_sync_book_index
        WHERE pinned_at IS NOT NULL AND (status = 'stale' OR (status = 'failed' AND retry_requested))
          AND (${needed})
      )
      UPDATE edition_sync_book_index i SET pinned_at = ordered.unique_at FROM ordered
      WHERE i.book_id = ordered.book_id AND (i.status = 'stale' OR (i.status = 'failed' AND i.retry_requested))
    `);
  }

  async reorderPinnedBook(bookId: number, scope: SQL, direction: QueueDirection): Promise<boolean> {
    const { compare, order } = queueNeighbour(direction);
    return this.db.transaction(async (tx) => {
      await tx.execute(QUEUE_LOCK);
      const result = await tx.execute<{ target: number; neighbour: number }>(sql`
        WITH ${WANTING_USERS_CTE}, lane AS NOT MATERIALIZED (
          SELECT i.book_id, i.pinned_at
          FROM edition_sync_book_index i
          JOIN books b ON b.id = i.book_id
          JOIN libraries l ON l.id = b.library_id
          WHERE i.pinned_at IS NOT NULL AND ${SETTLED_PIN_SQL} AND ${QUEUEABLE_ROW_SQL} AND ${ELIGIBLE_SQL} AND ${WANTED_SQL} ${scope}
        ), target AS (
          SELECT * FROM lane WHERE book_id = ${bookId}
        ), neighbour AS (
          SELECT q.* FROM lane q, target t
          WHERE (q.pinned_at, -q.book_id) ${compare} (t.pinned_at, -t.book_id)
          ORDER BY q.pinned_at ${order}, -q.book_id ${order} LIMIT 1
        )
        SELECT t.book_id AS target, n.book_id AS neighbour FROM target t CROSS JOIN neighbour n
      `);
      const pair = result.rows[0];
      if (!pair) return false;
      // Bulk pins can share timestamps. Give tied pins distinct times before exchanging them.
      await this.spreadPins(
        tx,
        sql`EXISTS (
        SELECT 1 FROM edition_sync_book_index a JOIN edition_sync_book_index b USING (pinned_at)
        WHERE a.book_id IN (${pair.target}, ${pair.neighbour}) AND a.book_id <> b.book_id
      )`,
      );
      const swapped = await tx.execute(sql`
        WITH pair AS MATERIALIZED (
          SELECT book_id, pinned_at FROM edition_sync_book_index
          WHERE book_id IN (${pair.target}, ${pair.neighbour})
            AND pinned_at IS NOT NULL AND (status = 'stale' OR (status = 'failed' AND retry_requested))
          ORDER BY book_id FOR UPDATE
        )
        UPDATE edition_sync_book_index i SET pinned_at = other.pinned_at
        FROM pair own, pair other WHERE i.book_id = own.book_id AND other.book_id <> own.book_id
        RETURNING i.book_id
      `);
      return swapped.rows.length === 2;
    });
  }

  async pinQueuedBook(bookId: number, placement: 'front' | 'back', scope: SQL): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(QUEUE_LOCK);
      const pin =
        placement === 'front'
          ? sql`least(clock_timestamp(), (SELECT min(pinned_at) FROM edition_sync_book_index) - interval '1 microsecond')`
          : sql`greatest(clock_timestamp(), (SELECT max(pinned_at) FROM edition_sync_book_index) + interval '1 microsecond')`;
      const canPromote =
        placement === 'back'
          ? sql`AND i.pinned_at IS NULL AND b.id <> coalesce((
              ${queueQuery(sql`b.id`, sql`${SETTLED_PIN_SQL} ${scope}`)} ORDER BY ${QUEUE_ORDER_SQL} LIMIT 1
            ), b.id)`
          : sql``;
      const result = await tx.execute(sql`
        WITH ${WANTING_USERS_CTE}
        INSERT INTO edition_sync_book_index (book_id, status, pinned_at)
        SELECT b.id, 'stale', ${pin}
        FROM books b
        JOIN libraries l ON l.id = b.library_id
        LEFT JOIN edition_sync_book_index i ON i.book_id = b.id
        WHERE b.id = ${bookId} AND ${QUEUEABLE_ROW_SQL} AND ${ELIGIBLE_SQL} AND ${WANTED_SQL} ${scope}
          ${canPromote}
        ON CONFLICT (book_id) DO UPDATE SET pinned_at = excluded.pinned_at, updated_at = now()
        WHERE edition_sync_book_index.status = 'stale'
           OR (edition_sync_book_index.status = 'failed' AND edition_sync_book_index.retry_requested)
        RETURNING book_id
      `);
      return result.rows.length > 0;
    });
  }

  /**
   * Runs the book outside the window (toggle on with no index, run now, retry). A book with no row
   * gets a stale one that reads as queued. Never touches a running or ready row.
   */
  async pinBook(bookId: number, at: Date, retry: boolean): Promise<void> {
    await this.db
      .insert(editionSyncBookIndex)
      .values({ bookId, status: 'stale', pinnedAt: at, retryRequested: retry })
      .onConflictDoUpdate({
        target: editionSyncBookIndex.bookId,
        set: {
          pinnedAt: retry ? at : sql`COALESCE(${editionSyncBookIndex.pinnedAt}, ${at})`,
          attemptCount: sql`CASE WHEN ${retry} THEN 0 ELSE ${editionSyncBookIndex.attemptCount} END`,
          retryRequested: sql`${editionSyncBookIndex.retryRequested} OR ${retry}`,
          updatedAt: at,
        },
        setWhere: sql`${editionSyncBookIndex.status} IN ('stale', 'failed')`,
      });
  }

  /** Rows a server restart left `running`; they resume from their kept work folder on the next claim. */
  async markInterruptedRows(): Promise<number> {
    const rows = await this.db
      .update(editionSyncBookIndex)
      .set({ status: 'stale', invalidatedAt: new Date(), invalidatedReason: 'interrupted', stage: null, progress: null, updatedAt: new Date() })
      .where(eq(editionSyncBookIndex.status, 'running'))
      .returning({ bookId: editionSyncBookIndex.bookId });
    return rows.length;
  }

  async pinFilesChangedBooks(settledBefore: Date, limit: number): Promise<number> {
    const result = await this.db.execute(sql`
      WITH ${WANTING_USERS_CTE}, candidates AS (
        SELECT i.book_id FROM edition_sync_book_index i JOIN books b ON b.id = i.book_id
        JOIN libraries l ON l.id = b.library_id
        WHERE i.status = 'stale'
          AND i.invalidated_reason IN (${FILE_CHANGE_REASONS_SQL})
          AND i.pinned_at IS NULL
          AND (i.files_changed_at IS NULL OR i.files_changed_at <= ${settledBefore})
          AND ${WANTED_SQL} AND ${ELIGIBLE_SQL}
        ORDER BY i.book_id LIMIT ${limit}
        FOR UPDATE OF i SKIP LOCKED
      )
      UPDATE edition_sync_book_index i SET pinned_at = now(), updated_at = now()
      FROM candidates c WHERE i.book_id = c.book_id
      RETURNING i.book_id
    `);
    return rowsOf(result).length;
  }

  async findBooksNeedingRecheck(limit: number): Promise<number[]> {
    const rows = await this.db
      .select({ bookId: editionSyncBookIndex.bookId })
      .from(editionSyncBookIndex)
      .where(
        and(
          eq(editionSyncBookIndex.status, 'ready'),
          sql`${editionSyncBookIndex.invalidatedAt} IS NOT NULL`,
          isNull(editionSyncBookIndex.invalidatedReason),
        ),
      )
      .orderBy(asc(editionSyncBookIndex.invalidatedAt))
      .limit(limit);
    return rows.map((row) => row.bookId);
  }

  async refreshProvenance(bookId: number, previous: EditionSyncProvenance, provenance: EditionSyncProvenance, started: Date): Promise<boolean> {
    const rows = await this.db
      .update(editionSyncBookIndex)
      // A file rewritten without new content moved its hash, so the alignment is saved again from the index.
      .set({ provenance, invalidatedAt: null, invalidatedReason: null, alignmentIndexedAt: null, alignmentAttemptedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(editionSyncBookIndex.bookId, bookId),
          eq(editionSyncBookIndex.status, 'ready'),
          sql`${editionSyncBookIndex.provenance} = ${JSON.stringify(previous)}::jsonb`,
          sql`(${editionSyncBookIndex.filesChangedAt} IS NULL OR ${editionSyncBookIndex.filesChangedAt} <= ${started})`,
        ),
      )
      .returning({ bookId: editionSyncBookIndex.bookId });
    return rows.length > 0;
  }

  /**
   * Moves the newest completed read-aloud job of each output file (the row upstream's
   * `findReadAloudAudioSource` reads) from a proven earlier audio hash to the file's current one.
   * Writes nothing when no job holds a proven earlier hash, so a rerun is a read.
   */
  async refreshReadAloudJobHashes(bookId: number, proven: readonly ProvenReadAloudFile[]): Promise<{ jobId: string; audio: number }[]> {
    const result = await this.db.execute(sql`
      WITH proven AS (
        SELECT p.id, p.current, p.earlier
        FROM jsonb_to_recordset(${JSON.stringify(proven)}::jsonb) AS p(id integer, current text, earlier jsonb)
        JOIN book_files f ON f.id = p.id AND f.book_id = ${bookId} AND f.file_hash = p.current
      ), jobs AS (
        SELECT DISTINCT ON (j.output_file_id) j.id, j.input
        FROM read_aloud_jobs j
        WHERE j.book_id = ${bookId} AND j.output_file_id IS NOT NULL AND j.status IN ('completed', 'completed_with_warnings')
        ORDER BY j.output_file_id, j.completed_at DESC, j.id DESC
      ), stale AS (
        SELECT jobs.id, jsonb_object_agg(p.id::text, p.current) AS hashes, count(*)::int AS n
        FROM jobs
        JOIN proven p ON jobs.input->'audioFileIds' @> to_jsonb(p.id)
          AND jobs.input->'sourceHashes'->>(p.id::text) IS DISTINCT FROM p.current
          AND p.earlier @> jsonb_build_array(jobs.input->'sourceHashes'->>(p.id::text))
        GROUP BY jobs.id
      )
      UPDATE read_aloud_jobs j
      SET input = jsonb_set(j.input, '{sourceHashes}', (j.input->'sourceHashes') || stale.hashes)
      FROM stale
      WHERE j.id = stale.id
      RETURNING j.id AS "jobId", stale.n AS "audio"
    `);
    return rowsOf<{ jobId: string; audio: number }>(result);
  }

  async flagRecheck(bookId: number, retry = false): Promise<void> {
    await this.db
      .update(editionSyncBookIndex)
      .set({ invalidatedAt: retry ? sql`now()` : sql`coalesce(${editionSyncBookIndex.invalidatedAt}, now())` })
      .where(and(eq(editionSyncBookIndex.bookId, bookId), eq(editionSyncBookIndex.status, 'ready')));
  }

  async clearRecheck(bookId: number): Promise<void> {
    await this.db
      .update(editionSyncBookIndex)
      .set({ invalidatedAt: null, updatedAt: new Date() })
      .where(and(eq(editionSyncBookIndex.bookId, bookId), eq(editionSyncBookIndex.status, 'ready'), isNull(editionSyncBookIndex.invalidatedReason)));
  }

  /** Worker job ids whose folders must survive upstream's orphan sweep. */
  async findWorkerJobIdsKeepingWork(failedSince: Date): Promise<string[]> {
    const rows = await this.db
      .select({ workerJobId: editionSyncBookIndex.workerJobId })
      .from(editionSyncBookIndex)
      .where(
        sql`${editionSyncBookIndex.workerJobId} IS NOT NULL AND (
          ${editionSyncBookIndex.status} = 'running'
          OR (${editionSyncBookIndex.status} = 'stale' AND ${editionSyncBookIndex.invalidatedReason} IN ('yielded', 'interrupted') AND ${editionSyncBookIndex.lastAttemptAt} >= ${failedSince})
          OR (${editionSyncBookIndex.status} = 'failed' AND ${editionSyncBookIndex.lastAttemptAt} >= ${failedSince})
        )`,
      );
    return rows.flatMap((row) => (row.workerJobId ? [row.workerJobId] : []));
  }

  /** Failed rows whose retry window ended; their folders are removed by the fork sweep. */
  async findExpiredWorkerJobIds(failedBefore: Date, limit: number): Promise<string[]> {
    const rows = await this.db
      .select({ workerJobId: editionSyncBookIndex.workerJobId })
      .from(editionSyncBookIndex)
      .where(
        sql`(${editionSyncBookIndex.status} = 'failed' OR (${editionSyncBookIndex.status} = 'stale' AND ${editionSyncBookIndex.invalidatedReason} IN ('yielded', 'interrupted'))) AND ${editionSyncBookIndex.workerJobId} IS NOT NULL AND ${editionSyncBookIndex.lastAttemptAt} < ${failedBefore}`,
      )
      .orderBy(asc(editionSyncBookIndex.lastAttemptAt))
      .limit(limit);
    return rows.flatMap((row) => (row.workerJobId ? [row.workerJobId] : []));
  }

  /** Forgets work folders the sweep removed, so a later retry starts a fresh worker job. */
  async clearWorkerJobIds(workerJobIds: readonly string[]): Promise<void> {
    if (workerJobIds.length === 0) return;
    await this.db
      .update(editionSyncBookIndex)
      .set({ workerJobId: null, updatedAt: new Date() })
      .where(and(inArray(editionSyncBookIndex.workerJobId, [...workerJobIds]), inArray(editionSyncBookIndex.status, ['failed', 'stale'])));
  }

  // Queue (eligible + wanted; pinned first, then reading, then newest added)

  /** Some permitted, enabled user with library access has the book in scope. Eligibility is not part of it. */
  async isWanted(bookId: number): Promise<boolean> {
    return this.findWanted(bookId, WANTING_USERS_CTE);
  }

  async isWantedByAnotherUser(bookId: number, userId: number): Promise<boolean> {
    return this.findWanted(bookId, wantingUsersCte(userId));
  }

  private async findWanted(bookId: number, wantingUsers: SQL): Promise<boolean> {
    const result = await this.db.execute<{ wanted: boolean }>(sql`
      WITH ${wantingUsers}
      SELECT ${WANTED_SQL} AS "wanted" FROM books b WHERE b.id = ${bookId}
    `);
    return rowsOf<{ wanted: boolean }>(result)[0]?.wanted === true;
  }

  async findNextQueuedBook(options: QueueClaimOptions, db: QueueDb = this.db): Promise<{ bookId: number; pinned: boolean } | null> {
    const exclude =
      options.excludeBookIds && options.excludeBookIds.length > 0
        ? sql`b.id <> ALL(${sql.param([...options.excludeBookIds])}::integer[])`
        : undefined;
    // Pinned books are a handful of rows, so that path is driven from the pinned index rows instead.
    const query = options.pinnedOnly
      ? sql`WITH ${WANTING_USERS_CTE}
          SELECT b.id AS "bookId", true AS "pinned"
          FROM edition_sync_book_index i
          JOIN books b ON b.id = i.book_id
          JOIN libraries l ON l.id = b.library_id
          WHERE i.pinned_at IS NOT NULL AND ${SETTLED_PIN_SQL} AND ${QUEUEABLE_ROW_SQL} AND ${ELIGIBLE_SQL} AND ${WANTED_SQL}${exclude ? sql` AND ${exclude}` : sql``}
          ORDER BY i.pinned_at ASC, b.id DESC
          LIMIT 1`
      : sql`${queueQuery(sql`b.id AS "bookId", (i.pinned_at IS NOT NULL) AS "pinned"`, sql`${SETTLED_PIN_SQL}${exclude ? sql` AND ${exclude}` : sql``}`)}
          ORDER BY ${QUEUE_ORDER_SQL}
          LIMIT 1`;
    const result = await db.execute<{ bookId: number; pinned: boolean }>(query);
    return rowsOf<{ bookId: number; pinned: boolean }>(result)[0] ?? null;
  }

  /** 1-based position of a queued book, or null when it is not queued. */
  async findQueuePosition(bookId: number): Promise<number | null> {
    const result = await this.db.execute<{ position: number }>(sql`
      SELECT position FROM (${queueQuery(sql`b.id, row_number() OVER (ORDER BY ${QUEUE_ORDER_SQL})::int AS position`)}) queue
      WHERE id = ${bookId}
    `);
    return rowsOf<{ position: number }>(result)[0]?.position ?? null;
  }

  async countIndexStates(): Promise<{ indexed: number; queued: number; failed: number; stale: number }> {
    const [states, queued] = await Promise.all([
      this.db.execute<{ indexed: number; failed: number; stale: number }>(sql`
        SELECT
          count(*) FILTER (WHERE status = 'ready')::int AS "indexed",
          count(*) FILTER (WHERE status = 'failed' AND NOT retry_requested)::int AS "failed",
          count(*) FILTER (WHERE status = 'stale' AND indexed_at IS NOT NULL)::int AS "stale"
        FROM edition_sync_book_index
      `),
      this.db.execute<{ queued: number }>(queueQuery(sql`count(*)::int AS "queued"`)),
    ]);
    const counts = rowsOf<{ indexed: number; failed: number; stale: number }>(states)[0];
    return {
      indexed: counts?.indexed ?? 0,
      failed: counts?.failed ?? 0,
      stale: counts?.stale ?? 0,
      queued: rowsOf<{ queued: number }>(queued)[0]?.queued ?? 0,
    };
  }

  async countUnused(): Promise<{ count: number; bytes: number }> {
    const result = await this.db.execute<{ count: number; bytes: string | number | null }>(sql`
      WITH ${WANTING_USERS_CTE}
      SELECT count(*)::int AS "count", coalesce(sum(i.index_bytes), 0)::bigint AS "bytes"
      FROM edition_sync_book_index i
      JOIN books b ON b.id = i.book_id
      WHERE i.status IN ('ready', 'failed', 'stale') AND NOT ${WANTED_SQL}
    `);
    const row = rowsOf<{ count: number; bytes: string | number | null }>(result)[0];
    return { count: row?.count ?? 0, bytes: Number(row?.bytes ?? 0) };
  }

  /** Unused rows after `afterBookId`, in book id order, so a batch loop always advances. */
  async findUnused(
    limit: number,
    afterBookId = 0,
  ): Promise<Array<Pick<EditionSyncBookIndexRow, 'bookId' | 'status' | 'indexPath' | 'indexBytes' | 'workerJobId'>>> {
    const result = await this.db.execute<Pick<EditionSyncBookIndexRow, 'bookId' | 'status' | 'indexPath' | 'indexBytes' | 'workerJobId'>>(sql`
      WITH ${WANTING_USERS_CTE}
      SELECT i.book_id AS "bookId", i.status, i.index_path AS "indexPath", i.index_bytes::float8 AS "indexBytes", i.worker_job_id AS "workerJobId"
      FROM edition_sync_book_index i
      JOIN books b ON b.id = i.book_id
      WHERE i.book_id > ${afterBookId} AND i.status IN ('ready', 'failed', 'stale') AND NOT ${WANTED_SQL}
      ORDER BY i.book_id
      LIMIT ${limit}
    `);
    return rowsOf<Pick<EditionSyncBookIndexRow, 'bookId' | 'status' | 'indexPath' | 'indexBytes' | 'workerJobId'>>(result);
  }

  /** Yields to processing jobs and mirrors read-aloud's claimNext filters for queued jobs, including the retry deadline. */
  async hasUpstreamActiveJobs(): Promise<boolean> {
    const jobs = schema.readAloudJobs;
    const [row] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        or(
          eq(jobs.status, 'processing'),
          and(eq(jobs.status, 'queued'), isNull(jobs.pausedAt), eq(jobs.cancelRequested, false), lte(jobs.nextAttemptAt, new Date())),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  // Runs

  async clearPin(bookId: number): Promise<void> {
    await this.updateIndexRow(bookId, { pinnedAt: null });
  }

  /** What upstream's read-aloud sync does for this reader and book: their stored choice, else the default below. */
  async findReadAloudMode(userId: number, bookId: number): Promise<'auto' | 'disabled'> {
    const [row] = await this.db
      .select({ mode: schema.userBookReadAloudSyncSettings.mode })
      .from(schema.userBookReadAloudSyncSettings)
      .where(and(eq(schema.userBookReadAloudSyncSettings.userId, userId), eq(schema.userBookReadAloudSyncSettings.bookId, bookId)))
      .limit(1);
    return row?.mode ?? (await this.defaultReadAloudSyncMode(userId, bookId));
  }

  /**
   * Off only for a reader who had turned edition sync off for this book, so that upstream's sync, on for
   * everyone by default, does not turn it back on. Edition sync never applied to a read-along book.
   */
  async defaultReadAloudSyncMode(userId: number, bookId: number): Promise<'auto' | 'disabled'> {
    const result = await this.db.execute<{ optedOut: number }>(sql`
      SELECT 1 AS "optedOut"
      FROM users u
      LEFT JOIN edition_sync_user_settings s ON s.user_id = u.id
      LEFT JOIN edition_sync_book_overrides o ON o.user_id = u.id AND o.book_id = ${bookId}
      WHERE u.id = ${userId}
        AND (s.enabled = false OR o.sync_override = 'excluded'
          OR (s.book_sync_mode = 'selected_only' AND o.sync_override IS DISTINCT FROM 'included'))
        AND NOT EXISTS (
          SELECT 1 FROM book_files f WHERE f.book_id = ${bookId} AND f.role = 'content' AND f.format = 'epub' AND f.media_overlay_available
        )
    `);
    return result.rows.length > 0 ? 'disabled' : 'auto';
  }

  /**
   * One switch for both: edition sync's own choice and upstream's read-aloud sync mode for the book. On
   * stores no mode, so that the default above decides and a later account-wide change still reaches the book.
   */
  async setSyncChoice(userId: number, bookId: number, override: EditionSyncOverride, syncEnabled: boolean): Promise<void> {
    const modes = schema.userBookReadAloudSyncSettings;
    await this.db.transaction(async (tx) => {
      await this.setOverride(userId, bookId, override, tx);
      if (syncEnabled) {
        await tx.delete(modes).where(and(eq(modes.userId, userId), eq(modes.bookId, bookId)));
        return;
      }
      await tx
        .insert(modes)
        .values({ userId, bookId, mode: 'disabled', updatedAt: new Date() })
        .onConflictDoUpdate({ target: [modes.userId, modes.bookId], set: { mode: 'disabled', updatedAt: new Date() } });
    });
  }

  // Read-aloud alignments saved from indexes

  /**
   * Ready, unchallenged indexes whose alignment is not settled. An unfinished read-aloud job, one in review
   * included, saves its own. Runs every tick, so it never reads the provenance: that is large and stored apart.
   */
  async findAlignmentBackfill(limit: number, retryBefore: Date, maxAttempts: number): Promise<number[]> {
    const result = await this.db.execute<{ bookId: number }>(sql`
      SELECT i.book_id AS "bookId"
      FROM edition_sync_book_index i
      WHERE i.status = 'ready' AND i.invalidated_at IS NULL AND i.invalidated_reason IS NULL
        AND i.indexed_at IS NOT NULL AND i.index_path IS NOT NULL AND i.provenance IS NOT NULL
        AND (i.alignment_attempted_at IS NULL OR i.alignment_attempted_at < ${retryBefore})
        AND (i.alignment_indexed_at IS DISTINCT FROM i.indexed_at
          OR (i.alignment_state = 'failed' AND i.alignment_attempts < ${maxAttempts})
          OR (i.alignment_state IN ('saved', 'kept') AND NOT EXISTS (
            SELECT 1 FROM book_files f JOIN read_aloud_alignments a ON a.epub_file_id = f.id WHERE f.book_id = i.book_id
          )))
        AND NOT EXISTS (SELECT 1 FROM read_aloud_jobs j WHERE j.book_id = i.book_id AND j.status IN ('queued', 'processing', 'awaiting_review'))
      ORDER BY i.alignment_attempted_at NULLS FIRST, i.book_id
      LIMIT ${limit}
    `);
    return rowsOf<{ bookId: number }>(result).map((row) => row.bookId);
  }

  /** Whether a person's read-aloud job made the alignment an EPUB holds now; a nightly one names no job. */
  async findAlignmentJobId(epubFileId: number): Promise<string | null> {
    const [row] = await this.db
      .select({ jobId: schema.readAloudAlignments.jobId })
      .from(schema.readAloudAlignments)
      .where(eq(schema.readAloudAlignments.epubFileId, epubFileId))
      .limit(1);
    return row?.jobId ?? null;
  }

  /** Writes nothing when the provenance moved on meanwhile, so the change is picked up again. */
  async recordAlignment(
    bookId: number,
    provenance: EditionSyncProvenance,
    columns: Pick<NewEditionSyncBookIndexRow, 'alignmentState' | 'alignmentIndexedAt' | 'alignmentAttemptedAt' | 'alignmentAttempts'>,
  ): Promise<void> {
    await this.db
      .update(editionSyncBookIndex)
      .set(columns)
      .where(and(eq(editionSyncBookIndex.bookId, bookId), sql`${editionSyncBookIndex.provenance} = ${JSON.stringify(provenance)}::jsonb`));
  }

  async widenRun(runId: number, windowUntil: Date | null): Promise<void> {
    await this.db
      .update(editionSyncRuns)
      .set({ trigger: 'scheduled', windowUntil })
      .where(and(eq(editionSyncRuns.id, runId), isNull(editionSyncRuns.endedAt)));
  }

  async createRun(trigger: EditionSyncRunTrigger, windowUntil: Date | null): Promise<EditionSyncRunRow> {
    const [row] = await this.db.insert(editionSyncRuns).values({ trigger, windowUntil }).returning();
    return row;
  }

  async finishRun(
    runId: number,
    values: { stopReason: EditionSyncRunStopReason; booksIndexed: number; booksFailed: number; secondsIndexed: number },
  ): Promise<void> {
    await this.db
      .update(editionSyncRuns)
      .set({ ...values, endedAt: new Date() })
      .where(eq(editionSyncRuns.id, runId));
  }

  async findActiveRun(): Promise<EditionSyncRunRow | null> {
    const [row] = await this.db
      .select()
      .from(editionSyncRuns)
      .where(isNull(editionSyncRuns.endedAt))
      .orderBy(desc(editionSyncRuns.startedAt))
      .limit(1);
    return row ?? null;
  }

  async findLastFinishedRun(): Promise<EditionSyncRunRow | null> {
    const [row] = await this.db
      .select()
      .from(editionSyncRuns)
      .where(sql`${editionSyncRuns.endedAt} IS NOT NULL`)
      .orderBy(desc(editionSyncRuns.endedAt), desc(editionSyncRuns.id))
      .limit(1);
    return row ?? null;
  }

  /** Closes runs a server restart left open; returns how many. */
  async endInterruptedRuns(): Promise<number> {
    const rows = await this.db
      .update(editionSyncRuns)
      .set({ endedAt: new Date(), stopReason: 'error' })
      .where(isNull(editionSyncRuns.endedAt))
      .returning({ id: editionSyncRuns.id });
    return rows.length;
  }

  /** Books indexed and wall-clock seconds spent over the last finished runs, or null without any. */
  async findRecentThroughput(): Promise<{ books: number; seconds: number } | null> {
    const result = await this.db.execute<{ books: number; seconds: number }>(sql`
      SELECT coalesce(sum(books_indexed), 0)::int AS "books",
        coalesce(sum(extract(epoch FROM (ended_at - started_at))), 0)::float8 AS "seconds"
      FROM (
        SELECT books_indexed, started_at, ended_at FROM edition_sync_runs
        WHERE ended_at IS NOT NULL AND books_indexed > 0
        ORDER BY started_at DESC
        LIMIT ${RECENT_THROUGHPUT_RUNS}
      ) recent
    `);
    const row = rowsOf<{ books: number; seconds: number }>(result)[0];
    return row && row.books > 0 ? { books: row.books, seconds: row.seconds } : null;
  }
}
