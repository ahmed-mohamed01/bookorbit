import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { DiscoverTitlesService } from '../discover-titles.service';
import { AwardMatcherService, unmatchedItem } from '../awards/award-matcher.service';
import { retryAfter, withEarlierDetails } from '../awards/award-year';
import { coverJudged, needsCoverCheck, needsCoverSearch, retryCoverCheckAt, DiscoverCoverCheck } from '../pipeline/cover-check';
import { sameWork, workKey } from '../pipeline/work-identity';
import { GoodreadsPagesClient } from './goodreads-pages.client';
import { GuardianClient } from './guardian.client';
import type { ListSource, ParsedList } from './list-book';
import { ListStoreRepository, type ListClaim, type ListDetail, type StoredList } from './list-store.repository';
import { listInterval, listYears } from './list-schedule';
import { CHOICE_CATEGORIES, GOODREADS_CHOICE_FIRST_YEAR, GOODREADS_SHELVES, LIST_DAY_MS, NPR_FIRST_YEAR } from './list.config';
import { NprClient } from './npr.client';

const MAX_LIST_BOOKS = 500;
// Provider throttling backs off on its own and ticks never overlap, so a tick takes a fair share
// of lookups; cover checks are single image probes and count apart. The time cap keeps one slow
// provider from holding the tick past the next.
export const LOOKUPS_PER_TICK = 20;
export const COVER_CHECKS_PER_TICK = 30;
export const TICK_BUDGET_MS = 45_000;
const MATCH_RETRY_MS = 60 * 60 * 1000;

interface Job {
  id: string;
  source: ListSource;
  interval: number;
  /** Set for a year's list; a past year that fails is asked for less often. */
  year?: number;
  targets: string[];
  fetch: () => Promise<ParsedList[]>;
}

@Injectable()
export class ListRefreshService {
  private readonly logger = new Logger(ListRefreshService.name);
  private running = false;
  private prunedYear?: number;
  private matchAfter = 0;
  /** Books whose lookup failed, by list and work, and when to try them again, so they do not hold up the rest. */
  private readonly failedUntil = new Map<string, number>();

  constructor(
    private readonly store: ListStoreRepository,
    private readonly npr: NprClient,
    private readonly goodreads: GoodreadsPagesClient,
    private readonly guardian: GuardianClient,
    private readonly matcher: AwardMatcherService,
    private readonly titles: DiscoverTitlesService,
    private readonly providers: ProviderConfigService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
    @Inject(DiscoverCoverCheck) private readonly covers: Pick<DiscoverCoverCheck, 'verdict'>,
  ) {}

  @Interval(60_000)
  async tick(): Promise<void> {
    if (this.running || this.app.nodeEnv === 'test') return;
    this.running = true;
    const started = Date.now();
    try {
      const now = new Date();
      const year = now.getUTCFullYear();
      const month = now.getUTCMonth();
      // NPR and Goodreads Choice publish a year's list in November, so asking sooner only fails every day.
      const years = listYears(now);
      const notYet = month >= 10 ? undefined : year;
      if (year !== this.prunedYear) {
        await this.store.prune(NPR_FIRST_YEAR, GOODREADS_CHOICE_FIRST_YEAR);
        this.prunedYear = year;
      }
      const jobs: Job[] = [];
      if (this.guardian.enabled)
        jobs.push({
          id: 'refresh:guardian',
          source: 'guardian',
          interval: LIST_DAY_MS,
          targets: [],
          fetch: () => this.guardian.lists(),
        });
      for (const published of years.npr) {
        if (published === notYet) continue;
        const interval = listInterval(published, now);
        jobs.push({
          id: `refresh:npr:${published}`,
          source: 'npr',
          interval,
          year: published,
          targets: [`npr:${published}:sff`, `npr:${published}:nonfiction`],
          fetch: () => this.npr.year(published),
        });
      }
      if (await this.store.goodreadsEnabled(now)) {
        for (const shelf of GOODREADS_SHELVES) {
          const id = `goodreads-shelf:${shelf.tag}`;
          jobs.push({
            id: `refresh:${id}`,
            source: 'goodreads_shelf',
            interval: 7 * LIST_DAY_MS,
            targets: [id],
            fetch: async () => [await this.goodreads.shelf(shelf)],
          });
        }
        for (const published of years.choice) {
          if (published === notYet) continue;
          const interval = listInterval(published, now);
          for (const category of CHOICE_CATEGORIES) {
            const id = `goodreads-choice:${published}:${category.id}`;
            jobs.push({
              id: `refresh:${id}`,
              source: 'goodreads_choice',
              interval,
              year: published,
              targets: [id],
              fetch: async () => [await this.goodreads.choice(category, published)],
            });
          }
        }
      }

      const claim = await this.store.claim(jobs, now);
      const job = claim && jobs.find(({ id }) => id === claim.listId);
      if (claim && job) await this.refresh(job, claim);
      else if (now.getTime() >= this.matchAfter) await this.matchBooks();
    } catch (error) {
      const errorClass = error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError';
      this.logger.warn(
        `[discover.list_schedule] [fail] durationMs=${Date.now() - started} errorClass="${errorClass}" error="Could not schedule list refresh" - list scheduling failed`,
      );
    } finally {
      this.running = false;
    }
  }

