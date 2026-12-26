import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { NPR_FIRST_YEAR } from '../lists/list.config';
import { NprClient } from '../lists/npr.client';
import { nprBookKey, nprOpinion, parseNprWriteups, type NprWriteup } from './npr-writeups';
import type { GuardianOpinion, OpinionBook } from './opinion-sources';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Saved write-ups are kept until replaced, so a failed refresh keeps the last good copy and retries the next day. */
const PAST_YEAR_REFRESH_MS = 14 * DAY_MS;
const CURRENT_YEAR_REFRESH_MS = 7 * DAY_MS;
const RETRY_MS = DAY_MS;
/** Renamed when the book key changes, so every year is fetched again under the new keys within minutes. */
const DOMAIN = 'npr-3';
const MAX_SHOWN = 2;

interface YearMark {
  /** When to fetch the year again. */
  dueAt: number;
}

/** Keeps NPR's staff write-ups, one year's file a minute, so a book page only reads what is saved. */
@Injectable()
export class NprWriteupsService {
  private readonly logger = new Logger(NprWriteupsService.name);
  private running = false;

  constructor(
    private readonly npr: NprClient,
    private readonly cache: DiscoverStoreRepository,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {}

  /** The book's saved write-ups, newest year first. Empty until its year has been fetched, or on a cache failure. */
  async forBook(book: OpinionBook): Promise<GuardianOpinion[]> {
    const key = nprBookKey(book.title, book.author);
    if (!key) return [];
    const startedAt = Date.now();
    try {
      const keys = this.years().map((year) => `${year}:${key}`);
      const found = await this.cache.getMany<NprWriteup>('npr-writeup', DOMAIN, keys);
      return [...found.values()]
        .sort((a, b) => b.year - a.year)
        .slice(0, MAX_SHOWN)
        .map(nprOpinion);
    } catch (error) {
      this.logFailure('operation=read_writeups', startedAt, error, 'Could not read saved NPR write-ups');
      return [];
    }
  }

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    this.running = true;
    try {
      await this.refreshDue(Date.now());
    } finally {
      this.running = false;
    }
  }

  /** Fetches the most out-of-date year, if any is due. Returns the year fetched. */
  async refreshDue(now: number): Promise<number | null> {
    const years = this.years(now);
    let marks: Map<string, YearMark>;
    const readAt = Date.now();
    try {
      marks = await this.cache.getMany<YearMark>('npr-year', DOMAIN, years.map(String));
    } catch (error) {
      this.logFailure('operation=read_marks', readAt, error, 'Could not read NPR year marks');
      return null;
    }
    // Years never fetched come first, newest first, then the one waiting longest.
    const due = years
      .filter((year) => (marks.get(String(year))?.dueAt ?? 0) <= now)
      .sort((a, b) => (marks.get(String(a))?.dueAt ?? 0) - (marks.get(String(b))?.dueAt ?? 0) || b - a);
    const year = due[0];
    if (year === undefined) return null;

    const startedAt = Date.now();
    const current = year === years[0];
    try {
      const writeups = parseNprWriteups(await this.npr.detail(year), year);
      await this.cache.setMany('npr-writeup', DOMAIN, new Map([...writeups].map(([key, writeup]) => [`${year}:${key}`, writeup])));
      await this.cache.set('npr-year', DOMAIN, String(year), {
        dueAt: now + (current ? CURRENT_YEAR_REFRESH_MS : PAST_YEAR_REFRESH_MS),
      } satisfies YearMark);
      this.logger.debug(
        `[discover.npr_writeups] [end] year=${year} durationMs=${Date.now() - startedAt} writeups=${writeups.size} - NPR write-ups saved`,
      );
    } catch (error) {
      this.logFailure(`year=${year}`, startedAt, error, 'Could not refresh NPR write-ups');
      await this.cache.set('npr-year', DOMAIN, String(year), { dueAt: now + RETRY_MS } satisfies YearMark).catch(() => undefined);
    }
    return year;
  }

  private logFailure(fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.npr_writeups] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`,
    );
  }

  /** Every Books We Love year, newest first. */
  private years(now = Date.now()): number[] {
    const latest = new Date(now).getUTCFullYear();
    return Array.from({ length: latest - NPR_FIRST_YEAR + 1 }, (_, index) => latest - index);
  }
}
