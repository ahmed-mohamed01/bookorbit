import { createHash } from 'node:crypto';

import type { DiscoverLane, DiscoverMood, DiscoverWebListsRun } from '@bookorbit/types';
import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { appConfig } from '../../../config/config';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { ensureSafeSelfHostedUrl } from '../../../common/utils/self-hosted-service-url.utils';
import { AwardMatcherService, unmatchedItem } from '../awards/award-matcher.service';
import type { LearnedEvent } from '../discover-learning.repository';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { FeelService } from '../feel/feel.service';
import { splitSeriesTitle, type ListBook } from '../lists/list-book';
import { ListStoreRepository, type ListDetail, type StoredList } from '../lists/list-store.repository';
import { coverSearched } from '../pipeline/cover-check';
import { moodsOf } from '../pipeline/moods';
import { workKey, workTitleParts } from '../pipeline/work-identity';
import { RedditClient, type RedditReadStatus } from '../threads/reddit.client';
import { bookAnchorLane } from './web-book-anchors';
import { checkExtraction, mentionsAnchor, type CheckedBook, type DroppedBook } from './web-list.books';
import { WebListReader, WebModelError, type Extraction } from './web-list.extractor';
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
const LEASE = ['lease', 'run'] as const;
const PAGES = 'page';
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

/** What one page came to. Only titles, links and counts: never the page's text. */
interface PageMemory {
  at: string;
  status: 'listed' | 'not_list' | 'refused' | 'skipped' | 'failed';
  listId?: string;
  reason?: 'unreadable page';
}

export interface WebPageReport {
  url: string;
  query?: string;
  outcome: PageOutcome['kind'] | 'not_list' | 'off_topic' | 'listed' | 'too_few';
  reason?: string;
  found?: number;
  kept?: number;
  dropped?: { title: string; reason: DroppedBook['reason'] | 'no_match' | 'not_first' }[];
  listId?: string;
  modelMs?: number;
}

export interface WebListsStatus {
  reddit: RedditReadStatus;
  running: boolean;
  nextRunAt: string | null;
  last: WebRunReport | null;
}

