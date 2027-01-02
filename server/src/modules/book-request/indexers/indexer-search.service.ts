import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  canonicalizeBookRequestIsbn,
  compareByTier,
  isBookRequestMediaKind,
  MAX_BOOK_REQUEST_SEARCH_ISBNS,
  releaseProfileIsActive,
} from '@bookorbit/types';
import type {
  BookRequestMediaKind,
  IndexerSearchQuery,
  IndexerSearchFailure,
  IndexerSearchStatus,
  ReleaseSearchOverrides,
  ReleaseSearchCriteria,
  ReleaseSearchResult,
  ReleaseSearchProgress,
  ReleaseTier,
} from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import type { BookRequestRow } from '../../../db/schema';
import { RequestAutomationSettingsService } from '../fulfillment/request-automation-settings.service';
import { RETIRED_MEDIUM_REFUSAL } from '../retired-media';
import { IndexerSearchException, type ReleaseCandidate, type ReleaseQuery, type ResolvedIndexerConfig } from './indexer-adapter';
import { IndexerConfigService } from './indexer-config.service';
import { IndexerOperationLock, SlotWaitAbortedError } from './indexer-operation-lock';
import { IndexerRegistry } from './indexer-registry';
import { findFreshInteractiveResult } from './indexer-search-cache';
import { releaseInfoHash } from './release-inspection-facts';
import { ReleaseInspectionFactsRepository } from './release-inspection-facts.repository';
import { indexerSecrets, withSafeInfoUrl } from './release-info-url';
import { applyInspectionFacts, rejectRelease, scoreRelease, toReleaseItem, type ScoredRelease, type ScoringRequest } from './release-scoring';
import { buildSearchText, respellQuery } from './search-text';

/**
 * Parallel search across every enabled indexer is exactly the pattern that gets a private tracker
 * account throttled, so it is capped rather than unbounded, each indexer gets its own deadline,
 * and a repeat open of the picker is served from the cache instead of hitting the trackers again.
 */
const MAX_CONCURRENT_SEARCHES = 3;
/**
 * Searches one indexer may run at once when nothing on it needs exclusive access: a request and its
 * other-medium companion together, without letting a burst of pickers pile onto one source.
 */
const MAX_SEARCHES_PER_INDEXER = 2;
const RESULT_LIMIT_PER_INDEXER = 50;
const CACHE_TTL_MS = 3 * 60 * 1000;
const ACTIONABLE_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES_PER_REQUEST = 10;
const MAX_CACHE_ENTRIES = 500;
/** A ceiling on the merged list. The picker shows a ranked shortlist, not a tracker browser. */
const MAX_MERGED_RELEASES = 100;
/**
 * Grabbable releases one cache entry keeps across searches that replace it. A list someone is
 * still looking at stays grabbable after another tab or an automation pass searches again and
 * ranks its rows lower, without the entry growing with every search.
 */
const MAX_GRABBABLE_PER_ENTRY = 3 * MAX_MERGED_RELEASES;

interface CacheEntry {
  requestId: number;
  /** Dropped once it stops being served, so an entry kept for its candidates costs only those. */
  result: ReleaseSearchResult | null;
  resultExpiresAt: number;
  candidatesExpireAt: number;
  query: ReleaseQuery;
  /** The resolved release, kept server-side so a grab names an id and never a URL. */
  candidates: Map<string, ReleaseCandidate>;
}

export type IndexerSearchMode = 'all' | 'isbn-capable';

export interface IndexerSearchOptions {
  onProgress?: (progress: ReleaseSearchProgress) => void;
  refresh?: boolean;
  overrides?: ReleaseSearchOverrides;
  /** Internal automation pass selection. Manual searches always use every compatible indexer. */
  indexerMode?: IndexerSearchMode;
  /** Internal automation source selection. Manual searches leave this omitted. */
  sourceIds?: number[] | null;
  /** Set by searches a person is waiting on; automation leaves it omitted. */
  interactive?: boolean;
}

