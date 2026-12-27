import type { DiscoverItem, DiscoverItemSentiment, DiscoverOpinionsResponse, DiscoverTone } from '@bookorbit/types';
import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { isAiError, type AiSlotChoice } from '../../ai/ai-client.types';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import type { DiscoverCacheKind } from '../discover-cache';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { GuardianClient } from '../lists/guardian.client';
import { AudibleOpinionsService } from './audible-opinions.service';
import { guardianOpinions } from './guardian-opinions';
import { guardianReviewQuery } from './guardian-query';
import { NprWriteupsService } from './npr-writeups.service';
import type { AudibleOpinions, GuardianOpinion, OpinionBook, OpinionSources } from './opinion-sources';
import { criticLean, itemSentiment, readersWithCounts, toneCounts, type SavedSentiment } from './opinion-sentiment';
import { OpinionsSummaryService, type OpinionsSummary, type SavedOpinionsSummary } from './opinions-summary.service';

type SummaryResult = Pick<DiscoverOpinionsResponse, 'summary' | 'summaryState'>;

/** Who pays for a new summary: the reader who asked, or the server for one written ahead of any reader. */
export type SummaryCharge = { userId: number } | 'server';

interface SummaryOutcome {
  result: SummaryResult;
  /** The saved summary the answer came from, when one was read or written. */
  saved?: SavedOpinionsSummary;
  /** True when the model was asked, whether or not it answered. */
  called: boolean;
  /** The saved summary was written for an earlier set of reviews and may still be rewritten once for these. */
  stale?: boolean;
}

/** A book's latest summary, kept by book so a refresh that changes its reviews does not orphan it. */
type LatestOpinionsSummary = SavedOpinionsSummary & { sourcesSavedAt: number | null };

interface LoadedSources {
  sources: OpinionSources;
  /** True when the Guardian was asked for this load. */
  guardianAsked: boolean;
}

interface SourceScope {
  region: string;
  domain: string;
  audibleEnabled: boolean;
}

/** What one warm-up of a book did, for the job's daily caps. */
export interface OpinionWarmResult {
  guardianAsked: boolean;
  summaryCalled: boolean;
  summaryState: DiscoverOpinionsResponse['summaryState'];
}

/** What the warm-up job needs to know about a saved book. */
export interface OpinionSavedState {
  sourcesDue: boolean;
  summarized: boolean;
  /** The saved summary predates critic tones and has critic reviews to label. */
  needsTones: boolean;
}

/** How long a book's summary stays "failed" before another reader's open pays for a new attempt. */
const SUMMARY_RETRY_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** Saved sources are kept until replaced; past this age they are fetched again in the background. */
export const OPINION_SOURCES_REFRESH_MS = 30 * DAY_MS;
/** How long a failed background refresh waits before trying again, while the saved copy stays on show. */
const REFRESH_RETRY_MS = DAY_MS;
/** The most critic reviews a book keeps, as many as one Guardian search gives. */
const MAX_CRITICS = 2;
/** Where each book's latest summary is kept, by opinion key. */
const LATEST_SUMMARY_DOMAIN = 'opinions:latest';
/** Bumped when the saved shape gains data (more reviews, the rating spread), so older copies are fetched again in the background. */
const SOURCES_VERSION = 3;
/**
 * Bumped when summaries are asked for differently (longer points). It is part of each summary's key, so an older summary
 * stays on show until the book's sources are next refreshed, then is rewritten once like any summary of earlier reviews.
 */
const SUMMARY_VERSION = 2;
/** The review lists of saved sources: whether a book is due needs none of them, and they make up most of its size. */
const SOURCE_LISTS = [['audible', 'reviews'], ['audible', 'helpful'], ['audible', 'critical'], ['critics']] as const;

/** True for a saved answer that is still usable: one saved before reader reviews existed is looked up again. */
function usable(cached: OpinionSources | undefined): cached is OpinionSources {
  return !!cached && (!cached.audible || Array.isArray(cached.audible.reviews));
}

/** True when a saved answer is past its refresh age or in an older shape. */
function due(cached: OpinionSources, now: number): boolean {
  return cached.version !== SOURCES_VERSION || cached.savedAt === undefined || now - cached.savedAt >= OPINION_SOURCES_REFRESH_MS;
}

