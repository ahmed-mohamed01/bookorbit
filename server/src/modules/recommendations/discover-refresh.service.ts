import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';

import { queryFailureReason } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { appConfig } from '../../config/config';
import {
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  AchievementEventsService,
} from '../achievement/achievement-events.service';
import { DiscoverBuilderService } from './discover-builder.service';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverStoreRepository } from './discover-store.repository';
import {
  DISCOVER_DISMISSAL_GRACE_PERIOD_MS,
  DISCOVER_IDLE_MS,
  DISCOVER_READER_TITLE_TTL_MS,
  DISCOVER_RETRY_MS,
  DISCOVER_SOURCE_FAILURE_RETRY_MS,
  MAX_LIKED_SEEDS,
} from './discover.constants';
import { DiscoverSourceError } from './providers/discover-source';

const MINUTE_MS = 60_000;
const MAX_CLAIMS = 5;

@Injectable()
export class DiscoverRefreshService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscoverRefreshService.name);
  private running = false;

  constructor(
    private readonly events: AchievementEventsService,
    private readonly store: DiscoverStoreRepository,
    private readonly reading: DiscoverReadingRepository,
    private readonly builder: DiscoverBuilderService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {}

  onModuleInit(): void {
    this.events.on(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, this.handleChange);
    this.events.on(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, this.handleChange);
  }

  onModuleDestroy(): void {
    this.events.off(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, this.handleChange);
    this.events.off(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, this.handleChange);
  }

  private readonly handleChange = ({ userId }: { userId: number }): void => {
    const at = Date.now();
    void this.store.markDue(userId, new Date(at + 2 * MINUTE_MS)).catch((error: unknown) => {
      this.logFailure('discover.schedule', at, error, 'Could not schedule picks', userId);
    });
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

  private async refreshUser(userId: number, inactiveBefore: Date): Promise<boolean> {
    if (!(await this.reading.hasRecentActivity(userId, inactiveBefore))) {
      await this.store.clearDue(userId, inactiveBefore);
      return false;
    }

    const startedAt = new Date();
    this.logger.debug(`[discover.refresh] [start] userId=${userId} - picks refresh started`);
    const dismissalCutoff = new Date(startedAt.getTime() - DISCOVER_DISMISSAL_GRACE_PERIOD_MS);
    const [dismissals, likes] = await Promise.all([this.store.dismissals(userId, dismissalCutoff), this.store.likes(userId, MAX_LIKED_SEEDS)]);
    const result = await this.builder.build(userId, dismissals, undefined, undefined, likes);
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
    event: 'discover.refresh' | 'discover.schedule' | 'discover.cache_purge',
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
