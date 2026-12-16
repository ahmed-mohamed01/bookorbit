import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import {
  coverJudged,
  coverSearched,
  DiscoverCoverCheck,
  isGoogleBooksCover,
  needsCoverCheck,
  retryCoverCheckAt,
  withRejectedCover,
} from '../pipeline/cover-check';
import { sameWork } from '../pipeline/work-identity';
import { DiscoverSourceError } from '../providers/discover-source';
import { reusableAwardItems } from './award-detail-reuse';
import { AwardMatcherService, unmatchedAwardItem } from './award-matcher.service';
import { parseAwardYears, type AwardBook, type AwardResult } from './award-parser';
import { AwardStoreRepository, type AwardItem, type ClaimedAwardYear, type StoredAward } from './award-store.repository';
import { AWARD_DAY_MS, bookDetail, bookDue, mergeYear, withEarlierDetails, yearFromLatest, yearItems, type AwardYear } from './award-year';
import { AWARDS, type AwardId } from './award.config';
import { OUTAGE_LOOKUPS } from '../lists/list-refresh.service';
import { WikipediaClient } from './wikipedia.client';

interface HistoryLookups {
  failed: number;
  total: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RETRY_MS = 6 * HOUR_MS;
const UNMATCHED_INTERVAL_MS = 24 * HOUR_MS;
const REFRESH_INTERVAL_MS = 7 * 24 * HOUR_MS;
const OLDER_YEAR_WAIT_MS = 7 * 24 * HOUR_MS;
// Older years take turns until this much of the minute is used, so a backfill over decades of
// awards finishes in hours, not days. Provider throttling backs off on its own and ticks never overlap.
export const HISTORY_TICK_BUDGET_MS = 45_000;

/**
 * Whether a newer year on the page can be believed. The saved winner, still under its own year, proves the years
 * mean what they did, however many were skipped. Under another year it proves they were relabelled.
 */
function followsSaved([newest, ...earlier]: AwardResult[], saved: StoredAward): boolean {
  const winners = saved.items.flatMap(({ item }) => (item.reason.kind === 'award' && item.reason.result === 'winner' ? [item] : []));
  const years = [newest, ...earlier].flatMap(({ year, books }) =>
    books.some((book) => book.result === 'winner' && winners.some((winner) => sameWork(winner, book))) ? [year] : [],
  );
  return years.length ? years.includes(saved.year) : newest.year === saved.year + 1;
}

@Injectable()
export class AwardRefreshService {
  private readonly logger = new Logger(AwardRefreshService.name);
  private running = false;
  private coverChecksScheduled = false;

  constructor(
    private readonly store: AwardStoreRepository,
    private readonly wikipedia: WikipediaClient,
    private readonly matcher: AwardMatcherService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
    @Inject(DiscoverCoverCheck) private readonly covers: Pick<DiscoverCoverCheck, 'verdict'>,
  ) {}

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    this.running = true;
    const startedAt = Date.now();
    try {
      if (!this.coverChecksScheduled) {
        await this.store.scheduleCoverChecks(new Date(startedAt));
        this.coverChecksScheduled = true;
      }
      const id = await this.store.takeDue(new Date(startedAt));
      if (id) await this.refresh(id);
      else {
        const lookups: HistoryLookups = { failed: 0, total: 0 };
        while (Date.now() - startedAt < HISTORY_TICK_BUDGET_MS) {
          const year = await this.store.takeHistoryDue(new Date());
          if (!year) break;
          if (await this.enrichHistory(year, lookups)) break;
        }
      }
    } catch (error) {
      this.logFailure('discover.award_refresh', startedAt, error, 'Could not claim or reschedule an award');
    } finally {
      this.running = false;
    }
  }

  private async refresh(id: AwardId): Promise<void> {
    const startedAt = Date.now();
    this.logger.debug(`[discover.award_refresh] [start] awardId=${id} - award refresh started`);
    try {
      const items = await this.update(id);
      this.logger.debug(
        `[discover.award_refresh] [end] awardId=${id} durationMs=${Date.now() - startedAt} books=${items.length} unmatched=${items.filter(({ matched }) => !matched).length} incomplete=${items.filter(({ failed }) => failed).length} - award refresh saved`,
      );
    } catch (error) {
      this.logFailure('discover.award_refresh', startedAt, error, 'Could not refresh the award', id);
      await this.store.recordFailure(id, new Date(Date.now() + RETRY_MS));
    }
  }

