import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, exists, inArray, ne, notExists, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { BatchSummary, BookRequestKind } from '@bookorbit/types';

import { applySchemaStatements, findMissingColumns } from '../../../common/utils/schema-bootstrap.utils';
import { DB } from '../../../db';
import * as schema from '../../../db/schema';
import { bookDockFiles, bookRequestDownloads, bookRequests } from '../../../db/schema';
import { bookRequestBatchUnits, bookRequestKind, type BatchUnitRow, type NewBatchUnitRow } from '../schema/book-request-batch.schema';

type Db = NodePgDatabase<typeof schema>;
type BatchWriter = Pick<Db, 'select' | 'update'>;

const INSERT_CHUNK_SIZE = 500;
export const ALL_BATCH_UNITS_DISCARDED = 'Every volume was discarded in the Library Dock.';

@Injectable()
export class BookRequestBatchRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findMissingColumns(tableName: string, columnNames: readonly string[]): Promise<string[]> {
    return findMissingColumns(this.db, tableName, columnNames);
  }

  async applySchemaStatements(statements: readonly string[]): Promise<void> {
    return applySchemaStatements(this.db, statements);
  }

  async insertUnits(rows: NewBatchUnitRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
        await tx.insert(bookRequestBatchUnits).values(rows.slice(offset, offset + INSERT_CHUNK_SIZE));
      }
    });
  }

  async findUnits(requestId: number): Promise<BatchUnitRow[]> {
    return this.db
      .select()
      .from(bookRequestBatchUnits)
      .where(eq(bookRequestBatchUnits.requestId, requestId))
      .orderBy(asc(bookRequestBatchUnits.unitIndex));
  }

  /**
   * Units of one torrent that an earlier batch already placed in the Library Dock. `ownerUserId` null
   * means the viewer sees every batch; otherwise only that user's own.
   */
  async findImportedUnitIndexes(clientKey: string, ownerUserId: number | null): Promise<number[]> {
    const rows = await this.db
      .selectDistinct({ unitIndex: bookRequestBatchUnits.unitIndex })
      .from(bookRequestBatchUnits)
      .innerJoin(bookRequestDownloads, eq(bookRequestDownloads.requestId, bookRequestBatchUnits.requestId))
      .innerJoin(bookRequests, eq(bookRequests.id, bookRequestBatchUnits.requestId))
      .where(
        and(
          inArray(bookRequestBatchUnits.status, ['in_dock', 'filed']),
          sql`lower(${bookRequestDownloads.clientKey}) = ${clientKey.toLowerCase()}`,
          ownerUserId === null ? undefined : eq(bookRequests.userId, ownerUserId),
        ),
      )
      .orderBy(asc(bookRequestBatchUnits.unitIndex));
    return rows.map((row) => row.unitIndex);
  }

  async findUnitsForRequests(requestIds: number[]): Promise<BatchUnitRow[]> {
    const unique = [...new Set(requestIds)];
    if (unique.length === 0) return [];
    return this.db
      .select()
      .from(bookRequestBatchUnits)
      .where(inArray(bookRequestBatchUnits.requestId, unique))
      .orderBy(asc(bookRequestBatchUnits.requestId), asc(bookRequestBatchUnits.unitIndex));
  }

  async findUnitByDockFileId(fileId: number): Promise<BatchUnitRow | undefined> {
    const [row] = await this.db.select().from(bookRequestBatchUnits).where(eq(bookRequestBatchUnits.bookDockFileId, fileId)).limit(1);
    return row;
  }

  /** Units still waiting on their Library Dock entry, for hearing when a person files or discards one there. */
  async findUnitsAwaitingDockFiles(fileIds: number[]): Promise<BatchUnitRow[]> {
    if (fileIds.length === 0) return [];
    return this.db
      .select()
      .from(bookRequestBatchUnits)
      .where(and(inArray(bookRequestBatchUnits.bookDockFileId, fileIds), inArray(bookRequestBatchUnits.status, ['placing', 'in_dock'])));
  }

  async discardUnitAndCancelIfAllDiscarded(id: number, requestId: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Serialize discards of different units so the last discard sees the others committed.
      await tx.select({ id: bookRequests.id }).from(bookRequests).where(eq(bookRequests.id, requestId)).for('no key update');
      await this.updateUnit(id, { status: 'discarded', errorMessage: null, bookDockFileId: null }, tx);
      await this.cancelIfAllDiscarded(requestId, tx);
    });
  }

  async cancelIfAllDiscarded(requestId: number, db: BatchWriter = this.db): Promise<void> {
    const units = () => db.select({ id: bookRequestBatchUnits.id }).from(bookRequestBatchUnits);
    const matching = eq(bookRequestBatchUnits.requestId, requestId);
    await db
      .update(bookRequests)
      .set({ status: 'cancelled', statusReason: ALL_BATCH_UNITS_DISCARDED, failureCode: null, failureMeta: null })
      .where(
        and(
          eq(bookRequests.id, requestId),
          eq(bookRequests.status, 'available'),
          exists(units().where(matching)),
          notExists(units().where(and(matching, ne(bookRequestBatchUnits.status, 'discarded')))),
        ),
      );
  }

  async markFiled(id: number, bookId: number | null): Promise<void> {
    await this.updateUnit(id, { status: 'filed', bookId, errorMessage: null });
  }

  async updateUnit(id: number, data: Partial<NewBatchUnitRow>, db: BatchWriter = this.db): Promise<boolean> {
    const status = bookRequestBatchUnits.status;
    const eligible = data.status === 'in_dock' ? inArray(status, ['waiting', 'placing']) : ne(status, 'discarded');
    const rows = await db
      .update(bookRequestBatchUnits)
      .set(data)
      .where(and(eq(bookRequestBatchUnits.id, id), eligible))
      .returning({ id: bookRequestBatchUnits.id });
    return rows.length > 0;
  }

  /**
   * Gives failed units another go. A unit whose Library Dock row still exists goes to 'placing' with
   * its id kept, so the import's adoption logic decides rather than placing it a second time.
   */
  async resetUnitsForRetry(requestId: number): Promise<number> {
    const liveDockRow = sql`exists (select 1 from ${bookDockFiles} where ${bookDockFiles.id} = ${bookRequestBatchUnits.bookDockFileId})`;
    const failed = and(eq(bookRequestBatchUnits.requestId, requestId), eq(bookRequestBatchUnits.status, 'failed'));
    return this.db.transaction(async (tx) => {
      const adopted = await tx
        .update(bookRequestBatchUnits)
        .set({ status: 'placing', errorMessage: null })
        .where(and(failed, liveDockRow))
        .returning({ id: bookRequestBatchUnits.id });
      const reset = await tx
        .update(bookRequestBatchUnits)
        .set({ status: 'waiting', errorMessage: null, bookDockFileId: null })
        .where(failed)
        .returning({ id: bookRequestBatchUnits.id });
      return adopted.length + reset.length;
    });
  }

  async findKinds(requestIds: number[]): Promise<Map<number, BookRequestKind>> {
    const unique = [...new Set(requestIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.db
      .select({ id: bookRequestKind.id, kind: bookRequestKind.kind })
      .from(bookRequestKind)
      .where(inArray(bookRequestKind.id, unique));
    return new Map(rows.map((row) => [row.id, row.kind as BookRequestKind]));
  }

  async setKind(requestId: number, kind: BookRequestKind): Promise<void> {
    await this.db.update(bookRequestKind).set({ kind }).where(eq(bookRequestKind.id, requestId));
  }

  async summaries(requestIds: number[]): Promise<Map<number, BatchSummary>> {
    const unique = [...new Set(requestIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.db
      .select({
        requestId: bookRequestBatchUnits.requestId,
        total: sql<number>`count(*)::int`,
        inDock: sql<number>`(count(*) filter (where ${bookRequestBatchUnits.status} in ('in_dock', 'filed')))::int`,
        filed: sql<number>`(count(*) filter (where ${bookRequestBatchUnits.status} = 'filed'))::int`,
        failed: sql<number>`(count(*) filter (where ${bookRequestBatchUnits.status} = 'failed'))::int`,
        discarded: sql<number>`(count(*) filter (where ${bookRequestBatchUnits.status} = 'discarded'))::int`,
      })
      .from(bookRequestBatchUnits)
      .where(inArray(bookRequestBatchUnits.requestId, unique))
      .groupBy(bookRequestBatchUnits.requestId);
    return new Map(rows.map(({ requestId, ...summary }) => [requestId, summary]));
  }
}
