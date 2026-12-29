import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { discoverTastes } from '../schema/discover.schema';
import type { SavedTaste, TasteWork } from './taste-identity';

/** One reader's tastes as saved. */
export interface StoredTastes {
  /** Strongest first. */
  tastes: SavedTaste[];
  /** Liked books that are in no taste. */
  alone: TasteWork[];
  /** Liked books too little is known of to compare. */
  unknown: TasteWork[];
  /** The liked books, by key, that these tastes were worked out from. */
  judged?: string[];
  /** Those that found no home, with what was known of each: they wait for a new book to join them. */
  passedOver?: Record<string, string>;
  /** Hidden tastes that the last builds did not find, kept so that they come back hidden. */
  resting?: SavedTaste[];
}

export interface ReaderTastes extends StoredTastes {
  builtAt: Date;
}

/** Those hidden longest ago go first. */
const MAX_RESTING = 50;

@Injectable()
export class TasteStoreRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async find(userId: number): Promise<ReaderTastes | null> {
    const [row] = await this.db.select().from(discoverTastes).where(eq(discoverTastes.userId, userId));
    return row ? { ...row.tastes, builtAt: row.builtAt } : null;
  }

  /** Saves a build. A taste hidden or shown again while the build ran keeps what the reader chose. */
  async save(userId: number, built: StoredTastes, builtAt: Date): Promise<ReaderTastes> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(discoverTastes).where(eq(discoverTastes.userId, userId)).for('update');
      const hidden = new Map(row?.tastes.tastes.map((taste) => [taste.id, taste.hidden]));
      const found = new Set(built.tastes.map(({ id }) => id));
      const resting = [...(row?.tastes.tastes ?? []), ...(row?.tastes.resting ?? [])]
        .filter((taste) => taste.hidden && !found.has(taste.id))
        .slice(0, MAX_RESTING);
      const tastes: StoredTastes = {
        ...built,
        resting,
        tastes: built.tastes.map((taste) => ({ ...taste, hidden: hidden.get(taste.id) ?? taste.hidden })),
      };
      await tx
        .insert(discoverTastes)
        .values({ userId, tastes, builtAt })
        .onConflictDoUpdate({ target: discoverTastes.userId, set: { tastes, builtAt } });
      return { ...tastes, builtAt };
    });
  }

  /** The changed taste, or null when this reader has none with this id. */
  async setHidden(userId: number, id: string, hidden: boolean): Promise<SavedTaste | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(discoverTastes).where(eq(discoverTastes.userId, userId)).for('update');
      const taste = row?.tastes.tastes.find((saved) => saved.id === id);
      if (!taste) return null;
      const changed = { ...taste, hidden };
      const tastes = { ...row.tastes, tastes: row.tastes.tastes.map((saved) => (saved === taste ? changed : saved)) };
      await tx.update(discoverTastes).set({ tastes }).where(eq(discoverTastes.userId, userId));
      return changed;
    });
  }
}