  private async update(id: AwardId): Promise<AwardItem[]> {
    const config = AWARDS.find((award) => award.id === id)!;
    const saved = await this.store.find(id);
    const results = parseAwardYears(await this.wikipedia.wikitext(config.page), config);
    const result = await this.believable(results, saved);

    const historical = new Map<number, AwardYear>((await this.store.history(id)).map((entry) => [entry.year, entry]));
    const previous = saved ? yearFromLatest(saved) : undefined;
    if (previous) historical.set(previous.year, previous);
    const earlier = results.filter(({ year }) => year < result.year).map((entry) => mergeYear(entry, historical.get(entry.year)));
    if (previous && previous.year < result.year && !earlier.some(({ year }) => year === previous.year)) earlier.push(previous);

    const known = yearItems(mergeYear(result, historical.get(result.year) ?? previous));
    const reusable = await this.reusable(
      id,
      result.books.filter((_book, index) => {
        const { item, matched, failed } = known[index];
        return !matched || !item.coverUrl || failed;
      }),
    );
    const items: AwardItem[] = [];
    for (const [index, book] of result.books.entries()) {
      const kept = known[index].matched ? await this.withCoverJudged(known[index]) : undefined;
      // A provider that was down may have had the missing details.
      if (kept?.item.coverUrl && !kept.failed) {
        items.push(kept);
        continue;
      }
      const found = await this.detailsFor(id, book, reusable, !kept, (kept ?? known[index]).rejectedCovers);
      items.push(kept ? { ...found, item: withEarlierDetails(found.item, kept.item, coverJudged(kept)), matched: true } : found);
    }

    const refreshedAt = new Date();
    const interval = items.every(({ matched, failed }) => matched && !failed) ? REFRESH_INTERVAL_MS : UNMATCHED_INTERVAL_MS;
    await this.store.save({ awardId: id, year: result.year, items, refreshedAt }, new Date(refreshedAt.getTime() + interval), earlier);
    return items;
  }

  /** Looks up the year's due books. Returns true when the lookups look like a provider outage and the backfill pauses. */
  private async enrichHistory(claim: ClaimedAwardYear, lookups: HistoryLookups): Promise<boolean> {
    const { awardId, year, books, details } = claim;
    const startedAt = Date.now();
    try {
      if (!(await this.judgeCovers(claim))) return false;
      // Judging takes time, and a cover it dropped makes its book due now.
      const judgedAt = new Date();
      const due = books.flatMap((book, index) => (bookDue(details[index], judgedAt) ? [{ book, index }] : []));
      // Books that failed before must not use up every turn of those never looked up.
      due.sort((a, b) => Number(!!details[a.index]) - Number(!!details[b.index]));
      // Moves the year's next attempt forward, or the claim would come straight back with nothing to do.
      if (!due.length) {
        await this.store.saveHistoryProgress(claim, new Date());
        return false;
      }
      this.logger.debug(`[discover.award_history] [start] awardId=${awardId} year=${year} books=${due.length} - award year lookup started`);
      const reusable = await this.reusable(
        awardId,
        due.map(({ book }) => book),
      );
      const saved = yearItems(claim);
      let searched = 0;
      let outage = false;
      for (const { book, index } of due) {
        if (Date.now() >= claim.leaseUntil.getTime()) break;
        const found = await this.detailsFor(awardId, book, reusable, !details[index], details[index]?.rejectedCovers);
        const kept = saved[index].matched
          ? { ...found, item: withEarlierDetails(found.item, saved[index].item, coverJudged(saved[index])), matched: true }
          : found;
        const now = new Date();
        details[index] = bookDetail(kept, now);
        lookups.total++;
        if (found.failed && !found.matched) lookups.failed++;
        // One unknown book is not an outage; several failing with none found in the same tick are.
        outage = lookups.failed >= OUTAGE_LOOKUPS && lookups.failed === lookups.total;
        if (!(await this.store.saveHistoryProgress(claim, now, outage ? new Date(now.getTime() + AWARD_DAY_MS) : undefined))) break;
        searched++;
        if (outage) break;
      }
      this.logger.debug(
        `[discover.award_history] [end] awardId=${awardId} year=${year} durationMs=${Date.now() - startedAt} processed=${searched} outage=${outage} - award year lookup finished`,
      );
      return outage;
    } catch (error) {
      this.logFailure('discover.award_history', startedAt, error, 'Could not save award year details', awardId, year);
      return false;
    } finally {
      await this.store.releaseHistory(claim, new Date());
    }
  }

  /** Judges a saved cover once. A placeholder is dropped, so the book is looked up again for another one. */
  private async withCoverJudged(entry: AwardItem): Promise<AwardItem> {
    const { coverUrl } = entry.item;
    if (!needsCoverCheck(coverUrl, entry, Date.now())) return entry;
    const verdict = await this.covers.verdict(coverUrl!);
    if (verdict === 'real') return { ...entry, coverChecked: 3 };
    if (verdict === 'unknown') return entry;
    return { ...entry, item: { ...entry.item, coverUrl: null }, coverChecked: 3, rejectedCovers: withRejectedCover(entry, coverUrl!) };
  }

