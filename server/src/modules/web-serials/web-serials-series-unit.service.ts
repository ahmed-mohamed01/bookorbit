import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';

import { SeriesIdentityService } from '../../common/services/series-identity.service';
import { SeriesMembershipService, type SeriesMembershipRef } from '../../common/services/series-membership.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { describeError } from './web-serials-log.utils';
import { WebSerialsSchemaBootstrapService } from './web-serials-schema-bootstrap.service';
import { WebSerialsRepository } from './web-serials.repository';

const MARK_EVENT = 'web_serials.mark_chapter';
const BACKFILL_EVENT = 'web_serials.chapter_unit_backfill';
const BATCH_SIZE = 200;

export type ChapterUnitBackfillOutcome = 'done' | 'nothing_to_do' | 'interrupted' | 'failed';

/**
 * Chapter imports are filed as chapters of their series, so the series page, gaps and Up Next keep them
 * apart from volumes. EPUB chapters filed before units existed are classified once at boot: the backfill
 * only selects chapter EPUBs whose primary membership has no unit, so it finds nothing once they are done.
 * CBZ chapters are left to upstream, whose path rules rewrite their unit on every scan.
 */
@Injectable()
export class WebSerialsSeriesUnitService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WebSerialsSeriesUnitService.name);
  private readonly controller = new AbortController();

  constructor(
    private readonly repo: WebSerialsRepository,
    private readonly bootstrap: WebSerialsSchemaBootstrapService,
    private readonly memberships: SeriesMembershipService,
    private readonly identity: SeriesIdentityService,
  ) {}

  onApplicationBootstrap(): void {
    void this.backfill();
  }

  onModuleDestroy(): void {
    this.controller.abort();
  }

  /** Never throws: the book is already filed, and a missing unit only makes it read as a volume. */
  async markChapter(bookId: number, seriesName: string): Promise<boolean> {
    const startedAt = Date.now();
    try {
      const key = this.identity.normalizeName(seriesName);
      if (!key) return false;
      const current = await this.memberships.findByBookId(bookId);
      return await this.writeChapter(
        bookId,
        current,
        current.find((membership) => this.identity.normalizeName(membership.seriesName) === key),
      );
    } catch (err) {
      const { errorClass, message } = describeError(err);
      this.logger.warn(
        `[${MARK_EVENT}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - chapter unit not recorded`,
      );
      return false;
    }
  }

  async backfill(): Promise<ChapterUnitBackfillOutcome> {
    const startedAt = Date.now();
    const signal = this.controller.signal;
    let booksChecked = 0;
    let booksUpdated = 0;
    try {
      await this.bootstrap.ready;
      let rows = await this.repo.findChapterUnitBackfillBookIds(0, BATCH_SIZE);
      if (rows.length === 0) return 'nothing_to_do';

      this.logger.log(`[${BACKFILL_EVENT}] [start] batchSize=${BATCH_SIZE} - chapter unit backfill started`);
      let interrupted = false;
      while (rows.length > 0) {
        if (signal.aborted) {
          interrupted = true;
          break;
        }
        booksChecked += rows.length;
        const byBook = await this.memberships.findByBookIds(rows);
        for (const bookId of rows) {
          const current = byBook.get(bookId) ?? [];
          if (
            await this.writeChapter(
              bookId,
              current,
              current.find((membership) => membership.displayOrder === 0),
            )
          )
            booksUpdated += 1;
        }
        rows = await this.repo.findChapterUnitBackfillBookIds(rows[rows.length - 1]!, BATCH_SIZE);
      }

      this.logger.log(
        `[${BACKFILL_EVENT}] [end] durationMs=${Date.now() - startedAt} booksChecked=${booksChecked} booksUpdated=${booksUpdated} completed=${!interrupted} - chapter unit backfill finished`,
      );
      return interrupted ? 'interrupted' : 'done';
    } catch (err) {
      const { errorClass, message } = describeError(err);
      this.logger.error(
        `[${BACKFILL_EVENT}] [fail] durationMs=${Date.now() - startedAt} booksChecked=${booksChecked} booksUpdated=${booksUpdated} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - chapter unit backfill failed`,
      );
      return 'failed';
    }
  }

  /** Re-sends every membership the book has, so marking one series never drops the others. */
  private async writeChapter(bookId: number, current: SeriesMembershipRef[], target: SeriesMembershipRef | undefined): Promise<boolean> {
    if (!target || target.unit === 'chapter') return false;
    await this.memberships.replaceForBook(
      bookId,
      current.map((membership) => ({
        seriesName: membership.seriesName,
        seriesIndex: membership.seriesIndex,
        unit: membership.seriesId === target.seriesId ? 'chapter' : membership.unit,
        volumeIndex: membership.volumeIndex,
      })),
    );
    return true;
  }
}
