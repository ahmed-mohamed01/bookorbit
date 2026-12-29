import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { DiscoverTitlesService } from '../discover-titles.service';
import { AwardMatcherService, unmatchedItem } from '../awards/award-matcher.service';
import { retryAfter, withEarlierDetails } from '../awards/award-year';
import { coverJudged, coverSearched, needsCoverCheck, needsCoverSearch, retryCoverCheckAt, DiscoverCoverCheck } from '../pipeline/cover-check';
import { isAiOutage } from '../feel/feel-ai.service';
import { sameWork, workKey } from '../pipeline/work-identity';
import { DiscoverSourceError } from '../providers/discover-source';
import { RedditThreadsService } from '../threads/reddit-threads.service';
import { clubList, clubMonth, GOODREADS_CLUBS, REDDIT_CLUB, REDDIT_CLUB_REFRESH_ID } from './book-clubs';
import { GoodreadsPagesClient } from './goodreads-pages.client';
import { GuardianClient } from './guardian.client';
import { HardcoverListsClient } from './hardcover-lists.client';
import { HARDCOVER_TRENDING_ID } from './hardcover-lists.parser';
import type { ListBook, ListSource, ParsedList } from './list-book';
import { ListStoreRepository, type ListClaim, type ListDetail, type ListWork, type StoredList } from './list-store.repository';
import { BOOK_CLUB_INTERVAL_MS, listInterval, listYears } from './list-schedule';
import {
  CHOICE_CATEGORIES,
  GOODREADS_CHOICE_FIRST_YEAR,
  GOODREADS_ORIGIN,
  GOODREADS_SHELVES,
  HARDCOVER_TRENDING_INTERVAL_MS,
  LIST_DAY_MS,
  NPR_FIRST_YEAR,
} from './list.config';
import { NprClient } from './npr.client';

const MAX_LIST_BOOKS = 500;
// Provider throttling backs off on its own and ticks never overlap, so a tick takes a fair share
// of lookups; cover checks are single image probes and count apart. The time cap keeps one slow
// provider from holding the tick past the next.
export const LOOKUPS_PER_TICK = 20;
export const COVER_CHECKS_PER_TICK = 30;
export const TICK_BUDGET_MS = 45_000;
const MATCH_RETRY_MS = 60 * 60 * 1000;
/** Failed lookups in one tick, with none succeeding, that count as an outage rather than a few unknown books. */
export const OUTAGE_LOOKUPS = 3;

/**
 * [detail] with the list's own cover, when the source has one: it is the picture the list shows. A judged cover
 * stays, since its lookup tried the list's cover first and found it too small.
 */
export function withSourceCover(detail: ListDetail, book: ListBook): ListDetail {
  if (!book.coverUrl || detail.coverUrl === book.coverUrl || coverJudged(detail)) return detail;
  const rest = { ...detail };
  delete rest.coverChecked;
  delete rest.coverRetryAt;
  return { ...rest, coverUrl: book.coverUrl };
}

