import { createHash } from 'node:crypto';

import type { DiscoverLane, DiscoverMood, DiscoverWebListsRun } from '@bookorbit/types';
import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { appConfig } from '../../../config/config';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { ensureSafeSelfHostedUrl } from '../../../common/utils/self-hosted-service-url.utils';
import { AwardMatcherService, unmatchedItem, type MatchResult } from '../awards/award-matcher.service';
import type { LearnedEvent } from '../discover-learning.repository';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { FeelService } from '../feel/feel.service';
import { splitSeriesTitle, type ListBook } from '../lists/list-book';
import { ListStoreRepository, type ListDetail, type StoredList } from '../lists/list-store.repository';
import { coverSearched } from '../pipeline/cover-check';
import { moodsOf } from '../pipeline/moods';
import { seriesToken, workKey, workTitleParts } from '../pipeline/work-identity';
import { RedditClient, type RedditReadStatus } from '../threads/reddit.client';
import { bookAnchorLane } from './web-book-anchors';
import { articleAuthors, articleMatches, orderedMatches, previousEntry, rememberMatch, retryEntry, type ArticleEntry } from './web-article';
import { entryKey, mentionsAnchor, namedCount, type CheckedBook, type DroppedBook } from './web-list.books';
import { WebListReader, WebModelError } from './web-list.extractor';
import { exactWebTitle } from './web-match';
import {
  COLLIDER_ARTICLE_TRIES,
  COLLIDER_ARTICLES_PER_RUN,
  COLLIDER_LAST_PAGE,
  COLLIDER_LISTS_IN_LATEST,
  COLLIDER_LISTS_SHOWN,
  COLLIDER_REFUSALS_BEFORE_STOP,
  colliderArticles,
  colliderPage,
  isColliderUrl,
  type ColliderArticle,
} from './collider';
import {
  WEB_DAY_MS,
  WEB_HOUR_MS,
  WEB_LIST_MAX_AGE_MS,
  WEB_LISTS_SHOWN,
  WEB_MAX_BACKOFF_MS,
  WEB_MAX_LOOKUPS_PER_PAGE,
  WEB_MIN_BOOKS,
  WEB_PAGES_PER_QUERY,
  WEB_RECHECK_MS,
  WEB_REFUSED_MS,
  WEB_REQUEST_SPACING_MS,
  WEB_RUN_BUDGET_MS,
  WEB_RUN_LEASE_MS,
  WEB_TICK_MS,
  WEB_UNFINISHED_TRIES,
} from './web-lists.config';
import { canRun, normalizeWebSettings, serviceUrl, WEB_SETTINGS_KEY, type WebListsSettings } from './web-lists.settings';
import { WebPageFetcher, type PageOutcome } from './web-page.fetcher';
import { pageText, type PageText } from './web-page.text';
import { planQueries, type BookAnchor, type QueryTaste, type WebQuery } from './web-queries';
import { coveredSourceUrls } from './web-source-coverage';
import { SearxngSearchClient, searchFailing } from './web-search.client';

const KIND = 'web-lists';
const STATE = ['run', 'state'] as const;
const REPORT = ['run', 'last'] as const;
const COLLIDER = ['collider', 'state'] as const;
/** Sites that said later, each with the time it may be asked again. Passed times are dropped at the next write. */
const HOST_WAIT = ['wait', 'hosts'] as const;
/** After a 429 that named no time: the next daily run may ask, nothing sooner. */
const COLLIDER_UNTIMED_WAIT_MS = 23 * WEB_HOUR_MS;
const LEASE = ['lease', 'run'] as const;
const PAGES = 'page';
/**
 * Searched pages that answered 429 or 503, kept so they are read again though no search returns them. Spread over
 * rows by hash, so adding one rewrites a small part however many wait.
 */
const LATER = 'retry';
const LATER_BUCKETS = Array.from({ length: 256 }, (_, index) => index.toString(16).padStart(2, '0'));
/** Waiting pages read before the new ones. After those, they may take the turns the new ones left. */
const LATER_FIRST = WEB_PAGES_PER_QUERY;
/** From this many failures in a row a page is asked about once a week. */
const SLOW_AFTER = 3;
const SLOW_WAIT_MS = 7 * WEB_DAY_MS;
/** A page that only failed for this long is given up. */
const GIVE_UP_MS = 90 * WEB_DAY_MS;
/** Readers whose taste the queries are drawn from: those who opened Discover lately. */
const TASTE_READERS = 10;
const TASTE_SINCE_MS = 30 * WEB_DAY_MS;
const RECENT_BOOKS = 6;
const MOOD_BOOKS = 12;

interface RunState {
  nextRunAt: string | null;
  backoffMs: number;
  runs: number;
}

interface ColliderState {
  /** The next of Collider's older pages to look through. */
  older: number;
  /** Runs in a row that ended with Collider refusing. */
  refusals: number;
  /**
   * Articles that could not be read, by address, to try again. `tries` counts reads that got the page but made no
   * list of it; those end it. Failures of the site only slow it down, until `next`.
   */
  failed: Record<string, Streak & { title: string; tries: number; next?: string }>;
}

/** What one page came to. Only titles, links and counts: never the page's text. */
interface PageMemory {
  at: string;
  status: 'listed' | 'not_list' | 'refused' | 'skipped' | 'failed';
  listId?: string;
  reason?: 'unreadable page';
  /** When a page that said "later" may be asked again. */
  retryAt?: string;
}

/** Temporary failures in a row, and when the first of them was. */
interface Streak {
  down?: number;
  since?: string;
}

interface LaterPage extends Streak {
  /** Answers such as 400, which three of end the page. */
  tries?: number;
  title: string;
  query?: WebQuery;
  dueAt: string;
}

/** By address. */
type LaterBucket = Record<string, LaterPage>;

export interface WebPageReport {
  url: string;
  query?: string;
  outcome: PageOutcome['kind'] | 'not_list' | 'off_topic' | 'listed' | 'too_few';
  reason?: string;
  found?: number;
  kept?: number;
  dropped?: { title: string; reason: DroppedBook['reason'] | 'no_match' | 'not_first' }[];
  listId?: string;
  reread?: string;
  modelMs?: number;
  modelFailure?: true;
}

export interface WebListsStatus {
  reddit: Omit<RedditReadStatus, 'reviewReads' | 'reviewCap'>;
  /** Collider refused run after run, so it is left alone until an admin turns it off and on again. */
  colliderBlocked: boolean;
  running: boolean;
  nextRunAt: string | null;
  last: WebRunReport | null;
}

export interface WebRunReport extends DiscoverWebListsRun {
  durationMs: number;
  queries: { kind: WebQuery['kind']; lane: WebQuery['lane']; text?: string; results: number; failedEngines: number }[];
  pages: WebPageReport[];
  nextRunAt: string;
  retries?: { lists: number; attempted: number; matched: number; failed: number; conflicts: number };
  rereads?: { due: number; attempted: number; listed: number; skipped: number; failed: number };
}

class StopRun extends Error {
  constructor(readonly why: Exclude<WebRunReport['stopped'], 'time' | undefined>) {
    super(why);
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

/** Tracking parameters and fragments make one page look like many. */
export function canonicalUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|ref$|mc_)/i.test(key)) url.searchParams.delete(key);
  return url.href;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Finds book lists on the web once a day: a few searches drawn from what readers read, the result pages that allow
 * it, a model to read their books (Ollama, else the Fast model in AI settings), and the providers to check each book is real. Lists land in the list store
 * as source "web", where Latest ranks them for each reader like any other list. Off until an admin turns it on, and
 * any outage only stops the run: Latest carries on with what it has.
 */
@Injectable()
export class WebListsService {
  private readonly logger = new Logger(WebListsService.name);
  private running = false;