export type IndexerSearchRequest = Pick<
  BookRequestRow,
  'id' | 'mediaKind' | 'title' | 'authors' | 'seriesName' | 'seriesIndex' | 'isbn10' | 'isbn13' | 'metadataSources' | 'preferredFormats' | 'language'
>;

@Injectable()
export class IndexerSearchService {
  private readonly logger = new Logger(IndexerSearchService.name);
  private readonly inFlight = new Map<number, Set<Map<string, ReleaseCandidate>>>();
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly indexers: IndexerConfigService,
    private readonly registry: IndexerRegistry,
    private readonly automationSettings: RequestAutomationSettingsService,
    private readonly operationLock: IndexerOperationLock,
    private readonly inspectionFacts: ReleaseInspectionFactsRepository,
  ) {}

  async prepareScoringRequest(request: IndexerSearchRequest, overrides?: ReleaseSearchOverrides) {
    const mediaKind = request.mediaKind;
    if (!isBookRequestMediaKind(mediaKind)) throw new BadRequestException(RETIRED_MEDIUM_REFUSAL);
    const { profiles } = await this.automationSettings.get();
    return prepareScoringRequest({ ...request, mediaKind }, profiles[mediaKind] ?? [], overrides);
  }

  async search(request: IndexerSearchRequest, options: IndexerSearchOptions = {}): Promise<ReleaseSearchResult> {
    const mediaKind = request.mediaKind;
    if (!isBookRequestMediaKind(mediaKind)) throw new BadRequestException(RETIRED_MEDIUM_REFUSAL);
    const searchKey = JSON.stringify({
      overrides: options.overrides ?? null,
      indexerMode: options.indexerMode ?? 'all',
      sourceIds: options.sourceIds ? [...options.sourceIds].sort((left, right) => left - right) : null,
      interactive: options.interactive === true,
    });
    const cacheKey = `${request.id}:${searchKey}`;
    const cached = this.cache.get(cacheKey);
    if (!options.refresh && cached?.result && cached.resultExpiresAt > Date.now()) {
      return { ...(await this.withCurrentColors(cached.result)), cached: true };
    }
    const reused = !options.refresh && options.interactive !== true ? findFreshInteractiveResult(this.cache, cacheKey) : null;
    if (reused) return { ...(await this.withCurrentColors(reused)), cached: true };

    // Counted alongside the resolve rather than derived from it: an empty result has to be able to
    // say whether anything was ever going to be searched, and "no source configured" and "every
    // source switched off" need opposite fixes.
    const [configs, sources] = await Promise.all([this.indexers.resolveEnabledConfigs(), this.indexers.countSources()]);
    const { scoringRequest, availableIsbns } = await this.prepareScoringRequest(request, options.overrides);
    const tiers = scoringRequest.tiers;
    const query = { ...toQuery(scoringRequest), ...(options.interactive === undefined ? {} : { interactive: options.interactive }) };

    // A source that does not carry the requested medium is left out of the search rather than
    // searched and reported: nothing went wrong, no request was ever going to be made, and a
    // permanent property of the source has no business in a list of search outcomes. Counted, so
    // an empty list can still say why it is empty.
    const compatible = configs.filter((config) => this.carriesMedium(config, query.mediaKind));
    const selectedIds = options.sourceIds?.length ? new Set(options.sourceIds) : null;
    const selected = selectedIds ? compatible.filter((config) => selectedIds.has(config.id)) : compatible;
    const searchable = options.indexerMode === 'isbn-capable' ? selected.filter((config) => this.searchesIsbn(config)) : selected;
    const uncoveredIndexerCount = configs.length - compatible.length;

    const started = Date.now();

    const candidates = new Map<string, ReleaseCandidate>();
    const statuses: IndexerSearchStatus[] = [];
    const scored: Array<{ scored: ScoredRelease; indexerName: string; indexerId: number; managerPriority: number | null }> = [];

    const mergeOutcome = async ({ config, releases, query: indexerQuery, failure, error }: SearchOutcome) => {
      const seedsBack = this.registry.seedsBack(config.adapterType);
      const delivery = this.registry.delivery(config.adapterType);
      if (failure) {
        statuses.push({
          indexerId: config.id,
          indexerName: config.name,
          color: config.color,
          ok: false,
          count: 0,
          filtered: 0,
          ...(indexerQuery ? { query: indexerQuery } : {}),
          failure,
          error,
          seedsBack,
          delivery,
        });
        return;
      }

      // Inside the per-indexer accounting, like the search call itself. A release the filter or
      // the scorer cannot read is one source misbehaving, and outside this it throws out of the
      // merge and 500s the picker for every other indexer that answered perfectly well.
      let filtered = 0;
      let kept = 0;
      const keptCandidates: ReleaseCandidate[] = [];
      try {
        for (const candidate of releases) {
          const rejection = rejectRelease(candidate, scoringRequest);
          if (rejection) {
            filtered++;
            continue;
          }
          // A guid is what a grab resolves by, so an indexer that returns one twice describes one
          // release however many rows it sent. The resolution map already collapsed them; without
          // the same test here the picker showed the duplicate as a second row and the source's
          // count claimed a release it does not have. Neither kept nor filtered: nothing was
          // rejected, there was simply only ever one release.
          const key = candidateKey(candidate);
          if (candidates.has(key)) continue;

          candidates.set(key, candidate);
          keptCandidates.push(candidate);
        }
        const hashes = [...new Set(keptCandidates.map(releaseInfoHash).filter((hash): hash is string => hash !== null))];
        let facts: Awaited<ReturnType<ReleaseInspectionFactsRepository['findByHashes']>> = new Map();
        if (hashes.length) {
          try {
            facts = await this.inspectionFacts.findByHashes(hashes);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
            this.logger.warn(
              `[book_request.release_search] [fail] indexerId=${config.id} hashes=${hashes.length} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - stored release facts could not be read`,
            );
          }
        }
        for (const candidate of keptCandidates) {
          const hash = releaseInfoHash(candidate);
          const stored = hash ? facts.get(hash) : undefined;
          const overlaid = stored ? applyInspectionFacts(candidate, stored) : candidate;
          const key = candidateKey(candidate);
          candidates.set(key, overlaid);
          if (stored) factsApplied.add(key);
          scored.push({
            scored: scoreRelease(overlaid, scoringRequest),
            indexerName: config.name,
            indexerId: config.id,
            managerPriority: config.managerPriority,
          });
          kept++;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
        this.logger.warn(
          `[book_request.release_search] [fail] indexerId=${config.id} kept=${kept} durationMs=${Date.now() - started} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - a release from this indexer could not be scored`,
        );
        statuses.push({
          indexerId: config.id,
          indexerName: config.name,
          color: config.color,
          ok: false,
          count: kept,
          filtered,
          query: indexerQuery,
          failure: 'error',
          error: `${config.name} returned a release BookOrbit could not read: ${message}`,
          seedsBack,
          delivery,
        });
        return;
      }

      statuses.push({
        indexerId: config.id,
        indexerName: config.name,
        color: config.color,
        ok: true,
        count: kept,
        filtered,
        query: indexerQuery,
        seedsBack,
        delivery,
      });
    };
    const factsApplied = new Set<string>();
    const order = new Map(searchable.map((config, index) => [config.id, index]));
    const rankedReleases = () => {
      const items = [...scored]
        .sort((a, b) => (order.get(a.indexerId) ?? 0) - (order.get(b.indexerId) ?? 0))
        .map((entry) => ({
          item: toReleaseItem(entry.scored, entry.indexerName, scoringRequest, factsApplied.has(candidateKey(entry.scored.candidate))),
          managerPriority: entry.managerPriority,
        }));
      // An unreported seeder count sorts below a stated one rather than above every zero.
      items.sort(
        (a, b) =>
          compareByTier(a.item.tier, b.item.tier) ||
          b.item.score - a.item.score ||
          (b.item.seeders ?? -1) - (a.item.seeders ?? -1) ||
          (b.item.grabs ?? -1) - (a.item.grabs ?? -1) ||
          (a.managerPriority ?? Number.MAX_SAFE_INTEGER) - (b.managerPriority ?? Number.MAX_SAFE_INTEGER),
      );
      return items.slice(0, MAX_MERGED_RELEASES).map(({ item }) => item);
    };
    const orderedStatuses = () => searchable.flatMap((config) => statuses.filter((status) => status.indexerId === config.id));
    const emitProgress = () => {
      if (!options.onProgress) return;
      try {
        options.onProgress({
          releases: rankedReleases(),
          criteria: toSearchCriteria(scoringRequest, availableIsbns),
          indexers: orderedStatuses(),
          pending: searchable
            .filter((config) => !statuses.some((status) => status.indexerId === config.id))
            .map((config) => ({ indexerId: config.id, indexerName: config.name, color: config.color })),
          uncoveredIndexerCount,
          enabledIndexerCount: configs.length,
          configuredIndexerCount: sources.configured,
          profileActive: releaseProfileIsActive(tiers),
          searchedAt: new Date().toISOString(),
          cached: false,
        });
      } catch {
        /* A disconnected observer must not interrupt cache population. */
      }
    };
    const running = this.inFlight.get(request.id) ?? new Set<Map<string, ReleaseCandidate>>();
    this.inFlight.set(request.id, running);
    running.add(candidates);
    try {
      emitProgress();
      await this.searchAll(searchable, query, async (outcome) => {
        await mergeOutcome(outcome);
        if (statuses.length < searchable.length) emitProgress();
      });
      statuses.splice(0, statuses.length, ...orderedStatuses());
      emitProgress();
      const releases = rankedReleases();
      // Only a listed release can be grabbed, so only those are kept for the hour a grab may take to come.
      const grabbable = new Map(
        releases.flatMap((release) => {
          const key = `${release.indexerId}:${release.guid}`;
          const candidate = candidates.get(key);
          return candidate ? [[key, candidate] as const] : [];
        }),
      );

      const result: ReleaseSearchResult = {
        releases,
        criteria: toSearchCriteria(scoringRequest, availableIsbns),
        indexers: statuses,
        uncoveredIndexerCount,
        enabledIndexerCount: configs.length,
        configuredIndexerCount: sources.configured,
        profileActive: releaseProfileIsActive(tiers),
        searchedAt: new Date().toISOString(),
        cached: false,
      };
      const previous = this.cache.get(cacheKey);
      if (previous && previous.candidatesExpireAt > Date.now()) {
        for (const [key, candidate] of previous.candidates) {
          if (grabbable.size >= MAX_GRABBABLE_PER_ENTRY) break;
          if (!grabbable.has(key)) grabbable.set(key, candidate);
        }
      }
      this.cache.delete(cacheKey);
      const cachedAt = Date.now();
      this.cache.set(cacheKey, {
        requestId: request.id,
        result,
        resultExpiresAt: cachedAt + CACHE_TTL_MS,
        candidatesExpireAt: cachedAt + ACTIONABLE_CACHE_TTL_MS,
        query,
        candidates: grabbable,
      });
      this.prune(request.id);

      // Not awaited: the picker is waiting on this response, and how a source has been behaving is
      // an operator-facing fact rather than part of the answer. A write that fails costs a badge.
      void this.indexers
        .recordSearchOutcomes(
          statuses.map((status) => ({ indexerId: status.indexerId, ok: status.ok, error: status.ok ? null : (status.error ?? null) })),
        )
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `[book_request.release_search] [fail] requestId=${request.id} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.constructor.name : typeof error} error="${sanitizeLogValue(message)}" - could not record per-indexer search health`,
          );
        });

      this.logger.log(
        `[book_request.release_search] [end] requestId=${request.id} indexers=${searchable.length} uncovered=${uncoveredIndexerCount} releases=${releases.length} durationMs=${Date.now() - started} - searched enabled indexers`,
      );
      return result;
    } finally {
      running.delete(candidates);
      if (running.size === 0) this.inFlight.delete(request.id);
    }
  }

  /**
   * The exact release the approver looked at, resolved server-side. A grab names an indexer and a
   * guid; it never carries a download URL, so a client cannot point the download client anywhere.
   */
  find(requestId: number, indexerId: number, guid: string): ReleaseCandidate | undefined {
    const key = `${indexerId}:${guid}`;
    for (const entry of [...this.cache.values()].reverse()) {
      if (entry.requestId !== requestId || entry.candidatesExpireAt <= Date.now()) continue;
      const candidate = entry.candidates.get(key);
      if (candidate) return candidate;
    }
    for (const candidates of this.inFlight.get(requestId) ?? []) {
      const candidate = candidates.get(key);
      if (candidate) return candidate;
    }
    return undefined;
  }

  async refreshCandidate(requestId: number, indexerId: number, stale: ReleaseCandidate): Promise<ReleaseCandidate | undefined> {
    const key = candidateKey(stale);
    const entry = [...this.cache.values()]
      .reverse()
      .find(
        (candidateEntry) =>
          candidateEntry.requestId === requestId && candidateEntry.candidatesExpireAt > Date.now() && candidateEntry.candidates.get(key) === stale,
      );
    if (!entry) return undefined;

    const config = await this.indexers.resolveConfig(indexerId);
    const outcome = await this.searchOne(config, entry.query, Date.now() + config.perIndexerTimeoutSeconds * 1000);
    if (outcome.failure) return undefined;
    const refreshed = outcome.releases.find((candidate) => sameRelease(candidate, stale));
    if (!refreshed) return undefined;

    entry.candidates.set(candidateKey(refreshed), refreshed);
    entry.candidatesExpireAt = Date.now() + ACTIONABLE_CACHE_TTL_MS;
    return refreshed;
  }

  forget(requestId: number): void {
    for (const [key, entry] of this.cache) {
      if (entry.requestId === requestId) this.cache.delete(key);
    }
  }

  private async withCurrentColors(result: ReleaseSearchResult): Promise<ReleaseSearchResult> {
    const rows = await this.indexers.findColorsByIds(result.indexers.map((indexer) => indexer.indexerId));
    const colors = new Map(rows.map((row) => [row.id, row.color]));
    return {
      ...result,
      indexers: result.indexers.map((indexer) =>
        colors.has(indexer.indexerId) ? { ...indexer, color: colors.get(indexer.indexerId) ?? null } : indexer,
      ),
    };
  }

  /**
   * Whether this source is searched for the requested medium: what its adapter can answer for, and
   * then what the operator left it in. A row whose adapter is no longer part of this build cannot
   * be judged on its media and is kept in the search, so `searchOne` reports the missing adapter
   * instead of this hiding it; an operator's own exclusion still applies to such a row, because
   * that one is a decision about the source rather than a fact about the build.
   */
  private carriesMedium(config: ResolvedIndexerConfig, mediaKind: BookRequestMediaKind): boolean {
    if (config.disabledMediaKinds.includes(mediaKind)) return false;
    const adapter = this.registry.find(config.adapterType);
    return !adapter || adapter.mediaKinds.includes(mediaKind);
  }

  /**
   * Whether this source gets the request's ISBN. Both halves have to hold: an adapter that cannot
   * search one has nothing to do with it, and an operator can take it away from one that can.
   */
  private searchesIsbn(config: ResolvedIndexerConfig): boolean {
    return !config.isbnSearchDisabled && this.registry.find(config.adapterType)?.supportsIsbnSearch === true;
  }

  private async searchAll(
    configs: ResolvedIndexerConfig[],
    query: ReleaseQuery,
    onOutcome: (outcome: SearchOutcome) => Promise<void>,
  ): Promise<SearchOutcome[]> {
    const outcomes: SearchOutcome[] = [];
    // The cap protects tracker accounts, so a self-hosted source neither waits for a slot nor takes one.
    const selfHosted = configs.filter((config) => this.registry.find(config.adapterType)?.selfHosted === true);
    const queue = configs.filter((config) => !selfHosted.includes(config));
    const managerDeadlines = new Map<number, number>();
    const now = Date.now();
    for (const config of configs) {
      if (config.managerId != null && config.overallSearchBudgetSeconds != null && !managerDeadlines.has(config.managerId)) {
        managerDeadlines.set(config.managerId, now + config.overallSearchBudgetSeconds * 1000);
      }
    }

    const run = async (config: ResolvedIndexerConfig): Promise<void> => {
      const outcome = await this.searchOne(config, query, config.managerId == null ? undefined : managerDeadlines.get(config.managerId));
      outcomes.push(outcome);
      await onOutcome(outcome);
    };
    const worker = async (): Promise<void> => {
      for (let config = queue.shift(); config !== undefined; config = queue.shift()) await run(config);
    };

    await Promise.all([...selfHosted.map(run), ...Array.from({ length: Math.min(MAX_CONCURRENT_SEARCHES, queue.length) }, worker)]);
    // Workers drain a shared queue, so completion order is arbitrary; the UI wants pick order.
    const order = new Map(configs.map((config, index) => [config.id, index]));
    return outcomes.sort((a, b) => (order.get(a.config.id) ?? 0) - (order.get(b.config.id) ?? 0));
  }

  private async searchOne(config: ResolvedIndexerConfig, query: ReleaseQuery, managerDeadlineAt?: number): Promise<SearchOutcome> {
    // A credential nothing can read is this source's own problem and nobody else's. Reported here
    // rather than thrown at the resolve, so a rotated encryption key costs the operator one row in
    // the source list instead of the entire search.
    if (config.credentialError) {
      return { config, releases: [], failure: 'unauthorized', error: `${config.name}: ${config.credentialError}` };
    }

    if (managerDeadlineAt !== undefined && managerDeadlineAt <= Date.now()) {
      return { config, releases: [], failure: 'timeout', error: `${config.name} was not started before the Prowlarr search budget expired` };
    }

    // Counted from now rather than from when a slot frees, so time spent queued behind other
    // searches of the same source comes out of this search's own budget instead of adding to it.
    const deadlineAt = Math.min(Date.now() + (config.perIndexerTimeoutSeconds ?? 20) * 1000, managerDeadlineAt ?? Infinity);
    const timedOut = (): SearchOutcome => ({ config, releases: [], failure: 'timeout', error: `${config.name} did not answer in time` });
    const search = async (): Promise<SearchOutcome> => {
      if (Date.now() >= deadlineAt) return timedOut();
      try {
        return await this.searchResolved(await this.indexers.resolveConfig(config.id), query, deadlineAt);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { config, releases: [], failure: 'error', error: message };
      }
    };

    const adapter = this.registry.find(config.adapterType);
    // Shared only where the adapter says a search never changes the session another one would
    // use. A plugin may rotate its credential mid-search, and two searches holding the same
    // session would then send a stale one.
    if (!adapter?.searchesConcurrently || adapter.keepalive) return this.operationLock.run(config.id, search);
    try {
      return await this.operationLock.runShared(
        config.id,
        MAX_SEARCHES_PER_INDEXER,
        search,
        AbortSignal.timeout(Math.max(1, deadlineAt - Date.now())),
      );
    } catch (error) {
      if (error instanceof SlotWaitAbortedError) return timedOut();
      throw error;
    }
  }

  private async searchResolved(config: ResolvedIndexerConfig, query: ReleaseQuery, deadlineAt: number): Promise<SearchOutcome> {
    const adapter = this.registry.find(config.adapterType);
    if (!adapter) {
      // A row whose adapter is no longer part of the build. It is kept rather than deleted, so
      // that the operator can see it and replace it instead of losing a stored credential.
      return {
        config,
        releases: [],
        failure: 'error',
        error: `This install has no "${config.adapterType}" adapter. Edit it or delete its plugin under Settings > System > Book Radar.`,
      };
    }

    // Withheld rather than flagged, so an adapter cannot search an identifier it was never given.
    const textQuery: ReleaseQuery = { ...query, isbn13: null, isbn13s: [] };
    let indexerQuery: IndexerSearchQuery =
      this.searchesIsbn(config) && query.isbn13 ? { kind: 'isbn', value: query.isbn13 } : { kind: 'titleAuthor', value: buildSearchText(query) };

    const deadline = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()));
    // Raced against the deadline rather than merely handed it. An adapter that never settles -
    // a plugin awaiting a dead promise, an HTTP client that loses its own timeout - holds one of
    // the three search slots for the life of the process and `Promise.all` below never resolves,
    // so the picker spins with no error to show for it.
    const searchUntilFound = async (attempts: ReleaseQuery[], searchConfig: ResolvedIndexerConfig): Promise<ReleaseCandidate[]> => {
      for (const attempt of attempts) {
        const found = await withDeadline(
          adapter.search(attempt, searchConfig, deadline),
          deadline,
          () => new IndexerSearchException('timeout', `${config.name} did not answer in time`),
        );
        if (found.length > 0) return found;
      }
      return [];
    };

    // The request's own spelling runs to the end first, so a respelled retry can never use up the
    // time of a search that would have found something. The author goes back in for that retry,
    // because an indexer answers with a bounded page that a bare title can fill with other books.
    const respelled = respellQuery(textQuery);
    const spellings = respelled ? [textQuery, respelled] : [textQuery];
    const withoutAuthor = (spelling: ReleaseQuery): ReleaseQuery => ({ ...spelling, author: null });

    try {
      let releases: ReleaseCandidate[] = [];
      if (indexerQuery.kind === 'isbn') {
        releases = await searchUntilFound([query], config);
        if (releases.length === 0) indexerQuery = { kind: 'titleAuthor', value: buildSearchText(query) };
      }
      if (releases.length === 0) {
        const attempts =
          query.author?.trim() && !adapter.skipsTitleOnlyRetry ? spellings.flatMap((spelling) => [spelling, withoutAuthor(spelling)]) : spellings;
        releases = await searchUntilFound(attempts, config);
      }
      if (releases.length === 0 && config.autoExpandCategories && config.categories[query.mediaKind].length > 0) {
        // The author was already tried and answered nothing, so the widest retry drops it here
        // too rather than narrowing the text again while it widens the categories.
        const uncategorised = { ...config, categories: { ...config.categories, [query.mediaKind]: [] } };
        releases = await searchUntilFound(spellings.map(withoutAuthor), uncategorised);
      }
      // Vetted here rather than in each adapter, so a plugin is held to the same rule as the
      // built-ins and a candidate refreshed for a grab is held to it a second time.
      const secrets = indexerSecrets(config);
      return { config, releases: releases.map((release) => withSafeInfoUrl(release, secrets)), query: indexerQuery };
    } catch (error) {
      const failure: IndexerSearchFailure = error instanceof IndexerSearchException ? error.failure : 'error';
      const message = error instanceof Error ? error.message : String(error);
      // One tracker failing is a per-indexer state in the picker, not a failed search.
      this.logger.warn(
        `[book_request.release_search] [fail] indexerId=${config.id} failure=${failure} error="${sanitizeLogValue(message)}" - indexer search failed`,
      );
      return { config, releases: [], query: indexerQuery, failure, error: message };
    }
  }

  /** Search variants are short-lived and bounded per request, so manual edits cannot grow this forever. */
  private prune(requestId: number): void {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (entry.candidatesExpireAt <= now) this.cache.delete(key);
      else if (entry.resultExpiresAt <= now) entry.result = null;
    }

    const requestEntries = [...this.cache.entries()].filter(([, entry]) => entry.requestId === requestId);
    for (const [key] of requestEntries.slice(0, -MAX_CACHE_ENTRIES_PER_REQUEST)) {
      this.cache.delete(key);
    }

    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (!oldest) break;
      this.cache.delete(oldest);
    }
  }
  adoptCandidate(fromRequestId: number, toRequestId: number, indexerId: number, releaseGuid: string): boolean {
    const key = `${indexerId}:${releaseGuid}`;
    const source = [...this.cache.values()]
      .reverse()
      .find((entry) => entry.requestId === fromRequestId && entry.candidatesExpireAt > Date.now() && entry.candidates.has(key));
    if (!source) return false;
    this.cache.set(`adopt:${toRequestId}:${key}`, {
      ...source,
      requestId: toRequestId,
      result: null,
      candidates: new Map([[key, source.candidates.get(key)!]]),
    });
    this.prune(toRequestId);
    return true;
  }
}

