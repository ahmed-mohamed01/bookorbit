import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { SeriesIdentityService } from '../../common/services/series-identity.service';
import { SeriesMembershipService, type SeriesMembershipRef } from '../../common/services/series-membership.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { NameRulesService } from '../name-rules/name-rules.service';
import { describeError } from './web-serials-log.utils';
import { WebSerialsSchemaBootstrapService } from './web-serials-schema-bootstrap.service';
import { WebSerialsRepository, type WebSerialsTransaction } from './web-serials.repository';

const MARK_EVENT = 'web_serials.mark_chapter';
const BACKFILL_EVENT = 'web_serials.chapter_unit_backfill';
const BATCH_SIZE = 200;
const MARK_ATTEMPTS = 3;
const MARK_RETRY_DELAY_MS = 25;

export type ChapterUnitBackfillOutcome = 'done' | 'nothing_to_do' | 'interrupted' | 'failed';

/**
 * Chapter imports are filed as chapters of their series, so the series page, gaps and Up Next keep them
 * apart from volumes. EPUB chapters filed before units existed are classified once at boot: the backfill
 * only selects chapter EPUBs whose primary membership has no unit.
 * CBZ chapters are left to upstream, whose path rules rewrite their unit on every scan.
 */
@Injectable()
export class WebSerialsSeriesUnitService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WebSerialsSeriesUnitService.name);
  private readonly controller = new AbortController();
  private chapterMarkFailed = false;
  private flagClearPending = false;

  constructor(
    private readonly repo: WebSerialsRepository,
    private readonly bootstrap: WebSerialsSchemaBootstrapService,
    private readonly memberships: SeriesMembershipService,
    private readonly identity: SeriesIdentityService,
    private readonly bookChanges: BookChangesService,
    private readonly nameRules: NameRulesService,
  ) {}

  onApplicationBootstrap(): void {
    void this.backfill();
  }

  onModuleDestroy(): void {
    this.controller.abort();
  }

  /** Never throws: the book is already filed, and a missing unit only makes it read as a volume. */
  async markChapter(bookId: number, seriesName: string, { onlyIfUnitUnset = false } = {}): Promise<boolean> {
    const startedAt = Date.now();
    if (this.flagClearPending) await this.tryClearBackfillFlag(bookId, startedAt);
    try {
      // The book was filed under the name a remembered merge gives the series.
      const key = this.identity.normalizeName((await this.nameRules.current()).single('series', seriesName));
      if (!key) return false;
      const matches = (membership: SeriesMembershipRef) =>
        (!onlyIfUnitUnset || membership.unit === null) && this.identity.normalizeName(membership.seriesName) === key;
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.updateChapter(bookId, matches);
        } catch (err) {
          if (attempt === MARK_ATTEMPTS) throw err;
          await delay(MARK_RETRY_DELAY_MS * attempt);
        }
      }
    } catch (err) {
      this.chapterMarkFailed = true;
      const { errorClass, message } = describeError(err);
      this.logger.warn(
        `[${MARK_EVENT}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - chapter unit not recorded`,
      );
      await this.tryClearBackfillFlag(bookId, startedAt);
      return false;
    }
  }

  private async tryClearBackfillFlag(bookId: number, startedAt: number): Promise<void> {
    try {
      await this.clearBackfillFlag();
    } catch (err) {
      const { errorClass, message } = describeError(err);
      this.logger.warn(
        `[${MARK_EVENT}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - could not clear chapter backfill flag`,
      );
    }
  }

  private async clearBackfillFlag(): Promise<void> {
    this.flagClearPending = false;
    try {
      await this.repo.clearChapterUnitBackfillDone();
    } catch (err) {
      this.flagClearPending = true;
      throw err;
    }
  }

  async backfill(): Promise<ChapterUnitBackfillOutcome> {
    const startedAt = Date.now();
    const signal = this.controller.signal;
    let booksChecked = 0;
    let booksUpdated = 0;
    try {
      await this.bootstrap.ready;
      if (await this.repo.isChapterUnitBackfillDone()) return 'nothing_to_do';

      let afterBookId = 0;
      while (!signal.aborted) {
        const rows = await this.repo.findChapterUnitBackfillBookIds(afterBookId, BATCH_SIZE);
        if (rows.length === 0) break;
        if (afterBookId === 0) this.logger.log(`[${BACKFILL_EVENT}] [start] batchSize=${BATCH_SIZE} - chapter unit backfill started`);
        for (const bookId of rows) {
          if (signal.aborted) break;
          booksChecked += 1;
          if (await this.updateChapter(bookId, (membership) => membership.displayOrder === 0 && membership.unit === null)) booksUpdated += 1;
        }
        afterBookId = rows[rows.length - 1]!;
      }

      const interrupted = signal.aborted;
      if (!interrupted && !this.chapterMarkFailed) {
        await this.repo.markChapterUnitBackfillDone();
        if (this.chapterMarkFailed) await this.clearBackfillFlag();
      }
      if (afterBookId !== 0) {
        this.logger.log(
          `[${BACKFILL_EVENT}] [end] durationMs=${Date.now() - startedAt} booksChecked=${booksChecked} booksUpdated=${booksUpdated} completed=${!interrupted} - chapter unit backfill finished`,
        );
      }
      if (interrupted) return 'interrupted';
      return afterBookId === 0 ? 'nothing_to_do' : 'done';
    } catch (err) {
      const { errorClass, message } = describeError(err);
      this.logger.error(
        `[${BACKFILL_EVENT}] [fail] durationMs=${Date.now() - startedAt} booksChecked=${booksChecked} booksUpdated=${booksUpdated} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - chapter unit backfill failed`,
      );
      return 'failed';
    }
  }

  private async updateChapter(bookId: number, matches: (membership: SeriesMembershipRef) => boolean): Promise<boolean> {
    const changed = await this.repo.transaction(async (tx) => {
      await this.repo.lockChapterMetadata(bookId, tx);
      const current = await this.memberships.findByBookId(bookId, tx);
      return this.writeChapter(bookId, current, current.find(matches), tx);
    });
    if (changed) this.bookChanges.notify({ bookIds: [bookId] });
    return changed;
  }

  /** Re-sends every membership the book has, so marking one series never drops the others. */
  private async writeChapter(
    bookId: number,
    current: SeriesMembershipRef[],
    target: SeriesMembershipRef | undefined,
    tx: WebSerialsTransaction,
  ): Promise<boolean> {
    if (!target || target.unit === 'chapter') return false;
    await this.memberships.replaceForBook(
      bookId,
      current.map((membership) => ({
        seriesName: membership.seriesName,
        seriesIndex: membership.seriesIndex,
        unit: membership.seriesId === target.seriesId ? 'chapter' : membership.unit,
        volumeIndex: membership.volumeIndex,
      })),
      tx,
    );
    return true;
  }
}
