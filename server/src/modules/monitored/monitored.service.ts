import { isEligibleMonitoredUser } from './monitored-user.utils';
import { randomUUID } from 'node:crypto';
import { libraryFilePolicy } from '../../common/services/library-file-policy';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  isWorkListed,
  isWorkVisible,
  monitoredBulkFormats,
  monitoredBulkSkipReason,
  monitoredWorkReleaseDate,
  MONITORED_FORMATS,
  MONITORED_STATUS_FILTER_BY_FORMAT_STATUS,
  monitoredAcquisitionState,
  monitoredFormatStatus,
  MONITORED_WORK_SEARCH_PAGE_SIZE,
} from '@bookorbit/types';
import type {
  ReleaseSearchProgress,
  MonitoredStatusFilter,
  MonitorAuthorRequest,
  MonitorMode,
  MonitorFormatConfig,
  MonitoredAuthorConfig,
  MonitoredAuthorDetail,
  MonitoredAuthorItem,
  MonitoredAuthorSearchResult,
  MonitoredBookItem,
  MonitoredBulkRequestPayload,
  MonitoredBulkRequestResponse,
  MonitoredBulkRequestResult,
  MonitoredBulkUpdatePayload,
  MonitoredBulkUpdateResponse,
  MonitoredFormat,
  MonitoredLocalAuthorLookup,
  MonitoredPage,
  MonitoredReleaseDateLookup,
  MonitoredReleasePage,
  MonitoredWorkSearchPage,
  MonitoredReleaseStatus,
  MonitoredDisplayClassCounts,
  MonitoredSummary,
  MonitoredWork,
  MonitoredMatchHolder,
  MonitoredWorkMatchPayload,
  MonitoredWorkPatch,
  ProviderConfigurations,
  ReleaseSearchOverrides,
  RequestFromWorkPayload,
  UpdateMonitoredAuthorRequest,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { isUniqueViolation } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';
import { matchIdentityKeys } from './monitored-match-overrides';
import { AuthorEnrichmentExecutorService } from '../authors/author-enrichment-executor.service';
import { AuthorImageStorageService } from '../authors/author-image-storage.service';
import { AuthorMetadataPreferencesService } from '../authors/author-metadata-preferences.service';
import { AuthorsRepository } from '../authors/authors.repository';
import { BookRequestService } from '../book-request/book-request.service';
import { BookRequestSourcesService } from '../book-request/book-request-sources.service';
import { RequestFulfillmentService } from '../book-request/fulfillment/request-fulfillment.service';
import { IndexerSearchService } from '../book-request/indexers/indexer-search.service';
import type { IndexerSearchRequest } from '../book-request/indexers/indexer-search.service';
import { HardcoverCatalogClient } from './providers/hardcover-catalog.client';
import type { HardcoverAuthorSearchDocument } from './providers/hardcover-catalog.types';
import { LibraryService } from '../library/library.service';
import { MonitoredCatalogService, normalizeMonitoredName, type WorkAvailabilityGroup } from './monitored-catalog.service';
import { MonitoredAutoRequestService, submitThrottledByWork } from './monitored-autorequest.service';
import { MonitoredProviderConfigService } from './monitored-provider-config.service';
import { MonitoredReleaseWatcher } from './monitored-release-watcher.service';
import { NameRulesService } from '../name-rules/name-rules.service';
import { UserService } from '../user/user.service';
import { MONITORED_FETCH_REQUESTS, type MonitoredFetchRequests } from './fetch/monitored-fetch-requests';
import type { MonitoredFetchTrigger } from './fetch/monitored-fetch-job.service';
import { MonitoredStoreService } from './monitored-store.service';
import { MonitoredAuthorStoreService } from './monitored-author-store.service';
import { MonitoredSettingsService } from './monitored-settings.service';
import { MonitoredReleaseDateLookupService } from './monitored-release-date-lookup.service';
import { MonitoredReleaseProbeService } from './monitored-release-probe.service';
import { strongestHitPerName } from './hardcover-author-hits.utils';
import { isAudibleConfigured } from './providers/audible-bibliography.provider';
import { isHardcoverConfigured } from './providers/hardcover-bibliography.provider';
import type { MonitoredAuthorAggregate, MonitoredReleasePageEntry, StoredMatchAnswer } from './monitored-store.service';
import type {
  CreateMonitoredBookDto,
  ListMonitoredAuthorsDto,
  ListMonitoredBooksDto,
  ListMonitoredReleasesDto,
  SearchMonitoredWorksDto,
  ListOwnedMonitoredAuthorIdsDto,
  LookupMonitoredLocalAuthorsDto,
  MonitoredAuthorDetailQueryDto,
  UpdateMonitoredBookDto,
} from './dto/monitored.dto';
import { releaseDateWithinWindow } from './release-window';

const SLOW_CLASS_COUNTS_MS = 500;
const RELEASE_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
const RELEASE_LOOKAHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const DEFAULT_FORMAT_CONFIG: MonitorFormatConfig = { mode: 'off', libraryId: null, folderId: null };
const CREATE_FETCH_COOLDOWN_MS = 10 * 1000;
const HARDCOVER_REQUIRED_MESSAGE =
  'Monitoring needs a Hardcover token. Connect your Hardcover account under Settings > Integrations > Hardcover, or ask an administrator to enable the Hardcover metadata source.';

type AuthorProfileMetadata = {
  description: string | null;
  website: string | null;
  genres: string[];
  portraitAuthorId: number | null;
  coverBookId: number | null;
};
type AuthorArtwork = Pick<AuthorProfileMetadata, 'portraitAuthorId' | 'coverBookId'>;
type PortraitLookup = Pick<MonitoredAuthorConfig, 'id' | 'localAuthorId' | 'authorName'>;
type BulkRequestCandidate = {
  resultIndex: number;
  workId: string;
  format: MonitoredFormat;
  monitor: MonitoredAuthorConfig;
  work: MonitoredWork;
};

function authorFormatModes(monitor: MonitoredAuthorConfig): Record<MonitoredFormat, MonitorMode> {
  return { ebook: monitor.formats.ebook.mode, audiobook: monitor.formats.audiobook.mode };
}

function isOwnerView(ownerUserId: number, user: RequestUser): boolean {
  return ownerUserId === user.id;
}

function sourceCount(sourceIds: number[] | null | undefined): number | 'all' | 'keep' {
  if (sourceIds === undefined) return 'keep';
  return sourceIds === null ? 'all' : sourceIds.length;
}

function monitoredReleaseStatus(work: MonitoredWork, format: MonitoredFormat, releaseDate: string | null, today: string): MonitoredReleaseStatus {
  if (work.matchedBookIds?.[format] != null || work.ownedFormats.includes(format)) return 'grabbed';
  const acquisition = monitoredAcquisitionState(work.requestStatuses?.[format]);
  if (acquisition) return acquisition;
  return releaseDate !== null && releaseDate <= today ? 'available' : 'upcoming';
}

/**
 * The author-detail filter only: a work outside the default list answers only to `hidden`; any other
 * work matches when one of its formats is in a selected state. The releases list filters in SQL and
 * does not honour `hidden`.
 */
export function workMatchesStatusFilters(
  monitor: MonitoredAuthorConfig,
  work: MonitoredWork,
  filters: readonly MonitoredStatusFilter[],
  today: string,
): boolean {
  if (!isWorkVisible(work)) return filters.includes('hidden');
  return MONITORED_FORMATS.some((format) => {
    const status = monitoredFormatStatus(work, format, today, { authorWatches: monitor.formats[format]?.mode !== 'off' });
    return filters.includes(MONITORED_STATUS_FILTER_BY_FORMAT_STATUS[status]);
  });
}

/**
 * A stable id per work and format for a search that writes no book request row. Kept negative
 * because real request ids are positive: a monitored search can then never read, evict or clear a
 * real request's entries in the shared release store, and two works never share a slot.
 */
function syntheticRequestId(workId: string, format: MonitoredFormat): number {
  let hash = 0;
  for (const char of `${workId}:${format}`) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return -(hash >>> 0 || 1);
}

/** The DTO already pairs a book with link and reject; this keeps the same rule for any other caller. */
function storedMatchAnswer(payload: MonitoredWorkMatchPayload): StoredMatchAnswer {
  if (payload.decision === 'automatic') {
    if (payload.bookId !== undefined) throw new BadRequestException('Automatic matching takes no book');
    return { decision: 'automatic' };
  }
  if (payload.bookId === undefined) throw new BadRequestException('A book is required for this decision');
  return { decision: payload.decision, bookId: payload.bookId };
}

@Injectable()
export class MonitoredService {
  private readonly logger = new Logger(MonitoredService.name);
  // Creating a monitor runs the same multi-provider catalog fetch that refresh rate-limits, so
  // delete-and-recreate would otherwise be an unthrottled way around that cooldown.
  private readonly lastCatalogFetchAt = new Map<number, number>();

  constructor(
    private readonly store: MonitoredStoreService,
    private readonly catalog: MonitoredCatalogService,
    private readonly autoRequests: MonitoredAutoRequestService,
    private readonly hardcover: HardcoverCatalogClient,
    private readonly providerConfigs: MonitoredProviderConfigService,
    private readonly authorsRepository: AuthorsRepository,
    private readonly monitoredAuthorStore: MonitoredAuthorStoreService,
    private readonly authorMetadataPreferences: AuthorMetadataPreferencesService,
    private readonly enrichmentExecutor: AuthorEnrichmentExecutorService,
    private readonly libraryService: LibraryService,
    private readonly bookRequests: BookRequestService,
    private readonly requestSources: BookRequestSourcesService,
    private readonly fulfillment: RequestFulfillmentService,
    private readonly indexerSearch: IndexerSearchService,
    private readonly authorImageStorage: AuthorImageStorageService,
    private readonly settings: MonitoredSettingsService,
    private readonly releaseWatcher: MonitoredReleaseWatcher,
    private readonly releaseProbe: MonitoredReleaseProbeService,
    private readonly releaseDateLookup: MonitoredReleaseDateLookupService,
    private readonly users: UserService,
    @Inject(MONITORED_FETCH_REQUESTS) private readonly coordinator: MonitoredFetchRequests,
    private readonly nameRules: NameRulesService,
  ) {}

  watchedAudiobooks(user: RequestUser, works: readonly { title: string; authors: string[] }[]): Promise<Set<number>> {
    return this.store.watchedAudiobooks(user.id, works);
  }

  async getSummary(user: RequestUser): Promise<MonitoredSummary> {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const earliest = new Date(now - RELEASE_LOOKBACK_MS).toISOString().slice(0, 10);
    const latest = new Date(now + RELEASE_LOOKAHEAD_MS).toISOString().slice(0, 10);
    const [counts, config] = await Promise.all([this.store.countSummary(user, earliest, latest, today), this.providerConfigs.forUser(user.id)]);
    return { ...counts, hardcoverConfigured: isHardcoverConfigured(config), audibleConfigured: isAudibleConfigured(config) };
  }

  async countWorkClasses(user: RequestUser): Promise<MonitoredDisplayClassCounts> {
    const startedAt = Date.now();
    const counts = await this.store.countWorkClasses(user);
    const durationMs = Date.now() - startedAt;
    if (durationMs > SLOW_CLASS_COUNTS_MS) {
      this.logger.warn(`[monitored.class_counts] [end] userId=${user.id} durationMs=${durationMs} - slow class counts read`);
    }
    return counts;
  }

  async listAuthors(user: RequestUser, query: ListMonitoredAuthorsDto): Promise<MonitoredPage<MonitoredAuthorItem>> {
    const today = new Date().toISOString().slice(0, 10);
    const page = await this.store.findAuthorPage({
      viewer: user,
      q: query.q || undefined,
      page: query.page ?? 0,
      size: query.size ?? 50,
      sort: query.sort ?? 'name',
      order: query.order ?? 'asc',
      today,
    });
    const artwork = await this.resolveArtwork(
      page.items.map((item) => item.author),
      user,
    );
    return {
      ...page,
      items: page.items.map(({ author, aggregate }) =>
        this.toAuthorItem(author, aggregate, user, {
          description: null,
          website: null,
          genres: [],
          portraitAuthorId: artwork.get(author.id)?.portraitAuthorId ?? null,
          coverBookId: artwork.get(author.id)?.coverBookId ?? null,
        }),
      ),
    };
  }

  listOwnedAuthorIds(user: RequestUser, query: ListOwnedMonitoredAuthorIdsDto): Promise<MonitoredPage<string>> {
    return this.store.findOwnedAuthorIdsPage(user, query.page ?? 0, query.size ?? 200);
  }

  async findMonitoredIdsForLocalAuthors(user: RequestUser, query: LookupMonitoredLocalAuthorsDto): Promise<MonitoredLocalAuthorLookup> {
    const localAuthors = await this.authorsRepository.findNamesByIds(query.authorIds);
    const monitoredIds = await this.store.findMonitoredIdsByLocalAuthors(localAuthors, user);
    return Object.fromEntries(monitoredIds);
  }

  /** The monitors whose resolved local author has a portrait, in one query for the whole list. */
  async findMonitorsWithPortraits(monitors: readonly PortraitLookup[]): Promise<Set<string>> {
    const candidates = await this.matchLocalAuthors(monitors);
    return new Set(candidates.filter(({ candidate }) => candidate?.hasPhoto).map(({ monitorId }) => monitorId));
  }

  // Resolve each monitored author to a local authors row (by link or name) in a single query so the
  // list cards can show the author's artwork without an N+1 lookup per card.
  private async resolveArtwork(monitors: MonitoredAuthorConfig[], user: RequestUser): Promise<Map<string, AuthorArtwork>> {
    const result = new Map<string, AuthorArtwork>();
    if (monitors.length === 0) return result;
    const [candidates, libraryIds] = await Promise.all([this.matchLocalAuthors(monitors), this.libraryService.findAccessibleLibraryIds(user)]);
    const covers = await this.authorsRepository.findCoverBookIds(
      candidates.flatMap(({ candidate }) => (candidate ? [candidate.id] : [])),
      libraryIds,
    );
    for (const { monitorId, candidate } of candidates) {
      result.set(monitorId, {
        portraitAuthorId: candidate?.hasPhoto ? candidate.id : null,
        coverBookId: candidate ? (covers.get(candidate.id) ?? null) : null,
      });
    }
    return result;
  }

  private async matchLocalAuthors(
    monitors: readonly PortraitLookup[],
  ): Promise<Array<{ monitorId: string; candidate: { id: number; hasPhoto: boolean } | null }>> {
    if (monitors.length === 0) return [];
    const rows = await this.authorsRepository.findPortraitCandidates(
      monitors.map((monitor) => monitor.localAuthorId).filter((id): id is number => id != null),
      monitors.map((monitor) => monitor.authorName),
    );
    const byId = new Map<number, boolean>();
    const byExactName = new Map<string, { id: number; hasPhoto: boolean }>();
    const byNameKey = new Map<string, { id: number; hasPhoto: boolean }>();
    for (const row of [...rows].sort((a, b) => a.id - b.id)) {
      byId.set(row.id, row.hasPhoto);
      const exact = row.name.trim().toLowerCase();
      const key = normalizeMetadataTextKey(row.name);
      if (!byExactName.has(exact)) byExactName.set(exact, { id: row.id, hasPhoto: row.hasPhoto });
      if (key && !byNameKey.has(key)) byNameKey.set(key, { id: row.id, hasPhoto: row.hasPhoto });
    }
    return monitors.map((monitor) => ({
      monitorId: monitor.id,
      candidate:
        monitor.localAuthorId != null
          ? { id: monitor.localAuthorId, hasPhoto: byId.get(monitor.localAuthorId) ?? false }
          : (byExactName.get(monitor.authorName.trim().toLowerCase()) ?? byNameKey.get(normalizeMetadataTextKey(monitor.authorName) ?? '') ?? null),
    }));
  }

  async createAuthor(input: MonitorAuthorRequest, user: RequestUser): Promise<MonitoredAuthorItem> {
    const startedAt = Date.now();
    // Hardcover files some authors under a name carrying runs of internal whitespace ("Alexander
    // Olson" is stored there with three spaces). HTML collapses those on screen, so the name reaches
    // us looking ordinary while the owner-unique index and the local-author lookup, both exact
    // compares, treat it as a name of its own.
    const authorName = input.authorName.trim().replace(/\s+/g, ' ');
    if (!authorName) throw new BadRequestException('Author name is required');
    if (await this.store.hasAuthorNamed(user.id, authorName)) throw new BadRequestException('This author is already monitored');
    const formats = this.mergeFormats(undefined, input.formats);
    await this.assertDestinationsAllowed(formats, user);
    const config = await this.providerConfigs.forUser(user.id);
    this.assertHardcoverAvailable(config);
    this.assertCatalogFetchAllowed(user);

    const monitorId = randomUUID();
    this.logger.log(
      `[monitored.author.create] [start] monitorId="${sanitizeLogValue(monitorId)}" userId=${user.id} authorName="${sanitizeLogValue(authorName)}" - monitored author creation started`,
    );
    let monitor: MonitoredAuthorConfig;
    try {
      const now = new Date().toISOString();
      monitor = await this.store.upsertAuthor(
        {
          id: monitorId,
          ownerUserId: user.id,
          authorName,
          localAuthorId: input.localAuthorId ?? null,
          providerIds: input.providerIds ?? {},
          formats,
          paused: false,
          addedAt: now,
          lastRefreshedAt: null,
          fetchState: 'queued',
          lastReleaseCheckAt: now,
        },
        user,
      );
      this.recordCatalogFetch(user);
    } catch (error) {
      this.logOperationFailure('monitored.author.create', monitorId, user.id, startedAt, error);
      if (isUniqueViolation(error)) throw new BadRequestException('This author is already monitored');
      throw error;
    }
    this.coordinator.enqueueInserted(monitor.id);
    this.logger.log(
      `[monitored.author.create] [end] monitorId=${monitor.id} userId=${user.id} durationMs=${Date.now() - startedAt} - monitored author queued`,
    );
    return this.toAuthorItem(monitor, this.summarizeWorks(monitor, []), user, null);
  }

  async getAuthor(id: string, user: RequestUser, query: MonitoredAuthorDetailQueryDto): Promise<MonitoredAuthorDetail> {
    const monitor = await this.getReadableAuthor(id, user);
    const catalog = await this.store.getCatalog(id, user);
    const works = catalog?.works ?? [];
    await this.healWorkAvailability([{ monitor, works }], user);
    return this.buildDetail(monitor, works, user, query);
  }

  async updateAuthor(id: string, input: UpdateMonitoredAuthorRequest, user: RequestUser): Promise<MonitoredAuthorItem> {
    const monitor = await this.getWritableAuthor(id, user);
    const formats = input.formats ? this.mergeFormats(monitor.formats, input.formats) : monitor.formats;
    if (input.formats) await this.assertDestinationsAllowed(formats, user);
    const updated = await this.store.updateAuthorFields(
      id,
      {
        ...(input.formats ? { formats } : {}),
        ...(input.paused !== undefined ? { paused: input.paused } : {}),
      },
      user,
    );
    if (input.paused === true) this.coordinator.clearRetry(id);
    const [catalog, metadata] = await Promise.all([this.store.getCatalog(id, user), this.loadAuthorProfile(updated, user)]);
    return this.toAuthorItem(updated, this.summarizeWorks(updated, catalog?.works ?? []), user, metadata);
  }

  async deleteAuthor(id: string, user: RequestUser): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[monitored.author.delete] [start] monitorId="${sanitizeLogValue(id)}" userId=${user.id} - monitored author deletion started`);
    try {
      const monitor = await this.getWritableAuthor(id, user);
      this.coordinator.cancel(id);
      await this.store.removeAuthor(id, user);
      const orphanRemoved = await this.removeOrphanLocalAuthor(monitor.localAuthorId);
      this.logger.log(
        `[monitored.author.delete] [end] monitorId="${sanitizeLogValue(id)}" userId=${user.id} durationMs=${Date.now() - startedAt} deleted=1 orphanAuthorRemoved=${orphanRemoved} - monitored author deletion completed`,
      );
    } catch (error) {
      this.logFailure('monitored.author.delete', 'monitorId', id, user.id, startedAt, error);
      throw error;
    }
  }

  async refreshAuthor(id: string, user: RequestUser): Promise<MonitoredAuthorItem> {
    const monitor = await this.getWritableAuthor(id, user);
    if (monitor.fetch.state !== 'queued' && monitor.fetch.state !== 'fetching') {
      const { refreshCooldownMinutes } = await this.settings.getMonitoredSettings();
      if (
        monitor.fetch.state !== 'failed' &&
        monitor.lastRefreshedAt &&
        Date.now() - new Date(monitor.lastRefreshedAt).getTime() < refreshCooldownMinutes * 60_000
      ) {
        throw new HttpException('Monitored author was refreshed a moment ago; try again shortly', HttpStatus.TOO_MANY_REQUESTS);
      }
      await this.coordinator.request(id, 'refresh');
    } else {
      this.coordinator.promoteToRefresh(id);
    }
    const current = await this.getWritableAuthor(id, user);
    const [aggregates, metadata] = await Promise.all([
      this.store.getAuthorAggregates([id], user, new Date().toISOString().slice(0, 10)),
      this.loadAuthorProfile(current, user),
    ]);
    return this.toAuthorItem(current, aggregates.get(id) ?? this.summarizeWorks(current, []), user, metadata);
  }

  async toFetchEventItem(monitorId: string): Promise<MonitoredAuthorItem | null> {
    const monitor = await this.store.getAuthor(monitorId);
    if (!monitor) return null;
    const owner = await this.users.findByIdWithPermissions(monitor.ownerUserId);
    if (!owner || !isEligibleMonitoredUser(owner)) return null;
    const [aggregates, metadata] = await Promise.all([
      this.store.getAuthorAggregates([monitorId], owner, new Date().toISOString().slice(0, 10)),
      this.loadAuthorProfile(monitor, owner),
    ]);
    return this.toAuthorItem(monitor, aggregates.get(monitorId) ?? this.summarizeWorks(monitor, []), owner, metadata);
  }

  /** `lostAuthorLink` says the catalog was matched without the library author this monitor had before. */
  async runFetchFollowUps(monitorId: string, trigger: MonitoredFetchTrigger, { lostAuthorLink = false } = {}): Promise<void> {
    const monitor = await this.store.getMonitorForFetch(monitorId);
    if (!monitor) return;
    const owner = await this.users.findByIdWithPermissions(monitor.ownerUserId);
    if (!owner || !isEligibleMonitoredUser(owner)) return;
    const step = async (name: string, run: () => Promise<unknown>): Promise<void> => {
      const startedAt = Date.now();
      try {
        await run();
      } catch (error) {
        this.logger.warn(
          `[monitored.author.fetch_followup] [fail] monitorId=${monitorId} step=${name} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - fetch follow-up failed`,
        );
      }
    };
    await step('release_probe', async () =>
      this.releaseProbe.enrolAndProbe(monitor, await this.providerConfigs.forUser(owner.id), trigger === 'refresh'),
    );
    const beforeLocalAuthor = await this.store.getMonitorForFetch(monitorId);
    if (!beforeLocalAuthor) return;
    await step('local_author', async () => {
      const { id, created } = await this.resolveLocalAuthorId(beforeLocalAuthor);
      if (id === null) return;
      await this.store.updateAuthorFields(monitorId, { localAuthorId: id }, owner);
      if (!created) {
        const profile = await this.authorsRepository.findByIdForEnrichment(id);
        if (profile && (!profile.hasPhoto || !profile.description)) await this.enrichLocalAuthor(id);
      }
    });
    const current = await this.store.getMonitorForFetch(monitorId);
    if (!current || current.paused) return;
    // A merged or removed library author leaves the monitor unlinked, and a catalog matched like that shows
    // owned books as missing. The next run, linked again, requests what really is.
    await step('auto_requests', async () => {
      if (lostAuthorLink) {
        this.logger.log(
          `[monitored.author.auto_requests] [end] monitorId=${monitorId} trigger=${trigger} skipped=true reason=author_link_lost - auto requests left for the next run`,
        );
        return;
      }
      const owner = await this.users.findByIdWithPermissions(current.ownerUserId);
      if (!owner || !isEligibleMonitoredUser(owner)) return;
      const catalog = await this.store.getCatalog(monitorId, owner);
      await this.autoRequests.fanOut(current, catalog?.works ?? [], owner);
    });
    await step(trigger === 'sync' ? 'sync_release_check' : 'release_check', async () => this.releaseWatcher.checkMonitor(current));
  }

  // Monitored read scope is the access check here: the authors module gates portraits on library
  // visibility, which a monitored-only author with no books in the viewer's libraries never passes.
  async getAuthorPortraitPath(id: string, user: RequestUser): Promise<string | null> {
    const monitor = await this.getReadableAuthor(id, user);
    const profile = await this.loadAuthorProfile(monitor);
    if (profile?.portraitAuthorId == null) return null;
    return this.authorImageStorage.getImagePath(profile.portraitAuthorId);
  }

  async listBooks(user: RequestUser, query: ListMonitoredBooksDto): Promise<MonitoredPage<MonitoredBookItem>> {
    const page = await this.store.findBookPage({
      viewer: user,
      q: query.q || undefined,
      page: query.page ?? 0,
      size: query.size ?? 50,
      sort: query.sort ?? 'added',
      order: query.order ?? 'desc',
    });
    return {
      ...page,
      items: page.items.map(({ entry, authorName, work }) => ({
        ...entry,
        isOwner: isOwnerView(entry.ownerUserId, user),
        authorName,
        work,
      })),
    };
  }

  async createBook(input: CreateMonitoredBookDto, user: RequestUser): Promise<MonitoredBookItem> {
    const monitor = await this.getWritableAuthor(input.monitorAuthorId, user);
    const work = (await this.store.getCatalog(monitor.id, user))?.works.find((candidate) => candidate.id === input.workId);
    if (!work) throw new NotFoundException('Monitored work not found');
    // The pre-check answers the common case with a clean message; the unique index behind it is what
    // survives two concurrent adds of the same work, and its violation means exactly the same thing.
    if (await this.store.hasBookForWork(user.id, monitor.id, work.id)) throw new BadRequestException('This work is already monitored');
    try {
      const entry = await this.store.upsertBook(
        {
          ownerUserId: user.id,
          monitorAuthorId: monitor.id,
          workId: work.id,
          formats: [...new Set(input.formats)],
          paused: false,
          addedAt: new Date().toISOString(),
        },
        user,
      );
      return { ...entry, isOwner: true, authorName: monitor.authorName, work };
    } catch (error) {
      if (isUniqueViolation(error)) throw new BadRequestException('This work is already monitored');
      throw error;
    }
  }

  async updateBook(id: string, input: UpdateMonitoredBookDto, user: RequestUser): Promise<MonitoredBookItem> {
    const entry = await this.getWritableBook(id, user);
    const monitor = await this.store.getAuthor(entry.monitorAuthorId, user);
    const work = (await this.store.getCatalog(entry.monitorAuthorId, user))?.works.find((candidate) => candidate.id === entry.workId);
    if (!monitor || !work) throw new NotFoundException('Monitored book not found');
    const updated = await this.store.upsertBook(
      {
        ...entry,
        paused: input.paused ?? entry.paused,
        formats: input.formats ? [...new Set(input.formats)] : entry.formats,
      },
      user,
    );
    return { ...updated, isOwner: isOwnerView(updated.ownerUserId, user), authorName: monitor.authorName, work };
  }

  async deleteBook(id: string, user: RequestUser): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[monitored.book.delete] [start] monitoredBookId="${sanitizeLogValue(id)}" userId=${user.id} - monitored book deletion started`);
    try {
      await this.getWritableBook(id, user);
      await this.store.removeBook(id, user);
      this.logger.log(
        `[monitored.book.delete] [end] monitoredBookId="${sanitizeLogValue(id)}" userId=${user.id} durationMs=${Date.now() - startedAt} deleted=1 - monitored book deletion completed`,
      );
    } catch (error) {
      this.logFailure('monitored.book.delete', 'monitoredBookId', id, user.id, startedAt, error);
      throw error;
    }
  }

  async listReleases(user: RequestUser, query: ListMonitoredReleasesDto): Promise<MonitoredReleasePage> {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const earliest = new Date(now.getTime() - RELEASE_LOOKBACK_MS).toISOString().slice(0, 10);
    const latest = new Date(now.getTime() + RELEASE_LOOKAHEAD_MS).toISOString().slice(0, 10);
    const soonLatest = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const page = await this.store.findReleasePage({
      viewer: user,
      q: query.q || undefined,
      page: query.page ?? 0,
      size: query.size ?? 50,
      sort: query.sort ?? 'date',
      order: query.order ?? 'asc',
      filter: query.filter ?? 'all',
      timing: query.timing,
      status: query.status,
      kinds: query.kinds,
      more: query.more,
      earliest,
      latest,
      today,
      soonLatest,
      currentYear: today.slice(0, 4),
    });
    await this.healWorkAvailability(this.releaseHealGroups(page.items), user);
    return {
      ...page,
      items: page.items.map(({ monitor, work, format, releaseDate }) => {
        const requestId = work.requestIds[format] ?? null;
        return {
          workId: work.id,
          work,
          monitorAuthorId: monitor.id,
          isOwner: isOwnerView(monitor.ownerUserId, user),
          title: work.title,
          authorName: monitor.authorName,
          coverUrl: work.coverUrl,
          format,
          releaseDate,
          status: monitoredReleaseStatus(work, format, releaseDate, today),
          requestId,
          authorModes: authorFormatModes(monitor),
          authorLastRefreshedAt: monitor.lastRefreshedAt,
        };
      }),
    };
  }

  async searchWorks(user: RequestUser, query: SearchMonitoredWorksDto): Promise<MonitoredWorkSearchPage> {
    const page = await this.store.searchWorks({
      viewer: user,
      q: query.q,
      page: query.page ?? 0,
      size: query.size ?? MONITORED_WORK_SEARCH_PAGE_SIZE,
    });
    return {
      ...page,
      items: page.items.map(({ ownerUserId, ...item }) => ({ ...item, isOwner: isOwnerView(ownerUserId, user) })),
    };
  }

  async searchAuthors(query: string, user: RequestUser): Promise<MonitoredAuthorSearchResult[]> {
    const q = query.trim();
    if (!q) return [];
    const [libraryIds, providerConfig] = await Promise.all([
      this.libraryService.findAccessibleLibraryIds(user),
      this.providerConfigs.forUser(user.id),
    ]);
    const local = await this.authorsRepository.findPage({
      q,
      page: 0,
      size: 5,
      sort: 'name',
      order: 'asc',
      libraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });
    const hardcoverResults = isHardcoverConfigured(providerConfig) ? await this.searchHardcoverAuthors(q, providerConfig.hardcover.apiKey, user) : [];
    const localPhotoUrls = await Promise.all(local.items.map((author) => this.authorImageStorage.getThumbnailUrlIfExists(author.id)));
    const byName = new Map<string, MonitoredAuthorSearchResult>();
    for (const [index, author] of local.items.entries()) {
      byName.set(normalizeMonitoredName(author.name), {
        name: author.name,
        providerIds: {},
        localAuthorId: author.id,
        bookCount: author.workCount ?? author.bookCount,
        imageUrl: localPhotoUrls[index],
        coverBookId: author.coverBookId,
        genres: [],
        alreadyMonitoredId: null,
      });
    }
    for (const hit of strongestHitPerName(hardcoverResults)) {
      const key = normalizeMonitoredName(hit.name);
      const current = byName.get(key);
      byName.set(key, {
        name: current?.name ?? hit.name,
        providerIds: { ...current?.providerIds, hardcover: String(hit.id) },
        localAuthorId: current?.localAuthorId ?? null,
        bookCount: hit.books_count ?? current?.bookCount ?? null,
        imageUrl: current?.imageUrl ?? hit.image?.url ?? null,
        coverBookId: current?.coverBookId ?? null,
        genres: hit.genres ?? current?.genres ?? [],
        alreadyMonitoredId: null,
      });
    }
    const results = [...byName.values()].slice(0, 10);
    // Asked only for the names actually on screen, once the two searches have produced them.
    const monitoredIds = await this.store.findMonitoredIdsByNames(
      results.map((result) => result.name),
      user,
    );
    return results.map((result) => ({ ...result, alreadyMonitoredId: monitoredIds.get(normalizeMonitoredName(result.name)) ?? null }));
  }

  // A throttled or unreachable Hardcover must not cost the viewer the library author they searched for.
  private async searchHardcoverAuthors(q: string, apiKey: string, user: RequestUser): Promise<HardcoverAuthorSearchDocument[]> {
    const startedAt = Date.now();
    try {
      return await this.hardcover.searchAuthors(q, apiKey);
    } catch (error) {
      this.logger.warn(
        `[monitored.author.search] [fail] userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - Hardcover author search failed, using library results only`,
      );
      return [];
    }
  }

  private assertHardcoverAvailable(config: ProviderConfigurations): void {
    if (!isHardcoverConfigured(config)) throw new ServiceUnavailableException(HARDCOVER_REQUIRED_MESSAGE);
  }

  /**
   * The book-request id this work searches and grabs under, creating one through the normal
   * Requests pipeline when the work has none yet, or when the remembered one is gone or in a
   * terminal state (a cancelled request refuses release searches, and monitored works remember
   * ids across such cancellations).
   */
  private async ensureWorkRequestId(
    user: RequestUser,
    entry: { monitor: MonitoredAuthorConfig; work: MonitoredWork },
    format: MonitoredFormat,
  ): Promise<number> {
    const existing = entry.work.requestIds[format];
    if (existing != null) {
      try {
        await this.bookRequests.assertCanFulfil(existing, user);
        return existing;
      } catch {
        // Missing, terminal, or not fulfillable by this user: fall through and create a fresh one.
      }
    }
    const refreshed = await this.requestFromWork(user, entry.work.id, { format });
    const requestId = refreshed.requestIds[format];
    if (requestId == null) throw new BadRequestException('Could not create a book request for this work');
    return requestId;
  }

  /** The providers that can date one format of a work, asked on demand when the owner opens a date. */
  async listReleaseDateCandidates(user: RequestUser, workId: string, format: MonitoredFormat): Promise<MonitoredReleaseDateLookup> {
    const entry = await this.getWritableWork(workId, user);
    // Whichever date the owner picked from these candidates would be refused while the probe is off,
    // so the providers are not asked for a list nobody can act on.
    const { releaseProbeEnabled } = await this.settings.getMonitoredSettings();
    if (!releaseProbeEnabled) throw new ConflictException('The release date probe is turned off');
    return this.releaseDateLookup.lookup({
      workId,
      title: entry.work.title,
      authorName: entry.monitor.authorName,
      hardcoverSlug: entry.work.providerWorkIds.hardcover ?? null,
      audibleAsin: entry.work.providerWorkIds.audible ?? null,
      format,
      userId: user.id,
    });
  }

  /**
   * The owner's own date for one format, or its removal. A date outranks every provider until it is
   * cleared; clearing hands the format back to the probe and asks for a fresh decision.
   */
  async setWorkReleaseDate(user: RequestUser, workId: string, format: MonitoredFormat, releaseDate: string | null): Promise<MonitoredWork> {
    const entry = await this.getWritableWork(workId, user);
    const startedAt = Date.now();
    this.logger.log(
      `[monitored.release_dates.set] [start] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${format} cleared=${releaseDate === null} - release date write started`,
    );
    try {
      const outcome =
        releaseDate === null
          ? { cleared: await this.releaseProbe.clearUserReleaseDate(workId, format), ledgerResets: 0 }
          : {
              cleared: false,
              ledgerResets: await this.releaseProbe.setUserReleaseDate(
                { id: entry.work.id, monitorAuthorId: entry.monitor.id, ownerUserId: entry.monitor.ownerUserId },
                format,
                releaseDate,
              ),
            };
      this.store.invalidateSummary(entry.monitor.ownerUserId);
      const work = await this.readWork(workId, user);
      this.logger.log(
        `[monitored.release_dates.set] [end] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${format} durationMs=${Date.now() - startedAt} cleared=${outcome.cleared} ledgerResets=${outcome.ledgerResets} - release date write completed`,
      );
      return work;
    } catch (error) {
      this.logOperationFailure('monitored.release_dates.set', workId, user.id, startedAt, error, 'workId', `format=${format}`);
      throw error;
    }
  }

  /**
   * The owner's answer about which library book is one format of a work: link it, reject it, or hand
   * the format back to the matcher. The answer is stored apart from the catalog so every refresh
   * applies it, and the work is matched again at once so the reply already reflects it.
   */
  async setWorkMatch(user: RequestUser, workId: string, format: MonitoredFormat, payload: MonitoredWorkMatchPayload): Promise<MonitoredWork> {
    const entry = await this.getWritableWork(workId, user);
    const answer = storedMatchAnswer(payload);
    const bookId = answer.decision === 'automatic' ? null : answer.bookId;
    const startedAt = Date.now();
    this.logger.log(
      `[monitored.work.set_match] [start] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${format} decision=${payload.decision} bookId=${bookId ?? 'none'} - work match write started`,
    );
    try {
      if (bookId !== null && !(await this.store.isBookReadable(bookId, user))) throw new NotFoundException('Library book not found');
      await this.store.writeMatchOverride(
        { id: entry.work.id, monitorAuthorId: entry.monitor.id, identityKeys: matchIdentityKeys(entry.work) },
        format,
        answer,
      );
      // The rematch also works out the open questions again, so an answered one goes and a format
      // handed back to the matcher gets its question back before auto-request could act on it.
      const rematched = await this.catalog.rematchWork(entry.monitor, entry.work);
      await this.store.updateWorkMatch(workId, rematched, { withPossibleMatches: true });
      const work = await this.readWork(workId, user);
      this.logger.log(
        `[monitored.work.set_match] [end] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${format} decision=${payload.decision} durationMs=${Date.now() - startedAt} matched=${work.matchedBookIds?.[format] != null} - work match write completed`,
      );
      return work;
    } catch (error) {
      this.logOperationFailure('monitored.work.set_match', workId, user.id, startedAt, error, 'workId', `format=${format}`);
      throw error;
    }
  }

  /**
   * The monitor's other works that hold a library book for one format, so the owner can see a file
   * they are about to link is already another work's, and choose to share it or move it.
   */
  async findMatchHolders(user: RequestUser, workId: string, format: MonitoredFormat, bookId: number): Promise<MonitoredMatchHolder[]> {
    const entry = await this.getWritableWork(workId, user);
    const holders = await this.store.findMatchHolders(entry.monitor.id, bookId, format, workId);
    if (holders.length === 0) return [];
    const ownKeys = new Set(matchIdentityKeys(entry.work));
    const holderWorks = await Promise.all(holders.map((holder) => this.store.getWorkWithMonitor(holder.workId)));
    return holders.map((holder, index) => {
      const holderWork = holderWorks[index]?.work;
      return { ...holder, sharesAnswers: holderWork ? matchIdentityKeys(holderWork).some((key) => ownKeys.has(key)) : false };
    });
  }

  /** Runs every probe tier against one work now, for an owner who does not want to wait for the sweep. */
  async refreshWorkReleaseDates(user: RequestUser, workId: string): Promise<MonitoredWork> {
    const entry = await this.getWritableWork(workId, user);
    await this.releaseProbe.refreshWork({ id: entry.monitor.id, ownerUserId: entry.monitor.ownerUserId }, workId);
    this.store.invalidateSummary(entry.monitor.ownerUserId);
    const work = await this.readWork(workId, user);
    return work;
  }

  private async readWork(workId: string, user: RequestUser): Promise<MonitoredWork> {
    const refreshed = await this.store.getWorkWithMonitor(workId, user);
    if (!refreshed) throw new NotFoundException('Monitored work not found');
    return refreshed.work;
  }

  private async getWritableWork(workId: string, user: RequestUser): Promise<{ monitor: MonitoredAuthorConfig; work: MonitoredWork }> {
    const entry = await this.store.getWorkWithMonitor(workId);
    if (!entry) throw new NotFoundException('Monitored work not found');
    if (entry.monitor.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored work');
    return entry;
  }

  /** Per-work monitor/hide toggles, persisted on the catalog work and preserved across refreshes. */
  async updateWork(user: RequestUser, workId: string, patch: MonitoredWorkPatch): Promise<MonitoredWork> {
    if (patch.automaticVisibility === true && patch.hidden !== undefined) {
      throw new BadRequestException('Choose either hidden or automatic visibility, not both');
    }
    if (patch.automaticVisibility === true && patch.kind !== undefined) {
      throw new BadRequestException('Choose either kind or automatic visibility, not both');
    }
    const entry = await this.getWritableWork(workId, user);
    await this.healWorkAvailability([{ monitor: entry.monitor, works: [entry.work] }], user);
    const changes = Object.values(patch).filter((value) => value !== undefined);
    if (changes.length === 0) return entry.work;
    return this.store.updateWorkUserState(workId, patch, user);
  }

  /**
   * Stateless release search: the criteria are built from the monitored work itself and no book
   * request is written. Every exploratory search used to materialize an approved request that then
   * sat in Requests (Beta) demanding a hand-picked release; only a grab commits to that.
   */
  async searchWorkReleases(user: RequestUser, workId: string, format: MonitoredFormat) {
    const search = await this.prepareWorkReleaseSearch(user, workId, format);
    return search();
  }

  async prepareWorkReleaseSearch(user: RequestUser, workId: string, format: MonitoredFormat) {
    const startedAt = Date.now();
    this.logger.log(
      `[monitored.work.search_releases] [start] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${format} - monitored release search started`,
    );
    try {
      const entry = await this.store.getWorkWithMonitor(workId);
      if (!entry) throw new NotFoundException('Monitored work not found');
      if (entry.monitor.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored work');
      await this.healWorkAvailability([{ monitor: entry.monitor, works: [entry.work] }], user);
      const synthetic = this.buildSearchRequest(entry.monitor, entry.work, format);
      return async (onProgress?: (progress: ReleaseSearchProgress) => void) => {
        try {
          const result = await this.indexerSearch.search(synthetic, { refresh: true, interactive: true, ...(onProgress ? { onProgress } : {}) });
          // Nothing ever reads this entry back: this search always refreshes, and a grab resolves its
          // release under the real request id. Dropping it stops a browse of a monitored author from
          // parking a result set per work in the shared release store for the length of its TTL.
          this.logger.log(
            `[monitored.work.search_releases] [end] workId="${sanitizeLogValue(workId)}" userId=${user.id} durationMs=${Date.now() - startedAt} releases=${result.releases.length} - monitored release search completed`,
          );
          return result;
        } catch (error) {
          this.logOperationFailure('monitored.work.search_releases', workId, user.id, startedAt, error, 'workId');
          throw error;
        } finally {
          this.indexerSearch.forget(synthetic.id);
        }
      };
    } catch (error) {
      this.logOperationFailure('monitored.work.search_releases', workId, user.id, startedAt, error, 'workId');
      throw error;
    }
  }

  async grabWorkRelease(user: RequestUser, workId: string, payload: { format: MonitoredFormat; indexerId: number; releaseGuid: string }) {
    const startedAt = Date.now();
    this.logger.log(
      `[monitored.work.grab_release] [start] workId="${sanitizeLogValue(workId)}" userId=${user.id} format=${payload.format} - monitored release grab started`,
    );
    let requestId: number | null = null;
    let warm = { searched: false, found: false };
    try {
      const entry = await this.store.getWorkWithMonitor(workId);
      if (!entry) throw new NotFoundException('Monitored work not found');
      if (entry.monitor.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored work');
      await this.healWorkAvailability([{ monitor: entry.monitor, works: [entry.work] }], user);
      requestId = await this.ensureWorkRequestId(user, entry, payload.format);
      const joined = await this.bookRequests.assertCanFulfil(requestId, user);
      if (joined.request.targetLibraryId != null) {
        libraryFilePolicy.assertWritable(joined.request.targetLibraryId, joined.targetLibraryReadOnly ?? false);
      }
      warm = await this.warmPickedRelease(requestId, joined.request, entry, payload);
      const result = await this.fulfillment.grab(requestId, { indexerId: payload.indexerId, releaseGuid: payload.releaseGuid }, user);
      this.logger.log(
        `[monitored.work.grab_release] [end] workId="${sanitizeLogValue(workId)}" userId=${user.id} requestId=${requestId} durationMs=${Date.now() - startedAt} searched=${warm.searched} outcome=grabbed - monitored release grab completed`,
      );
      return result;
    } catch (error) {
      this.logOperationFailure(
        'monitored.work.grab_release',
        workId,
        user.id,
        startedAt,
        error,
        'workId',
        `requestId=${requestId ?? 'none'} searched=${warm.searched} releaseFound=${warm.found}`,
      );
      throw error;
    }
  }

  /**
   * The store a grab resolves its picked release from is keyed by book request id, and the picker
   * searched under a synthetic id that has no request row behind it, so this request's own results
   * have to exist before fulfilment can name one of them. The picker's criteria are repeated rather
   * than the row's own: a request folded in from Requests can carry an ISBN or a language the
   * picker never searched with, and either answers with a different set of releases than the one
   * the user chose from. A release already in the store is grabbed without a second round trip.
   */
  private async warmPickedRelease(
    requestId: number,
    request: IndexerSearchRequest,
    entry: { monitor: MonitoredAuthorConfig; work: MonitoredWork },
    payload: { indexerId: number; releaseGuid: string },
  ): Promise<{ searched: boolean; found: boolean }> {
    const stored = () => this.indexerSearch.find(requestId, payload.indexerId, payload.releaseGuid) != null;
    if (stored()) return { searched: false, found: true };
    await this.indexerSearch.search(request, { refresh: true, interactive: true, overrides: this.buildSearchOverrides(entry.monitor, entry.work) });
    return { searched: true, found: stored() };
  }

  async requestFromWork(user: RequestUser, workId: string, payload: RequestFromWorkPayload): Promise<MonitoredWork> {
    const entry = await this.store.getWorkWithMonitor(workId);
    if (!entry) throw new NotFoundException('Monitored work not found');
    if (entry.monitor.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored work');
    return this.autoRequests.submitWorkRequest(
      user,
      entry.monitor,
      entry.work,
      payload.format,
      payload.autoDownload === undefined ? undefined : { autoGrab: payload.autoDownload },
    );
  }

  async bulkRequestWorks(user: RequestUser, payload: MonitoredBulkRequestPayload): Promise<MonitoredBulkRequestResponse> {
    const startedAt = Date.now();
    this.logger.log(
      `[monitored.work.bulk_request] [start] userId=${user.id} works=${payload.workIds.length} format=${payload.format} autoDownload=${payload.autoDownload ?? 'default'} ebookSources=${sourceCount(payload.sources?.ebook)} audiobookSources=${sourceCount(payload.sources?.audiobook)} - monitored work bulk request started`,
    );
    try {
      const formats = monitoredBulkFormats(payload.format);
      await this.assertBulkRequestSources(payload.sources, formats);
      const entries = await this.store.getWorksWithMonitors(payload.workIds, user);
      const ownedEntries = payload.workIds.flatMap((workId) => {
        const entry = entries.get(workId);
        return entry?.monitor.ownerUserId === user.id ? [entry] : [];
      });
      const groups = new Map<string, WorkAvailabilityGroup>();
      for (const entry of ownedEntries) {
        const group = groups.get(entry.monitor.id);
        if (group) group.works.push(entry.work);
        else groups.set(entry.monitor.id, { monitor: entry.monitor, works: [entry.work] });
      }
      await this.healWorkAvailability([...groups.values()], user);

      const results = new Array<MonitoredBulkRequestResult | undefined>(payload.workIds.length * formats.length);
      const candidates: BulkRequestCandidate[] = [];
      const today = new Date().toISOString().slice(0, 10);
      let resultIndex = 0;
      for (const workId of payload.workIds) {
        const entry = entries.get(workId);
        for (const format of formats) {
          if (!entry) {
            results[resultIndex] = { workId, format, outcome: 'failed', reason: 'not_found', message: 'Monitored work not found' };
          } else if (entry.monitor.ownerUserId !== user.id) {
            results[resultIndex] = { workId, format, outcome: 'failed', reason: 'forbidden', message: 'No access to this monitored work' };
          } else {
            const reason = monitoredBulkSkipReason(entry.work, format, today);
            if (reason) results[resultIndex] = { workId, format, outcome: 'skipped', reason };
            else candidates.push({ resultIndex, workId, format, monitor: entry.monitor, work: entry.work });
          }
          resultIndex++;
        }
      }

      const outcomes = await submitThrottledByWork(candidates, (members, deferred) =>
        this.autoRequests.submitWork(
          user,
          members[0]!.monitor,
          members[0]!.work,
          members.map((member) => member.format),
          (format) => ({
            ...(payload.autoDownload !== undefined ? { autoGrab: payload.autoDownload } : {}),
            sourceIds: payload.sources?.[format],
            ...(deferred ? { deferAutomation: true } : {}),
          }),
        ),
      );
      const requestedWorks = new Map<string, MonitoredWork>();
      const refusalLogged = new Set<MonitoredFormat>();
      for (const outcome of outcomes) {
        const { candidate } = outcome;
        if (outcome.status === 'fulfilled') {
          results[candidate.resultIndex] = {
            workId: candidate.workId,
            format: candidate.format,
            outcome: 'requested',
            requestId: outcome.value.requestIds[candidate.format]!,
          };
          requestedWorks.set(candidate.workId, outcome.value);
          continue;
        }
        if (outcome.status === 'stopped') {
          results[candidate.resultIndex] = {
            workId: candidate.workId,
            format: candidate.format,
            outcome: 'failed',
            reason: 'destination',
            message: 'Request destination is unavailable',
          };
          continue;
        }
        const reason = outcome.destinationRefusal ? 'destination' : 'error';
        const message = outcome.reason instanceof HttpException ? outcome.reason.message : 'Request failed';
        results[candidate.resultIndex] = { workId: candidate.workId, format: candidate.format, outcome: 'failed', reason, message };
        if (outcome.destinationRefusal && refusalLogged.has(candidate.format)) continue;
        if (outcome.destinationRefusal) refusalLogged.add(candidate.format);
        this.logBulkRequestFailure(candidate, user.id, startedAt, outcome.reason);
      }

      const completed = results.filter((result): result is MonitoredBulkRequestResult => result !== undefined);
      const requested = completed.filter((result) => result.outcome === 'requested').length;
      const skipped = completed.filter((result) => result.outcome === 'skipped').length;
      const failed = completed.length - requested - skipped;
      this.logger.log(
        `[monitored.work.bulk_request] [end] userId=${user.id} durationMs=${Date.now() - startedAt} requested=${requested} skipped=${skipped} failed=${failed} - monitored work bulk request completed`,
      );
      return { results: completed, works: [...requestedWorks.values()] };
    } catch (error) {
      this.logBulkFailure('monitored.work.bulk_request', user.id, startedAt, error);
      throw error;
    }
  }

  private async assertBulkRequestSources(sources: MonitoredBulkRequestPayload['sources'], formats: readonly MonitoredFormat[]): Promise<void> {
    if (!sources) return;
    for (const format of formats) await this.requestSources.assertRequestable(sources[format], format);
  }

  async bulkUpdateWorks(user: RequestUser, payload: MonitoredBulkUpdatePayload): Promise<MonitoredBulkUpdateResponse> {
    const startedAt = Date.now();
    const fields = (['monitorEbook', 'monitorAudiobook', 'hidden', 'automaticVisibility', 'kind'] as const).filter(
      (field) => payload.patch[field] !== undefined,
    );
    this.logger.log(
      `[monitored.work.bulk_update] [start] userId=${user.id} works=${payload.workIds.length} fields=${fields.join(',') || 'none'} - monitored work bulk update started`,
    );
    try {
      if (payload.patch.automaticVisibility === true && payload.patch.hidden !== undefined) {
        throw new BadRequestException('Choose either hidden or automatic visibility, not both');
      }
      if (payload.patch.automaticVisibility === true && payload.patch.kind !== undefined) {
        throw new BadRequestException('Choose either kind or automatic visibility, not both');
      }
      if (fields.length === 0) throw new BadRequestException('At least one work field is required');
      const entries = await this.store.getWorksWithMonitors(payload.workIds, user);
      const ownedIds: string[] = [];
      const failed: MonitoredBulkUpdateResponse['failed'] = [];
      for (const workId of payload.workIds) {
        const entry = entries.get(workId);
        if (!entry) failed.push({ workId, reason: 'not_found' });
        else if (entry.monitor.ownerUserId !== user.id) failed.push({ workId, reason: 'forbidden' });
        else ownedIds.push(workId);
      }
      const works = ownedIds.length ? await this.store.updateWorksUserState(ownedIds, payload.patch, user) : [];
      this.logger.log(
        `[monitored.work.bulk_update] [end] userId=${user.id} durationMs=${Date.now() - startedAt} updated=${works.length} failed=${failed.length} - monitored work bulk update completed`,
      );
      return { works, failed };
    } catch (error) {
      this.logBulkFailure('monitored.work.bulk_update', user.id, startedAt, error);
      throw error;
    }
  }

  /**
   * Auto-download destinations are written once and acted on later by the fulfilment pipeline, so a
   * library the caller cannot reach, or a folder from a different library, has to be refused here
   * rather than surfacing as a foreign key failure or a download into somebody else's shelf.
   */
  private async assertDestinationsAllowed(formats: MonitoredAuthorConfig['formats'], user: RequestUser): Promise<void> {
    const targets = MONITORED_FORMATS.map((format) => ({ format, config: formats[format] })).filter(
      ({ config }) => config.libraryId != null || config.folderId != null,
    );
    if (!targets.length) return;
    const accessible = new Set(await this.libraryService.findAccessibleLibraryIds(user));
    for (const { format, config } of targets) {
      if (config.libraryId == null) throw new BadRequestException(`Select an ${format} library before choosing an ${format} folder`);
      if (!accessible.has(config.libraryId)) throw new BadRequestException(`You do not have access to the selected ${format} library`);
      if (config.folderId == null) continue;
      const library = await this.libraryService.findOne(config.libraryId);
      if (!library.folders.some((folder) => folder.id === config.folderId)) {
        throw new BadRequestException(`The selected ${format} folder does not belong to the selected ${format} library`);
      }
    }
  }

  private assertCatalogFetchAllowed(user: RequestUser): void {
    const previous = this.lastCatalogFetchAt.get(user.id);
    if (previous != null && Date.now() - previous < CREATE_FETCH_COOLDOWN_MS) {
      throw new HttpException('You are adding monitored authors too quickly; try again in a few seconds', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Claim the cooldown slot only once a provider fetch is actually about to run: a create that died
   * on validation or on a duplicate insert cost no provider traffic, so it must not lock the user out. */
  private recordCatalogFetch(user: RequestUser): void {
    this.lastCatalogFetchAt.set(user.id, Date.now());
  }

  /**
   * Monitoring an author creates a bookless row in the monitored authors table. Nothing else can reach
   * that row once the monitor is gone, so the monitor that created it is what cleans it up.
   */
  private async removeOrphanLocalAuthor(localAuthorId: number | null): Promise<boolean> {
    if (localAuthorId == null) return false;
    const startedAt = Date.now();
    this.logger.log(`[monitored.author.cleanup_local] [start] authorId=${localAuthorId} - orphan local author cleanup started`);
    try {
      // Both "no books" and "no monitors" are predicates of the DELETE itself: checking them here
      // first let a monitor or a book created in between survive the read and lose its author row.
      const removed = await this.monitoredAuthorStore.deleteOrphanAuthor(localAuthorId);
      this.logger.log(
        `[monitored.author.cleanup_local] [end] authorId=${localAuthorId} durationMs=${Date.now() - startedAt} removed=${removed} - orphan local author cleanup completed`,
      );
      return removed;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.author.cleanup_local] [fail] authorId=${localAuthorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - orphan local author cleanup failed`,
      );
      return false;
    }
  }

  private mergeFormats(
    current: MonitoredAuthorConfig['formats'] | undefined,
    patch: MonitorAuthorRequest['formats'] | UpdateMonitoredAuthorRequest['formats'],
  ): MonitoredAuthorConfig['formats'] {
    return {
      ebook: { ...(current?.ebook ?? DEFAULT_FORMAT_CONFIG), ...(patch?.ebook ?? {}) },
      audiobook: { ...(current?.audiobook ?? DEFAULT_FORMAT_CONFIG), ...(patch?.audiobook ?? {}) },
    };
  }

  private async getReadableAuthor(id: string, user: RequestUser): Promise<MonitoredAuthorConfig> {
    const monitor = await this.store.getAuthor(id, user);
    if (!monitor) throw new NotFoundException('Monitored author not found');
    return monitor;
  }

  private async getWritableAuthor(id: string, user: RequestUser): Promise<MonitoredAuthorConfig> {
    const monitor = await this.store.getAuthor(id);
    if (!monitor) throw new NotFoundException('Monitored author not found');
    if (monitor.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored author');
    return monitor;
  }

  private async getWritableBook(id: string, user: RequestUser) {
    const book = await this.store.getBook(id);
    if (!book) throw new NotFoundException('Monitored book not found');
    if (book.ownerUserId !== user.id) throw new ForbiddenException('No access to this monitored book');
    return book;
  }

  private toAuthorItem(
    author: MonitoredAuthorConfig,
    aggregate: MonitoredAuthorAggregate,
    user: RequestUser,
    metadata: AuthorProfileMetadata | null,
  ): MonitoredAuthorItem {
    return {
      ...author,
      isOwner: isOwnerView(author.ownerUserId, user),
      counts: aggregate.counts,
      nextReleaseAt: aggregate.nextReleaseAt,
      portraitAuthorId: metadata?.portraitAuthorId ?? null,
      coverBookId: metadata?.coverBookId ?? null,
      description: metadata?.description ?? null,
      website: metadata?.website ?? null,
      genres: metadata?.genres ?? [],
    };
  }

  // A monitored author is often added from a provider search with no local link. Resolve the local
  // authors row by id or name; when it does not exist yet, create it and run the existing author
  // enrichment so the detail page can READ its portrait, bio, website, and genres from one relation.
  private async resolveLocalAuthorId(monitor: MonitoredAuthorConfig): Promise<{ id: number | null; created: boolean }> {
    const startedAt = Date.now();
    try {
      if (monitor.localAuthorId != null) return { id: monitor.localAuthorId, created: false };
      const authorName = (await this.nameRules.current()).single('author', monitor.authorName);
      const existing = await this.authorsRepository.findIdByNormalizedName(authorName);
      if (existing != null) return { id: existing, created: false };
      const created = await this.createAndEnrichLocalAuthor(authorName);
      return { id: created, created: created != null };
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.author.link_local] [fail] monitorId="${sanitizeLogValue(monitor.id)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - local author link failed`,
      );
      return { id: null, created: false };
    }
  }

  private async createAndEnrichLocalAuthor(authorName: string): Promise<number | null> {
    const authorId = await this.authorsRepository.findOrCreateByName(authorName);
    if (authorId == null) return null;
    await this.enrichLocalAuthor(authorId);
    return authorId;
  }

  private async enrichLocalAuthor(authorId: number): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[monitored.author.enrich_local] [start] authorId=${authorId} - enriching local author`);
    try {
      const preferences = await this.authorMetadataPreferences.getPreferences();
      const result = await this.enrichmentExecutor.execute({ authorId, preferences, allowOrphan: true });
      this.logger.log(
        `[monitored.author.enrich_local] [end] authorId=${authorId} durationMs=${Date.now() - startedAt} outcome=${result.kind} - local author enriched`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[monitored.author.enrich_local] [fail] authorId=${authorId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - local author enrichment failed`,
      );
    }
  }

  // Monitored authors are often added from a provider search with no local link, so resolve the local
  // authors row by id or by name to surface a curated portrait, bio, website, and genres on the detail page.
  private async loadAuthorProfile(monitor: MonitoredAuthorConfig, viewer?: RequestUser): Promise<AuthorProfileMetadata | null> {
    const localAuthorId = monitor.localAuthorId ?? (await this.authorsRepository.findIdByNormalizedName(monitor.authorName));
    if (localAuthorId == null) return null;
    const row = await this.authorsRepository.findByIdForEnrichment(localAuthorId);
    if (!row) return null;
    return {
      description: row.description ?? null,
      website: row.website ?? null,
      genres: row.genres ?? [],
      portraitAuthorId: row.hasPhoto ? localAuthorId : null,
      coverBookId: viewer ? await this.findCoverBookId(localAuthorId, viewer) : null,
    };
  }

  private async findCoverBookId(authorId: number, viewer: RequestUser): Promise<number | null> {
    const libraryIds = await this.libraryService.findAccessibleLibraryIds(viewer);
    const covers = await this.authorsRepository.findCoverBookIds([authorId], libraryIds);
    return covers.get(authorId) ?? null;
  }

  /**
   * Bring the works a read is about to describe up to date on what the library actually holds, then
   * read the changed ones back through composition, so the viewer masking that decides what a user
   * is told they own still has the last word. Only works whose filed request has outrun their stored
   * match are touched, and each of those at most once a minute.
   */
  private async healWorkAvailability(groups: WorkAvailabilityGroup[], user: RequestUser): Promise<void> {
    const healed = await this.catalog.recomputeWorkAvailability(groups);
    if (healed.size === 0) return;
    const fresh = await this.store.getComposedWorks([...healed], user);
    for (const group of groups) {
      for (const work of group.works) {
        const updated = fresh.get(work.id);
        if (updated) Object.assign(work, updated);
      }
    }
  }

  /** One group per author on the page, so a rematch costs a pass per author rather than per row. */
  private releaseHealGroups(items: MonitoredReleasePageEntry[]): WorkAvailabilityGroup[] {
    const groups = new Map<string, WorkAvailabilityGroup>();
    for (const item of items) {
      const group = groups.get(item.monitor.id);
      if (group) group.works.push(item.work);
      else groups.set(item.monitor.id, { monitor: item.monitor, works: [item.work] });
    }
    return [...groups.values()];
  }

  private async buildDetail(
    monitor: MonitoredAuthorConfig,
    allWorks: MonitoredWork[],
    user: RequestUser,
    query: MonitoredAuthorDetailQueryDto,
  ): Promise<MonitoredAuthorDetail> {
    const metadata = await this.loadAuthorProfile(monitor, user);
    const direction = query.order === 'asc' ? 1 : -1;
    // Showing hidden works is the owner reviewing their own curation, not a viewer opting out of it.
    const isOwner = isOwnerView(monitor.ownerUserId, user);
    const today = new Date().toISOString().slice(0, 10);
    const works = allWorks
      .filter((work) => (isOwner && query.includeHidden) || isWorkListed(work))
      .filter((work) => !query.status || workMatchesStatusFilters(monitor, work, query.status, today))
      .sort((left, right) => {
        if (query.sort === 'releaseDate') {
          const leftDate = monitoredWorkReleaseDate(left);
          const rightDate = monitoredWorkReleaseDate(right);
          if (leftDate == null) return rightDate == null ? 0 : 1;
          if (rightDate == null) return -1;
          return leftDate.localeCompare(rightDate) * direction;
        }
        const comparison = left.title.localeCompare(right.title);
        return comparison * direction;
      });
    // Works arrive already masked and owner-hidden-filtered by the store, which is the single
    // enforcement point for viewer-aware work data.
    return { author: this.toAuthorItem(monitor, this.summarizeWorks(monitor, allWorks), user, metadata), works };
  }

  private summarizeWorks(author: MonitoredAuthorConfig, works: MonitoredWork[]): MonitoredAuthorAggregate {
    const visibleWorks = works.filter(isWorkVisible);
    const today = new Date().toISOString().slice(0, 10);
    const dated = author.paused
      ? []
      : visibleWorks
          .filter((work) => work.monitorState === 'monitoring')
          .flatMap((work) =>
            MONITORED_FORMATS.flatMap((format) => {
              const releaseDate = format === 'ebook' ? work.ebookReleaseDate : work.audioReleaseDate;
              const precision = format === 'ebook' ? work.ebookDatePrecision : work.audioDatePrecision;
              if (author.formats[format].mode === 'off' || work.monitorFormats?.[format] === false || !releaseDate) return [];
              return releaseDateWithinWindow(releaseDate, precision, today, '9999-12-31') ? [releaseDate] : [];
            }),
          )
          .sort();
    return {
      counts: {
        total: visibleWorks.length,
        ebookOwned: visibleWorks.filter((work) => work.ownedFormats.includes('ebook')).length,
        audioOwned: visibleWorks.filter((work) => work.ownedFormats.includes('audiobook')).length,
        hidden: works.length - visibleWorks.length,
      },
      nextReleaseAt: dated[0] ?? null,
    };
  }

  /**
   * The exploratory search and the warm-up a grab runs have to ask the indexers the same question,
   * or the release the user picked is missing from the list the grab resolves against.
   */
  private buildSearchCriteria(monitor: MonitoredAuthorConfig, work: MonitoredWork): { title: string; authors: string[] } {
    return { title: work.title, authors: [monitor.authorName] };
  }

  private buildSearchOverrides(monitor: MonitoredAuthorConfig, work: MonitoredWork): ReleaseSearchOverrides {
    return { ...this.buildSearchCriteria(monitor, work), isbn: null, language: null, preferredFormats: [] };
  }

  private buildSearchRequest(monitor: MonitoredAuthorConfig, work: MonitoredWork, format: MonitoredFormat): IndexerSearchRequest {
    return {
      id: syntheticRequestId(work.id, format),
      mediaKind: format,
      ...this.buildSearchCriteria(monitor, work),
      seriesName: null,
      seriesIndex: null,
      isbn10: null,
      isbn13: null,
      metadataSources: [],
      preferredFormats: [],
      language: null,
    };
  }

  private logOperationFailure(
    event: string,
    id: string,
    userId: number,
    startedAt: number,
    error: unknown,
    idKey: 'monitorId' | 'workId' = 'monitorId',
    context = '',
  ): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[${event}] [fail] ${idKey}="${sanitizeLogValue(id)}" userId=${userId} ${context ? `${context} ` : ''}durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - monitored operation failed`,
    );
  }

  private logBulkRequestFailure(candidate: BulkRequestCandidate, userId: number, startedAt: number, error: unknown): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[monitored.work.bulk_request] [fail] workId="${sanitizeLogValue(candidate.workId)}" userId=${userId} format=${candidate.format} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - monitored work request failed`,
    );
  }

  private logBulkFailure(
    event: 'monitored.work.bulk_request' | 'monitored.work.bulk_update',
    userId: number,
    startedAt: number,
    error: unknown,
  ): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[${event}] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - monitored work bulk operation failed`,
    );
  }

  private logFailure(event: string, idKey: 'monitorId' | 'monitoredBookId', id: string, userId: number, startedAt: number, error: unknown): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[${event}] [fail] ${idKey}="${sanitizeLogValue(id)}" userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - deletion failed`,
    );
  }
}