interface SearchOutcome {
  config: ResolvedIndexerConfig;
  releases: ReleaseCandidate[];
  query?: IndexerSearchQuery;
  failure?: IndexerSearchFailure;
  error?: string;
}

function candidateKey(candidate: ReleaseCandidate): string {
  return `${candidate.indexerId}:${candidate.guid}`;
}

function sameRelease(candidate: ReleaseCandidate, stale: ReleaseCandidate): boolean {
  const candidateHash = candidate.infoHash?.toLowerCase();
  const staleHash = stale.infoHash?.toLowerCase();
  if (candidateHash && staleHash) return candidateHash === staleHash;
  return candidate.guid === stale.guid;
}

function toQuery(request: ScoringRequest): ReleaseQuery {
  return {
    title: request.title,
    author: request.authors[0] ?? null,
    isbn13: request.isbns[0] ?? null,
    isbn13s: request.isbns,
    mediaKind: request.mediaKind,
    language: request.language,
    limit: RESULT_LIMIT_PER_INDEXER,
  };
}

export function prepareScoringRequest(
  request: IndexerSearchRequest & { mediaKind: BookRequestMediaKind },
  tiers: readonly ReleaseTier[],
  overrides?: ReleaseSearchOverrides,
): { scoringRequest: ScoringRequest; availableIsbns: string[] } {
  const requestIdentifiers = bookRequestSearchIsbns(request);
  const activeIsbn = overrides?.isbn !== undefined ? overrides.isbn : (requestIdentifiers[0] ?? null);
  const availableIsbns = activeIsbn && !requestIdentifiers.includes(activeIsbn) ? [activeIsbn, ...requestIdentifiers] : requestIdentifiers;
  const usesRequestTitle = overrides?.title === undefined;
  return {
    scoringRequest: {
      title: overrides?.title ?? request.title,
      authors: overrides?.authors ?? request.authors ?? [],
      seriesName: usesRequestTitle ? request.seriesName : null,
      seriesIndex: usesRequestTitle ? request.seriesIndex : null,
      isbn13: activeIsbn,
      isbn10: null,
      isbns: activeIsbn ? [activeIsbn] : [],
      mediaKind: request.mediaKind,
      preferredFormats: overrides?.preferredFormats ?? request.preferredFormats ?? [],
      language: overrides?.language !== undefined ? overrides.language : request.language,
      tiers,
    },
    availableIsbns: availableIsbns.slice(0, MAX_BOOK_REQUEST_SEARCH_ISBNS),
  };
}

function toSearchCriteria(request: ScoringRequest, availableIsbns: string[]): ReleaseSearchCriteria {
  return {
    title: request.title,
    authors: request.authors,
    isbn10: request.isbn10,
    isbn13: request.isbn13,
    activeIsbn: request.isbns[0] ?? null,
    isbns: availableIsbns,
    mediaKind: request.mediaKind,
    language: request.language,
    preferredFormats: request.preferredFormats,
  };
}

export function bookRequestSearchIsbns(request: IndexerSearchRequest): string[] {
  const values = [
    canonicalizeBookRequestIsbn(request.isbn10, request.isbn13),
    ...(request.metadataSources ?? []).map((source) => canonicalizeBookRequestIsbn(source.isbn10, source.isbn13)),
  ].filter((value): value is string => value !== null);
  return [...new Set(values)].slice(0, MAX_BOOK_REQUEST_SEARCH_ISBNS);
}