export interface WebRunReport extends DiscoverWebListsRun {
  durationMs: number;
  queries: { kind: WebQuery['kind']; lane: WebQuery['lane']; text?: string; results: number; failedEngines: number }[];
  pages: WebPageReport[];
  nextRunAt: string;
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
    private readonly lists: Pick<ListStoreRepository, 'coveredGuardianLists' | 'pruneWebLists' | 'saved' | 'saveWebList' | 'webLists'>,
    @Inject(SearxngSearchClient) private readonly search: Pick<SearxngSearchClient, 'search'>,
    @Inject(WebPageFetcher) private readonly pages: Pick<WebPageFetcher, 'page'>,
    @Inject(WebListReader) private readonly reader: Pick<WebListReader, 'extract' | 'hasCloud'>,
    @Inject(AwardMatcherService) private readonly matcher: Pick<AwardMatcherService, 'matchTitle' | 'firstInSeries'>,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
    @Inject(RedditClient) private readonly reddit: Pick<RedditClient, 'status'>,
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
    const settings = normalizeWebSettings({ ...(await this.settings()), ...update });
    await this.cache.set(...WEB_SETTINGS_KEY, settings);
    // Turning it on, or pointing it elsewhere, should not wait out an old backoff.
    const state = await this.state();
    await this.cache.set(KIND, ...STATE, { ...state, nextRunAt: null, backoffMs: 0 } satisfies RunState);
    return settings;
  }

  /** The web lists Latest may show: none while the feature is off, so turning it off takes them away at once. */
  async shownLists(now: Date): Promise<StoredList[]> {
    if (!(await this.settings()).enabled) return [];
    return this.lists.webLists(new Date(now.getTime() - WEB_LIST_MAX_AGE_MS), WEB_LISTS_SHOWN);
  }

  async status(): Promise<WebListsStatus> {
    const [state, last, reddit] = await Promise.all([
      this.state(),
      this.cache.get<WebRunReport>(KIND, ...REPORT).catch(() => undefined),
      this.reddit.status(),
    ]);
    return {
      running: this.running,
      nextRunAt: state.nextRunAt,
      // Reports written before query kinds were stored can expose titles from reading history.
      last: last?.queries.every(({ kind }) => kind) ? last : null,
      reddit,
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
    let previousModelFailure = false;
    const reportedSkips = new Set<string>();
    let first = true;
    const spaced = async () => {
      if (!first) await sleep(this.spacingMs);
      first = false;
    };
    const overBudget = () => Date.now() - startedAt > WEB_RUN_BUDGET_MS;
    try {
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
          if (!isDue(await this.cache.get<PageMemory>(KIND, PAGES, hash(url)), now)) continue;
          read++;
          await spaced();
          const page = await this.readPage(query, url, titles.get(url) ?? '', now, report);
          report.pages.push(page);
          const modelFailure = page.outcome === 'failed' && (page.reason === 'model timeout' || page.reason === 'model answer');
          if (modelFailure && previousModelFailure) throw new StopRun('model');
          previousModelFailure = modelFailure;
        }
      }
    } catch (error) {
      report.stopped = error instanceof StopRun ? error.why : 'error';
      if (!(error instanceof StopRun)) {
        this.logger.warn(
          `[discover.web_lists_run] [fail] durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? sanitizeLogValue(error.name) : 'UnknownError'} error="${sanitizeLogValue(error instanceof Error ? error.message : 'run failed')}" - web list search failed`,
        );
      }
    }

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

  private async readPage(query: WebQuery, url: string, resultTitle: string, now: Date, report: WebRunReport): Promise<WebPageReport> {
    const page = { url, ...(query.kind === 'book' ? {} : { query: query.text }) };
    let seenAs = [url];
    const remember = async (status: PageMemory['status'], listId?: string, reason?: PageMemory['reason']) => {
      const memory = { at: now.toISOString(), status, ...(listId ? { listId } : {}), ...(reason ? { reason } : {}) } satisfies PageMemory;
      // A short link and the page it leads to are one page.
      await this.cache.setMany(KIND, PAGES, new Map(seenAs.map((seen) => [hash(seen), memory])));
    };
    const outcome = await this.pages.page(url);
    if (outcome.kind !== 'page') {
      if (outcome.kind === 'skipped' && outcome.reason === 'goodreads_budget') return { ...page, outcome: 'skipped', reason: outcome.detail };
      await remember(outcome.kind);
      const reason = outcome.kind === 'refused' ? `${outcome.reason}${outcome.status ? ` ${outcome.status}` : ''}` : outcome.reason;
      return { ...page, outcome: outcome.kind, reason };
    }

    const landed = canonical(outcome.url);
    if (landed && landed !== url) seenAs = [url, landed];
    let text: PageText;
    try {
      text = pageText(outcome.html, outcome.url);
    } catch {
      await remember('failed', undefined, 'unreadable page');
      return { ...page, outcome: 'failed', reason: 'unreadable page' };
    }
    if (query.kind === 'book' && !mentionsAnchor(query.anchor, text.text)) {
      await remember('not_list');
      return { ...page, outcome: 'off_topic' };
    }
    const modelStarted = Date.now();
    let extraction: Extraction;
    try {
      extraction = await this.reader.extract(text.text);
    } catch (error) {
      const modelMs = Date.now() - modelStarted;
      const name = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.web_lists_model] [fail] durationMs=${modelMs} errorClass=${sanitizeLogValue(name)} error="${sanitizeLogValue(error instanceof Error ? error.message : 'model failed')}" - list model failed`,
      );
      if (name === 'TimeoutError' || name === 'AbortError' || error instanceof WebModelError) {
        await remember('failed');
        return { ...page, outcome: 'failed', reason: error instanceof WebModelError ? 'model answer' : 'model timeout', modelMs };
      }
      throw new StopRun('model');
    }
    const modelMs = Date.now() - modelStarted;
    const checked = checkExtraction(extraction, text.text);
    const base = { ...page, found: extraction.books.length, modelMs };
    checked.dropped = checked.dropped.map((book) => ({ ...book, title: clip(book.title) }));
    if (!checked.isList) {
      await remember('not_list');
      return { ...base, outcome: 'not_list', kept: checked.books.length, dropped: checked.dropped };
    }

    const { books, details, dropped, failures } = await this.resolve(checked.books.slice(0, WEB_MAX_LOOKUPS_PER_PAGE));
    const allDropped = [...checked.dropped, ...dropped];
    if (books.length < WEB_MIN_BOOKS) {
      // When the providers were down, the page may be fine: it is tried again tomorrow, not in a month.
      await remember(failures ? 'failed' : 'not_list');
      return { ...base, outcome: 'too_few', ...(failures ? { reason: 'lookups failed' } : {}), kept: books.length, dropped: allDropped };
    }
    const listId = `web:${hash(canonicalUrl(outcome.url))}`;
    if (failures) {
      const [saved] = await this.lists.saved([listId]);
      if (saved && saved.books.length > books.length) {
        await remember('failed', listId);
        return { ...base, outcome: 'failed', reason: 'lookups failed', kept: saved.books.length, dropped: allDropped, listId };
      }
    }
    const host = new URL(outcome.url).hostname.replace(/^www\./, '');
    const label = hostLabel(host);
    const site = siteName(text.siteName, host, label);
    const list: StoredList = {
      listId,
      source: 'web',
      // Never the query: it can hold a title from one reader's history, and lists are shared.
      title: `${site}: ${cleanTitle(text.title, site, host, label) || cleanTitle(resultTitle, site, host, label) || 'Book list'}`,
      lane: query.lane,
      year: null,
      publishedAt: text.publishedAt,
      url: outcome.url,
      books,
      details,
      refreshedAt: now,
    };
    await this.lists.saveWebList(list, new Date(now.getTime() + WEB_RECHECK_MS));
    await remember('listed', listId);
    report.lists.push({ listId, title: list.title, url: list.url, books: books.map(({ title }) => title) });
    return { ...base, outcome: 'listed', kept: books.length, dropped: allDropped, listId };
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
      const looked = seriesOnly ? null : await this.match(title, authors);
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
        const first = firstTitle ? await this.match(firstTitle, authors) : null;
        if (first === 'failed') failures++;
        item = first && first !== 'failed' && isFirst(first.seriesIndex) ? first : null;
        if (!firstTitle && seriesOnly && !markedSeries) {
          const fallback = await this.match(shownCase(book.title), authors);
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

  /** The book as the providers know it, null when none does, or "failed" when they could not be asked. */
  private async match(title: string, authors: string[]): Promise<ListDetail | null | 'failed'> {
    const book = { title, authors };
    try {
      const result = await this.matcher.matchTitle(book, unmatchedItem(book, { kind: 'list', listTitle: title, otherListCount: 0 }));
      // `failed` with a match only means some provider was slow: the book is still real.
      if (!result.matched) return result.failed ? 'failed' : null;
      const candidate = result.candidate;
      if (!candidate || (!workTitleParts(title).bare && !candidate.exact)) return null;
      const { title: matchedTitle, authors: matchedAuthors } = candidate;
      const item: ListDetail = {
        ...result.item,
        title: matchedTitle,
        authors: matchedAuthors,
        workKey: workKey(candidate),
        reason: { kind: 'list', listTitle: matchedTitle, otherListCount: 0 },
        description: result.item.description?.slice(0, 8000) ?? null,
        coverUrl: result.item.coverUrl && result.item.coverUrl.length <= 2048 ? result.item.coverUrl : null,
      };
      if (coverSearched(item.coverUrl)) item.coverSought = true;
      if (result.coverChecked && item.coverUrl) item.coverChecked = result.coverChecked;
      return item;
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

function canonical(url: string): string | null {
  try {
    return canonicalUrl(url);
  } catch {
    return null;
  }
}

function isDue(memory: PageMemory | undefined, now: Date): boolean {
  if (!memory) return true;
  const age = now.getTime() - new Date(memory.at).getTime();
  if (age > WEB_REFUSED_MS) return true;
  if (memory.status === 'refused') return false;
  if (memory.status === 'failed' && memory.reason !== 'unreadable page') return age > WEB_DAY_MS;
  return age > WEB_RECHECK_MS;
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
