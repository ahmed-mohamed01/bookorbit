import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DiscoveryConfig, MetadataCandidate } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { normalizeTitleText } from '../../../common/text-match/title-match';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { parsePublishedDateKey } from '../../../common/utils/published-date.utils';
import { AppSettingsService } from '../../app-settings/app-settings.service';
import { isRelease, marketplaceLanguage, type Seed } from '../../discover/discover-ranking';
import { LibraryService } from '../../library/library.service';
import { AudibleDiscoveryService } from '../../metadata-fetch/audible-discovery.service';
import { MonitoredService } from '../../monitored/monitored.service';
import { unmatchedItem } from '../awards/award-matcher.service';
import type { DiscoverCache } from '../discover-cache';
import { DAY_MS, MAX_PICKS_PER_SECTION } from '../discover.constants';
import { DiscoverOwnershipService } from '../discover-ownership.service';
import { DiscoverReadingRepository } from '../discover-reading.repository';
import { DiscoverStoreRepository } from '../discover-store.repository';
import type { DismissedWork } from '../pipeline/dismissed-work';
import type { BuiltItem, BuiltSection } from '../pipeline/pick-scoring';
import { shownTitle } from '../pipeline/work-identity';

const KIND = 'audible-releases';
const RECENT_DAYS = 60;
const QUEUE_LIMIT = 48;
const TITLE = 'Coming soon';

type Lookup = { userId: number; domain: string; key: string; author: string; config: DiscoveryConfig };
type Release = BuiltItem & { releaseDate: string };

function releaseItem(candidate: MetadataCandidate, seed: Seed): Release | undefined {
  const { title, authors, providerId, publishedDate } = candidate;
  const releaseDate = parsePublishedDateKey(publishedDate);
  if (!title || !authors?.length || !releaseDate) return undefined;
  const reason = { kind: 'seeds', seedTitle: shownTitle(seed.title), otherSeedCount: 0 } as const;
  return {
    ...unmatchedItem({ ...candidate, title: shownTitle(title), authors }, reason),
    audibleId: providerId,
    subtitle: candidate.subtitle ?? null,
    description: candidate.description ?? null,
    language: candidate.language ?? null,
    year: candidate.publishedYear ?? Number(releaseDate.slice(0, 4)),
    releaseDate,
    voteSources: ['audible'],
    seed: { title: seed.title, authors: seed.author ? [seed.author] : [], audibleId: seed.asin },
  };
}

@Injectable()
export class ComingSoonService {
  private readonly logger = new Logger(ComingSoonService.name);
  private readonly queued = new Map<string, Lookup>();
  private readonly running = new Set<string>();

  constructor(
    @Inject(AppSettingsService) private readonly settings: Pick<AppSettingsService, 'getDiscoveryConfig'>,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
    @Inject(DiscoverReadingRepository) private readonly reading: Pick<DiscoverReadingRepository, 'releaseSeeds'>,
    @Inject(AudibleDiscoveryService) private readonly audible: Pick<AudibleDiscoveryService, 'enabledIn' | 'releases' | 'concurrency'>,
    @Inject(DiscoverStoreRepository) private readonly cache: Pick<DiscoverCache, 'getMany' | 'set'>,
    @Inject(DiscoverOwnershipService) private readonly ownership: Pick<DiscoverOwnershipService, 'isRestricted' | 'visibleWorks'>,
    @Inject(MonitoredService) private readonly monitored: Pick<MonitoredService, 'watchedAudiobooks'>,
  ) {}

  async section(user: RequestUser, now: Date, hidden: (work: DismissedWork) => boolean): Promise<BuiltSection | undefined> {
    if (this.ownership.isRestricted(user)) return;
    const config = await this.settings.getDiscoveryConfig();
    if (!this.audible.enabledIn(config)) return;
    const libraryIds = await this.libraries.findAccessibleLibraryIds(user);
    const seeds = await this.reading.releaseSeeds(user.id, libraryIds);
    const authors = seeds.flatMap((seed) => (seed.author ? [{ seed, author: seed.author, key: normalizeTitleText(seed.author) }] : []));
    const domain = normalizeAudibleDomain(config.audible.domain);
    const cached = await this.cache.getMany<MetadataCandidate[] | null>(
      KIND,
      domain,
      authors.map(({ key }) => key),
    );
    const since = new Date(now.getTime() - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10);
    const language = marketplaceLanguage(config.audible.domain);
    const releases = new Map<string, Release>();
    for (const { seed, author, key } of authors) {
      if (!cached.has(key)) this.enqueue({ userId: user.id, domain, key, author, config });
      for (const candidate of cached.get(key) ?? []) {
        if (!isRelease(candidate, seed, since, language)) continue;
        const item = releaseItem(candidate, seed);
        if (!item || hidden(item)) continue;
        const previous = releases.get(item.workKey);
        if (!previous || item.releaseDate < previous.releaseDate) releases.set(item.workKey, item);
      }
    }
    const candidates = [...releases.values()];
    if (!candidates.length) return;
    const [owned, watched] = await Promise.all([this.ownership.visibleWorks(candidates, user), this.monitored.watchedAudiobooks(user, candidates)]);
    const ownedKeys = new Set(owned.map(({ workKey }) => workKey));
    const today = now.toISOString().slice(0, 10);
    const items = candidates
      .filter(({ workKey }, index) => !ownedKeys.has(workKey) && !watched.has(index))
      .sort((a, b) => {
        const aUpcoming = a.releaseDate > today;
        const bUpcoming = b.releaseDate > today;
        if (aUpcoming !== bUpcoming) return aUpcoming ? -1 : 1;
        return aUpcoming ? a.releaseDate.localeCompare(b.releaseDate) : b.releaseDate.localeCompare(a.releaseDate);
      })
      .slice(0, MAX_PICKS_PER_SECTION);
    if (items.length) return { id: 'coming_soon', kind: 'coming_soon', title: TITLE, sources: ['audible'], items };
  }

  private enqueue(lookup: Lookup): void {
    const id = JSON.stringify([lookup.domain, lookup.key]);
    if (this.running.has(id) || this.queued.has(id) || this.queued.size >= QUEUE_LIMIT) return;
    this.queued.set(id, lookup);
    this.drain();
  }

  private drain(): void {
    for (const [id, lookup] of this.queued) {
      if (this.running.size >= this.audible.concurrency) break;
      this.queued.delete(id);
      this.running.add(id);
      void this.refresh(lookup).finally(() => {
        this.running.delete(id);
        this.drain();
      });
    }
  }

  private async refresh({ userId, domain, key, author, config }: Lookup): Promise<void> {
    const startedAt = Date.now();
    this.logger.debug(`[discover.audible_releases] [start] userId=${userId} domain=${domain} - refreshing Audible releases`);
    try {
      const result = await this.audible.releases(author, config, false, AbortSignal.timeout(15_000));
      const answer = Array.isArray(result) ? result : result === 'noMatch' ? [] : null;
      await this.cache.set(KIND, domain, key, answer);
      if (answer === null) {
        this.logger.warn(
          `[discover.audible_releases] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=SourceUnavailable error="Audible releases unavailable" - release refresh failed`,
        );
        return;
      }
      this.logger.debug(
        `[discover.audible_releases] [end] userId=${userId} durationMs=${Date.now() - startedAt} releases=${answer.length} - refreshed Audible releases`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof Error ? error.message : 'Audible release refresh failed';
      this.logger.warn(
        `[discover.audible_releases] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass="${sanitizeLogValue(errorClass)}" error="${sanitizeLogValue(message)}" - release refresh failed`,
      );
    }
  }
}