/** What one matching tick has spent so far. */
interface MatchTick {
  started: number;
  lookups: number;
  covers: number;
  failed: number;
}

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
    @Optional() private readonly hardcover?: HardcoverListsClient,
    @Optional() private readonly threads?: RedditThreadsService,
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
      const goodreadsEnabled = await this.store.goodreadsEnabled(now, true);
      const jobs = this.clubJobs(now, goodreadsEnabled);
      if (this.guardian.enabled)
        jobs.push({
          id: 'refresh:guardian',
          source: 'guardian',
          interval: LIST_DAY_MS,
          targets: [],
          fetch: () => this.guardian.lists(),
        });
      if (await this.hardcover?.enabled()) {
        const hardcover = this.hardcover!;
        jobs.push({
          id: 'refresh:hardcover:trending',
          source: 'hardcover',
          interval: HARDCOVER_TRENDING_INTERVAL_MS,
          targets: [HARDCOVER_TRENDING_ID],
          fetch: () => hardcover.trending(),
        });
      }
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
      // While Goodreads is paused or its budget is spent its jobs stay due, rather than failing and waiting a week.
      if (goodreadsEnabled) {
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

  private clubJobs(now: Date, goodreadsEnabled: boolean): Job[] {
    const month = clubMonth(now);
    const threads = this.threads;
    const jobs: Job[] = [];
    if (threads?.clubsEnabled) {
      const job: Job = {
        id: REDDIT_CLUB_REFRESH_ID,
        source: 'book_clubs',
        interval: BOOK_CLUB_INTERVAL_MS,
        targets: [],
        fetch: async () => {
          const picks = await threads.clubPicks(now);
          // The AI was off or out of calls for the day, so the club post is still unread.
          if (picks?.partial) job.interval = LIST_DAY_MS;
          return Array.from(picks?.books ?? [], ([period, books]) =>
            clubList(REDDIT_CLUB.id, period, REDDIT_CLUB.name, 'https://www.reddit.com/r/Fantasy/', books),
          );
        },
      };
      jobs.push(job);
    }
    if (goodreadsEnabled) {
      for (const { id, name } of GOODREADS_CLUBS) {
        jobs.push({
          id: `refresh:club:${id}`,
          source: 'book_clubs',
          interval: BOOK_CLUB_INTERVAL_MS,
          targets: [],
          fetch: async () => {
            const { current, past } = await this.goodreads.group(id);
            if (!current.length && !past.length) throw new DiscoverSourceError('Goodreads group has no book picks', 'lookup');
            const url = `${GOODREADS_ORIGIN}/group/show/${id}`;
            return [clubList(id, month, name, url, current), clubList(id, 'shelf', name, url, past)].filter(({ books }) => books.length);
          },
        });
      }
    }
    return jobs;
  }

  private async refresh(job: Job, claim: ListClaim): Promise<void> {
    const startedAt = Date.now();
    const now = claim.at;
    const fields = `source=${job.source} job=${job.id}`;
    const event = job.source === 'book_clubs' ? 'discover.book_clubs' : 'discover.list_refresh';
    this.logger.debug(`[${event}] [start] ${fields} - list refresh started`);
    try {
      const lists = await job.fetch();
      const catalog = await this.store.saved(lists.map(({ listId }) => listId));
      const saved: StoredList[] = [];
      for (const parsed of lists) {
        const books = parsed.books.slice(0, MAX_LIST_BOOKS);
        const previous = catalog.find(({ listId }) => listId === parsed.listId);
        const details = books.map((book) => {
          const key = workKey(book);
          const earlier = previous?.details.find((item) => item && (item.workKey === key || sameWork(item, book)));
          return earlier ? withSourceCover(earlier, book) : null;
        });
        saved.push({ ...parsed, books, details, refreshedAt: new Date() });
      }
      await this.store.finish(claim, saved, job.targets, new Date(now.getTime() + job.interval));
      this.logger.debug(`[${event}] [end] ${fields} durationMs=${Date.now() - startedAt} lists=${saved.length} - list refresh completed`);
    } catch (error) {
      // A past year that keeps failing (an old page gone or changed) must not spend the Goodreads budget every day.
      const pastYear = job.year !== undefined && job.year < now.getUTCFullYear();
      await this.store.finish(
        claim,
        [],
        job.targets,
        // An AI that is down says nothing about the clubs, so they are asked again the next day rather than the next week.
        new Date(now.getTime() + (job.source === 'book_clubs' && !isAiOutage(error) ? job.interval : (pastYear ? 7 : 1) * LIST_DAY_MS)),
      );
      const errorClass = error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError';
      const known = error instanceof DiscoverSourceError || isAiOutage(error);
      const detail = job.source === 'book_clubs' && known && error instanceof Error ? sanitizeLogValue(error.message) : 'Could not refresh list';
      this.logger.warn(
        `[${event}] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass="${errorClass}" error="${detail}" - list refresh failed`,
      );
    }
  }

  /** Looks up list books and judges their saved covers, list after list, until the tick's lookups, cover checks or time run out. */
  private async matchBooks(): Promise<void> {
    const { audible } = await this.providers.getConfig();
    if (!audible.enabled) return;
    const tick: MatchTick = { started: Date.now(), lookups: 0, covers: 0, failed: 0 };
    for (const [key, until] of this.failedUntil) if (until <= tick.started) this.failedUntil.delete(key);
    const passed: string[] = [];
    let list: StoredList | undefined;
    while (Date.now() - tick.started < TICK_BUDGET_MS && (list = await this.nextListToMatch(tick, passed))) {
      await this.matchList(list, tick, audible.domain);
    }
    // A failed book waits a day on its own; only several lookups failing together look like an outage worth a pause.
    if (tick.failed >= OUTAGE_LOOKUPS && tick.failed === tick.lookups) this.matchAfter = Date.now() + MATCH_RETRY_MS;
  }

  /** The next list with a book this tick can still serve, passing over lists whose only due books failed today. */
  private async nextListToMatch(tick: MatchTick, passed: string[]): Promise<StoredList | undefined> {
    const want = { lookups: tick.lookups < LOOKUPS_PER_TICK, covers: tick.covers < COVER_CHECKS_PER_TICK };
    let list: StoredList | undefined;
    while ((list = await this.store.nextUnmatched(passed, new Date(tick.started), want))) {
      passed.push(list.listId);
      const { listId, books, details } = list;
      if (books.some((book, index) => this.workFor(details[index], tick, want) && !this.failedToday(listId, book))) return list;
    }
    return undefined;
  }

  /** What a saved book needs this tick, if the tick still has room for it. */
  private workFor(detail: ListDetail | null | undefined, tick: MatchTick, want: ListWork): 'lookup' | 'cover' | null {
    if (!detail || (!!detail.retryAt && Date.parse(detail.retryAt) <= tick.started) || needsCoverSearch(detail.coverUrl, detail, tick.started)) {
      return want.lookups ? 'lookup' : null;
    }
    // A cover saved before Discover judged them may be Google's "image not available" picture or a thumbnail.
    if (needsCoverCheck(detail.coverUrl, detail, tick.started)) return want.covers ? 'cover' : null;
    return null;
  }

  /** Works through one list's due books within what the tick has left, then saves what changed. */
  private async matchList(list: StoredList, tick: MatchTick, domain: string): Promise<void> {
    const listStarted = Date.now();
    const details = list.books.map((_, index) => list.details[index] ?? null);
    const found: ListDetail[] = [];
    let failed = 0;
    let judged = 0;
    for (const [index, book] of list.books.entries()) {
      if (Date.now() - tick.started >= TICK_BUDGET_MS) break;
      const want = { lookups: tick.lookups < LOOKUPS_PER_TICK, covers: tick.covers < COVER_CHECKS_PER_TICK };
      const work = this.workFor(details[index], tick, want);
      if (!work || this.failedToday(list.listId, book)) continue;
      if (work === 'cover') {
        details[index] = await this.judgeCover(details[index]!);
        tick.covers++;
        judged++;
        continue;
      }
      tick.lookups++;
      const item = await this.lookUp(list, book, details[index]);
      if (item) {
        details[index] = item;
        found.push(item);
      } else {
        failed++;
        tick.failed++;
        this.failedUntil.set(this.failedKey(list.listId, book), Date.now() + LIST_DAY_MS);
      }
    }
    if (!found.length && !judged) return;
    try {
      await this.addCatalog(found, domain);
    } catch {
      // The catalog only enriches a card; what the lookups found is still worth keeping.
      this.logger.warn(`[discover.list_match] [catalog] list=${list.listId} - catalog titles unavailable, saved without them`);
    }
    await this.store.saveDetails({ ...list, details });
    this.logger.debug(
      `[discover.list_match] [end] list=${list.listId} durationMs=${Date.now() - listStarted} matched=${found.length} failed=${failed} covers=${judged} - list books looked up`,
    );
  }

  /** One book's details from the providers, or null when the lookup failed and found nothing. */
  private async lookUp(list: StoredList, book: ParsedList['books'][number], earlier: ListDetail | null): Promise<ListDetail | null> {
    try {
      const fallback = unmatchedItem(book, { kind: 'list', listTitle: list.title, otherListCount: 0 });
      const result = await this.matcher.matchTitle(book, fallback);
      if (result.failed && !result.matched) return null;
      const merged = earlier ? withEarlierDetails(result.item, earlier, coverJudged(earlier)) : result.item;
      const { description, coverUrl } = merged;
      const item: ListDetail = {
        ...merged,
        description: description?.slice(0, 8000) ?? null,
        coverUrl: coverUrl && coverUrl.length <= 2048 ? coverUrl : null,
        ...(result.matched && !result.failed ? {} : { retryAt: new Date(Date.now() + retryAfter(result.matched, result.failed)).toISOString() }),
      };
      if (!result.failed && coverSearched(item.coverUrl)) item.coverSought = true;
      if (result.coverChecked && item.coverUrl) item.coverChecked = result.coverChecked;
      return item;
    } catch {
      return null;
    }
  }

  private failedKey(listId: string, book: ParsedList['books'][number]): string {
    return `${listId}\n${workKey(book)}`;
  }

  private failedToday(listId: string, book: ParsedList['books'][number]): boolean {
    return this.failedUntil.has(this.failedKey(listId, book));
  }

  /** A placeholder cover is dropped and the book looked up again; an indefinite answer keeps the cover and asks again a day later. */
  private async judgeCover(detail: ListDetail): Promise<ListDetail> {
    const verdict = await this.covers.verdict(detail.coverUrl!).catch(() => 'unknown' as const);
    const rest = { ...detail };
    delete rest.coverRetryAt;
    if (verdict === 'real') return { ...rest, coverChecked: 3 };
    if (verdict === 'placeholder') return { ...rest, coverUrl: null, coverChecked: 3, retryAt: new Date().toISOString() };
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
