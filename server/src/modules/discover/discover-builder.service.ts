import { Inject, Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { FIRST_SERIES_INDEX, MAX_SEED_MATCH_ATTEMPTS, MAX_SEEDS } from './discover.constants';
import { inStartedSeries, isShowable, primarySeries } from './pipeline/pick-filter';
import { buildSections, collectPicks, type BuiltSection, type Pick as DiscoverPick, type SeedList } from './pipeline/pick-scoring';
import { knownBooks, selectSeeds, withinSeedCaps, type Seed } from './pipeline/seed-selection';
import { authorToken, sameWork, workKey, type WorkRef } from './pipeline/work-identity';
import type { DiscoverTitle } from './providers/audible-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

export type BuildResult =
  | { state: 'source_off' }
  | { state: 'needs_seeds' }
  | { state: 'ready'; sections: BuiltSection[]; picks: DiscoverPick[]; seeds: { seed: Seed; matched: boolean }[] };

export type SuggestionDropReason = 'known' | 'started series' | 'language' | 'adult or edition' | 'no first book';

interface BuildObserver {
  onRowsRead?(count: number): void;
  onSuggestion?(suggestion: DiscoverTitle, reason: SuggestionDropReason | null): void;
}

interface AudibleConfigReader {
  getConfig(): Promise<{ audible: { enabled: boolean; domain: string } }>;
}

interface BuildSkips {
  seeds: number;
  series: Set<string>;
}

function indexKnownWorks(works: WorkRef[]): Map<string, WorkRef[]> {
  const byAuthor = new Map<string, WorkRef[]>();
  for (const work of works) {
    for (const author of new Set(work.authors.map(authorToken).filter(Boolean))) {
      const matches = byAuthor.get(author);
      if (matches) matches.push(work);
      else byAuthor.set(author, [work]);
    }
  }
  return byAuthor;
}

@Injectable()
export class DiscoverBuilderService {
  private readonly logger = new Logger(DiscoverBuilderService.name);

  constructor(
    @Inject(DiscoverReadingRepository) private readonly reading: Pick<DiscoverReadingRepository, 'readingRows'>,
    @Inject(DiscoverTitlesService) private readonly titles: Pick<DiscoverTitlesService, 'matchSeed' | 'similarTo' | 'firstInSeries'>,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
  ) {}

  async build(userId: number, dismissed: WorkRef[], observer?: BuildObserver): Promise<BuildResult> {
    const { audible } = await this.providerConfig.getConfig();
    if (!audible.enabled) return { state: 'source_off' };

    const startedAt = Date.now();
    const skipped: BuildSkips = { seeds: 0, series: new Set() };
    this.logger.debug(`[discover.build] [start] userId=${userId} - picks build started`);
    try {
      const result = await this.buildEnabled(userId, dismissed, audible.domain, skipped, observer);
      this.logger.debug(
        `[discover.build] [end] userId=${userId} durationMs=${Date.now() - startedAt} state=${result.state} skippedSeeds=${skipped.seeds} skippedSeries=${skipped.series.size} - picks build completed`,
      );
      return result;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof DiscoverSourceError ? error.message : 'Could not build picks';
      this.logger.warn(
        `[discover.build] [fail] userId=${userId} durationMs=${Date.now() - startedAt} skippedSeeds=${skipped.seeds} skippedSeries=${skipped.series.size} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - picks build failed`,
      );
      throw error;
    }
  }

  private async buildEnabled(
    userId: number,
    dismissed: WorkRef[],
    domain: string,
    skipped: BuildSkips,
    observer: BuildObserver | undefined,
  ): Promise<BuildResult> {
    const rows = await this.reading.readingRows(userId);
    observer?.onRowsRead?.(rows.length);
    const eligible = selectSeeds(rows);
    if (!eligible.length) return { state: 'needs_seeds' };

    const lists: SeedList[] = [];
    const seeds: { seed: Seed; matched: boolean }[] = [];
    const startedSeriesAsins = new Set<string>();
    const languages = new Set<string>();
    let matchAttempts = 0;

    for (const candidate of eligible) {
      if (lists.length === MAX_SEEDS || matchAttempts === MAX_SEED_MATCH_ATTEMPTS) break;
      if (!withinSeedCaps({ seed: candidate }, lists)) continue;

      try {
        let match: DiscoverTitle | null = null;
        if (candidate.title.trim()) {
          matchAttempts++;
          match = await this.titles.matchSeed(candidate, domain);
        }
        if (!match) {
          seeds.push({ seed: candidate, matched: false });
          continue;
        }
        if (!withinSeedCaps({ seed: candidate, match }, lists)) continue;

        const similar = await this.titles.similarTo(match.asin, domain);
        const seed = { ...candidate, rank: lists.length };
        seeds.push({ seed, matched: true });
        lists.push({ seed, match, similar });

        const series = primarySeries(match);
        if (series?.asin) startedSeriesAsins.add(series.asin);
        if (match.language !== null) languages.add(match.language);
      } catch (error) {
        if (!(error instanceof DiscoverSourceError) || error.scope !== 'lookup') throw error;
        skipped.seeds++;
      }
    }
    if (skipped.seeds * 2 > matchAttempts) {
      throw new DiscoverSourceError('Audible lookups failed for most attempted seeds', 'source');
    }

    const known = knownBooks(rows);
    const knownAsins = new Set(known.works.flatMap(({ audibleId }) => audibleId ?? []));
    const byAuthor = indexKnownWorks([...known.works, ...dismissed]);
    const authorlessDismissalKeys = new Set(dismissed.filter((work) => !work.authors.some(authorToken)).map(workKey));
    const started = (title: DiscoverTitle) => inStartedSeries(title, known, startedSeriesAsins);
    const dropReason = (suggestion: DiscoverTitle, title: DiscoverTitle | undefined): SuggestionDropReason | null => {
      if (knownAsins.has(suggestion.asin) || (title && knownAsins.has(title.asin))) return 'known';
      if (title && authorlessDismissalKeys.size && authorlessDismissalKeys.has(workKey(title))) return 'known';
      if (title?.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(title, work)))) return 'known';
      if (started(suggestion) || (title && title !== suggestion && started(title))) return 'started series';
      const seriesAsin = primarySeries(suggestion)?.asin;
      if (!title || (seriesAsin && skipped.series.has(seriesAsin))) return 'no first book';
      if (title.language === null || !languages.has(title.language)) return 'language';
      if (!isShowable(title, languages)) return 'adult or edition';
      return null;
    };

    const firstBooks = await this.loadFirstBooks(lists, started, languages, domain, skipped.series);
    const picks = collectPicks(
      lists,
      firstBooks,
      (title, suggestion) => {
        const reason = dropReason(suggestion, title);
        observer?.onSuggestion?.(suggestion, reason);
        return reason !== null;
      },
      observer?.onSuggestion && ((suggestion) => observer.onSuggestion?.(suggestion, dropReason(suggestion, undefined))),
    );

    return { state: 'ready', sections: buildSections(picks, lists), picks, seeds };
  }

  private async loadFirstBooks(
    lists: SeedList[],
    started: (title: DiscoverTitle) => boolean,
    languages: ReadonlySet<string>,
    domain: string,
    skippedSeries: Set<string>,
  ): Promise<Map<string, DiscoverTitle>> {
    const seriesAsins = new Set<string>();
    for (const { similar } of lists) {
      for (const suggestion of similar) {
        const series = primarySeries(suggestion);
        if (series?.asin && series.index !== FIRST_SERIES_INDEX && !started(suggestion)) seriesAsins.add(series.asin);
      }
    }

    const firstBooks = new Map<string, DiscoverTitle>();
    for (const asin of seriesAsins) {
      try {
        const first = (await this.titles.firstInSeries(asin, domain))
          .filter((title) => isShowable(title, languages))
          .sort((a, b) => b.ratingCount - a.ratingCount)[0];
        if (first) firstBooks.set(asin, first);
      } catch (error) {
        if (!(error instanceof DiscoverSourceError) || error.scope !== 'lookup') throw error;
        skippedSeries.add(asin);
      }
    }
    return firstBooks;
  }
}