  private async refresh(job: Job, claim: ListClaim): Promise<void> {
    const now = claim.at;
    const fields = `source=${job.source} job=${job.id}`;
    this.logger.debug(`[discover.list_refresh] [start] ${fields} - list refresh started`);
    const dueAt = new Date(now.getTime() + job.interval);
    try {
      const lists = await job.fetch();
      const catalog = await this.store.saved(lists.map(({ listId }) => listId));
      const saved: StoredList[] = [];
      for (const parsed of lists) {
        const books = parsed.books.slice(0, MAX_LIST_BOOKS);
        const previous = catalog.find(({ listId }) => listId === parsed.listId);
        const details = books.map((book) => {
          const key = workKey(book);
          return previous?.details.find((item) => item && (item.workKey === key || sameWork(item, book))) ?? null;
        });
        saved.push({ ...parsed, books, details, refreshedAt: new Date() });
      }
      await this.store.finish(claim, saved, job.targets, dueAt);
      this.logger.debug(
        `[discover.list_refresh] [end] ${fields} durationMs=${Date.now() - now.getTime()} lists=${saved.length} - list refresh completed`,
      );
    } catch (error) {
      // A past year that keeps failing (an old page gone or changed) must not spend the Goodreads budget every day.
      const pastYear = job.year !== undefined && job.year < now.getUTCFullYear();
      await this.store.finish(claim, [], job.targets, new Date(now.getTime() + (pastYear ? 7 : 1) * LIST_DAY_MS));
      const errorClass = error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError';
      this.logger.warn(
        `[discover.list_refresh] [fail] ${fields} durationMs=${Date.now() - now.getTime()} errorClass="${errorClass}" error="Could not refresh list" - list refresh failed`,
      );
    }
  }