function hasAudible(answer: AudibleOpinions | null | undefined): boolean {
  return !!answer && (!!answer.rating || !!answer.helpful.length || !!answer.critical.length || !!answer.reviews?.length);
}

/** New critic reviews first, then saved ones a later search no longer ranks: the Guardian orders by relevance, not by date. */
function mergeCritics(fresh: GuardianOpinion[], saved: GuardianOpinion[]): GuardianOpinion[] {
  const urls = new Set(fresh.map(({ review }) => review.url));
  return [...fresh, ...saved.filter(({ review }) => !urls.has(review.url))].slice(0, MAX_CRITICS);
}

function errorFields(error: unknown): string {
  const errorClass = error instanceof Error ? error.name : 'UnknownError';
  return `errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}"`;
}

function hash(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function noSummary(summaryState: SummaryResult['summaryState']): SummaryResult {
  return { summary: null, summaryState };
}

function summaryResult({ points, audibleReviews, criticReviews }: SavedOpinionsSummary): SummaryResult {
  const summary: OpinionsSummary = { points, audibleReviews, criticReviews };
  return points.length ? { summary, summaryState: 'ready' } : noSummary('nothing');
}

function share<T>(lookups: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const active = lookups.get(key);
  if (active) return active;
  const pending = load().finally(() => lookups.delete(key));
  lookups.set(key, pending);
  return pending;
}

/** A summary saved before critic tones existed, with critic reviews it could label. */
function toneless(summary: SavedOpinionsSummary): boolean {
  return !summary.criticTones && summary.criticReviews > 0;
}

function chargeField(charge: SummaryCharge): string {
  return charge === 'server' ? 'charge=server' : `userId=${charge.userId}`;
}

function sameSentiment(a: SavedSentiment, b: SavedSentiment): boolean {
  return a.readersPositive === b.readersPositive && a.critics === b.critics && a.summarized === b.summarized && !!a.needsTones === !!b.needsTones;
}

/** The cache key of a book's sources and card sentiment. */
export function opinionKey(book: OpinionBook): string {
  return hash([normalizeTitleText(book.title), normalizeTitleText(book.author), book.audibleId ?? null]);
}

/** The book a card's item names, as the clients ask for its opinions: the first author, and the ASIN when known. */
export function opinionBook(item: Pick<DiscoverItem, 'title' | 'authors' | 'audibleId'>): OpinionBook {
  const audibleId = item.audibleId?.trim().toUpperCase();
  return { title: item.title, author: item.authors[0] ?? '', ...(audibleId ? { audibleId } : {}) };
}

@Injectable()
export class DiscoverOpinionsService {
  private readonly logger = new Logger(DiscoverOpinionsService.name);
  private readonly sourceLookups = new Map<string, Promise<LoadedSources>>();
  private readonly refreshes = new Map<string, Promise<LoadedSources>>();
  private readonly failedRefreshes = new Map<string, number>();
  private readonly summaries = new Map<string, Promise<SummaryOutcome>>();
  private readonly failedSummaries = new Map<string, number>();

  constructor(
    private readonly audible: AudibleOpinionsService,
    private readonly guardian: GuardianClient,
    private readonly providers: ProviderConfigService,
    private readonly cache: DiscoverStoreRepository,
    private readonly ai: OpinionsSummaryService,
    private readonly npr: NprWriteupsService,
  ) {}

  /** With `skipSummary` no new AI summary is written: a saved one is returned, else summaryState "deferred". */
  async get(book: OpinionBook, userId: number, skipSummary = false): Promise<DiscoverOpinionsResponse> {
    return (await this.answer(book, { userId }, skipSummary, false)).response;
  }

  /**
   * Fetches a book's sources when none are saved or the saved copy is due, waiting for them, and with `withSummary`
   * writes its AI summary charged to the server. For the background warm-up, never for a reader's request.
   */
  async warm(book: OpinionBook, withSummary: boolean): Promise<OpinionWarmResult> {
    const { response, guardianAsked, summaryCalled } = await this.answer(book, 'server', !withSummary, true);
    return { guardianAsked, summaryCalled, summaryState: response.summaryState };
  }

  /** Whether each book's saved sources are missing or due, and whether its summary is done, by opinion key. Saved data only. */
  async savedState(books: OpinionBook[], now = Date.now()): Promise<Map<string, OpinionSavedState>> {
    const keys = [...new Set(books.map(opinionKey))];
    const { region, domain } = await this.scope();
    const [sources, sentiments] = await Promise.all([
      this.readMany<OpinionSources>('opinion-sources', domain, keys, SOURCE_LISTS),
      this.readMany<SavedSentiment>('opinion-sentiment', region, keys),
    ]);
    return new Map(
      keys.map((key) => {
        const saved = sources.get(key);
        const sentiment = sentiments.get(key);
        return [
          key,
          { sourcesDue: !usable(saved) || due(saved, now), summarized: sentiment?.summarized ?? false, needsTones: sentiment?.needsTones ?? false },
        ];
      }),
    );
  }

  /** The book's saved review sources, or undefined when none are saved. Saved data only, never a fetch. */
  async savedSources(book: OpinionBook): Promise<OpinionSources | undefined> {
    const { domain } = await this.scope();
    const saved = await this.readCache<OpinionSources>('opinion-sources', domain, opinionKey(book));
    return usable(saved) ? saved : undefined;
  }

  /** What each card shows about its book's reviews, by work key: saved data only, one cache read, no request to any source. */
  async forItems(items: Pick<DiscoverItem, 'workKey' | 'title' | 'authors' | 'audibleId'>[]): Promise<Map<string, DiscoverItemSentiment>> {
    const found = new Map<string, DiscoverItemSentiment>();
    if (!items.length) return found;
    const keyed = items.map((item) => ({ workKey: item.workKey, key: opinionKey(opinionBook(item)) }));
    let region: string;
    try {
      ({ region } = await this.scope());
    } catch (error) {
      this.logger.warn(`[discover.opinions_sentiment] [fail] items=${items.length} ${errorFields(error)} - Card sentiment skipped`);
      return found;
    }
    const saved = await this.readMany<SavedSentiment>('opinion-sentiment', region, [...new Set(keyed.map(({ key }) => key))]);
    for (const { workKey, key } of keyed) {
      const sentiment = saved.get(key);
      if (sentiment && (sentiment.readersPositive !== null || sentiment.critics !== null)) found.set(workKey, itemSentiment(sentiment));
    }
    return found;
  }

  private async answer(
    book: OpinionBook,
    charge: SummaryCharge,
    skipSummary: boolean,
    waitForRefresh: boolean,
  ): Promise<{ response: DiscoverOpinionsResponse; guardianAsked: boolean; summaryCalled: boolean }> {
    const identity = [normalizeTitleText(book.title), normalizeTitleText(book.author)];
    const key = opinionKey(book);
    const scope = await this.scope();
    const [loaded, npr, previous] = await Promise.all([
      share(this.sourceLookups, key, () => this.loadSources(key, book, scope, waitForRefresh)),
      this.npr.forBook(book),
      this.readCache<SavedSentiment>('opinion-sentiment', scope.region, key),
    ]);
    // NPR write-ups are read from what the background refresh saved, so they join the answer here, not its cache.
    const sources = { ...loaded.sources, critics: [...loaded.sources.critics, ...npr] };
    const reviews = [...(sources.audible?.helpful ?? []), ...(sources.audible?.critical ?? [])];
    const criticText = sources.critics.filter(({ excerpt }) => excerpt);
    // A single roundup can cover several different books.
    const summaryKey = hash([
      SUMMARY_VERSION,
      identity,
      [...new Set(reviews.map(({ id }) => id))].sort(),
      criticText.map(({ review }) => review.url).sort(),
    ]);
    const outcome: SummaryOutcome =
      reviews.length || criticText.length
        ? await this.summarize(summaryKey, key, book, sources, charge, skipSummary)
        : { result: noSummary('nothing'), called: false };
    const tones = outcome.saved?.criticTones;
    const critics = sources.critics.map(({ review }) => ({
      ...review,
      excerpt: review.excerpt ?? null,
      ...(tones ? { tone: tones[review.url] ?? null } : {}),
    }));
    const criticTone = tones ? toneCounts(critics.flatMap(({ tone }) => (tone ? [tone] : []))) : null;
    const readers = readersWithCounts(sources.audible?.readers);
    await this.saveSentiment(scope.region, key, previous, {
      readersPositive: readers?.positive ?? null,
      critics: criticLean(criticTone),
      // Either a summary is saved for these sources, or there is nothing to summarize.
      summarized: (!!outcome.saved && !outcome.stale) || (!reviews.length && !criticText.length),
      needsTones: !!outcome.saved && !outcome.stale && toneless(outcome.saved),
      // A summary of earlier reviews still waits for its rewrite.
      deferred: outcome.result.summaryState === 'deferred' || !!outcome.stale,
    });
    return {
      response: {
        audible: sources.audible?.rating ?? null,
        critics,
        reviews: sources.audible?.reviews ?? [],
        readers,
        criticTone,
        ...outcome.result,
      },
      guardianAsked: loaded.guardianAsked,
      summaryCalled: outcome.called,
    };
  }

  /**
   * Keeps the card's sentiment in step with the answer. Without a saved summary to read (the AI off, at a limit or
   * failing) the saved critic lean stays, so a passing state does not clear what the cards show.
   */
  private async saveSentiment(
    region: string,
    key: string,
    previous: SavedSentiment | undefined,
    next: { readersPositive: number | null; critics: DiscoverTone | null; summarized: boolean; needsTones: boolean; deferred: boolean },
  ): Promise<void> {
    const value: SavedSentiment = {
      readersPositive: next.readersPositive,
      critics: next.summarized ? next.critics : (previous?.critics ?? null),
      // "deferred" means the AI is on and these sources have no saved summary yet, so one is still to write.
      summarized: next.summarized || (!next.deferred && (previous?.summarized ?? false)),
      needsTones: next.summarized ? next.needsTones : !next.deferred && (previous?.needsTones ?? false),
    };
    if (previous && sameSentiment(previous, value)) return;
    await this.writeCache('opinion-sentiment', region, key, value);
  }

  private async scope(): Promise<SourceScope> {
    const { audible } = await this.providers.getConfig();
    const region = audible.enabled ? normalizeAudibleDomain(audible.domain) : 'off';
    return { region, domain: `${region}:${this.guardian.enabled ? 'guardian' : 'off'}`, audibleEnabled: audible.enabled };
  }

  private async loadSources(key: string, book: OpinionBook, scope: SourceScope, waitForRefresh: boolean): Promise<LoadedSources> {
    // Answers saved before reader reviews existed are looked up again rather than shown.
    const cached = await this.readCache<OpinionSources>('opinion-sources', scope.domain, key);
    if (!usable(cached)) return this.fetchSources(key, book, scope);
    if (!due(cached, Date.now())) return { sources: cached, guardianAsked: false };
    if (waitForRefresh) return this.refresh(key, book, scope, cached);
    // A reader sees the saved copy at once; the new one replaces it only when its fetch succeeds.
    void this.refresh(key, book, scope, cached);
    return { sources: cached, guardianAsked: false };
  }

  /** Fetches a due copy again, once at a time per book, and not again within a day of a failed try. Never rejects. */
  private refresh(key: string, book: OpinionBook, scope: SourceScope, previous: OpinionSources): Promise<LoadedSources> {
    const failedAt = this.failedRefreshes.get(key);
    if (failedAt !== undefined && Date.now() - failedAt < REFRESH_RETRY_MS) return Promise.resolve({ sources: previous, guardianAsked: false });
    return share(this.refreshes, key, () => this.fetchSources(key, book, scope, previous));
  }

  private async fetchSources(key: string, book: OpinionBook, scope: SourceScope, previous?: OpinionSources): Promise<LoadedSources> {
    const began = Date.now();
    if (previous) this.logger.debug('[discover.opinions_refresh] [start] - Book opinion sources refresh started');
    // The answer without the Guardian, saved when only the Guardian failed, so its Audible half is not asked again.
    const withoutGuardian = `${scope.region}:off`;
    const listenersOnly =
      this.guardian.enabled && !previous ? await this.readCache<OpinionSources>('opinion-sources', withoutGuardian, key) : undefined;
    const saved = usable(listenersOnly) && !due(listenersOnly, began) ? listenersOnly.audible : undefined;

    const [listeners, reviews] = await Promise.allSettled([
      saved !== undefined ? Promise.resolve(saved) : scope.audibleEnabled ? this.audible.get(book, scope.region) : Promise.resolve(null),
      this.guardian.reviews(guardianReviewQuery(book)).then((rows) => guardianOpinions(rows, book)),
    ]);
    const guardianAsked = this.guardian.enabled;
    const fresh = { savedAt: began, version: SOURCES_VERSION };
    // An empty Audible answer to a refresh counts as a failed one, so it never wipes saved listener reviews.
    const audibleLost = !!previous && listeners.status === 'fulfilled' && hasAudible(previous.audible) && !hasAudible(listeners.value);
    const critics = reviews.status === 'fulfilled' ? (previous ? mergeCritics(reviews.value, previous.critics) : reviews.value) : undefined;
    if (listeners.status === 'fulfilled' && !audibleLost && critics) {
      const result: OpinionSources = { audible: listeners.value, critics, ...fresh };
      await this.writeCache('opinion-sources', scope.domain, key, result);
      this.failedRefreshes.delete(key);
      if (previous) this.logger.debug(`[discover.opinions_refresh] [end] durationMs=${Date.now() - began} - Book opinion sources refreshed`);
      return { sources: result, guardianAsked };
    }
    if (previous) {
      // A failed refresh never replaces or wipes the saved copy: a part that failed keeps its saved answer.
      this.failedRefreshes.set(key, Date.now());
      const failure =
        listeners.status === 'rejected'
          ? listeners.reason
          : reviews.status === 'rejected'
            ? reviews.reason
            : new Error('Audible answer had no ratings or reviews');
      this.logger.warn(
        `[discover.opinions_refresh] [fail] durationMs=${Date.now() - began} ${errorFields(failure)} - Book opinion sources kept after a failed refresh`,
      );
      return {
        sources: {
          ...previous,
          audible: listeners.status === 'fulfilled' && !audibleLost ? listeners.value : previous.audible,
          critics: critics ?? previous.critics,
        },
        guardianAsked,
      };
    }
    const result: OpinionSources = {
      audible: listeners.status === 'fulfilled' ? listeners.value : null,
      critics: reviews.status === 'fulfilled' ? reviews.value : [],
      ...fresh,
    };
    if (listeners.status === 'fulfilled' && saved === undefined && this.guardian.enabled) {
      await this.writeCache('opinion-sources', withoutGuardian, key, result);
    }
    return { sources: result, guardianAsked };
  }

  private async summarize(
    key: string,
    bookKey: string,
    book: OpinionBook,
    sources: OpinionSources,
    charge: SummaryCharge,
    skip: boolean,
  ): Promise<SummaryOutcome> {
    const began = Date.now();
    let called = false;
    // A summary being rewritten stays the answer until its replacement is saved.
    let kept: SavedOpinionsSummary | undefined;
    let stale = false;
    const sourcesSavedAt = sources.savedAt ?? null;
    const keptOutcome = (): SummaryOutcome => ({ result: summaryResult(kept!), saved: kept, stale, called });
    try {
      const configuration = await this.ai.configuration();
      if (!configuration) return { result: noSummary('ai_off'), called };
      const [cached, latest] = await Promise.all([
        this.readCache<SavedOpinionsSummary>('opinion-summary', 'opinions', key),
        this.readCache<LatestOpinionsSummary>('opinion-summary', LATEST_SUMMARY_DOMAIN, bookKey),
      ]);
      // Summaries saved before the latest one was kept by book start it here.
      if (cached && !latest) await this.writeCache('opinion-summary', LATEST_SUMMARY_DOMAIN, bookKey, { ...cached, sourcesSavedAt });
      // Only the server rewrites a summary saved before critic tones; a reader is always given the saved one.
      kept = cached && charge === 'server' && !skip && toneless(cached) ? cached : undefined;
      if (cached && !kept) return { result: summaryResult(cached), saved: cached, called };
      if (!cached && latest) {
        // A refresh that changed the reviews leaves the book's last summary on show, rewritten at most once per refresh.
        const rewritten = latest.sourcesSavedAt === sourcesSavedAt;
        kept = latest;
        stale = !rewritten;
        if (skip || rewritten) return keptOutcome();
      }
      // Opening a book's details must not spend a reader's AI allowance; the summary is written when they ask for it.
      if (skip) return { result: noSummary('deferred'), called };
      const failedAt = this.failedSummaries.get(key);
      if (failedAt !== undefined && Date.now() - failedAt < SUMMARY_RETRY_MS) return kept ? keptOutcome() : { result: noSummary('failed'), called };
      this.failedSummaries.delete(key);

      const active = this.summaries.get(key);
      if (active) return { ...(await active), called };
      // A summary written ahead of readers is the server's: no reader's allowance is checked or spent.
      const choice = charge === 'server' ? await this.ai.serverChoice(configuration) : await this.ai.choice(configuration, charge.userId);
      if (choice === 'limit') return kept ? keptOutcome() : { result: noSummary('limit'), called };
      called = true;
      return await share(this.summaries, key, () => this.buildSummary(key, bookKey, book, sources, choice, charge));
    } catch (error) {
      const code = isAiError(error) ? error.code : 'unknown';
      if (kept) {
        // A failed rewrite keeps the saved summary on show; nothing was written over it.
        if (code !== 'off' && code !== 'slot-empty' && code !== 'budget') this.failedSummaries.set(key, Date.now());
        this.logger.warn(
          `[discover.opinions_summary] [fail] ${chargeField(charge)} rewrite=${stale ? 'sources' : 'tones'} durationMs=${Date.now() - began} ${errorFields(error)} - Summary rewrite failed, saved summary kept`,
        );
        return keptOutcome();
      }
      if (code === 'off' || code === 'slot-empty') return { result: noSummary('ai_off'), called };
      if (code === 'budget') return { result: noSummary('limit'), called };
      this.failedSummaries.set(key, Date.now());
      this.logger.warn(
        `[discover.opinions_summary] [fail] ${chargeField(charge)} durationMs=${Date.now() - began} ${errorFields(error)} - Book opinion summary failed`,
      );
      return { result: noSummary('failed'), called };
    }
  }

  private async buildSummary(
    key: string,
    bookKey: string,
    book: OpinionBook,
    sources: OpinionSources,
    choice: AiSlotChoice,
    charge: SummaryCharge,
  ): Promise<SummaryOutcome> {
    const cached = await this.readCache<SavedOpinionsSummary>('opinion-summary', 'opinions', key);
    if (cached && !(charge === 'server' && toneless(cached))) return { result: summaryResult(cached), saved: cached, called: false };

    const began = Date.now();
    this.logger.debug(`[discover.opinions_summary] [start] ${chargeField(charge)} - Book opinion summary started`);
    const summary = await this.ai.summarize(book, sources, choice, charge === 'server' ? undefined : charge.userId);
    await this.writeCache('opinion-summary', 'opinions', key, summary);
    await this.writeCache('opinion-summary', LATEST_SUMMARY_DOMAIN, bookKey, { ...summary, sourcesSavedAt: sources.savedAt ?? null });
    this.logger.debug(
      `[discover.opinions_summary] [end] ${chargeField(charge)} durationMs=${Date.now() - began} points=${summary.points.length} - Book opinion summary completed`,
    );
    return { result: summaryResult(summary), saved: summary, called: true };
  }

  /** With `emptied`, those arrays are read as empty: their length and contents are not needed. */
  private async readMany<T>(
    kind: DiscoverCacheKind,
    domain: string,
    keys: string[],
    emptied?: readonly (readonly string[])[],
  ): Promise<Map<string, T>> {
    if (!keys.length) return new Map();
    const began = Date.now();
    try {
      return await (emptied ? this.cache.getManyEmptied<T>(kind, domain, keys, emptied) : this.cache.getMany<T>(kind, domain, keys));
    } catch (error) {
      this.logCacheFailure(kind, 'read', began, error);
      return new Map();
    }
  }

  private async readCache<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    const began = Date.now();
    try {
      return await this.cache.get<T>(kind, domain, key);
    } catch (error) {
      this.logCacheFailure(kind, 'read', began, error);
      return undefined;
    }
  }

  private async writeCache(kind: DiscoverCacheKind, domain: string, key: string, value: unknown): Promise<void> {
    const began = Date.now();
    try {
      await this.cache.set(kind, domain, key, value);
    } catch (error) {
      this.logCacheFailure(kind, 'write', began, error);
    }
  }

  private logCacheFailure(kind: DiscoverCacheKind, operation: 'read' | 'write', began: number, error: unknown): void {
    this.logger.warn(
      `[discover.opinions_cache] [fail] kind=${kind} operation=${operation} durationMs=${Date.now() - began} ${errorFields(error)} - Book opinions cache failed`,
    );
  }
}
