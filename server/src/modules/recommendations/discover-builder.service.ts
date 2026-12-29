import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { languageSubtagOf, type DiscoverAwardMention, type DiscoverLane } from '@bookorbit/types';

import { chunk } from '../../common/utils/batch.utils';
import { queryFailureReason } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { UserService } from '../user/user.service';
import { DiscoverOwnershipService } from './discover-ownership.service';
import { moodsOf } from './pipeline/moods';
import { nextSeriesItems, seriesCandidates } from './pipeline/series-picks';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { AwardMentionsService, type MentionLookup } from './awards/award-mentions.service';
import { highlyRecommended } from './browse/highly-recommended';
import type { AuthorPenalty } from './picking/taste-placing';
import { TastePicksService, type TasteBuild } from './picking/taste-picks.service';
import { fillsThePage } from './picking/taste-page';
import { seedPasses } from './picking/taste-seeds';
import { tasteLikes } from './tastes/taste-books';
import { ReaderTastesService } from './tastes/reader-tastes.service';
import { CriticPagesService } from './critics/critic-pages.service';
import { DiscoverLearningRepository, type LearnedEvent } from './discover-learning.repository';
import { HARDCOVER_TRENDING_ID } from './lists/hardcover-lists.parser';
import { ListStoreRepository, type StoredList } from './lists/list-store.repository';
import { unmatchedItem } from './awards/award-matcher.service';
import { indexLists, listTitle } from './lists/list-ranking';
import { dismissalFilter, type DismissedWork } from './pipeline/dismissed-work';
import type { LikedWork } from './pipeline/liked-work';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import { tasteFit, type TasteFit } from './latest/taste-fit';
import {
  DISCOVER_DISMISSAL_GRACE_PERIOD_MS,
  DISMISSED_AUTHOR_PENALTY,
  LIKED_AUTHOR_BOOST,
  LIKED_SEED_WEIGHT,
  MAX_LIKED_SEEDS,
  MAX_CURATED_LOOKUPS,
  REQUEST_SEED_WEIGHT,
  FIRST_SERIES_INDEX,
  LANE_HALF_LIFE_DAYS,
  MAX_READER_TITLES,
  MAX_SEED_MATCH_ATTEMPTS,
  MAX_SEEDS,
  MIN_LANE_RECENCY,
  RATED_ONE_AUTHOR_PENALTY,
} from './discover.constants';
import { bookLane, commonLane, laneFit, type LaneFit } from './pipeline/genre-lane';
import { inStartedSeries, isShowable, primarySeries } from './pipeline/pick-filter';
import {
  buildSections,
  collectPicks,
  comparePicks,
  scorePicks,
  type Candidate,
  type ScoreContext,
  type BuiltSection,
  type BuiltItem,
  type SeedWork,
  type Pick as DiscoverPick,
  type SeedList,
} from './pipeline/pick-scoring';
import {
  knownBooks,
  readingUnits,
  selectDislikedSeeds,
  selectSeeds,
  withinSeedCaps,
  type ReadingRow,
  type ReadingUnit,
  type Seed,
} from './pipeline/seed-selection';
import { recency } from './pipeline/seed-weight';
import { authorToken, sameWork, shownTitle, shownWorkKey, workKey, type WorkRef } from './pipeline/work-identity';
import { normalizeDiscoverAsin, type DiscoverTitle } from './providers/audible-similar.client';
import { addGoodreadsVotes } from './pipeline/goodreads-votes';
import { GoodreadsReviewsService } from './providers/goodreads-reviews.service';
import { GoodreadsSimilarService } from './providers/goodreads-similar.client';
import { DiscoverSourceError } from './providers/discover-source';
import { FeelService, type QueuedFeelBook } from './feel/feel.service';
import { laneRating, tasteRatingScale } from './pipeline/taste-rating';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';
import { selectPool, type PoolMember } from './pipeline/taste-pool';
import { selectAnchors, unitKey, type AnchorWork } from './pipeline/anchors';
import { likedFirst, ownFeelBooks, type OwnWork } from './pipeline/own-feel-books';
import { FEEL_POOL_NEAREST, feelSimilarity, median, type FeelAnchor, type FeelProfile } from './pipeline/feel';
import { addRelatedVotes, comparisonBooks, type RelatedBook } from './pipeline/related-votes';
import { indexWorksByAuthor, sharedListBooks, THREAD_VOTE_WEIGHT, worksByAuthor, type SharedList } from './pipeline/shared-lists';
import { RedditRowsService } from './threads/reddit-rows.service';
import { RedditThreadsService, type RedditThreadAnchor } from './threads/reddit-threads.service';
import { GoodreadsReaderListsService } from './providers/goodreads-reader-lists.service';
import { identityKeys, tierWork } from './tiers/tier-matching';
import { TierSuggestionsService } from './tiers/tier-suggestions.service';
import { WEB_LIST_MAX_AGE_MS, WEB_LISTS_SHOWN } from './web/web-lists.config';

type BuildDismissal = DismissedWork & { createdAt?: Date };
export type ItemWithSignalSeeds = BuiltItem & { signalSeeds?: SeedWork[] };

export type BuildResult =
  | { state: 'source_off' }
  | { state: 'needs_seeds' }
  | {
      state: 'ready';
      sections: BuiltSection[];
      picks: DiscoverPick[];
      seeds: { seed: Seed; matched: boolean }[];
      /** Books the reader disliked, whose similar titles lose score. */
      disliked?: { seed: Seed; matched: boolean }[];
      /** No seed brought a single suggestion, which says more about the source than about the reader. */
      noAnswers?: boolean;
      /** Built while switched off with no answers: a saved page made by taste gives way to this one, if it has rows. */
      replacesTastePage?: boolean;
      summary?: { weights: Partial<Record<DiscoverLane, number>>; events: LearnedEvent[]; fit?: TasteFit };
    };

export type SuggestionDropReason = 'known' | 'started series' | 'language' | 'adult or edition' | 'no first book';

interface BuildObserver {
  onRowsRead?(count: number): void;
  onSuggestion?(suggestion: DiscoverTitle, reason: SuggestionDropReason | null): void;
}

interface AudibleConfigReader {
  getConfig(): Promise<{ audible: { enabled: boolean; domain: string }; goodreads?: { enabled: boolean } }>;
}

interface BuildSkips {
  seeds: number;
  series: Set<string>;
  /** The last lookup found the source unavailable. */
  unavailable: boolean;
}

/**
 * Passes over a failed lookup, or throws again to stop the build. One ID can fail at the source every time it is asked
 * for, so a first such failure counts against that ID only. A second in a row means the source itself is down.
 */
