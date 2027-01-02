import {
  DISCOVER_LOOKUP_FAILURE_ALERT,
  NotificationType,
  Permission,
  type DiscoverLookupFailure,
  type DiscoverReviewFetching,
} from '@bookorbit/types';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { NotificationService } from '../../notification/notification.service';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { RedditBookReviewsService, type RedditRead } from '../threads/reddit-book-reviews.service';
import { RedditClient } from '../threads/reddit.client';
import { ReviewFetchSettingsService } from './review-fetch-settings.service';

const KEY = ['feel', 'reddit-lookup-failures', 'recent'] as const;
const OUTAGE_KEY = ['feel', 'reddit-lookup-failures', 'outage'] as const;
const MAX_KEPT = 500;
const READS_TO_ALERT = 3;
/** After this long without a failed read nothing was tried. The daily limit of one book leaves almost a day, a Retry-After up to one. */
const MAX_GAP_MS = 25 * 60 * 60_000;

const PARTS = {
  searches: 'Searches are failing, so no new discussions are read.',
  discussions: 'Reading discussions is failing.',
  both: 'Searches and reading discussions are failing.',
};

const REASONS: Record<DiscoverLookupFailure, string> = {
  timeout: 'Reddit did not answer in time.',
  server_error: 'Reddit had a server error.',
  rate_limit: 'Reddit limited the rate of requests.',
  ai: 'The AI model could not read the threads.',
  other: 'The cause is not known.',
};

type Failure = { at: number; reason: DiscoverLookupFailure };
type State = { told: boolean; entries: Failure[] };
/** One kind of read since its first failure after its last success. */
type Down = { since: number; last: number; ids: string[] };
/** `told` covers both alerts. Failures up to `covered` belong to an outage the admins were told about. */
type Outage = { kinds: Partial<Record<RedditRead['kind'], Down>>; told: boolean; covered?: number; last?: number };
type RecentFailures = NonNullable<DiscoverReviewFetching['reddit']['failures']>;

