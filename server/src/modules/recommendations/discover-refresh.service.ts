import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';

import { queryFailureReason } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { appConfig } from '../../config/config';
import {
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  AchievementEventsService,
  type BookProgressChangedPayload,
} from '../achievement/achievement-events.service';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverStoreRepository } from './discover-store.repository';
import { DISCOVER_IDLE_MS, DISCOVER_READER_TITLE_TTL_MS, DISCOVER_RETRY_MS, DISCOVER_SOURCE_FAILURE_RETRY_MS } from './discover.constants';
import { LATELY_PROGRESS } from './picking/lately';
import { DiscoverSourceError } from './providers/discover-source';

const MINUTE_MS = 60_000;
const MAX_CLAIMS = 5;
const CHANGE_DELAY_MS = 2 * MINUTE_MS;
const MAX_PROGRESS_BOOKS = 8_192;
const PROGRESS_BOOKS_PER_READER = 5;

@Injectable()
export class DiscoverRefreshService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscoverRefreshService.name);
  private running = false;
  private readonly positions = new Map<string, number>();
  private readonly progressDue = new Map<number, { dueAt: number; books: Map<number, Date> }>();

  constructor(
    private readonly events: AchievementEventsService,
    private readonly store: DiscoverStoreRepository,
    private readonly reading: DiscoverReadingRepository,
    private readonly builder: DiscoverBuilderService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {}

  onModuleInit(): void {
    this.events.on(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, this.handleProgress);
    this.events.on(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, this.handleChange);
    this.events.on(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, this.handleChange);
  }

  onModuleDestroy(): void {
    this.events.off(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, this.handleProgress);
    this.events.off(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, this.handleChange);
    this.events.off(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, this.handleChange);
  }

  private readonly handleChange = ({ userId }: { userId: number }): void => {
    this.progressDue.delete(userId);
    const at = Date.now();
    void this.store.markDue(userId, new Date(at + CHANGE_DELAY_MS)).catch((error: unknown) => {
      this.logFailure('discover.schedule', at, error, 'Could not schedule picks', userId);
    });
  };

  private readonly handleProgress = ({
    userId,
    bookId,
    progress,
    previousProgress,
    occurredAt,
  }: BookProgressChangedPayload & { previousProgress?: number | null }): void => {
    if (!Number.isFinite(progress)) return;
    const key = `${userId}:${bookId}`;
    const known = this.positions.get(key);
    if (known !== undefined && known > LATELY_PROGRESS) return;
    const before = previousProgress === undefined ? known : (previousProgress ?? 0);
    this.positions.delete(key);
    this.positions.set(key, Math.max(progress, before ?? 0));
    if (this.positions.size > MAX_PROGRESS_BOOKS) this.positions.delete(this.positions.keys().next().value!);
    if (before === undefined || before > LATELY_PROGRESS || progress <= LATELY_PROGRESS || progress >= 100) return;
    const now = Date.now();
    const queued = this.progressDue.get(userId) ?? { dueAt: now + CHANGE_DELAY_MS, books: new Map<number, Date>() };
    if (queued.books.size === PROGRESS_BOOKS_PER_READER) queued.books.delete(queued.books.keys().next().value!);
    queued.books.set(bookId, occurredAt ?? new Date(now));
    this.progressDue.set(userId, queued);
  };

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test') return;
    await this.refreshDue();
  }

  async refreshDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const startedAt = Date.now();

    try {
      const users = await this.store.takeDue(new Date(startedAt), MAX_CLAIMS);
      for (const userId of users) this.progressDue.delete(userId);
      await this.refreshProgress(startedAt);
      if (users.length === 0) return;
      this.logger.debug(`[discover.refresh] [start] claimed=${users.length} - scheduled refresh started`);
      let saved = 0;
      let skipped = 0;
      let failed = 0;
      let deferred = 0;

      for (const [index, userId] of users.entries()) {
        const attemptAt = Date.now();
        try {
          if (await this.refreshUser(userId, new Date(attemptAt - DISCOVER_IDLE_MS))) saved++;
          else skipped++;
        } catch (error) {
          failed++;
          this.logFailure('discover.refresh', attemptAt, error, 'Could not refresh picks', userId);
          const failedAt = new Date();
          const retryAt = new Date(failedAt.getTime() + DISCOVER_RETRY_MS);
          const sourceFailed = error instanceof DiscoverSourceError && error.scope === 'source';
          const userRetryAt = sourceFailed ? new Date(failedAt.getTime() + DISCOVER_SOURCE_FAILURE_RETRY_MS) : retryAt;
          await this.store.recordFailure(userId, userRetryAt, failedAt).catch((recordError: unknown) => {
            this.logFailure('discover.refresh', attemptAt, recordError, 'Could not record retry', userId);
          });
          if (sourceFailed) {
            const remaining = users.slice(index + 1);
            await this.store.deferDue(remaining, retryAt);
            deferred = remaining.length;
            break;
          }
        }
      }

      this.logger.debug(
        `[discover.refresh] [end] durationMs=${Date.now() - startedAt} claimed=${users.length} saved=${saved} skipped=${skipped} failed=${failed} deferred=${deferred} - scheduled refresh finished`,
      );
    } catch (error) {
      this.logFailure('discover.refresh', startedAt, error, 'Could not process claimed users');
    } finally {
      this.running = false;
    }
  }

  private async refreshProgress(now: number): Promise<void> {
    let claims = 0;
    for (const [userId, queued] of this.progressDue) {
      if (queued.dueAt > now) continue;
      if (claims++ === MAX_CLAIMS) break;
      this.progressDue.delete(userId);
      const startedAt = Date.now();
      try {
        const state = await this.store.getState(userId);
        if (state?.state !== 'ready' || !state.sections?.length || !state.generatedAt) continue;
        if (!(await this.reading.hasRecentActivity(userId, new Date(now - DISCOVER_IDLE_MS)))) continue;
        this.logger.debug(`[discover.refresh_lately] [start] userId=${userId} books=${queued.books.size} - reordering saved picks`);
        const dismissed = await this.store.dismissals(userId);
        const sections = await this.builder.reorderSaved(userId, state.sections, dismissed, new Date(now), queued.books);
        const changed = sections !== state.sections;
        if (changed) await this.store.saveReorderedSections(userId, state.generatedAt, sections);
        this.logger.debug(
          `[discover.refresh_lately] [end] userId=${userId} durationMs=${Date.now() - startedAt} changed=${changed} - saved-data reorder completed`,
        );
      } catch (error) {
        this.logFailure('discover.refresh_lately', startedAt, error, 'Could not reorder picks after reading progress', userId);
      }
    }
  }

  private async refreshUser(userId: number, inactiveBefore: Date): Promise<boolean> {
    if (!(await this.reading.hasRecentActivity(userId, inactiveBefore))) {
      await this.store.clearDue(userId, inactiveBefore);
      return false;
    }

    const startedAt = new Date();
    this.logger.debug(`[discover.refresh] [start] userId=${userId} - picks refresh started`);
    const [dismissals, likes] = await Promise.all([this.store.dismissals(userId), this.store.likes(userId)]);
    const result = await this.builder.build(userId, dismissals, undefined, startedAt, likes);
    const finishedAt = new Date();
    await this.store.saveBuild(userId, result, startedAt, finishedAt);
    this.logger.debug(
      `[discover.refresh] [end] userId=${userId} durationMs=${Date.now() - startedAt.getTime()} state=${result.state} - picks refresh saved`,
    );
    return true;
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeCache(): Promise<void> {
    if (this.app.nodeEnv === 'test') return;
    const startedAt = Date.now();
    try {
      await this.store.purgeCache(new Date(startedAt - DISCOVER_READER_TITLE_TTL_MS));
    } catch (error) {
      this.logFailure('discover.cache_purge', startedAt, error, 'Could not purge the provider cache');
    }
  }

  private logFailure(
    event: 'discover.refresh' | 'discover.refresh_lately' | 'discover.schedule' | 'discover.cache_purge',
    startedAt: number,
    error: unknown,
    message: string,
    userId?: number,
  ): void {
    const user = userId === undefined ? '' : `userId=${userId} `;
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const detail = queryFailureReason(error) ?? (error instanceof Error && error.message ? error.message : message);
    this.logger.warn(
      `[${event}] [fail] ${user}durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(detail)}" - ${message}`,
    );
  }
}