function skipLookup(error: unknown, skipped: BuildSkips): void {
  if (!(error instanceof DiscoverSourceError)) throw error;
  const unavailable = error.scope === 'source';
  if (unavailable && (error.throttled || skipped.unavailable)) throw error;
  skipped.unavailable = unavailable;
}

/** Candidates queued for feel profiles per build: about the rows a page shows, and the next ones down. */
const MAX_FEEL_QUEUED_PICKS = 300;
/** First-volume lookups asked at once. */
const FIRST_BOOK_LOOKUPS = 4;

const STARTED = new Set<ReadingRow['status']>(['reading', 'rereading', 'read', 'skimmed']);

/** "More like" rows follow books the reader has opened: a like on a book never started is not enough to name it. */
export function startedAnchors(anchors: AnchorWork[], rows: ReadingRow[]): AnchorWork[] {
  const started = new Set(rows.filter(({ status }) => STARTED.has(status)).map(unitKey));
  return anchors.filter((anchor) => started.has(unitKey(anchor)));
}

function authorPenalties(rows: ReadingRow[], dismissed: DismissedWork[], liked: WorkRef[] = []): AuthorPenalty {
  const tokens = (works: WorkRef[]) => new Set(works.flatMap(({ authors }) => authors.map(authorToken).filter(Boolean)));
  const ratedOne = tokens(rows.filter(({ rating }) => rating !== null && rating <= 1));
  const allDismissed = tokens(dismissed);
  const likedAuthors = tokens(liked);
  return ({ authors }, turnedDown = allDismissed) => {
    const names = authors.map(authorToken);
    if (names.some((name) => ratedOne.has(name))) return RATED_ONE_AUTHOR_PENALTY;
    if (names.some((name) => turnedDown.has(name))) return DISMISSED_AUTHOR_PENALTY;
    return names.some((name) => likedAuthors.has(name)) ? LIKED_AUTHOR_BOOST : 1;
  };
}

@Injectable()
export class DiscoverBuilderService {
  private readonly logger = new Logger(DiscoverBuilderService.name);

  constructor(
    @Inject(DiscoverReadingRepository) private readonly reading: Pick<DiscoverReadingRepository, 'readingRows'>,
    @Inject(DiscoverTitlesService)
    private readonly titles: Pick<DiscoverTitlesService, 'matchSeed' | 'similarTo' | 'firstInSeries' | 'readerTitles'> &
      Partial<Pick<DiscoverTitlesService, 'matchTitle' | 'matchSeries'>>,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(AwardMentionsService) private readonly awards: { lookup(): Promise<(work: WorkRef) => DiscoverAwardMention[]> },
    @Optional()
    @Inject(ListStoreRepository)
    private readonly listStore?: Pick<ListStoreRepository, 'current'> & Partial<Pick<ListStoreRepository, 'webLists' | 'bookClubLists' | 'browse'>>,
    @Optional()
    @Inject(DiscoverLearningRepository)
    private readonly learning?: Pick<DiscoverLearningRepository, 'requests' | 'dismissals'>,
    @Optional() @Inject(GoodreadsSimilarService) private readonly goodreads?: Pick<GoodreadsSimilarService, 'forSeeds'>,
    @Optional()
    @Inject(FeelService)
    private readonly feel?: Pick<FeelService, 'profiles' | 'queue' | 'rankingEnabled' | 'ratings' | 'matching' | 'switchedOff'>,
    @Optional() @Inject(GoodreadsReaderListsService) private readonly readerLists?: Pick<GoodreadsReaderListsService, 'forSeeds'>,
    @Optional() @Inject(RedditThreadsService) private readonly threads?: Pick<RedditThreadsService, 'forAnchors'>,
    @Optional() @Inject(DiscoverOpinionsService) private readonly opinions?: Pick<DiscoverOpinionsService, 'forItems'>,
    @Optional() @Inject(UserService) private readonly users?: Pick<UserService, 'findByIdWithPermissions'>,
    @Optional() @Inject(DiscoverOwnershipService) private readonly ownership?: Pick<DiscoverOwnershipService, 'visibleWorks'>,
    @Optional() @Inject(TierSuggestionsService) private readonly tiers?: Pick<TierSuggestionsService, 'forReader'>,
    @Optional() @Inject(RedditRowsService) private readonly redditRows?: Pick<RedditRowsService, 'plan'>,
    @Optional() @Inject(GoodreadsReviewsService) private readonly goodreadsReviews?: Pick<GoodreadsReviewsService, 'warm'>,
    @Optional() @Inject(CriticPagesService) private readonly criticPages?: Pick<CriticPagesService, 'warm' | 'switches'>,
    @Optional() @Inject(ReaderTastesService) private readonly tastes?: Pick<ReaderTastesService, 'build'>,
    @Optional()
    @Inject(TastePicksService)
    private readonly tastePicks?: Pick<TastePicksService, 'begin' | 'seedPasses' | 'gather' | 'place' | 'finish' | 'reorderSaved'>,
  ) {}

  /** `liked` holds the reader's likes, newest first; the newest seed the build ahead of the library. */
  async build(
    userId: number,
    dismissed: BuildDismissal[],
    observer?: BuildObserver,
    now = new Date(),
    liked: LikedWork[] = [],
    useLately = true,
  ): Promise<BuildResult> {
    const { audible, goodreads } = await this.providerConfig.getConfig();
    if (!audible.enabled) return { state: 'source_off' };

    const startedAt = Date.now();
    const skipped: BuildSkips = { seeds: 0, series: new Set(), unavailable: false };
    this.logger.debug(`[discover.build] [start] userId=${userId} - picks build started`);
    try {
      const result = await this.buildEnabled(
        userId,
        dismissed,
        liked,
        audible.domain,
        skipped,
        observer,
        now,
        goodreads?.enabled !== false,
        useLately,
      );
      this.logger.debug(
        `[discover.build] [end] userId=${userId} durationMs=${Date.now() - startedAt} state=${result.state} skippedSeeds=${skipped.seeds} skippedSeries=${skipped.series.size} - picks build completed`,
      );
      return result;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = queryFailureReason(error) ?? (error instanceof Error && error.message ? error.message : 'Could not build picks');
      this.logger.warn(
        `[discover.build] [fail] userId=${userId} durationMs=${Date.now() - startedAt} skippedSeeds=${skipped.seeds} skippedSeries=${skipped.series.size} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - picks build failed`,
      );
      throw error;
    }
  }