@Injectable()
export class RedditLookupFailuresService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedditLookupFailuresService.name);
  private last: Promise<unknown> = Promise.resolve();
  // Sent, but not saved yet.
  private countTold = false;
  private outageTold = false;

  constructor(
    private readonly reviews: RedditBookReviewsService,
    private readonly store: DiscoverStoreRepository,
    private readonly notifications: NotificationService,
    private readonly reddit: RedditClient,
    private readonly settings: ReviewFetchSettingsService,
  ) {}

  onModuleInit(): void {
    this.reviews.onLookupFailed = this.onLookupFailed;
    this.reviews.onRead = this.onRead;
  }

  onModuleDestroy(): void {
    if (this.reviews.onLookupFailed === this.onLookupFailed) this.reviews.onLookupFailed = undefined;
    if (this.reviews.onRead === this.onRead) this.reviews.onRead = undefined;
  }

  record(reason: DiscoverLookupFailure): Promise<void> {
    const at = Date.now();
    return this.inTurn(async () => {
      const state = await this.read(at);
      const entries = [...state.entries, { at, reason }].slice(-MAX_KEPT);
      await this.store.set(...KEY, { told: state.told, entries });
      this.countTold = false;
      if (state.told || entries.length <= DISCOVER_LOOKUP_FAILURE_ALERT) return;
      const outage = await this.readOutage(at);
      if (outage.told || entries.filter((entry) => entry.at > (outage.covered ?? 0)).length <= DISCOVER_LOOKUP_FAILURE_ALERT) return;
      await this.tellCount(entries.length, reason);
      this.countTold = true;
      if (Object.values(outage.kinds).some(enoughFailed)) {
        this.outageTold = true;
        await this.saveOutage({ ...outage, told: true });
      }
      await this.store.set(...KEY, { told: true, entries });
      this.countTold = false;
    });
  }

  recordRead({ kind, id, failure }: RedditRead): Promise<void> {
    const at = Date.now();
    return this.inTurn(async () => {
      const outage = await this.readOutage(at);
      const down = outage.kinds[kind];
      if (!failure) {
        if (!down) return;
        delete outage.kinds[kind];
        const over = !Object.keys(outage.kinds).length;
        return this.saveOutage(over && outage.told ? { kinds: {}, told: false, covered: at, last: outage.last } : outage);
      }
      // A kind that only waits for a read to clear it does not join a new outage to an old one.
      const joined = down || Object.values(outage.kinds).some(({ last }) => !isOver(last, at));
      const current: Outage = joined
        ? { ...outage, last: at }
        : { kinds: {}, told: false, covered: outage.told ? outage.last : outage.covered, last: at };
      const { since, ids }: Pick<Down, 'since' | 'ids'> = down && !isOver(down.last, at) ? down : { since: at, ids: [] };
      current.kinds[kind] = { since, last: at, ids: ids.includes(id) || ids.length >= READS_TO_ALERT ? ids : [...ids, id] };
      await this.saveOutage(current);
      if (current.told || at - since < DAY_MS || !enoughFailed(current.kinds[kind])) return;
      await this.tellOutage(current, failure, at);
      this.outageTold = true;
      await this.saveOutage({ ...current, told: true });
    });
  }

  recent(): Promise<RecentFailures | undefined> {
    return this.inTurn(async () => {
      const { entries, told, dropped } = await this.read(Date.now());
      if (dropped) await this.store.set(...KEY, { told, entries });
      const latest = entries.at(-1);
      return latest && { count: entries.length, reason: latest.reason, at: new Date(latest.at).toISOString() };
    });
  }

  private readonly onLookupFailed = (reason: DiscoverLookupFailure): void => {
    void this.record(reason);
  };

  private readonly onRead = (read: RedditRead): void => {
    void this.recordRead(read);
  };

  /** `told` is cleared as soon as the count is back at the limit or below, which `dropped` reports so it can be saved. */
  private async read(now: number): Promise<State & { dropped: boolean }> {
    const saved = await this.store.get<State>(...KEY);
    const entries = (saved?.entries ?? []).filter((entry) => entry.at > now - DAY_MS);
    const sent = saved?.told === true || this.countTold;
    const told = sent && entries.length > DISCOVER_LOOKUP_FAILURE_ALERT;
    if (!told) this.countTold = false;
    return { entries, told, dropped: sent && !told };
  }

  private async readOutage(now: number): Promise<Outage> {
    const saved = await this.store.get<Outage>(...OUTAGE_KEY);
    if (!saved?.last || isOver(saved.last, now)) return { kinds: {}, told: false };
    return { ...saved, kinds: { ...saved.kinds }, told: saved.told || this.outageTold };
  }

  private async saveOutage(outage: Outage): Promise<void> {
    await this.store.set(...OUTAGE_KEY, outage);
    this.outageTold = false;
  }

  private tellCount(count: number, reason: DiscoverLookupFailure): Promise<void> {
    const message = `${count} Reddit lookups failed in the last 24 hours.`;
    return this.tellAdmins('Reddit lookups are failing', message, reason, { count });
  }

  private tellOutage({ kinds }: Outage, reason: DiscoverLookupFailure, now: number): Promise<void> {
    const failing = (kind: RedditRead['kind']) => {
      const down = kinds[kind];
      return down !== undefined && enoughFailed(down) && !isOver(down.last, now);
    };
    const outage = failing('search') && failing('thread') ? 'both' : failing('search') ? 'searches' : 'discussions';
    return this.tellAdmins('Reddit reads have failed for 24 hours', PARTS[outage], reason, { outage });
  }

  private async tellAdmins(
    title: string,
    message: string,
    reason: DiscoverLookupFailure,
    meta: { count: number } | { outage: string },
  ): Promise<void> {
    const { reads, cap } = await this.reddit.status(await this.settings.read());
    await this.notifications.notify({
      type: NotificationType.RedditLookupsFailing,
      title,
      message: `${message} Latest: ${REASONS[reason]} ${reads} of ${cap} paid Reddit reads used this month.`,
      actionUrl: '/settings/fork/discovery',
      meta: { ...meta, reason, reads, cap },
      scope: { kind: 'permission', permission: Permission.ManageAppSettings },
    });
  }

  /** One at a time, as each change rewrites the whole record. A failure is logged and never reaches the caller. */
  private inTurn<T>(task: () => Promise<T>): Promise<T | undefined> {
    const startedAt = Date.now();
    const run = this.last.then(task).catch((error: unknown) => {
      const errorClass = sanitizeLogValue(error instanceof Error ? error.name : 'UnknownError');
      this.logger.warn(
        `[discover.reddit_lookup_failures] [fail] durationMs=${Date.now() - startedAt} errorClass="${errorClass}" error="could not update the failure record" - Reddit lookup failures were not updated`,
      );
      return undefined;
    });
    this.last = run;
    return run;
  }
}

function isOver(last: number, now: number): boolean {
  return now - last > MAX_GAP_MS;
}

function enoughFailed({ ids }: Down): boolean {
  return ids.length >= READS_TO_ALERT;
}
