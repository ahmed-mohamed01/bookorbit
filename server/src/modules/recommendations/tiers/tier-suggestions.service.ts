import { Inject, Injectable } from '@nestjs/common';
import type { RecommendationReason } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { LibraryService } from '../../library/library.service';
import { UserService } from '../../user/user.service';
import { ReaderStateRepository } from '../reader-state/reader-state.repository';
import { DiscoverOwnershipRepository } from '../discover-ownership.repository';
import { dismissalFilter, type DismissedWork } from '../pipeline/dismissed-work';
import type { LikedWork } from '../pipeline/liked-work';
import type { SeedWork } from '../pipeline/pick-scoring';
import type { ReadingRow } from '../pipeline/seed-selection';
import { selectPool } from '../pipeline/taste-pool';
import { authorToken, shownTitle } from '../pipeline/work-identity';
import { TierImportService } from './tier-import.service';
import { identityKeys, matchTierProfile, tierMatches, type SeriesWork } from './tier-matching';
import { scoreTiers, tierEvidenceWeight, type TierSuggestion } from './tier-score';

const PAGE_SIZE = 500;

export interface TierEvidence {
  weight: number;
  reason?: Extract<RecommendationReason, { kind: 'tier_lists' }>;
  seeds?: SeedWork[];
}

interface TierResult {
  matchedRatedSeries: number;
  agreeingReaders: number;
  suggestions: (Omit<TierSuggestion, 'reason'> & { evidence: TierEvidence })[];
  excludeOwned<T extends SeriesWork>(works: T[]): Promise<T[]>;
}

const empty: TierResult = {
  matchedRatedSeries: 0,
  agreeingReaders: 0,
  suggestions: [],
  excludeOwned: (works) => Promise.resolve(works),
};

@Injectable()
export class TierSuggestionsService {
  constructor(
    private readonly imports: TierImportService,
    private readonly ownership: DiscoverOwnershipRepository,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
    @Inject(UserService) private readonly users: Pick<UserService, 'findByIdWithPermissions'>,
    @Inject(ReaderStateRepository) private readonly readerState: Pick<ReaderStateRepository, 'upstreamFilters'>,
  ) {}

  async forReader(userId: number, rows: ReadingRow[], liked: LikedWork[], dismissed: DismissedWork[], now: Date): Promise<TierResult> {
    const stats = await this.imports.stats();
    if (!stats) return empty;
    const pool = selectPool(rows, liked, now, dismissed, { includeReading: false });
    if (!pool.length) return empty;
    const reader = await this.users.findByIdWithPermissions(userId);
    if (!reader) return empty;
    const [libraryIds, upstreamHidden] = await Promise.all([
      this.libraries.findAccessibleLibraryIds(reader),
      this.readerState.upstreamFilters(userId),
    ]);
    const matcher = tierMatches(stats.series);
    const { works } = matcher;
    const { excluded, profile, anchors } = await matchTierProfile(
      matcher,
      pool,
      [...rows, ...liked, ...dismissed],
      this.ownedWorks(
        works.filter((_work, column) => stats.counts[column] > 0),
        reader,
        libraryIds,
      ),
    );
    const dismissedByReader = dismissalFilter(dismissed);
    const hidden = (work: SeriesWork) => dismissedByReader(work) || upstreamHidden(work);
    for (const [column, work] of works.entries()) {
      if (!work.authors.length || !stats.counts[column] || hidden({ ...work, seriesName: work.title })) excluded.add(column);
    }
    const result = scoreTiers(
      stats,
      profile.filter(({ column }) => stats.counts[column] > 0),
      excluded,
    );
    return {
      ...result,
      suggestions: result.suggestions.map(({ reason, ...suggestion }) => {
        const evidence: TierEvidence = { weight: tierEvidenceWeight(suggestion) };
        if (reason) {
          const [first, second] = reason.columns.map((column) => shownTitle(stats.series[column].title));
          evidence.reason = { kind: 'tier_lists', first, second, count: reason.count };
          evidence.seeds = reason.columns.flatMap((column) =>
            (anchors.get(column) ?? []).map(({ title, authors, audibleId }) => ({ title, authors, audibleId })),
          );
        }
        return { ...suggestion, evidence };
      }),
      excludeOwned: async (candidates) => {
        const owned = new Set<string>();
        const wanted = new Set(candidates.flatMap(identityKeys));
        for await (const work of this.ownedWorks(candidates, reader, libraryIds)) {
          for (const key of identityKeys(work)) if (wanted.has(key)) owned.add(key);
        }
        const known = new Set([...rows, ...liked, ...dismissed].flatMap((work) => identityKeys(work).filter((key) => wanted.has(key))));
        return candidates.filter((candidate) => !hidden(candidate) && !identityKeys(candidate).some((key) => owned.has(key) || known.has(key)));
      },
    };
  }

  private async *ownedWorks(works: Pick<SeriesWork, 'authors'>[], reader: RequestUser, libraryIds: number[]) {
    if (!libraryIds.length) return;
    const authors = new Map(works.flatMap((work) => work.authors.map((name) => [authorToken(name), name] as const)));
    authors.delete('');
    const names = [...authors.values()];
    for (let i = 0; i < names.length; i += PAGE_SIZE) {
      const query = { title: '', audibleId: null, authors: names.slice(i, i + PAGE_SIZE) };
      let after = 0;
      for (;;) {
        const page = await this.ownership.candidates([query], libraryIds, reader.contentFilters, { after, size: PAGE_SIZE });
        for (const { title, authors, seriesName } of page) {
          if (title || seriesName) yield { title: title ?? '', authors, seriesName };
        }
        if (page.length < PAGE_SIZE) break;
        after = page[page.length - 1].bookId;
      }
    }
  }
}
