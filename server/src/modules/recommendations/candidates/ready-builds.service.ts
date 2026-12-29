import { Injectable } from '@nestjs/common';

import { DiscoverStoreRepository } from '../discover-store.repository';
import { DAY_MS } from '../discover.constants';
import { TasteSettingsService } from '../tastes/taste-settings.service';

/** Where it is kept how much became ready for each reader, by user ID. */
export const READY_BOOKS = 'ready-books';
/** Enough for a new page: this many award, list or library-list books. */
export const ENOUGH_READY = 100;
/** A book the reader has an opinion of says more, as tastes are made of those: ten of them are enough. */
export const OWN_BOOK_COUNTS = 10;

interface Ready {
  count: number;
  /** When a build was last asked for because of this (ms). */
  askedAt: number | null;
}

/** Asks for a reader's next build once enough books became ready to compare since the last one asked for, at most once a day. */
@Injectable()
export class ReadyBuildsService {
  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly tastes: TasteSettingsService,
  ) {}

  /** `others` of the books are nobody's own. Returns how many builds were asked for. */
  async add(readers: readonly number[], own: ReadonlyMap<number, number>, others: number, now: number): Promise<number> {
    if (!readers.length || !(await this.tastes.get()).enabled) return 0;
    const saved = await this.cache.getMany<Ready>('feel', READY_BOOKS, readers.map(String));
    const rows = new Map<string, Ready>();
    let asked = 0;
    for (const reader of readers) {
      const before = saved.get(String(reader)) ?? { count: 0, askedAt: null };
      const count = before.count + others + (own.get(reader) ?? 0) * OWN_BOOK_COUNTS;
      const due = count >= ENOUGH_READY && (before.askedAt === null || now - before.askedAt >= DAY_MS);
      // A running build may have read past these books already, so they stay counted until a build can be asked for.
      const scheduled = due && (await this.cache.requestBuild(reader, new Date(now)));
      if (scheduled) asked++;
      if (scheduled || count !== before.count) rows.set(String(reader), scheduled ? { count: 0, askedAt: now } : { ...before, count });
    }
    await this.cache.setMany('feel', READY_BOOKS, rows);
    return asked;
  }
}
