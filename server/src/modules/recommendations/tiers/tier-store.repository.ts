import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverTierImport, discoverTierRatings, discoverTierSeries } from '../schema/discover.schema';
import { ratingCode, TIER_LETTERS, type TierData } from './tier-data';

const BATCH_SIZE = 5_000;

@Injectable()
export class TierStoreRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async current() {
    const [record] = await this.db.select().from(discoverTierImport).limit(1);
    return record;
  }

  async replace(data: TierData, uploaded: boolean) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bookorbit.discover.tier_import'))`);
      await tx.delete(discoverTierRatings);
      await tx.delete(discoverTierSeries);
      await tx.insert(discoverTierSeries).values(data.series);
      let batch: (typeof discoverTierRatings.$inferInsert)[] = [];
      for (const [listNumber, list] of data.lists.entries()) {
        for (let column = 0; column < list.length; column++) {
          const letter = TIER_LETTERS[list[column]];
          if (!letter) continue;
          batch.push({ listNumber, seriesId: data.series[column].id, letter });
          if (batch.length === BATCH_SIZE) {
            await tx.insert(discoverTierRatings).values(batch);
            batch = [];
          }
        }
      }
      if (batch.length) await tx.insert(discoverTierRatings).values(batch);
      const record: typeof discoverTierImport.$inferSelect = {
        singleton: true,
        version: randomUUID(),
        importedAt: new Date(),
        series: data.series.length,
        lists: data.lists.length,
        ratings: data.ratings,
        uploaded,
      };
      await tx.insert(discoverTierImport).values(record).onConflictDoUpdate({ target: discoverTierImport.singleton, set: record });
      return record;
    });
  }

  async snapshot(version: string): Promise<TierData | undefined> {
    return this.db.transaction(
      async (tx) => {
        const [record] = await tx.select().from(discoverTierImport).where(eq(discoverTierImport.version, version)).limit(1);
        if (!record) return undefined;
        const series = await tx.select().from(discoverTierSeries).orderBy(discoverTierSeries.id);
        const columns = new Map(series.map(({ id }, i) => [id, i]));
        const lists = Array.from({ length: record.lists }, () => new Uint8Array(series.length));
        let last: typeof discoverTierRatings.$inferSelect | undefined;
        for (;;) {
          const page: (typeof discoverTierRatings.$inferSelect)[] = await tx
            .select()
            .from(discoverTierRatings)
            .where(last && sql`(${discoverTierRatings.listNumber}, ${discoverTierRatings.seriesId}) > (${last.listNumber}, ${last.seriesId})`)
            .orderBy(discoverTierRatings.listNumber, discoverTierRatings.seriesId)
            .limit(BATCH_SIZE);
          for (const { listNumber, seriesId, letter } of page) lists[listNumber][columns.get(seriesId)!] = ratingCode(letter);
          if (page.length < BATCH_SIZE) break;
          last = page.at(-1);
        }
        return { series, lists, ratings: record.ratings };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