  constructor(
    @Inject(DiscoverStoreRepository)
    private readonly cache: Pick<
      DiscoverStoreRepository,
      'get' | 'getMany' | 'set' | 'setMany' | 'claimLease' | 'releaseLease' | 'recentSummaries' | 'bookAnchorEvidence'
    >,
    @Inject(ListStoreRepository)
    private readonly lists: Pick<
      ListStoreRepository,
      | 'coveredGuardianLists'
      | 'pruneWebLists'
      | 'savedWebListForRead'
      | 'saveWebList'
      | 'webLists'
      | 'colliderLists'
      | 'dueWebBooks'
      | 'saveWebRetry'
      | 'legacyWebLists'
      | 'deferLegacyWebList'
    >,
    @Inject(SearxngSearchClient) private readonly search: Pick<SearxngSearchClient, 'search'>,
    @Inject(WebPageFetcher) private readonly pages: Pick<WebPageFetcher, 'page'>,
    @Inject(WebListReader) private readonly reader: Pick<WebListReader, 'read' | 'hasCloud'>,
    @Inject(AwardMatcherService) private readonly matcher: Pick<AwardMatcherService, 'matchTitle' | 'firstInSeries'>,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
    @Inject(RedditClient) private readonly reddit: { status(): Promise<WebListsStatus['reddit']> },
    @Optional() @Inject(FeelService) private readonly feel?: Pick<FeelService, 'profiles'>,
  ) {}

  /** Between outbound requests; tests set it to 0. */
  spacingMs = WEB_REQUEST_SPACING_MS;

  async settings(): Promise<WebListsSettings> {
    return normalizeWebSettings(await this.cache.get<Partial<Record<keyof WebListsSettings, unknown>>>(...WEB_SETTINGS_KEY).catch(() => undefined));
  }