  /** Looks up a few books a minute, so covers arrive within hours of a list and no source gets a burst. */
  private async matchBooks(): Promise<void> {
    const { audible } = await this.providers.getConfig();
    if (!audible.enabled) return;
    const started = Date.now();
    for (const [key, until] of this.failedUntil) if (until <= started) this.failedUntil.delete(key);
    const waiting = (listId: string, book: ParsedList['books'][number]) => this.failedUntil.has(`${listId}\n${workKey(book)}`);
    // A book matched while a provider was down, or that no provider knew yet, is looked up again when its retry is due.
    // A coverless book saved before every provider was asked gets one more look.
    const lookupDue = (detail: ListDetail | null | undefined) =>
      !detail || (!!detail.retryAt && Date.parse(detail.retryAt) <= started) || needsCoverSearch(detail.coverUrl, detail, started);
    // A Google Books cover saved before Discover judged them may be the "image not available" picture.
    const coverDue = (detail: ListDetail | null | undefined) => !!detail && needsCoverCheck(detail.coverUrl, detail, started);
    const due = (detail: ListDetail | null | undefined) => lookupDue(detail) || coverDue(detail);
    const passed: string[] = [];
    let list: StoredList | undefined;
    while ((list = await this.store.nextUnmatched(passed, new Date(started)))) {
      const { listId, books, details } = list;
      if (books.some((book, index) => due(details[index]) && !waiting(listId, book))) break;
      passed.push(listId);
    }
    if (!list) return;

    const details = list.books.map((_, index) => list.details[index] ?? null);
    const found: ListDetail[] = [];
    let failed = 0;
    let judged = 0;
    for (const [index, book] of list.books.entries()) {
      if (!due(details[index]) || waiting(list.listId, book)) continue;
      if (Date.now() - started >= TICK_BUDGET_MS) break;
      const saved = details[index];
      if (saved && !lookupDue(saved)) {
        if (judged === COVER_CHECKS_PER_TICK) continue;
        details[index] = await this.judgeCover(saved);
        judged++;
        continue;
      }
      if (found.length + failed === LOOKUPS_PER_TICK) {
        if (judged === COVER_CHECKS_PER_TICK) break;
        continue;
      }
      try {
        const fallback = unmatchedItem(book, { kind: 'list', listTitle: list.title, otherListCount: 0 });
        const result = await this.matcher.matchTitle(book, fallback);
        if (result.failed && !result.matched) {
          failed++;
          this.failedUntil.set(`${list.listId}\n${workKey(book)}`, Date.now() + LIST_DAY_MS);
          continue;
        }
        const earlier = details[index];
        const merged = earlier ? withEarlierDetails(result.item, earlier, coverJudged(earlier)) : result.item;
        const { description, coverUrl } = merged;
        const item: ListDetail = {
          ...merged,
          description: description?.slice(0, 8000) ?? null,
          coverUrl: coverUrl && coverUrl.length <= 2048 ? coverUrl : null,
          ...(result.matched && !result.failed ? {} : { retryAt: new Date(Date.now() + retryAfter(result.matched, result.failed)).toISOString() }),
        };
        if (!item.coverUrl && !result.failed) item.coverSought = true;
        if (result.coverChecked && item.coverUrl) item.coverChecked = result.coverChecked;
        details[index] = item;
        found.push(item);
      } catch {
        failed++;
        this.failedUntil.set(`${list.listId}\n${workKey(book)}`, Date.now() + LIST_DAY_MS);
      }
    }
    await this.addCatalog(found, audible.domain);
    if (found.length || judged) await this.store.saveDetails({ ...list, details });
    // A failed book stays first in line, so without a pause it would be asked for every minute.
    if (failed) this.matchAfter = Date.now() + MATCH_RETRY_MS;
    this.logger.debug(
      `[discover.list_match] [end] list=${list.listId} durationMs=${Date.now() - started} matched=${found.length} failed=${failed} covers=${judged} - list books looked up`,
    );
  }

  /** A placeholder cover is dropped and the book looked up again; an indefinite answer keeps the cover and asks again a day later. */
  private async judgeCover(detail: ListDetail): Promise<ListDetail> {
    const verdict = await this.covers.verdict(detail.coverUrl!);
    const rest = { ...detail };
    delete rest.coverRetryAt;
    if (verdict === 'real') return { ...rest, coverChecked: 2 };
    if (verdict === 'placeholder') return { ...rest, coverUrl: null, coverChecked: 2, retryAt: new Date().toISOString() };
    return { ...rest, coverRetryAt: retryCoverCheckAt(Date.now()) };
  }

  private async addCatalog(items: ListDetail[], domain: string): Promise<void> {
    const ids = items.flatMap(({ audibleId }) => audibleId ?? []);
    if (!ids.length) return;
    const products = await this.titles.readerTitles(ids, domain);
    for (const item of items) {
      const title = products.get(item.audibleId ?? '');
      if (title && sameWork(item, title)) item.catalog = title;
    }
  }
}