  async reorderSaved(
    userId: number,
    sections: BuiltSection[],
    dismissed: BuildDismissal[],
    now: Date,
    progressAt: ReadonlyMap<number, Date>,
  ): Promise<BuiltSection[]> {
    if (!this.tastePicks) return sections;
    return this.tastePicks.reorderSaved(sections, () => this.reading.readingRows(userId), dismissed, now, progressAt);
  }

  private async buildEnabled(
    userId: number,
    dismissed: BuildDismissal[],
    liked: LikedWork[],
    domain: string,
    skipped: BuildSkips,
    observer: BuildObserver | undefined,
    now: Date,
    goodreadsEnabled: boolean,
    useLately: boolean,
    begun?: TasteBuild,
  ): Promise<BuildResult> {
    const rows = await this.reading.readingRows(userId);
    observer?.onRowsRead?.(rows.length);
    // "Not interested" is a dislike of that book, however it was rated, so it may not seed or name a row.
    const dismissedKeys = new Set(dismissed.map(workKey));
    const dismissedByAuthor = indexWorksByAuthor(dismissed);
    const tasteRows = rows.filter(
      (row) => !dismissedKeys.has(workKey(row)) && ![...worksByAuthor(row, dismissedByAuthor)].some((work) => sameWork(row, work)),
    );
    const tastePicks = this.tastePicks;
    const tasteBuild = begun ?? (await tastePicks?.begin(userId, tasteRows, tasteLikes(liked, rows), dismissed, now, rows, useLately));
    // The seeds, candidates and scores all follow the tastes by now, so only starting over gives the page as it is without them.
    const withoutTastes = (from: TasteBuild) => {
      Object.assign(skipped, { seeds: 0, series: new Set<string>(), unavailable: false } satisfies BuildSkips);
      return this.buildEnabled(userId, dismissed, liked, domain, skipped, observer, now, goodreadsEnabled, useLately, { ...from, by: null });
    };
    const units = readingUnits(tasteRows, now);
    const storedLists = (await this.listStore?.current(now)) ?? [];
    const curated = indexLists(storedLists);
    const known = knownBooks(rows);
    const byAuthor = indexWorksByAuthor(known.works);
    // Once the reader has the book, what they made of it replaces the like.
    const freshLikes = liked.filter((work) => ![...worksByAuthor(work, byAuthor)].some((own) => sameWork(work, own)));
    const cutoff = now.getTime() - DISCOVER_DISMISSAL_GRACE_PERIOD_MS;
    const olderDismissals = dismissed.filter(({ createdAt }) => !createdAt || createdAt.getTime() < cutoff);
    const hidden = dismissalFilter(olderDismissals);
    const requests = (await this.learning?.requests(userId, now)) ?? [];
    const eligible = selectSeeds(units);
    const requestSeeds: Seed[] = requests
      .filter(({ work }) => !hidden(work) && !known.works.some((own) => sameWork(work, own)))
      .map(({ work, at }, i) => ({
        ...work,
        unit: units.length + i,
        rank: eligible.length + i,
        weight: REQUEST_SEED_WEIGHT * recency(at, now),
        lukewarm: true,
      }));
    // A like is the reader asking for more like it, so its seeds are tried before the library's.
    const likedSeeds: Seed[] = freshLikes
      .filter((work) => !hidden(work))
      .slice(0, MAX_LIKED_SEEDS)
      .map(({ title, authors, seriesName, audibleId, createdAt }, i) => ({
        title,
        authors,
        seriesName,
        audibleId,
        unit: units.length + requestSeeds.length + i,
        rank: i,
        weight: LIKED_SEED_WEIGHT * recency(createdAt, now),
        // The reader has not read it, so no row may say "Because you read" it.
        lukewarm: true,
      }));
    eligible.push(...requestSeeds);
    eligible.unshift(...likedSeeds);
    const tiers = this.tiers;
    const tier =
      tiers && (await this.optionalBuildStep(userId, 'tiers.forReader', () => tiers.forReader(userId, tasteRows, freshLikes, dismissed, now)));
    if (!eligible.length && !curated.candidates.length && !tier?.suggestions.length) return { state: 'needs_seeds' };

    const lists: SeedList[] = [];
    const dislikedLists: SeedList[] = [];
    const seeds: { seed: Seed; matched: boolean }[] = [];
    const disliked: { seed: Seed; matched: boolean }[] = [];
    const startedSeriesAsins = new Set<string>();
    const languages = new Set<string>();
    let matchAttempts = 0;

    const suggestionsFor = async (
      candidate: Seed,
      accepts: (match: DiscoverTitle) => boolean,
    ): Promise<Omit<SeedList, 'seed'> | null | undefined> => {
      try {
        let match: DiscoverTitle | null = null;
        if (candidate.title.trim()) {
          matchAttempts++;
          match = await this.titles.matchSeed(candidate, domain);
        }
        if (!match) {
          skipped.unavailable = false;
          return null;
        }
        if ([...lists, ...dislikedLists].some((list) => list.match.asin === match.asin) || !accepts(match)) return undefined;

        const similar = await this.titles.similarTo(match.asin, domain);
        skipped.unavailable = false;
        const series = primarySeries(match);
        if (series?.asin && candidate.unit < units.length) startedSeriesAsins.add(series.asin);
        return { match, similar };
      } catch (error) {
        skipLookup(error, skipped);
        skipped.seeds++;
        return undefined;
      }
    };

    const tried = new Set<Seed>();
    const passes = (tasteBuild && tastePicks?.seedPasses(tasteBuild, eligible, lists)) ?? seedPasses(eligible);
    for (const { perSeries, order } of passes) {
      for (const candidate of order) {
        if (lists.length === MAX_SEEDS || matchAttempts === MAX_SEED_MATCH_ATTEMPTS) break;
        if (tried.has(candidate) || lists.filter(({ seed }) => seed.unit === candidate.unit).length >= perSeries) continue;
        if (!withinSeedCaps({ seed: candidate }, lists)) continue;

        tried.add(candidate);
        const found = await suggestionsFor(candidate, (match) => withinSeedCaps({ seed: candidate, match }, lists));
        if (found === null) seeds.push({ seed: candidate, matched: false });
        if (!found) continue;
        const seed = { ...candidate, rank: lists.length };
        seeds.push({ seed, matched: true });
        lists.push({ seed, ...found });
        if (found.match.language !== null) languages.add(languageSubtagOf(found.match.language) ?? found.match.language);
      }
    }
    for (const seed of lists.length ? selectDislikedSeeds(units) : []) {
      const found = await suggestionsFor(seed, () => true);
      if (found !== undefined) disliked.push({ seed, matched: found !== null });
      if (found) dislikedLists.push({ seed, ...found });
    }
    if (skipped.seeds * 2 > matchAttempts) {
      throw new DiscoverSourceError('Audible lookups failed for most attempted seeds', 'source');
    }

    const knownAsins = new Set(known.works.flatMap(({ audibleId }) => audibleId ?? []));
    const seriesTitles = new Map<string, DiscoverTitle>();
    const seriesDismissed = dismissalFilter(dismissed);
    const started = (title: DiscoverTitle) => inStartedSeries(title, known, startedSeriesAsins);
    const dropReason = (suggestion: DiscoverTitle, title: DiscoverTitle | undefined): SuggestionDropReason | null => {
      if (knownAsins.has(suggestion.asin) || (title && knownAsins.has(title.asin))) return 'known';
      if (
        hidden({ ...suggestion, seriesName: primarySeries(suggestion)?.name }) ||
        (title && hidden({ ...title, seriesName: primarySeries(title)?.name }))
      )
        return 'known';
      if (title?.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(title, work)))) return 'known';
      if (started(suggestion) || (title && title !== suggestion && started(title))) {
        if (
          started(suggestion) &&
          isShowable(suggestion, languages) &&
          !seriesDismissed({ ...suggestion, seriesName: primarySeries(suggestion)?.name }) &&
          !suggestion.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(suggestion, work)))
        )
          seriesTitles.set(suggestion.asin, suggestion);
        return 'started series';
      }
      const seriesAsin = primarySeries(suggestion)?.asin;
      if (!title || (seriesAsin && skipped.series.has(seriesAsin))) return 'no first book';
      if (title.language === null || !languages.has(languageSubtagOf(title.language) ?? title.language)) return 'language';
      if (!isShowable(title, languages)) return 'adult or edition';
      return null;
    };

    if (!languages.size || storedLists.length) languages.add('en');
    const firstBooks = await this.loadFirstBooks(lists, started, languages, domain, skipped);
    for (const { similar } of lists)
      for (const suggestion of similar) {
        if (started(suggestion)) dropReason(suggestion, suggestion);
      }
    const aliases: [WorkRef, Candidate][] = [];
    const candidates = collectPicks(
      lists,
      firstBooks,
      (title, suggestion) => {
        const reason = dropReason(suggestion, title);
        observer?.onSuggestion?.(suggestion, reason);
        return reason !== null;
      },
      observer?.onSuggestion && ((suggestion) => observer.onSuggestion?.(suggestion, dropReason(suggestion, undefined))),
      dislikedLists,
      goodreadsEnabled && this.goodreads ? (suggestion, candidate) => aliases.push([suggestion, candidate]) : undefined,
    );

    const {
      lanes,
      nonfictionFinished,
      titles: ownTitles,
    } = await this.readerLanes(userId, units, [...lists, ...dislikedLists], domain, now, curated.mentions);
    const authorPenalty = authorPenalties(rows, dismissed, liked);
    const context: ScoreContext = {
      lanes,
      nonfictionFinished,
      year: now.getUTCFullYear(),
      mentions: curated.mentions,
      awards: await this.awards.lookup(),
      authorPenalty,
    };
    const anchors = selectAnchors(tasteRows, freshLikes, now);
    const pool = selectPool(tasteRows, freshLikes, now, dismissed);
    const namedWithoutNumber = (title: DiscoverTitle, named?: () => boolean) =>
      !!tasteBuild?.by && title.series.every(({ index }) => index === null) && !!named?.();
    const offerable = (title: DiscoverTitle, named?: () => boolean) => {
      const series = primarySeries(title);
      if (started(title)) dropReason(title, title);
      return (
        (!title.series.length || series?.index === FIRST_SERIES_INDEX || !!series?.opens || namedWithoutNumber(title, named)) &&
        !dropReason(title, title)
      );
    };
    const listCandidates = curated.candidates.filter(({ title, item }) => offerable(title, () => !!item && sameWork(title, item)));
    const sourceIds = [...new Set([...seeds, ...disliked].flatMap(({ seed }) => (seed.goodreadsId ? [seed.goodreadsId] : [])))];
    const readers = goodreadsEnabled && sourceIds.length ? await this.goodreads?.forSeeds(sourceIds).catch(() => undefined) : undefined;
    if (readers?.size) {
      const addUnmatched = (selected: typeof seeds, target: SeedList[]) => {
        for (const { seed, matched } of selected) {
          if (matched || !seed.goodreadsId || !readers.get(seed.goodreadsId)?.length) continue;
          if (target.length === MAX_SEEDS || !withinSeedCaps({ seed }, target)) continue;
          const match = listTitle(unmatchedItem(seed, { kind: 'seeds', seedTitle: seed.title, otherSeedCount: 0 }));
          target.push({ seed: { ...seed, rank: target.length }, match, similar: [] });
        }
      };
      addUnmatched(seeds, lists);
      addUnmatched(disliked, dislikedLists);
      addGoodreadsVotes(candidates, listCandidates, aliases, lists, dislikedLists, readers, (title) => {
        const reason = dropReason(title, title);
        return reason !== 'known' && reason !== 'started series';
      });
    }
    const feel = this.feel;
    // Picking by taste scores all six parts, whatever ranking by feel is set to.
    const feelEnabled = feel && (!!tasteBuild?.by || (await this.optionalBuildStep(userId, 'feel.rankingEnabled', () => feel.rankingEnabled())));
    const anchorSeeds = new Map<FeelAnchor, SeedWork>();
    const loaded = new Set<string>();
    const profiles = new Map<string, FeelProfile>();
    const loadProfiles = async (works: WorkRef[]) => {
      const missing = works.filter((work) => {
        const key = workKey(work);
        if (loaded.has(key)) return false;
        loaded.add(key);
        return true;
      });
      if (feel && missing.length) {
        for (const [key, profile] of await feel.profiles(missing)) profiles.set(key, profile);
      }
    };
    const listAffinities = new Map<string, number>();
    if (feelEnabled) {
      await loadProfiles([
        ...pool,
        ...lists.map(({ seed }) => seed),
        ...candidates.map(({ title }) => title),
        ...listCandidates.map(({ title }) => title),
      ]);
      const feelAnchors = pool.flatMap((member) => {
        const profile = profiles.get(workKey(member));
        if (!profile) return [];
        const anchor = { profile, weight: member.verdict * member.weight, title: member.title };
        anchorSeeds.set(anchor, { title: member.title, authors: member.authors, audibleId: member.audibleId });
        return [anchor];
      });
      const feelContext = { anchors: feelAnchors, profile: (work: WorkRef) => profiles.get(workKey(work)) };
      context.feel = feelContext;
      const related: RelatedBook[] = [];
      const comparisons = comparisonBooks([...candidates, ...listCandidates], lists, feelContext.profile);
      for (const [candidate, vote] of comparisons.votes) candidate.votes.push(vote);
      related.push(...comparisons.related);
      const stored = await this.votingLists(userId, storedLists, now);
      related.push(...(await this.sharedLists(userId, lists, dislikedLists, stored, goodreadsEnabled, listAffinities)));
      related.push(...(await this.threadBooks(userId, anchors, lists, now)));
      addRelatedVotes(candidates, listCandidates, lists, related, (title) => {
        const reason = dropReason(title, title);
        return reason !== 'known' && reason !== 'started series';
      });
    }
    let finalCandidates = await this.mergeListCandidates(
      candidates,
      listCandidates,
      dislikedLists,
      context,
      domain,
      (title) => !dropReason(title, title),
      languages,
      observer,
      (title, item) => namedWithoutNumber(title, () => sameWork(title, item)),
    );
    if (tier?.suggestions.length) {
      const tierCandidates: Candidate[] = tier.suggestions.map(({ series, evidence }) => ({
        title: listTitle(unmatchedItem(tierWork(series), { kind: 'list', listTitle: '', otherListCount: 0 })),
        votes: [],
        against: [],
        needsMatch: true,
        tier: evidence,
      }));
      const resolved = await this.optionalBuildStep(userId, 'tiers.resolve', async () => {
        const found = await this.mergeListCandidates(
          [],
          tierCandidates,
          dislikedLists,
          context,
          domain,
          (title) => !dropReason(title, title),
          languages,
        );
        return tier.excludeOwned(
          found.map((candidate) => ({
            candidate,
            title: candidate.title.title,
            authors: candidate.title.authors,
            seriesName: primarySeries(candidate.title)?.name,
          })),
        );
      });
      for (const { candidate } of resolved ?? []) {
        const existing = finalCandidates.find(({ title }) => title.asin === candidate.title.asin || sameWork(title, candidate.title));
        if (!existing) finalCandidates.push(candidate);
        else if (!existing.tier || (candidate.tier && existing.tier.weight < candidate.tier.weight)) existing.tier = candidate.tier;
      }
    }
    if (tasteBuild && tastePicks) {
      const gathered = await tastePicks.gather(tasteBuild, finalCandidates, lists, dislikedLists, offerable, ownTitles.values());
      if (!gathered) return withoutTastes(tasteBuild);
      finalCandidates = gathered;
    }
    await loadProfiles(finalCandidates.map(({ title }) => title));
    if (context.feel) {
      [context.tasteRating, context.sentiment] = await Promise.all([
        this.tasteRating(pool, finalCandidates, context.feel.profile),
        this.sentiment(userId, finalCandidates),
      ]);
    }
    const scored = scorePicks(finalCandidates, context);
    const continuations = seriesCandidates(rows, lists, [...seriesTitles.values()]);
    const owner = continuations.length ? await this.users?.findByIdWithPermissions(userId) : null;
    const owned = owner
      ? await this.ownership?.visibleWorks(
          continuations.map(({ item }) => item),
          owner,
        )
      : undefined;
    const series = nextSeriesItems(continuations, owned ?? []);
    const moods = (work: WorkRef) => {
      const profile = profiles.get(workKey(work));
      return profile ? moodsOf(profile) : [];
    };
    const byTaste = tasteBuild && (await tastePicks?.place(tasteBuild, scored, { lists, lanes, moods, series, authorPenalty }));
    const todays = () => buildSections(scored, lists, lanes, now, nonfictionFinished, moods, series);
    if (tasteBuild?.by) {
      if (!byTaste) return withoutTastes(tasteBuild);
      // With much still unread the page by taste would be the thinner one.
      if (!fillsThePage(byTaste.sections, todays())) {
        this.logger.log(`[discover.taste_page] [end] userId=${userId} taste=false - too thin beside the page without tastes`);
        return withoutTastes(tasteBuild);
      }
    }
    const picks = byTaste?.picks ?? scored;

    const own = await this.queueFeel(likedFirst(anchors, pool), tasteRows, lists, byTaste?.queue ?? scored, goodreadsEnabled, !!byTaste);
    const redditRows = this.redditRows;
    if (redditRows) {
      await this.optionalBuildStep(userId, 'redditRows.plan', () =>
        redditRows.plan(userId, startedAnchors(anchors, rows), Object.fromEntries(lanes.weights)),
      );
    }

    // Judged on provider answers alone: stored lists always give candidates, so they must not hide an empty answer.
    const noAnswers = matchAttempts > 0 && !readers?.size && lists.every(({ similar }) => similar.length === 0);
    const summary = this.learning
      ? {
          weights: Object.fromEntries(lanes.weights),
          events: await this.learnedEvents(userId, rows, requests),
          fit: tasteFit(picks, listAffinities),
        }
      : undefined;
    const sections = byTaste?.sections ?? todays();
    if (context.feel) this.attachSignalSeeds(sections, scored, lists, anchorSeeds);
    await this.warmCriticPages(userId, own, sections, now);
    // After the other queueing, so the books tastes are made of come first in the queue.
    const tastes = this.tastes;
    if (tasteBuild) await this.optionalBuildStep(userId, 'tastePicks.finish', async () => tastePicks?.finish(tasteBuild, own));
    else if (tastes)
      await this.optionalBuildStep(userId, 'tastes.build', () => tastes.build(userId, tasteRows, tasteLikes(liked, rows), dismissed, now, own));
    const replaces = noAnswers && feel && !tasteBuild?.by ? { replacesTastePage: await feel.switchedOff() } : {};
    return { state: 'ready', sections, picks, seeds, disliked, noAnswers, ...replaces, summary };
  }

  private attachSignalSeeds(sections: BuiltSection[], picks: DiscoverPick[], lists: SeedList[], anchors: ReadonlyMap<FeelAnchor, SeedWork>): void {
    const byKey = new Map(picks.map((pick) => [`${shownWorkKey(pick.title)}:${normalizeDiscoverAsin(pick.title.asin) ?? ''}`, pick]));
    const matches = new Map(lists.map(({ seed, match }) => [seed.rank, match]));
    for (const { items } of sections) {
      for (const item of items as ItemWithSignalSeeds[]) {
        const signal = item.signals?.find((signal) => signal.kind === 'comparison' || signal.kind === 'shared_lists' || signal.kind === 'feel');
        const pick = byKey.get(`${item.workKey}:${normalizeDiscoverAsin(item.audibleId) ?? ''}`);
        if (!signal || !pick) continue;
        if (signal.kind === 'feel') {
          const anchor = pick.feelMatch?.anchor;
          const seed = anchor && anchors.get(anchor);
          if (seed) item.signalSeeds = [seed];
          continue;
        }
        const kind = signal.kind === 'comparison' ? 'comparison' : signal.from;
        // A display title can name more than one edition or work. Require visibility of every possible source.
        item.signalSeeds = pick.votes.flatMap(({ seed, kind: voteKind }) => {
          const match = matches.get(seed.rank);
          if (voteKind !== kind || shownTitle(match?.title ?? seed.title) !== signal.seedTitle) return [];
          return [{ title: seed.title, authors: seed.authors, audibleId: normalizeDiscoverAsin(match?.asin) ?? seed.audibleId }];
        });
      }
    }
  }

  private async optionalBuildStep<T>(userId: number, step: string, run: () => Promise<T>): Promise<T | undefined> {
    const startedAt = Date.now();
    try {
      return await run();
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = queryFailureReason(error) ?? (error instanceof Error ? error.message : 'Optional build step failed');
      this.logger.warn(
        `[discover.build] [fail] userId=${userId} step=${step} durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="${sanitizeLogValue(message)}" - optional build step failed`,
      );
      return undefined;
    }
  }

  /** Books readers agree on in "books like X" Reddit threads about the reader's anchors, from saved reads only. */
  private async threadBooks(userId: number, anchors: AnchorWork[], lists: SeedList[], now: Date): Promise<RelatedBook[]> {
    const threads = this.threads;
    const recentSince = now.getTime() - 30 * 24 * 60 * 60 * 1000;
    const targets = anchors
      .filter(({ weight }) => weight > 0)
      .map((anchor): RedditThreadAnchor => ({
        ...anchor,
        priority: !anchor.readingNow && anchor.activityAt >= recentSince ? 'recent' : 'favourite',
      }));
    const saved = threads && (await this.optionalBuildStep(userId, 'threads.forAnchors', () => threads.forAnchors(targets)));
    if (!saved?.size) return [];
    return anchors.flatMap((anchor) => {
      const seed = lists.find(({ seed, match }) => seed.weight > 0 && (sameWork(seed, anchor) || sameWork(match, anchor)))?.seed;
      if (!seed) return [];
      return (saved.get(workKey(anchor)) ?? []).map((book): RelatedBook => ({
        seed,
        work: { title: book.title, authors: [book.author] },
        kind: 'threads',
        weight: THREAD_VOTE_WEIGHT * seed.weight * (1 - Math.exp(-((book.evidence ?? book.threads) + (book.topScore >= 10 ? 1 : 0)) / 2)),
        count: book.threads,
      }));
    });
  }

  /** Saved lists somebody chose the books for. Trending only says a book is popular, so it is no sign of shared taste. */
  private async votingLists(userId: number, current: StoredList[], now: Date): Promise<SharedList[]> {
    const store = this.listStore;
    const [web, clubs] = await Promise.all([
      this.optionalBuildStep(userId, 'lists.webLists', async () => store?.webLists?.(new Date(now.getTime() - WEB_LIST_MAX_AGE_MS), WEB_LISTS_SHOWN)),
      this.optionalBuildStep(userId, 'lists.bookClubLists', async () => store?.bookClubLists?.(now)),
    ]);
    return [...current, ...(web ?? []), ...(clubs ?? [])]
      .filter(({ listId }) => listId !== HARDCOVER_TRENDING_ID)
      .map(({ listId, books }) => ({ id: listId, size: books.length, books }));
  }

  /** Books on the reader-made Goodreads lists that hold the reader's seeds, from saved lists only. */
  private async sharedLists(
    userId: number,
    lists: SeedList[],
    disliked: SeedList[],
    stored: SharedList[],
    goodreadsEnabled: boolean,
    affinities: Map<string, number>,
  ): Promise<RelatedBook[]> {
    const ids = [...new Set(lists.flatMap(({ seed }) => (seed.weight > 0 && seed.goodreadsId ? [seed.goodreadsId] : [])))];
    const readerLists = this.readerLists;
    const saved =
      goodreadsEnabled && ids.length && readerLists
        ? await this.optionalBuildStep(userId, 'readerLists.forSeeds', () => readerLists.forSeeds(ids))
        : undefined;
    const bySeed = new Map<number, SharedList[]>();
    for (const { seed } of lists) {
      const found = seed.goodreadsId ? saved?.get(seed.goodreadsId) : undefined;
      if (found?.length) bySeed.set(seed.rank, found);
    }
    return sharedListBooks(lists, disliked, bySeed, stored, affinities);
  }

  /** Saved Audible star shares and critic leans: one cache read, no request to any source. */
  private async sentiment(userId: number, candidates: Candidate[]): Promise<ScoreContext['sentiment']> {
    const opinions = this.opinions;
    if (!opinions) return undefined;
    const items = candidates.map(({ title }) => ({
      workKey: shownWorkKey(title),
      title: shownTitle(title.title),
      authors: title.authors,
      audibleId: normalizeDiscoverAsin(title.asin),
    }));
    const found = await this.optionalBuildStep(userId, 'opinions.forItems', () => opinions.forItems(items));
    return (title) => found?.get(shownWorkKey(title));
  }

  private async tasteRating(
    pool: PoolMember[],
    candidates: Candidate[],
    profileOf: (work: WorkRef) => FeelProfile | undefined,
  ): Promise<ScoreContext['tasteRating']> {
    if (!this.feel) return undefined;
    const ratings = await this.feel.ratings([...pool, ...candidates.map(({ title }) => title)]);
    const rated = pool.flatMap((member) => {
      const found = ratings.get(workKey(member));
      return found ? [{ member, rating: found.rating, count: found.count, profile: profileOf(member) }] : [];
    });
    const scale = tasteRatingScale(
      rated.map(({ member, rating, count }) => ({ rating, verdict: member.verdict, weight: member.weight * Math.min(1, count / 20) })),
    );
    if (!scale) return undefined;
    const liked = rated.filter(({ member }) => member.verdict > 0);
    const poolMedian = median(liked.map(({ rating }) => rating)) ?? 0;
    const neighbours = (work: WorkRef) => {
      const profile = profileOf(work);
      if (!profile) return [];
      return liked
        .flatMap(({ rating, profile: other }) => {
          const similarity = feelSimilarity(profile, other);
          return similarity === null ? [] : [{ similarity, rating }];
        })
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, FEEL_POOL_NEAREST)
        .map(({ rating }) => rating);
    };
    return (work) => {
      const found = ratings.get(workKey(work));
      return found ? { part: scale(laneRating(found.rating, neighbours(work), poolMedian)), count: found.count, rating: found.rating } : undefined;
    };
  }

  /** Critic pages are fetched in the background: the reader's own books, then Highly recommended, then the personal rows. */
  private async warmCriticPages(userId: number, own: QueuedFeelBook[], sections: BuiltSection[], now: Date): Promise<void> {
    const { criticPages, feel, listStore } = this;
    if (!criticPages || !feel) return;
    const on = await this.optionalBuildStep(userId, 'critics.switches', () => criticPages.switches());
    if (!on?.kirkus && !on?.bookmarks) return;
    const recommended = await this.optionalBuildStep(userId, 'critics.highlyRecommended', async () => {
      const lists = await listStore?.browse?.(now);
      return lists ? highlyRecommended(lists, (await this.awards.lookup()) as MentionLookup).items : [];
    });
    const shown = [...(recommended ?? []), ...sections.flatMap(({ items }) => items)];
    const mark = (await feel.matching()) ? { queuedWhileOn: true as const } : {};
    const others = shown.map(({ title, authors, audibleId }): QueuedFeelBook => ({
      title,
      authors,
      description: null,
      genres: [],
      audibleId,
      ...mark,
    }));
    criticPages.warm([...own, ...others], async (book) => {
      await feel.queue([book]);
    });
  }

  /**
   * Queues books for feel profiles on every build, ranking on or off, so the profiles are there when it is turned on:
   * the reader's anchors and seeds first, then the best-scored candidates, or as given while picks are made by taste.
   * Goodreads reviews of the own books are then fetched in the background. Gives back the own books.
   */
  private async queueFeel(
    works: OwnWork[],
    rows: ReadingRow[],
    lists: SeedList[],
    picks: DiscoverPick[],
    goodreadsEnabled: boolean,
    byTaste: boolean,
  ): Promise<QueuedFeelBook[]> {
    const feel = this.feel;
    if (!feel) return [];
    const matches = new Map(lists.map(({ seed, match }) => [workKey(seed), match]));
    const matching = await feel.matching();
    // Marked so that what was queued while matching, or is handed back by a reviews fill, is not read while off.
    const mark = matching ? { queuedWhileOn: true as const } : {};
    // While off an own book is read from what Audible says of it alone, so the library's rows are left out.
    const own = ownFeelBooks([...works, ...lists.map(({ seed }) => seed)], matching ? rows : [], matches).map((book) => ({ ...book, ...mark }));
    // Picks made by taste come in the order they need a record.
    const best = (byTaste ? picks : [...picks].sort(comparePicks)).slice(0, MAX_FEEL_QUEUED_PICKS);
    const others = best.map(({ title }): QueuedFeelBook => ({
      title: title.title,
      authors: title.authors,
      description: title.description,
      genres: [...new Set(title.genres.flat())],
      audibleId: normalizeDiscoverAsin(title.asin),
      ...(byTaste ? { candidate: true as const } : {}),
      ...mark,
    }));
    await feel.queue([...own, ...others]);
    if (goodreadsEnabled && this.goodreadsReviews && matching) {
      this.goodreadsReviews.warm(own, async (book) => {
        await feel.queue([book]);
      });
    }
    return own;
  }

  private async learnedEvents(
    userId: number,
    rows: ReadingRow[],
    requests: Awaited<ReturnType<DiscoverLearningRepository['requests']>>,
  ): Promise<LearnedEvent[]> {
    const events = await this.learning!.dismissals(userId);
    for (const { work, at } of requests) events.push({ ...work, at, kind: 'requested' });
    for (const row of rows) {
      const { title, authors, audibleId, bookId, finishedAt, ratedAt, rating, status } = row;
      const work = { title, authors, audibleId, bookId };
      if (finishedAt && (status === 'read' || status === 'rereading')) events.push({ ...work, at: finishedAt, kind: 'finished' });
      if (ratedAt && rating !== null) events.push({ ...work, at: ratedAt, kind: 'rated', rating });
    }
    return events
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, 5)
      .map(({ kind, title, authors, audibleId, bookId, rating }) => ({ kind, title, authors, audibleId, bookId, rating }));
  }

  private async mergeListCandidates(
    existing: Candidate[],
    list: Candidate[],
    disliked: SeedList[],
    context: ScoreContext,
    domain: string,
    allowed: (title: DiscoverTitle) => boolean,
    languages: ReadonlySet<string>,
    observer?: BuildObserver,
    mayStandAlone?: (title: DiscoverTitle, named: BuiltItem) => boolean,
  ): Promise<Candidate[]> {
    if (!list.length) return existing;
    const byAuthor = new Map<string, Candidate[]>();
    const byAsin = new Map<string, Candidate>();
    const index = (candidate: Candidate) => {
      byAsin.set(candidate.title.asin, candidate);
      for (const author of new Set(candidate.title.authors.map(authorToken).filter(Boolean))) {
        const entries = byAuthor.get(author) ?? [];
        entries.push(candidate);
        byAuthor.set(author, entries);
      }
    };
    const find = (title: DiscoverTitle) =>
      byAsin.get(title.asin) ??
      title.authors.map((author) => byAuthor.get(authorToken(author))?.find((candidate) => sameWork(candidate.title, title))).find(Boolean);
    existing.forEach(index);
    const provisional = scorePicks([...existing, ...list.filter(({ title }) => !find(title))], context).sort(comparePicks);
    const todo = provisional.slice(0, MAX_CURATED_LOOKUPS);
    const matchedIds = todo.flatMap(({ item }) => (item && !('catalog' in item) ? (item.audibleId ?? []) : []));
    const cached = matchedIds.length
      ? await this.titles.readerTitles(matchedIds, domain).catch(() => new Map<string, DiscoverTitle>())
      : new Map<string, DiscoverTitle>();
    const output = [...existing];
    let sourceAvailable = true;
    for (const [i, candidate] of provisional.entries()) {
      const { item, title, needsMatch } = candidate;
      if (!item && !needsMatch) continue;
      let resolved = item && 'catalog' in item ? title : cached.get(title.asin);
      if (!resolved && sourceAvailable && i < MAX_CURATED_LOOKUPS) {
        try {
          const work = item ?? { title: title.title, authors: title.authors, audibleId: null, seriesName: primarySeries(title)?.name ?? null };
          const match =
            candidate.tier && this.titles.matchSeries
              ? this.titles.matchSeries(work, domain)
              : this.titles.matchTitle
                ? this.titles.matchTitle(work, domain)
                : this.titles.matchSeed({ ...work, unit: -1, rank: i, weight: 0, lukewarm: true }, domain);
          resolved = (await match) ?? undefined;
          if (candidate.tier && resolved) {
            const original = new Set(identityKeys(title));
            if (!identityKeys({ ...resolved, seriesName: primarySeries(resolved)?.name }).some((key) => original.has(key))) resolved = undefined;
          }
          if (needsMatch && resolved && isShowable(resolved, languages) && allowed(resolved)) {
            const series = primarySeries(resolved);
            if (series?.asin && series.index !== FIRST_SERIES_INDEX) {
              const first = (await this.titles.firstInSeries(series.asin, domain))
                .filter((book) => isShowable(book, languages) && allowed(book))
                .sort((a, b) => b.ratingCount - a.ratingCount)[0];
              resolved = first ?? resolved;
            }
          }
        } catch (error) {
          if (!(error instanceof DiscoverSourceError) && !needsMatch) throw error;
          if (error instanceof DiscoverSourceError && error.scope === 'source') sourceAvailable = false;
          resolved = undefined;
        }
      }
      if (
        resolved &&
        (!isShowable(resolved, languages) ||
          !allowed(resolved) ||
          (resolved.series.length > 0 &&
            primarySeries(resolved)?.index !== FIRST_SERIES_INDEX &&
            !primarySeries(resolved)?.opens &&
            !(item && mayStandAlone?.(resolved, item))))
      )
        continue;
      if (needsMatch && !resolved) continue;
      const picked = resolved ?? title;
      const duplicate = find(picked);
      if (duplicate) {
        if (candidate.tier && (!duplicate.tier || candidate.tier.weight > duplicate.tier.weight)) duplicate.tier = candidate.tier;
        duplicate.votes.push(...candidate.votes);
        duplicate.against.push(...candidate.against);
        continue;
      }
      if (needsMatch) observer?.onSuggestion?.(picked, null);
      const against = disliked.flatMap(({ seed, similar }) =>
        similar.flatMap((book, position) => (picked.asin === book.asin || sameWork(picked, book) ? [{ seed, position }] : [])),
      );
      const added = { ...candidate, title: picked, against: [...candidate.against, ...against] };
      output.push(added);
      index(added);
    }
    return output;
  }

  /** Weighs each genre by the reading in it. A book Audible says nothing about is left out of the weights, never a reason to fail. */
  private async readerLanes(
    userId: number,
    units: ReadingUnit[],
    matched: SeedList[],
    domain: string,
    now: Date,
    mentions: NonNullable<ScoreContext['mentions']>,
  ): Promise<{ lanes: LaneFit; nonfictionFinished: number; titles: Map<string, DiscoverTitle> }> {
    const finished = [...units.entries()].filter(([, unit]) => unit.finished > 0);
    const works = finished.flatMap(([, unit]) => unit.works.filter((work) => work.finished));
    const asins = [
      ...new Set(
        works.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)).flatMap(({ audibleId }) => normalizeDiscoverAsin(audibleId) ?? []),
      ),
    ].slice(0, MAX_READER_TITLES);

    const startedAt = Date.now();
    let titles = new Map<string, DiscoverTitle>();
    try {
      titles = await this.titles.readerTitles(asins, domain);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.reader_titles] [fail] userId=${userId} durationMs=${Date.now() - startedAt} titles=${asins.length} errorClass=${sanitizeLogValue(errorClass)} error="Could not read the genres of finished books" - picks built without them`,
      );
    }

    let nonfictionFinished = 0;
    const lanes = laneFit(
      finished.map(([index, unit]) => {
        const own = unit.works
          .filter((work) => work.finished)
          .map((work) => {
            const title = titles.get(normalizeDiscoverAsin(work.audibleId) ?? '');
            const series = work.seriesName ? [{ asin: null, name: work.seriesName, index: null }] : [];
            const lane = bookLane(
              title ?? { title: work.title, subtitle: null, series, description: null, genres: [] },
              mentions(work).map(({ lane }) => lane),
            );
            if (lane === 'nonfiction') nonfictionFinished++;
            return lane;
          });
        const seeds = matched.filter(({ seed }) => seed.unit === index).map(({ match }) => bookLane(match));
        // LitRPG belongs to a whole series, while lists and Audible's categories name only some of its books.
        const lane = own.includes('litrpg') || seeds.includes('litrpg') ? 'litrpg' : (commonLane(own) ?? commonLane(seeds));
        return { lane, weight: unit.weight * recency(unit.at, now, LANE_HALF_LIFE_DAYS, MIN_LANE_RECENCY) };
      }),
    );
    return { lanes, nonfictionFinished, titles };
  }

  private async loadFirstBooks(
    lists: SeedList[],
    started: (title: DiscoverTitle) => boolean,
    languages: ReadonlySet<string>,
    domain: string,
    skipped: BuildSkips,
  ): Promise<Map<string, DiscoverTitle>> {
    const directlyOffered = new Map<string, DiscoverTitle>();
    const positiveNeedsLookup = new Set<string>();
    for (const { similar } of lists) {
      for (const title of similar) {
        const series = primarySeries(title);
        if (!series?.asin || started(title)) continue;
        if (series.index !== FIRST_SERIES_INDEX || title.placeholder) positiveNeedsLookup.add(series.asin);
        else if (isShowable(title, languages)) directlyOffered.set(series.asin, title);
      }
    }
    const firstBooks = new Map([...directlyOffered].filter(([asin]) => !positiveNeedsLookup.has(asin)));
    for (const asins of chunk([...positiveNeedsLookup], FIRST_BOOK_LOOKUPS)) {
      // Asked together, judged in order, so a source that stops answering still ends the build at the next group.
      const answers = await Promise.allSettled(asins.map((asin) => this.titles.firstInSeries(asin, domain)));
      for (const [index, answer] of answers.entries()) {
        const asin = asins[index];
        if (answer.status === 'rejected') {
          skipLookup(answer.reason, skipped);
          skipped.series.add(asin);
          continue;
        }
        skipped.unavailable = false;
        const first = answer.value.filter((title) => isShowable(title, languages)).sort((a, b) => b.ratingCount - a.ratingCount)[0];
        if (first) firstBooks.set(asin, first);
      }
    }
    return firstBooks;
  }
}