  async saveSettings(raw: Partial<WebListsSettings>): Promise<WebListsSettings> {
    for (const url of [raw.searchUrl, raw.modelUrl]) {
      if (url === undefined || url === null) continue;
      const normalized = serviceUrl(url);
      if (!normalized) throw new BadRequestException('Server URLs must be http or https');
      // LAN servers are the point here; link-local and cloud metadata addresses never are.
      await ensureSafeSelfHostedUrl(normalized);
    }
    const update = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined));
    const previous = await this.settings();
    const settings = normalizeWebSettings({ ...previous, ...update });
    if (settings.collider && !previous.collider) await this.saveCollider({ ...(await this.colliderState()), refusals: 0 });
    await this.cache.set(...WEB_SETTINGS_KEY, settings);
    // Turning it on, or pointing it elsewhere, should not wait out an old backoff.
    const state = await this.state();
    await this.cache.set(KIND, ...STATE, { ...state, nextRunAt: null, backoffMs: 0 } satisfies RunState);
    return settings;
  }

  /** The web lists Latest may show: none while the feature is off, so turning it off takes them away at once. */
  async shownLists(now: Date): Promise<StoredList[]> {
    const { enabled, collider } = await this.settings();
    if (!enabled) return [];
    const since = new Date(now.getTime() - WEB_LIST_MAX_AGE_MS);
    const [web, fromCollider] = await Promise.all([
      this.lists.webLists(since, WEB_LISTS_SHOWN),
      collider ? this.lists.colliderLists(since, COLLIDER_LISTS_IN_LATEST) : [],
    ]);
    return [...web, ...fromCollider];
  }

  /** Collider's newest lists, none while it is off. */
  async colliderLists(now: Date, limit = COLLIDER_LISTS_SHOWN): Promise<StoredList[]> {
    const { enabled, collider } = await this.settings();
    if (!enabled || !collider) return [];
    return this.lists.colliderLists(new Date(now.getTime() - WEB_LIST_MAX_AGE_MS), limit);
  }

  async status(): Promise<WebListsStatus> {
    const [state, collider, last, { enabled, month, reads, cap, stopped }] = await Promise.all([
      this.state(),
      this.colliderState(),
      this.cache.get<WebRunReport>(KIND, ...REPORT).catch(() => undefined),
      this.reddit.status(),
    ]);
    return {
      colliderBlocked: collider.refusals >= COLLIDER_REFUSALS_BEFORE_STOP,
      running: this.running,
      nextRunAt: state.nextRunAt,
      // Reports written before query kinds were stored can expose titles from reading history.
      last: last?.queries.every(({ kind }) => kind) ? last : null,
      reddit: { enabled, month, reads, cap, stopped },
    };
  }

  /** Starts a run in the background, for an admin who does not want to wait for the schedule. */
  async start(): Promise<{ started: boolean }> {
    const settings = await this.settings();
    if (this.running || !canRun(settings) || !(await this.hasModel(settings))) return { started: false };
    void this.runNow().catch(() => undefined);
    return { started: true };
  }

  /** Starts a run now, whatever the schedule says, unless one is going. Resolves when it ends. */
  async runNow(now = new Date()): Promise<WebRunReport | null> {
    const settings = await this.settings();
    if (!canRun(settings) || !(await this.hasModel(settings))) return null;
    return this.guarded(settings, now);
  }

  @Interval(WEB_TICK_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    try {
      const settings = await this.settings();
      if (!canRun(settings)) return;
      const now = new Date();
      const state = await this.state();
      if (state.nextRunAt && new Date(state.nextRunAt).getTime() > now.getTime()) return;
      if (!(await this.hasModel(settings))) return;
      await this.guarded(settings, now);
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_schedule] [fail] errorClass=${error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError'} error="could not schedule web lists" - web lists scheduling failed`,
      );
    }
  }

  private async hasModel({ modelUrl, localJobs }: WebListsSettings): Promise<boolean> {
    return (!!modelUrl && localJobs.includes('lists')) || (await this.reader.hasCloud());
  }

  private async state(): Promise<RunState> {
    const saved = await this.cache.get<Partial<RunState>>(KIND, ...STATE).catch(() => undefined);
    return { nextRunAt: saved?.nextRunAt ?? null, backoffMs: saved?.backoffMs ?? 0, runs: saved?.runs ?? 0 };
  }

  private async colliderState(): Promise<ColliderState> {
    const saved = await this.cache.get<Partial<ColliderState>>(KIND, ...COLLIDER).catch(() => undefined);
    return { older: saved?.older ?? 2, refusals: saved?.refusals ?? 0, failed: saved?.failed ?? {} };
  }

  private saveCollider(state: ColliderState): Promise<void> {
    return this.cache.set(KIND, ...COLLIDER, state);
  }

  /** One run at a time, here and across processes. */
  private async guarded(settings: WebListsSettings & { searchUrl: string }, now: Date): Promise<WebRunReport | null> {
    if (this.running) return null;
    const until = new Date(now.getTime() + WEB_RUN_LEASE_MS);
    if (!(await this.cache.claimLease(KIND, ...LEASE, now, until))) return null;
    this.running = true;
    try {
      return await this.run(settings, now);
    } finally {
      this.running = false;
      await this.cache.releaseLease(KIND, ...LEASE, until, new Date()).catch(() => undefined);
    }
  }

  private async run(settings: WebListsSettings & { searchUrl: string }, now: Date): Promise<WebRunReport> {
    const startedAt = Date.now();
    const before = new Date(now.getTime() - WEB_LIST_MAX_AGE_MS);
    this.logger.log(`[discover.web_lists_prune] [start] before=${before.toISOString()} - pruning old web lists`);
    try {
      await this.lists.pruneWebLists(before);
      this.logger.log(`[discover.web_lists_prune] [end] before=${before.toISOString()} durationMs=${Date.now() - startedAt} - pruned old web lists`);
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_prune] [fail] before=${before.toISOString()} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : 'prune failed')}" - could not prune old web lists`,
      );
    }
    const state = await this.state();
    const queries = planQueries(await this.taste(now), now, state.runs, settings.queriesPerRun);
    this.logger.log(`[discover.web_lists_run] [start] queries=${queries.length} - web list search started`);
    const report: WebRunReport = { startedAt: now.toISOString(), durationMs: 0, queries: [], pages: [], lists: [], nextRunAt: '' };
    const recordModelOutcome = modelBreaker();
    const reportedSkips = new Set<string>();
    let first = true;
    const spaced = async () => {
      if (!first) await sleep(this.spacingMs);
      first = false;
    };
    const overBudget = () => Date.now() - startedAt > WEB_RUN_BUDGET_MS;
    try {
      await this.retryBooks(now, spaced, overBudget, report);
      if (!overBudget()) await this.rereadLists(now, spaced, overBudget, report, recordModelOutcome);
      let waited = 0;
      let fresh = 0;
      if (!overBudget()) waited = await this.readLater(LATER_FIRST, now, spaced, overBudget, report);
      for (const query of queries) {
        if (overBudget()) {
          report.stopped = 'time';
          break;
        }
        await spaced();
        const answer = await this.search.search(settings.searchUrl, query.text).catch(() => {
          throw new StopRun('search');
        });
        const queryText = query.kind === 'book' ? {} : { query: query.text };
        report.queries.push({
          kind: query.kind,
          lane: query.lane,
          ...(query.kind === 'book' ? {} : { text: query.text }),
          results: answer.results.length,
          failedEngines: answer.failedEngines,
        });
        if (searchFailing(answer)) throw new StopRun('search');
        const titles = new Map<string, string>();
        for (const result of answer.results) {
          const url = canonical(result.url);
          if (url && !titles.has(url)) titles.set(url, result.title);
        }
        const covered = await coveredSourceUrls(titles.keys(), this.cache, this.lists);
        for (const url of titles.keys()) {
          const reader = covered.get(url);
          if (reader && !reportedSkips.has(url)) {
            reportedSkips.add(url);
            report.pages.push({ url, ...queryText, outcome: 'skipped', reason: `covered by ${reader}` });
          }
        }
        let read = 0;
        for (const url of titles.keys()) {
          if (covered.has(url)) continue;
          if (read >= WEB_PAGES_PER_QUERY || overBudget()) break;
          // Asked page by page, as the page before may have led here through a redirect.
          const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
          if (!isDue(memory, now)) continue;
          const held = await this.heldUntil(url, now);
          if (held) {
            await this.setAside(url, titles.get(url) ?? '', query, held, now, memory);
            continue;
          }
          read++;
          fresh++;
          await spaced();
          const page = await this.readPage(query, url, titles.get(url) ?? '', now, report, overBudget, undefined, memory?.listId);
          report.pages.push(page);
          recordModelOutcome(page);
        }
      }
      const free = settings.queriesPerRun * WEB_PAGES_PER_QUERY - fresh - waited;
      if (!overBudget()) await this.readLater(free, now, spaced, overBudget, report);
      if (overBudget()) report.stopped = 'time';
    } catch (error) {
      report.stopped = error instanceof StopRun ? error.why : 'error';
      if (!(error instanceof StopRun)) {
        this.logger.warn(
          `[discover.web_lists_run] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : 'run failed')}" - web list search failed`,
        );
      }
    }

    // Last and apart: it needs no search server, and trouble reading it should not hold back the searches.
    // Asked again, as the searches can take an hour and the admin may have turned it off since.
    if (report.stopped !== 'model' && !overBudget() && (await this.settings().catch(() => settings)).collider)
      await this.readCollider(now, spaced, overBudget, report);

    // Running out of time is not an outage: the next run comes at the usual interval.
    const failed = !!report.stopped && report.stopped !== 'time';
    // Settings saved during the run are due at once, as they are when saved between runs.
    const changed = JSON.stringify(await this.settings().catch(() => settings)) !== JSON.stringify(settings);
    const backoffMs = failed && !changed ? Math.min(WEB_MAX_BACKOFF_MS, Math.max(WEB_HOUR_MS, state.backoffMs * 2)) : 0;
    const next = new Date(Date.now() + (changed ? 0 : failed ? backoffMs : settings.intervalHours * WEB_HOUR_MS));
    report.durationMs = Date.now() - startedAt;
    report.nextRunAt = next.toISOString();
    await this.cache.set(KIND, ...STATE, { nextRunAt: next.toISOString(), backoffMs, runs: state.runs + 1 } satisfies RunState);
    await this.cache.set(KIND, ...REPORT, report);
    const count = (outcome: WebPageReport['outcome']) => report.pages.filter((page) => page.outcome === outcome).length;
    this.logger.log(
      `[discover.web_lists_run] [end] durationMs=${report.durationMs} queries=${report.queries.length} pages=${report.pages.length} refused=${count('refused')} notList=${count('not_list')} offTopic=${count('off_topic')} lists=${report.lists.length} stopped=${report.stopped ?? 'no'} - web list search finished`,
    );
    return report;
  }

  /** Until when the page's site may not be asked, or null. A wait that cannot be read counts as one of a day. */
  private async heldUntil(url: string, now: Date): Promise<string | null> {
    const started = Date.now();
    try {
      const until = (await this.cache.get<Record<string, string>>(KIND, ...HOST_WAIT))?.[siteOf(url)];
      return until && Date.parse(until) > now.getTime() ? until : null;
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_wait] [fail] durationMs=${Date.now() - started} ${logError(error)} - could not read a site's wait, leaving it alone this run`,
      );
      return new Date(now.getTime() + WEB_DAY_MS).toISOString();
    }
  }

  private async holdHost(url: string, now: Date, retryAfterSeconds: number | undefined): Promise<void> {
    const untimed = isColliderUrl(url) ? COLLIDER_UNTIMED_WAIT_MS : WEB_DAY_MS;
    const until = new Date(answeredAt(now) + (retryAfterSeconds ? retryAfterSeconds * 1000 : untimed)).toISOString();
    const saved = (await this.cache.get<Record<string, string>>(KIND, ...HOST_WAIT)) ?? {};
    const waiting = Object.entries(saved).filter(([, time]) => Date.parse(time) > now.getTime());
    const site = siteOf(url);
    const longer = saved[site] > until ? saved[site] : until;
    await this.cache.set(KIND, ...HOST_WAIT, { ...Object.fromEntries(waiting), [site]: longer });
  }

  /** Articles that failed before, then Collider's newest book lists and one older page of them, up to the run's share. */
  private async readCollider(now: Date, spaced: () => Promise<void>, overBudget: () => boolean, report: WebRunReport): Promise<void> {
    const state = await this.colliderState();
    if (state.refusals >= COLLIDER_REFUSALS_BEFORE_STOP || (await this.heldUntil(colliderPage(1), now))) return;
    const started = Date.now();
    this.logger.log(`[discover.collider] [start] older=${state.older} retries=${Object.keys(state.failed).length} - reading Collider's book lists`);
    const recordModelOutcome = modelBreaker();
    const failed = { ...state.failed };
    let { older } = state;
    let read = 0;
    let listed = 0;
    let answered = false;
    let refusal: string | undefined;
    let limited = false;
    let problem: string | undefined;
    /** Reads what is due. False when it had to leave some for the next run. */
    const readArticles = async (articles: ColliderArticle[]): Promise<boolean> => {
      for (const { url, title } of articles) {
        const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
        const before = failed[url];
        if (!isDue(memory, now) || (before?.next && Date.parse(before.next) > now.getTime())) continue;
        if (read >= COLLIDER_ARTICLES_PER_RUN || overBudget() || (await this.heldUntil(url, now))) return false;
        read++;
        await spaced();
        const page = await this.readPage(undefined, url, title, now, report, overBudget, undefined, memory?.listId);
        report.pages.push(page);
        const tries = before?.tries ?? 0;
        delete failed[url];
        // A challenge comes as 'refused' and is not a failure of the site.
        const down = page.outcome === 'failed' && siteDown(page.reason);
        const later = down && saidTooMany(page.reason);
        if (down) {
          const streak = this.anotherFailure(before, page.reason, now);
          if (streak) {
            const next = streak.down! >= SLOW_AFTER ? new Date(now.getTime() + SLOW_WAIT_MS).toISOString() : undefined;
            failed[url] = { title, tries, ...streak, ...(next ? { next } : {}) };
          }
        } else if (page.outcome === 'failed' && !isGone(page.reason) && tries + 1 < COLLIDER_ARTICLE_TRIES) {
          failed[url] = { title, tries: tries + 1 };
        }
        if (page.outcome === 'listed') listed++;
        if (page.outcome === 'refused') {
          refusal = page.reason;
          return false;
        }
        if (later) {
          limited = true;
          problem = page.reason;
          return false;
        }
        recordModelOutcome(page);
      }
      return true;
    };
    try {
      for (const number of older <= COLLIDER_LAST_PAGE ? [1, older] : [1]) {
        if (refusal || limited || read >= COLLIDER_ARTICLES_PER_RUN || overBudget()) break;
        if (await this.heldUntil(colliderPage(number), now)) break;
        await spaced();
        const outcome = await this.pages.page(colliderPage(number));
        if (outcome.kind !== 'page') {
          const reason = `${outcome.reason}${outcome.kind === 'refused' && outcome.status ? ` ${outcome.status}` : ''}`;
          // A robots.txt that could not be read and a 503 are outages, not Collider saying no. A 429 means later.
          const later = asksForLater(outcome);
          if (outcome.kind === 'refused' && outcome.status === 429 && (later || outcome.unread)) {
            limited = true;
            await this.holdHost(colliderPage(number), now, outcome.retryAfterSeconds);
          } else if (later && outcome.retryAfterSeconds) await this.holdHost(colliderPage(number), now, outcome.retryAfterSeconds);
          if (outcome.kind === 'refused' && !outcome.unread && !later && (outcome.status !== 503 || outcome.challenge)) refusal = reason;
          else problem = reason;
          break;
        }
        const articles = colliderArticles(outcome.html);
        if (!articles) {
          problem = 'page has no articles';
          break;
        }
        answered = true;
        // New ones first: an article that keeps failing must not stand in their way.
        if ((await readArticles(articles.filter(({ url }) => !failed[url]))) && number === older) older++;
      }
      if (!refusal && !limited) await readArticles(Object.entries(failed).map(([url, { title }]) => ({ url, title })));
    } catch (error) {
      problem = error instanceof StopRun ? 'no AI could read the articles' : error instanceof Error ? error.message : 'operation failed';
    }
    await this.saveCollider({ older, refusals: refusal ? state.refusals + 1 : answered ? 0 : state.refusals, failed });
    const outcomes = `durationMs=${Date.now() - started} read=${read} listed=${listed}`;
    if (refusal || problem) {
      const stopped = !!refusal && state.refusals + 1 >= COLLIDER_REFUSALS_BEFORE_STOP;
      this.logger.warn(
        `[discover.collider] [fail] ${outcomes} stopped=${stopped} errorClass=${refusal ? 'SiteRefused' : 'SiteUnread'} error="${sanitizeLogValue(refusal ?? problem)}" - could not read all of Collider's book lists`,
      );
    } else this.logger.log(`[discover.collider] [end] ${outcomes} older=${older} - read Collider's book lists`);
  }

  private async rereadLists(
    now: Date,
    spaced: () => Promise<void>,
    overBudget: () => boolean,
    report: WebRunReport,
    recordModelOutcome: (page: WebPageReport) => void,
  ): Promise<void> {
    const limit = 8;
    const started = Date.now();
    const counts = (report.rereads = { due: 0, attempted: 0, listed: 0, skipped: 0, failed: 0 });
    this.logger.log(`[discover.web_lists_reread] [start] limit=${limit} - rereading saved web lists`);
    const outcomes = () =>
      `due=${counts.due} attempted=${counts.attempted} listed=${counts.listed} skipped=${counts.skipped} failed=${counts.failed}`;
    try {
      const legacy = await this.lists.legacyWebLists(now, limit);
      counts.due = legacy.length;
      const covered = await coveredSourceUrls(
        legacy.flatMap(({ url }) => canonical(url) ?? []),
        this.cache,
        this.lists,
      );
      for (const saved of legacy) {
        if (overBudget()) break;
        const url = canonical(saved.url) ?? saved.url;
        const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
        const held = await this.heldUntil(url, now);
        const wait = Math.max(legacyRetryAt(memory, now) ?? 0, held ? Date.parse(held) : 0) || null;
        const source = covered.get(url);
        if (source || wait) {
          counts.skipped++;
          const until = wait ?? now.getTime() + WEB_RECHECK_MS;
          await this.lists.deferLegacyWebList(saved.listId, now, new Date(until));
          report.pages.push({
            url: saved.url,
            reread: saved.title,
            outcome: 'skipped',
            reason: source ? `covered by ${source}` : 'page is waiting for retry',
          });
          continue;
        }
        await spaced();
        if (overBudget()) break;
        counts.attempted++;
        const page = await this.readPage(undefined, saved.url, '', now, report, overBudget, saved).catch(async (error: unknown) => {
          counts.failed++;
          await this.lists.deferLegacyWebList(saved.listId, now, new Date(now.getTime() + WEB_DAY_MS));
          report.pages.push({
            url: saved.url,
            reread: saved.title,
            outcome: 'failed',
            reason: error instanceof StopRun ? 'model unavailable' : 'reread failed',
          });
          throw error;
        });
        report.pages.push({ ...page, reread: saved.title });
        if (page.outcome === 'listed') counts.listed++;
        if (page.outcome === 'failed' || page.modelFailure) counts.failed++;
        if (page.outcome === 'skipped') counts.skipped++;
        if (page.outcome !== 'listed') {
          const tries = saved.webArticle?.unfinished;
          const covered = page.reason?.startsWith('covered by ');
          const tried = tries !== undefined && page.outcome !== 'skipped' && !(page.outcome === 'failed' && answeredLater(page.reason));
          const daily =
            (page.outcome === 'failed' && page.reason !== 'unreadable page') ||
            (page.outcome === 'skipped' && !covered) ||
            page.reason === 'retry pending';
          const spent = tried && tries + 1 >= WEB_UNFINISHED_TRIES;
          const delay = page.outcome === 'refused' ? WEB_REFUSED_MS : daily && !spent ? WEB_DAY_MS : WEB_RECHECK_MS;
          // A page that said "later" named its own time, until the unfinished tries are used up.
          const retryAt = answeredLater(page.reason) ? await this.retryAt(saved.url) : 0;
          const next = new Date(retryAt > now.getTime() ? Math.max(retryAt, spent ? now.getTime() + delay : 0) : now.getTime() + delay);
          if (tried) await this.lists.deferLegacyWebList(saved.listId, now, next, true);
          else await this.lists.deferLegacyWebList(saved.listId, now, next);
        }
        recordModelOutcome(page);
      }
      this.logger.log(`[discover.web_lists_reread] [end] durationMs=${Date.now() - started} ${outcomes()} - finished rereading saved web lists`);
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_reread] [fail] durationMs=${Date.now() - started} ${outcomes()} ${logError(error)} - rereading saved web lists stopped`,
      );
      throw error;
    }
  }

  /** Up to `limit` of the waiting pages that are due, the longest waiting first. Returns how many it asked for. */
  private async readLater(limit: number, now: Date, spaced: () => Promise<void>, overBudget: () => boolean, report: WebRunReport): Promise<number> {
    if (limit <= 0) return 0;
    const started = Date.now();
    const buckets = await this.cache.getMany<LaterBucket>(KIND, LATER, LATER_BUCKETS);
    const due = [...buckets.values()]
      .flatMap((bucket) => Object.entries(bucket))
      .filter(([, page]) => Date.parse(page.dueAt) <= now.getTime())
      .sort(([first, a], [second, b]) => a.dueAt.localeCompare(b.dueAt) || first.localeCompare(second));
    if (!due.length) return 0;
    // Pages no model can read end this pass only: the searches still run.
    const failing = modelBreaker();
    this.logger.log(`[discover.web_lists_later] [start] due=${due.length} limit=${limit} - reading pages that said later`);
    let read = 0;
    try {
      for (const [url, waiting] of due) {
        const { title, query } = waiting;
        if (read >= limit || overBudget()) break;
        const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
        // A search may have read it since, or another reader covers it now.
        if ((memory && memory.status !== 'failed') || (await coveredSourceUrls([url], this.cache, this.lists)).has(url)) {
          await this.dropLater(url);
          continue;
        }
        if (!isDue(memory, now)) continue;
        const held = await this.heldUntil(url, now);
        if (held) {
          await this.keepForLater(url, { ...waiting, dueAt: held });
          continue;
        }
        // To the back first, so a page whose read throws does not stay ahead of the rest.
        await this.keepForLater(url, { ...waiting, dueAt: new Date(now.getTime() + WEB_DAY_MS).toISOString() });
        await spaced();
        read++;
        const page = await this.readPage(query, url, title, now, report, overBudget, undefined, memory?.listId);
        report.pages.push(page);
        const after = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
        const gone = after?.status !== 'failed' || after.reason === 'unreadable page';
        if (gone || page.outcome === 'too_few' || isGone(page.reason)) await this.dropLater(url);
        try {
          failing(page);
        } catch {
          break;
        }
      }
      this.logger.log(`[discover.web_lists_later] [end] durationMs=${Date.now() - started} read=${read} - finished reading pages that said later`);
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_later] [fail] durationMs=${Date.now() - started} read=${read} ${logError(error)} - reading pages that said later stopped`,
      );
      throw error;
    }
    return read;
  }

  /** The streak with this failure added, or null when it has lasted long enough to give the page up. */
  private anotherFailure(before: Streak | undefined, reason: string | undefined, now: Date): Streak | null {
    // A 429 says when to come back, so it does not slow a page down further.
    const down = (before?.down ?? 0) + (saidTooMany(reason) ? 0 : 1);
    const since = before?.since ?? now.toISOString();
    const lasted = now.getTime() - Date.parse(since);
    if (lasted < GIVE_UP_MS) return { down, since };
    this.logger.warn(
      `[discover.web_lists_gave_up] [fail] failures=${down} durationMs=${lasted} errorClass=SiteUnread error="only failures for 90 days" - gave up a page`,
    );
    return null;
  }

  /** Puts a searched page on the waiting list and says when it is to be asked again. */
  private async waitAgain(url: string, page: LaterPage, reason: string | undefined, now: Date): Promise<string> {
    const bucket = await this.cache.get<LaterBucket>(KIND, LATER, hash(url).slice(0, 2));
    // A page read since its last failure has no streak to go on.
    const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
    const streak = this.anotherFailure(memory?.status === 'failed' ? bucket?.[url] : undefined, reason, now);
    if (!streak) {
      await this.dropLater(url);
      return page.dueAt;
    }
    const slow = new Date(now.getTime() + SLOW_WAIT_MS).toISOString();
    const dueAt = streak.down! >= SLOW_AFTER && slow > page.dueAt ? slow : page.dueAt;
    await this.keepForLater(url, { ...page, tries: bucket?.[url]?.tries, ...streak, dueAt });
    return dueAt;
  }

  /** Keeps a searched page that was not asked because its site is waiting. */
  private async setAside(url: string, title: string, query: WebQuery, until: string, now: Date, memory?: PageMemory): Promise<void> {
    if (isColliderUrl(url)) return;
    const entry = (await this.cache.get<LaterBucket>(KIND, LATER, hash(url).slice(0, 2)))?.[url];
    await this.keepForLater(url, { ...entry, title, query, dueAt: until });
    const listId = memory?.listId;
    await this.cache.set(KIND, PAGES, hash(url), {
      at: now.toISOString(),
      status: 'failed',
      retryAt: until,
      ...(listId ? { listId } : {}),
    } satisfies PageMemory);
  }

  /** A waiting page that keeps being answered with something like a 400 is let go after three. */
  private async countAnswer(url: string): Promise<void> {
    const entry = (await this.cache.get<LaterBucket>(KIND, LATER, hash(url).slice(0, 2)))?.[url];
    if (!entry) return;
    const tries = (entry.tries ?? 0) + 1;
    if (tries < COLLIDER_ARTICLE_TRIES) await this.keepForLater(url, { ...entry, tries });
    else await this.dropLater(url);
  }

  /** A page that answered, though no model could read it, is not down. */
  private async endStreak(url: string): Promise<void> {
    const page = (await this.cache.get<LaterBucket>(KIND, LATER, hash(url).slice(0, 2)))?.[url];
    if (page) await this.keepForLater(url, { title: page.title, query: page.query, tries: page.tries, dueAt: page.dueAt });
  }

  private async keepForLater(url: string, page: LaterPage): Promise<void> {
    const key = hash(url).slice(0, 2);
    const bucket = await this.cache.get<LaterBucket>(KIND, LATER, key);
    await this.cache.set(KIND, LATER, key, { ...bucket, [url]: page });
  }

  private async dropLater(url: string): Promise<void> {
    const key = hash(url).slice(0, 2);
    const bucket = await this.cache.get<LaterBucket>(KIND, LATER, key);
    if (!bucket?.[url]) return;
    await this.cache.set(KIND, LATER, key, Object.fromEntries(Object.entries(bucket).filter(([address]) => address !== url)));
  }

  private async retryAt(url: string): Promise<number> {
    const memory = await this.cache.get<PageMemory>(KIND, PAGES, hash(url));
    return memory?.retryAt ? Date.parse(memory.retryAt) : 0;
  }

  private async readPage(
    query: WebQuery | undefined,
    url: string,
    resultTitle: string,
    now: Date,
    report: WebRunReport,
    overBudget: () => boolean,
    legacy?: StoredList,
    savedId?: string,
  ): Promise<WebPageReport> {
    const page = { url, ...(query && query.kind !== 'book' ? { query: query.text } : {}) };
    let seenAs = [url];
    const remember = async (status: PageMemory['status'], listId?: string, reason?: PageMemory['reason'], retryAt?: string) => {
      const rememberedId = listId ?? legacy?.listId ?? savedId;
      const memory = {
        at: now.toISOString(),
        status,
        ...(rememberedId ? { listId: rememberedId } : {}),
        ...(reason ? { reason } : {}),
        ...(retryAt ? { retryAt } : {}),
      } satisfies PageMemory;
      // A short link and the page it leads to are one page.
      await this.cache.setMany(KIND, PAGES, new Map(seenAs.map((seen) => [hash(seen), memory])));
    };
    // A saved list and a Collider article have their own way back.
    const searched = !legacy && !isColliderUrl(url);
    const putOff = async (reason: string, status?: number, retryAfterSeconds?: number) => {
      if (status === 429 || (status === 503 && retryAfterSeconds)) await this.holdHost(url, now, retryAfterSeconds);
      const delay = Math.max(WEB_DAY_MS, (retryAfterSeconds ?? 0) * 1000);
      let retryAt = new Date(answeredAt(now) + delay).toISOString();
      if (searched) retryAt = await this.waitAgain(url, { title: resultTitle, query, dueAt: retryAt }, reason, now);
      await remember('failed', undefined, undefined, retryAt);
    };
    const outcome = await this.pages.page(url);
    if (outcome.kind !== 'page') {
      if (outcome.kind === 'skipped' && outcome.reason === 'goodreads_budget') return { ...page, outcome: 'skipped', reason: outcome.detail };
      // An unread robots.txt is an outage, not the site saying no.
      if (outcome.kind === 'refused' && outcome.unread) {
        const unread = `robots unread${outcome.status ? ` ${outcome.status}` : ''}`;
        if (searched || outcome.status === 429) await putOff(unread, outcome.status, outcome.retryAfterSeconds);
        else await remember('failed');
        return { ...page, outcome: 'failed', reason: unread };
      }
      const reason = outcome.kind === 'refused' ? `${outcome.reason}${outcome.status ? ` ${outcome.status}` : ''}` : outcome.reason;
      if (asksForLater(outcome)) {
        await putOff(reason, outcome.status, outcome.retryAfterSeconds);
        return { ...page, outcome: 'failed', reason };
      }
      if (outcome.kind === 'refused' && isColliderUrl(url)) {
        // Collider refusing is kept for the whole site, so its articles are not put away for months as well.
        await remember('failed');
        return { ...page, outcome: outcome.status === 503 && !outcome.challenge ? 'failed' : 'refused', reason };
      }
      if (searched && outcome.kind === 'failed' && siteDown(reason)) await putOff(reason);
      else await remember(outcome.kind);
      if (searched && outcome.kind === 'failed' && !siteDown(reason)) await this.countAnswer(url);
      return { ...page, outcome: outcome.kind, reason };
    }

    const landed = canonical(outcome.url);
    if (landed && landed !== url) {
      seenAs = [url, landed];
      const source = (await coveredSourceUrls([landed], this.cache, this.lists)).get(landed);
      // An article Collider renamed redirects to its new address, which is still ours to read.
      if (source && !(isColliderUrl(url) && isColliderUrl(landed))) {
        await remember('skipped');
        return { ...page, outcome: 'skipped', reason: `covered by ${source}` };
      }
    }
    let text: PageText;
    try {
      text = pageText(outcome.html, outcome.url);
    } catch {
      await remember('failed', undefined, 'unreadable page');
      return { ...page, outcome: 'failed', reason: 'unreadable page' };
    }
    if (query?.kind === 'book' && !mentionsAnchor(query.anchor, text.text)) {
      await remember('not_list');
      return { ...page, outcome: 'off_topic' };
    }
    const modelStarted = Date.now();
    let checked: Awaited<ReturnType<WebListReader['read']>>;
    try {
      checked = await this.reader.read(text.text, overBudget);
    } catch (error) {
      const modelMs = Date.now() - modelStarted;
      const name = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.web_lists_model] [fail] durationMs=${modelMs} errorClass=${sanitizeLogValue(name)} error="${sanitizeLogValue(error instanceof Error ? error.message : 'model failed')}" - list model failed`,
      );
      if (name === 'TimeoutError' || name === 'AbortError' || error instanceof WebModelError) {
        await remember('failed');
        await this.endStreak(url);
        return { ...page, outcome: 'failed', reason: error instanceof WebModelError ? 'model answer' : 'model timeout', modelMs };
      }
      throw new StopRun('model');
    }
    const modelMs = Date.now() - modelStarted;
    const base = { ...page, found: checked.found, modelMs, ...(checked.modelFailure ? { modelFailure: true as const } : {}) };
    const complete = checked.complete && !text.truncated;
    const rejected = checked.dropped.map((book) => ({ ...book, title: clip(book.title) }));
    if (!checked.isList || (!checked.interrupted && checked.books.length < WEB_MIN_BOOKS)) {
      await remember('not_list');
      return { ...base, outcome: 'not_list', kept: checked.books.length, dropped: rejected };
    }

    const listId = legacy?.listId ?? savedId ?? `web:${hash(canonicalUrl(outcome.url))}`;
    const saved = legacy ?? (await this.lists.savedWebListForRead(listId));
    const { books, details, entries, dropped, failures, clean } = await this.resolveArticle(checked.books, now, saved, complete, overBudget);
    const allDropped = [...rejected, ...dropped];
    const tooFew = books.length < WEB_MIN_BOOKS;
    const older = !!saved && (!saved.webArticle || saved.webArticle.unfinished !== undefined);
    const unfinished = older && !clean ? (saved.webArticle?.unfinished ?? 0) + 1 : undefined;
    const daily = unfinished === undefined ? checked.interrupted || (tooFew && complete && failures > 0) : unfinished < WEB_UNFINISHED_TRIES;
    if (tooFew && saved && saved.books.length >= WEB_MIN_BOOKS && (!complete || !saved.webArticle)) {
      await remember(daily ? 'failed' : 'listed', listId);
      return {
        ...base,
        outcome: 'too_few',
        ...(daily ? { reason: 'retry pending' } : {}),
        kept: saved.books.length,
        dropped: allDropped,
        listId,
      };
    }
    const host = new URL(outcome.url).hostname.replace(/^www\./, '');
    const label = hostLabel(host);
    const site = siteName(text.siteName, host, label);
    const list: StoredList = {
      listId,
      source: 'web',
      // Never the query: it can hold a title from one reader's history, and lists are shared.
      title: `${site}: ${cleanTitle(text.title, site, host, label) || cleanTitle(resultTitle, site, host, label) || 'Book list'}`,
      lane: saved ? saved.lane : (query?.lane ?? null),
      year: null,
      publishedAt: text.publishedAt,
      url: outcome.url,
      books,
      details,
      webArticle: { entries, count: complete ? namedCount(checked.books, text.headings, text.text) : null, ...(unfinished ? { unfinished } : {}) },
      refreshedAt: tooFew ? (saved?.refreshedAt ?? now) : now,
    };
    const delay = daily ? WEB_DAY_MS : WEB_RECHECK_MS;
    await this.lists.saveWebList(list, new Date(now.getTime() + delay));
    await remember(daily ? 'failed' : 'listed', listId);
    if (tooFew) {
      return { ...base, outcome: 'too_few', ...(failures ? { reason: 'lookups failed' } : {}), kept: books.length, dropped: allDropped, listId };
    }
    report.lists.push({ listId, title: list.title, url: list.url, books: books.map(({ title }) => title) });
    return { ...base, outcome: 'listed', kept: books.length, dropped: allDropped, listId };
  }

  private async retryBooks(now: Date, spaced: () => Promise<void>, overBudget: () => boolean, report: WebRunReport): Promise<void> {
    const started = Date.now();
    const limit = WEB_MAX_LOOKUPS_PER_PAGE;
    const counts = (report.retries = { lists: 0, attempted: 0, matched: 0, failed: 0, conflicts: 0 });
    this.logger.log(`[discover.web_lists_retry] [start] limit=${limit} - retrying web list entries`);
    const outcomes = () =>
      `lists=${counts.lists} attempted=${counts.attempted} matched=${counts.matched} failed=${counts.failed} conflicts=${counts.conflicts}`;
    try {
      const due = await this.lists.dueWebBooks(now, limit);
      const at = now.toISOString();
      for (const saved of due) {
        if (counts.attempted >= limit || overBudget()) break;
        if (!saved.webArticle) continue;
        const matches = articleMatches(saved);
        const entries = [...saved.webArticle.entries];
        const pending = entries
          .flatMap((entry, index) => ('retryAt' in entry && entry.retryAt <= at ? [{ entry, index }] : []))
          .sort((a, b) => a.entry.retryAt.localeCompare(b.entry.retryAt));
        let attempted = 0;
        let matched = 0;
        for (const { entry, index } of pending) {
          if (counts.attempted >= limit || overBudget()) break;
          await spaced();
          if (overBudget()) break;
          counts.attempted++;
          attempted++;
          const result = await this.lookup(entry);
          if (result.failed) counts.failed++;
          if (result.item) matched++;
          const late = { volume: result.volume, seenAt: entry.seenAt ?? saved.refreshedAt.toISOString() };
          entries[index] = result.item ? rememberMatch(entry, result.item, matches, false, late) : retryEntry(entry, now, entry, !result.failed);
        }
        if (!attempted) continue;
        counts.lists++;
        const written = await this.lists.saveWebRetry(saved, {
          ...orderedMatches(entries, matches),
          webArticle: { ...saved.webArticle, entries },
        });
        if (written) counts.matched += matched;
        else {
          counts.conflicts++;
          this.logger.warn(
            `[discover.web_lists_retry] [fail] listId="${sanitizeLogValue(saved.listId)}" durationMs=${Date.now() - started} attempted=${attempted} matched=${matched} errorClass=ConcurrentUpdate error="list changed during retry" - could not save web list retry`,
          );
        }
      }
      this.logger.log(`[discover.web_lists_retry] [end] durationMs=${Date.now() - started} ${outcomes()} - finished retrying web list entries`);
    } catch (error) {
      this.logger.warn(
        `[discover.web_lists_retry] [fail] durationMs=${Date.now() - started} ${outcomes()} ${logError(error)} - retrying web list entries stopped`,
      );
      throw error;
    }
  }

  /**
   * Each book as the providers know it, or dropped. A series is its first book: an entry whose title or match marks a
   * later volume gets the series' volume 1, and goes if there is none. An unknown volume number is kept as it is.
   */
  async resolve(books: CheckedBook[]): Promise<{
    books: ListBook[];
    details: ListDetail[];
    dropped: NonNullable<WebPageReport['dropped']>;
    failures: number;
  }> {
    const found: ListBook[] = [];
    const details: ListDetail[] = [];
    const dropped: NonNullable<WebPageReport['dropped']> = [];
    const keys = new Set<string>();
    let failures = 0;
    for (const book of books) {
      const authors = book.author ? book.author.split(/\s*(?:&|\band\b|,)\s*/i).filter(Boolean) : [];
      const split = splitSeriesTitle(book.title);
      const title = shownCase(split.seriesName ? split.title : book.title);
      const seriesOnly = book.title === book.series;
      const looked = seriesOnly ? null : await this.legacyMatch(title, authors);
      if (looked === 'failed') failures++;
      let item = looked === 'failed' ? null : looked;
      const markedSeries = laterVolumeSeries(split, !!item?.seriesName);
      const series = markedSeries ?? book.series ?? split.seriesName ?? item?.seriesName;
      const index = item?.seriesIndex;
      if (markedSeries || (series && !item) || (index != null && !isFirst(index))) {
        const firstTitle = series
          ? await this.matcher.firstInSeries(shownCase(series), authors).catch(() => {
              failures++;
              return null;
            })
          : null;
        const first = firstTitle ? await this.legacyMatch(firstTitle, authors) : null;
        if (first === 'failed') failures++;
        item = first && first !== 'failed' && isFirst(first.seriesIndex) ? first : null;
        if (!firstTitle && seriesOnly && !markedSeries) {
          const fallback = await this.legacyMatch(shownCase(book.title), authors);
          if (fallback === 'failed') failures++;
          else if (fallback && (fallback.seriesIndex == null || isFirst(fallback.seriesIndex))) item = fallback;
        }
        if (!item) {
          dropped.push({ title: clip(book.title), reason: 'not_first' });
          continue;
        }
      }
      if (!item) {
        dropped.push({ title: clip(book.title), reason: 'no_match' });
        continue;
      }
      const key = workKey(item);
      if (keys.has(key)) continue;
      keys.add(key);
      found.push({ title: item.title, authors: item.authors, seriesName: item.seriesName, seriesIndex: item.seriesIndex });
      details.push(item);
    }
    return { books: found, details, dropped, failures };
  }

  private async legacyMatch(title: string, authors: string[]): Promise<ListDetail | null | 'failed'> {
    const book = { title, authors };
    try {
      const result = await this.matcher.matchTitle(book, unmatchedItem(book, { kind: 'list', listTitle: title, otherListCount: 0 }));
      if (result.matched && !workTitleParts(title).bare && !result.candidate?.exact) return null;
      return resolvedItem(result);
    } catch {
      return 'failed';
    }
  }

  async resolveArticle(books: CheckedBook[], now = new Date(), saved?: StoredList, complete = true, overBudget = () => false) {
    const matches = articleMatches(saved);
    const previous = new Map(saved?.webArticle?.entries.map((entry) => [entryKey(entry), entry]));
    const legacy = saved?.webArticle ? new Map() : matches;
    const held = [...matches];
    // Keys an entry was matched under before and now is under another: the same book, not one to keep beside it.
    const replaced = new Set<string>();
    let skipped = false;
    const entries: ArticleEntry[] = [];
    const dropped: NonNullable<WebPageReport['dropped']> = [];
    let failures = 0;
    let remaining = WEB_MAX_LOOKUPS_PER_PAGE;
    for (const book of books) {
      const before = previousEntry(book, previous, legacy);
      previous.delete(entryKey(before ?? book));
      const due = !before || 'key' in before || before.retryAt <= now.toISOString();
      if (!remaining || !due || overBudget()) {
        // An entry still to be matched may stand for a saved book. A keyed one keeps its match, and counting it at the
        // lookup limit would leave a list longer than the limit unfinished for good.
        // One waiting after a failed lookup, perhaps a retry earlier in this run, has had no answer yet either.
        if (due ? !(before && 'key' in before) || overBudget() : before && 'misses' in before && before.misses === 0) skipped = true;
        entries.push(before ?? retryEntry(book, now));
        continue;
      }
      remaining--;
      const result = await this.lookup(book);
      if (result.failed) failures++;
      if (result.item) {
        const volume = result.volume ?? (result.unsure && before && 'key' in before ? before.volume : undefined);
        const seenAt = before && !('key' in before) ? (before.seenAt ?? saved?.refreshedAt.toISOString()) : before?.seenAt;
        entries.push(rememberMatch(book, result.item, matches, true, { volume, seenAt }));
        if (before && 'key' in before && before.key !== result.item.workKey) replaced.add(before.key);
      } else if (before && 'key' in before) entries.push(before);
      else {
        entries.push(retryEntry(book, now, before, !result.failed));
        dropped.push({ title: clip(book.title), reason: result.series ? 'not_first' : 'no_match' });
      }
    }
    // Only a whole article with every due lookup made may drop a saved book.
    const clean = complete && !skipped && !failures;
    const recorded = new Set([...replaced, ...entries.flatMap((entry) => ('key' in entry ? [entry.key] : []))]);
    const keep = (entry: ArticleEntry) => {
      if ('key' in entry) {
        if (recorded.has(entry.key)) return;
        recorded.add(entry.key);
      }
      entries.push(entry);
    };
    for (const entry of previous.values()) if (!complete || (!clean && 'key' in entry)) keep(entry);
    if (!clean) {
      for (const [key, { book }] of held) keep({ title: book.title, author: book.authors.join(', '), series: book.seriesName ?? null, key });
    }
    return { ...orderedMatches(entries, matches), entries, dropped, failures, clean };
  }

  /** `volume` is the later volume the entry names; `unsure` means the named title could not be looked up. */
  private async lookup(
    book: CheckedBook,
  ): Promise<{ item: ListDetail | null; failed: boolean; series?: boolean; volume?: ListDetail; unsure?: boolean }> {
    const authors = articleAuthors(book.author);
    const split = splitSeriesTitle(book.title);
    const title = shownCase(split.seriesName ? split.title : book.title);
    const seriesOnly = book.title === book.series;
    const looked = seriesOnly ? null : await this.match(title, authors, book.series);
    const item = looked === 'failed' ? null : looked;
    const markedSeries = laterVolumeSeries(split, !!item?.seriesName);
    const series = markedSeries ?? book.series ?? split.seriesName ?? item?.seriesName;
    let failed = looked === 'failed';
    const index = item?.seriesIndex;
    if (markedSeries || (series && !item) || (index != null && !isFirst(index))) {
      const firstIn = (name: string, credited: string[], entryTitle?: string) =>
        this.matcher
          .firstInSeries(shownCase(name), credited, { entryTitle })
          .then(resolvedItem)
          .catch(() => 'failed' as const);
      const first = series
        ? await firstIn(series, authors.length ? authors : (item?.authors ?? []), book.series === series ? title : undefined)
        : null;
      const unsure = looked === 'failed';
      const firstFound = (found: ListDetail) => ({ item: found, failed: false, unsure, volume: namedVolume(split, item, found) });
      if (first && first !== 'failed' && isFirst(first.seriesIndex)) return firstFound(first);
      failed ||= first === 'failed';
      if (item?.seriesName && series && seriesToken(item.seriesName) !== seriesToken(series)) {
        const ownFirst = await firstIn(item.seriesName, item.authors);
        if (ownFirst && ownFirst !== 'failed' && isFirst(ownFirst.seriesIndex)) return firstFound(ownFirst);
        failed ||= ownFirst === 'failed';
      }
      const fallback = seriesOnly ? await this.match(title, authors, book.series) : item;
      if (fallback === 'failed') failed = true;
      else if (fallback) {
        const firstOrUnnumbered = fallback.seriesIndex == null || isFirst(fallback.seriesIndex);
        if (exactWebTitle(title, fallback.title) || (seriesOnly && firstOrUnnumbered)) return { item: fallback, failed: false };
      }
      return { item: null, failed, series: true };
    }
    return { item, failed };
  }

  private async match(title: string, authors: string[], series: string | null): Promise<ListDetail | null | 'failed'> {
    const book = { title, authors };
    try {
      return resolvedItem(
        await this.matcher.matchTitle(book, unmatchedItem(book, { kind: 'list', listTitle: title, otherListCount: 0 }), [], { series }),
      );
    } catch {
      return 'failed';
    }
  }

  /** Lanes, recent books and moods of readers who used Discover lately, merged. */
  private async taste(now: Date): Promise<QueryTaste> {
    const summaries = await this.cache.recentSummaries(new Date(now.getTime() - TASTE_SINCE_MS), TASTE_READERS).catch(() => []);
    const weights: Partial<Record<DiscoverLane, number>> = {};
    const recent: (Pick<LearnedEvent, 'title' | 'authors' | 'bookId'> & { userId: number })[] = [];
    for (const summary of summaries) {
      const total = Object.values(summary.weights).reduce((sum, value) => sum + (value ?? 0), 0) || 1;
      for (const [lane, weight] of Object.entries(summary.weights) as [DiscoverLane, number][]) weights[lane] = (weights[lane] ?? 0) + weight / total;
      for (const event of summary.events) {
        if (event.kind === 'finished' || (event.kind === 'rated' && (event.rating ?? 0) >= 4))
          recent.push({ title: event.title, authors: event.authors, bookId: event.bookId, userId: summary.userId });
      }
    }
    const moods = new Set<DiscoverMood>();
    if (this.feel && recent.length) {
      const profiles = await this.feel.profiles(recent.slice(0, MOOD_BOOKS).map(({ title, authors }) => ({ title, authors }))).catch(() => new Map());
      for (const profile of profiles.values()) for (const mood of moodsOf(profile)) moods.add(mood);
    }
    const anchors = recent.slice(0, RECENT_BOOKS);
    const lookups = anchors.flatMap(({ userId, bookId }) => (bookId === undefined ? [] : [{ userId, bookId }]));
    const evidence = lookups.length ? await this.cache.bookAnchorEvidence(lookups).catch(() => []) : [];
    let position = 0;
    return {
      weights,
      recent: anchors.map(({ title, authors, bookId }): BookAnchor => {
        if (bookId === undefined) {
          const split = splitSeriesTitle(title);
          return { title: split.title, authors, seriesName: split.seriesName, lane: null };
        }
        const rows = evidence.filter((row) => row.position === position);
        position++;
        return { title, authors, seriesName: rows.find(({ isAnchor }) => isAnchor)?.seriesName ?? null, lane: bookAnchorLane(rows) };
      }),
      moods: [...moods],
    };
  }
}

/** Two pages in a row that no model could read end the run, as the next would fail too. */
function modelBreaker(): (page: WebPageReport) => void {
  let previous = false;
  return (page) => {
    const failure = !!page.modelFailure || (page.outcome === 'failed' && (page.reason === 'model timeout' || page.reason === 'model answer'));
    if (failure && previous) throw new StopRun('model');
    previous = failure;
  };
}

function logError(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  const message = error instanceof Error ? error.message : 'operation failed';
  return `errorClass=${sanitizeLogValue(name)} error="${sanitizeLogValue(message)}"`;
}

function resolvedItem(result: MatchResult): ListDetail | null | 'failed' {
  if (!result.matched) return result.failed ? 'failed' : null;
  const candidate = result.candidate;
  if (!candidate) return null;
  const { title, authors } = candidate;
  const item: ListDetail = {
    ...result.item,
    title,
    authors,
    workKey: workKey(candidate),
    reason: { kind: 'list', listTitle: title, otherListCount: 0 },
    description: result.item.description?.slice(0, 8000) ?? null,
    coverUrl: result.item.coverUrl && result.item.coverUrl.length <= 2048 ? result.item.coverUrl : null,
  };
  if (coverSearched(item.coverUrl)) item.coverSought = true;
  if (result.coverChecked && item.coverUrl) item.coverChecked = result.coverChecked;
  return item;
}

function canonical(url: string): string | null {
  try {
    return canonicalUrl(url);
  } catch {
    return null;
  }
}

/** A 429 means later and a 503 is an outage, neither is the site saying no. A challenge is. */
function asksForLater(outcome: PageOutcome): outcome is Extract<PageOutcome, { kind: 'refused' }> & { status: 429 | 503 } {
  return outcome.kind === 'refused' && outcome.reason === 'status' && !outcome.challenge && (outcome.status === 429 || outcome.status === 503);
}

/** A page's report of a 429, its own or its robots.txt's. */
function saidTooMany(reason: string | undefined): boolean {
  return reason === 'status 429' || reason === 'robots unread 429';
}

/** A 429, or a 503 and its like from robots.txt: the page is fine to ask again. */
function answeredLater(reason: string | undefined): boolean {
  return saidTooMany(reason) || reason === 'status 503' || /^robots unread 5\d\d$/.test(reason ?? '');
}

/** The site or the way to it failed, as opposed to a page that answered and could not be used. */
function siteDown(reason: string | undefined): boolean {
  return saidTooMany(reason) || !/^(unreadable page|model timeout|model answer|status [1-4]\d\d)$/.test(reason ?? '');
}

function isGone(reason: string | undefined): boolean {
  return reason === 'status 404' || reason === 'status 410';
}

/** The host a wait is kept for. */
function siteOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host.replace(/^www\./, '') : url;
}

/** A run can be an hour old when a page answers, and the wait it asks for starts then. */
function answeredAt(now: Date): number {
  return Math.max(now.getTime(), Date.now());
}

function isDue(memory: PageMemory | undefined, now: Date): boolean {
  if (!memory) return true;
  if (memory.retryAt) return now.getTime() >= Date.parse(memory.retryAt);
  const age = now.getTime() - new Date(memory.at).getTime();
  if (age > WEB_REFUSED_MS) return true;
  if (memory.status === 'refused') return false;
  if (memory.status === 'failed' && memory.reason !== 'unreadable page') return age > WEB_DAY_MS;
  return age > WEB_RECHECK_MS;
}

function legacyRetryAt(memory: PageMemory | undefined, now: Date): number | null {
  if (!memory || isDue(memory, now)) return null;
  if (memory.retryAt) return Date.parse(memory.retryAt);
  if (memory.status === 'refused') return Date.parse(memory.at) + WEB_REFUSED_MS;
  if (memory.status === 'failed' && memory.reason !== 'unreadable page') return Date.parse(memory.at) + WEB_DAY_MS;
  return null;
}

/** Volume 1 exactly: a prequel numbered 0.5 or a volume with no number is not where a series starts. */
function isFirst(index: string | null | undefined): boolean {
  return index !== null && index !== undefined && Number.parseFloat(index) === 1;
}

const VOLUME_MARKER =
  /\s+(?:book|vol\.?|volume|part|arc)\s+(\d+|zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)$/i;
const VOLUME_NUMBER = /\s+(?:[2-9]|1\d|20)$/;

function laterVolumeSeries(split: ReturnType<typeof splitSeriesTitle>, matchedSeries: boolean): string | null {
  if (split.seriesName && !isFirst(split.seriesIndex)) return split.seriesName;
  const marker = VOLUME_MARKER.exec(split.title) ?? (matchedSeries ? VOLUME_NUMBER.exec(split.title) : null);
  if (!marker || isFirst(marker[1])) return null;
  return split.seriesName ?? split.title.slice(0, marker.index).replace(/[:,\s-]+$/, '');
}

const NUMBER_WORDS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
    ' ',
  );

/** The provider's match for an entry that names a later volume, when it is that volume. */
function namedVolume(split: ReturnType<typeof splitSeriesTitle>, item: ListDetail | null, first: ListDetail): ListDetail | undefined {
  const index = Number.parseFloat(item?.seriesIndex ?? '');
  if (!item || !(index > 1) || item.workKey === first.workKey) return undefined;
  if (item.seriesName && seriesToken(split.title) === seriesToken(item.seriesName)) return undefined;
  const marker = split.seriesName
    ? split.seriesIndex
    : (VOLUME_MARKER.exec(split.title) ?? VOLUME_NUMBER.exec(split.title))?.[0].trim().split(' ').at(-1);
  if (!marker) return item;
  const word = NUMBER_WORDS.indexOf(marker.toLowerCase());
  return (word >= 0 ? word : Number.parseFloat(marker)) === index ? item : undefined;
}

/** Report fields are names, never passages: anything longer is cut. */
function clip(title: string): string {
  return title.length > 120 ? `${title.slice(0, 117)}...` : title;
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to']);

/** Some sites print titles in capitals; the providers keep the title they are asked for, so it is cased here. */
export function shownCase(title: string): string {
  if (!/[A-Z]/.test(title) || title !== title.toUpperCase()) return title;
  return title
    .toLowerCase()
    .split(' ')
    .map((word, index) => (index > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

function siteName(value: string, host: string, label: string): string {
  const name = value.replace(/:/g, ' ').trim();
  const token = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const hostToken = host.replace(/[^\p{L}\p{N}]/gu, '');
  if (token.length < 3 || (!hostToken.includes(token) && !(label.length >= 3 && token.includes(label)))) return host;
  if (/^(?:[\w-]+\.)+[a-z]{2,}$/i.test(name)) return name.replace(/^www\./i, '');
  return name.replace(/[^\p{L}]/gu, '').length > 4 ? shownCase(name) : name;
}

function hostLabel(host: string): string {
  const labels = host.split('.');
  const suffixLength = /^(?:ac|co|com|edu|gov|net|org)\.[a-z]{2}$/i.test(labels.slice(-2).join('.')) ? 2 : 1;
  return labels.at(-suffixLength - 1)?.replace(/[^\p{L}\p{N}]/gu, '') ?? '';
}

function cleanTitle(title: string, site: string, host: string, label: string): string {
  const names = [site.toLowerCase(), host];
  const parts = title.split(/\s+[|\u2013\u2014-]\s+/);
  const kept =
    parts.length > 1
      ? parts.filter((part) => {
          const name = part
            .trim()
            .toLowerCase()
            .replace(/^www\./, '');
          return !names.includes(name) && name.replace(/[^\p{L}\p{N}]/gu, '') !== label;
        })
      : parts;
  const trimmed = (kept.join(' - ') || title).replace(/\s*\(\s*[\d,]+\s+books?\s*\)\s*$/i, '').trim();
  const split = splitSeriesTitle(trimmed);
  return (split.seriesName ? split.title : trimmed).slice(0, 200);
}