  /** Judges the saved covers of a year. Returns false when the lease was lost. */
  private async judgeCovers(claim: ClaimedAwardYear): Promise<boolean> {
    const { details } = claim;
    let changed = false;
    for (const [index, detail] of details.entries()) {
      const coverUrl = detail?.metadata?.coverUrl;
      if (!detail?.metadata || !needsCoverCheck(coverUrl, detail, Date.now()) || Date.now() >= claim.leaseUntil.getTime()) continue;
      const verdict = await this.covers.verdict(coverUrl!);
      const rest = { ...detail };
      delete rest.coverRetryAt;
      changed = true;
      if (verdict === 'real') details[index] = { ...rest, coverChecked: 3 };
      // The retry time makes the book due, and the earlier cover no longer comes back.
      else if (verdict === 'placeholder')
        details[index] = {
          ...rest,
          metadata: { ...detail.metadata, coverUrl: null },
          retryAt: new Date().toISOString(),
          coverChecked: 3,
          rejectedCovers: withRejectedCover(detail, coverUrl!),
        };
      else details[index] = { ...rest, coverRetryAt: retryCoverCheckAt(Date.now()) };
    }
    return !changed || this.store.saveHistoryProgress(claim, new Date());
  }

  private async reusable(id: AwardId, books: AwardBook[]): Promise<AwardItem[]> {
    const startedAt = Date.now();
    try {
      return await reusableAwardItems(this.store, id, books);
    } catch (error) {
      this.logFailure('discover.award_match', startedAt, error, 'Could not read previously matched award books', id);
      return [];
    }
  }

  private async detailsFor(
    id: AwardId,
    book: AwardBook,
    reusable: AwardItem[],
    allowPartial: boolean,
    rejectedCovers?: string[],
  ): Promise<AwardItem> {
    const usable = (coverUrl: string | null) => !!coverUrl && !rejectedCovers?.includes(coverUrl);
    // A cover saved before Discover judged Google Books covers may be the placeholder, so that book is looked up afresh.
    const reused = reusable.find(
      (entry) =>
        (!entry.failed || allowPartial) &&
        sameWork(entry.item, book) &&
        // One with no cover, or only Google's, is looked up afresh until every provider has been asked.
        ((usable(entry.item.coverUrl) && !isGoogleBooksCover(entry.item.coverUrl)) || !!entry.coverSought),
    );
    // Undefined where this book has none, so the other entry's own rejections do not stand in for them.
    if (!reused) return { ...(await this.match(id, book, rejectedCovers)), ...(rejectedCovers ? { rejectedCovers } : {}) };
    const earlier = usable(reused.item.coverUrl) ? reused.item : { ...reused.item, coverUrl: null };
    return { ...reused, item: withEarlierDetails(unmatchedAwardItem(book), earlier, coverJudged(reused)), rejectedCovers };
  }

  /** The newest result, or an error that leaves the saved one in place. */
  private async believable(results: AwardResult[], saved: StoredAward | null): Promise<AwardResult> {
    const now = Date.now();
    const result = results.at(0);
    const usable = !!result && result.year <= new Date(now).getFullYear();
    if (usable && (!saved || result.year === saved.year || (result.year > saved.year && followsSaved(results, saved)))) return result;
    if (!saved) throw new DiscoverSourceError('The award page has no usable result', 'lookup');

    // A year added by mistake and then removed would otherwise stay until the next award.
    const waiting = saved.older;
    const older = usable && result.year < saved.year ? { year: result.year, since: new Date(now).toISOString() } : undefined;
    const unchanged = older?.year === waiting?.year;
    if (older && waiting && unchanged && now - Date.parse(waiting.since) >= OLDER_YEAR_WAIT_MS) return result!;
    if (!unchanged) await this.store.save({ ...saved, older }, new Date(now + RETRY_MS));
    throw new DiscoverSourceError(older ? 'The award page ends at an older year' : 'The award page has no usable result', 'lookup');
  }

  private async match(id: AwardId, book: AwardBook, rejectedCovers?: string[]): Promise<AwardItem> {
    const startedAt = Date.now();
    try {
      const { item, matched, failed, coverChecked } = await (rejectedCovers ? this.matcher.match(book, rejectedCovers) : this.matcher.match(book));
      return {
        item,
        matched,
        ...(failed ? { failed } : {}),
        ...(coverChecked && item.coverUrl ? { coverChecked } : {}),
        // Looked up just now, so a book still without a cover, or with only Google's, is not looked up again.
        ...(matched && !failed && coverSearched(item.coverUrl) ? { coverSought: true as const } : {}),
      };
    } catch (error) {
      this.logFailure('discover.award_match', startedAt, error, 'Could not match a book', id);
      return { item: unmatchedAwardItem(book), matched: false, failed: true };
    }
  }

  private logFailure(
    event: 'discover.award_refresh' | 'discover.award_match' | 'discover.award_history',
    startedAt: number,
    error: unknown,
    fallback: string,
    id?: AwardId,
    year?: number,
  ): void {
    const award = id ? `awardId=${id} ${year ? `year=${year} ` : ''}` : '';
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const message = error instanceof DiscoverSourceError ? error.message : fallback;
    this.logger.warn(
      `[${event}] [fail] ${award}durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - ${fallback}`,
    );
  }
}
