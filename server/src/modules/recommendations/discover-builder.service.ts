import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { languageSubtagOf, type DiscoverAwardMention, type DiscoverLane } from '@bookorbit/types';

import { queryFailureReason } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ProviderConfigService } from '../metadata-preferences/provider-config.service';
import { AwardMentionsService } from './awards/award-mentions.service';
import { DiscoverLearningRepository, type LearnedEvent } from './discover-learning.repository';
import { ListStoreRepository } from './lists/list-store.repository';
import { unmatchedItem } from './awards/award-matcher.service';
import { indexLists, listTitle } from './lists/list-ranking';
import { dismissalFilter, type DismissedWork } from './pipeline/dismissed-work';
import type { LikedWork } from './pipeline/liked-work';
import { DiscoverReadingRepository } from './discover-reading.repository';
import { DiscoverTitlesService } from './discover-titles.service';
import {
  DISMISSED_AUTHOR_PENALTY,
  LIKED_AUTHOR_BOOST,
  LIKED_SEED_WEIGHT,
  MAX_CURATED_LOOKUPS,
  REQUEST_SEED_WEIGHT,
  FIRST_SERIES_INDEX,
  LANE_HALF_LIFE_DAYS,
  MAX_READER_TITLES,
  MAX_SEED_MATCH_ATTEMPTS,
  MAX_SEEDS,
  MAX_SEEDS_PER_SERIES,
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
import { authorToken, sameWork, shownWorkKey, type WorkRef } from './pipeline/work-identity';
import { normalizeDiscoverAsin, type DiscoverTitle } from './providers/audible-similar.client';
import { addGoodreadsVotes } from './pipeline/goodreads-votes';
import { GoodreadsSimilarService } from './providers/goodreads-similar.client';
import { DiscoverSourceError } from './providers/discover-source';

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
      summary?: { weights: Partial<Record<DiscoverLane, number>>; events: LearnedEvent[] };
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

function authorPenalties(rows: ReadingRow[], dismissed: DismissedWork[], liked: WorkRef[] = []): (title: DiscoverTitle) => number {
  const tokens = (works: WorkRef[]) => new Set(works.flatMap(({ authors }) => authors.map(authorToken).filter(Boolean)));
  const ratedOne = tokens(rows.filter(({ rating }) => rating !== null && rating <= 1));
  const turnedDown = tokens(dismissed);
  const likedAuthors = tokens(liked);
  return ({ authors }) => {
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
      Partial<Pick<DiscoverTitlesService, 'matchTitle'>>,
    @Inject(ProviderConfigService) private readonly providerConfig: AudibleConfigReader,
    @Inject(AwardMentionsService) private readonly awards: { lookup(): Promise<(work: WorkRef) => DiscoverAwardMention[]> },
    @Optional() @Inject(ListStoreRepository) private readonly listStore?: Pick<ListStoreRepository, 'current'>,
    @Optional()
    @Inject(DiscoverLearningRepository)
    private readonly learning?: Pick<DiscoverLearningRepository, 'exposures' | 'requests' | 'dismissals'>,
    @Optional() @Inject(GoodreadsSimilarService) private readonly goodreads?: Pick<GoodreadsSimilarService, 'forSeeds'>,
  ) {}

  /** `liked` holds the reader's most recent likes, newest first; each seeds the build ahead of the library. */
  async build(userId: number, dismissed: DismissedWork[], observer?: BuildObserver, now = new Date(), liked: LikedWork[] = []): Promise<BuildResult> {
    const { audible, goodreads } = await this.providerConfig.getConfig();
    if (!audible.enabled) return { state: 'source_off' };

    const startedAt = Date.now();
    const skipped: BuildSkips = { seeds: 0, series: new Set(), unavailable: false };
    this.logger.debug(`[discover.build] [start] userId=${userId} - picks build started`);
    try {
      const result = await this.buildEnabled(userId, dismissed, liked, audible.domain, skipped, observer, now, goodreads?.enabled !== false);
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

  private async buildEnabled(
    userId: number,
    dismissed: DismissedWork[],
    liked: LikedWork[],
    domain: string,
    skipped: BuildSkips,
    observer: BuildObserver | undefined,
    now: Date,
    goodreadsEnabled: boolean,
  ): Promise<BuildResult> {
    const rows = await this.reading.readingRows(userId);
    observer?.onRowsRead?.(rows.length);
    const units = readingUnits(rows, now);
    const storedLists = (await this.listStore?.current(now)) ?? [];
    const curated = indexLists(storedLists);
    const known = knownBooks(rows);
    const hidden = dismissalFilter(dismissed);
    const requests = (await this.learning?.requests(userId, now)) ?? [];
    const exposure = await this.learning?.exposures(userId, now);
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
    const likedSeeds: Seed[] = liked
      .filter((work) => !hidden(work) && !known.works.some((own) => sameWork(work, own)))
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
    if (!eligible.length && !curated.candidates.length) return { state: 'needs_seeds' };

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

    // Every series gets its first seed before any gets a second, so the seeds cover as much of the reading as they can.
    const tried = new Set<Seed>();
    for (let turn = 1; turn <= MAX_SEEDS_PER_SERIES; turn++) {
      for (const candidate of eligible) {
        if (lists.length === MAX_SEEDS || matchAttempts === MAX_SEED_MATCH_ATTEMPTS) break;
        if (tried.has(candidate) || lists.filter(({ seed }) => seed.unit === candidate.unit).length >= turn) continue;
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
    const byAuthor = indexKnownWorks(known.works);
    const started = (title: DiscoverTitle) => inStartedSeries(title, known, startedSeriesAsins);
    const dropReason = (suggestion: DiscoverTitle, title: DiscoverTitle | undefined): SuggestionDropReason | null => {
      if (knownAsins.has(suggestion.asin) || (title && knownAsins.has(title.asin))) return 'known';
      if (
        hidden({ ...suggestion, seriesName: primarySeries(suggestion)?.name }) ||
        (title && hidden({ ...title, seriesName: primarySeries(title)?.name }))
      )
        return 'known';
      if (title?.authors.some((author) => byAuthor.get(authorToken(author))?.some((work) => sameWork(title, work)))) return 'known';
      if (started(suggestion) || (title && title !== suggestion && started(title))) return 'started series';
      const seriesAsin = primarySeries(suggestion)?.asin;
      if (!title || (seriesAsin && skipped.series.has(seriesAsin))) return 'no first book';
      if (title.language === null || !languages.has(languageSubtagOf(title.language) ?? title.language)) return 'language';
      if (!isShowable(title, languages)) return 'adult or edition';
      return null;
    };

    if (!languages.size || storedLists.length) languages.add('en');
    const firstBooks = await this.loadFirstBooks(lists, started, languages, domain, skipped);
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

    const { lanes, nonfictionFinished } = await this.readerLanes(userId, units, [...lists, ...dislikedLists], domain, now, curated.mentions);
    const context: ScoreContext = {
      lanes,
      nonfictionFinished,
      year: now.getUTCFullYear(),
      mentions: curated.mentions,
      awards: await this.awards.lookup(),
      authorPenalty: authorPenalties(rows, dismissed, liked),
      exposure: exposure && ((title) => exposure(shownWorkKey(title))),
    };
    const listCandidates = curated.candidates.filter(({ title }) => {
      const series = primarySeries(title);
      return (!title.series.length || series?.index === FIRST_SERIES_INDEX || series?.opens) && !dropReason(title, title);
    });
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
    const picks = scorePicks(
      await this.mergeListCandidates(
        candidates,
        listCandidates,
        dislikedLists,
        context,
        domain,
        (title) => !dropReason(title, title),
        languages,
        observer,
      ),
      context,
    ).filter(({ title }) => !exposure || exposure(shownWorkKey(title)) > 0);

    // Judged on provider answers alone: stored lists always give candidates, so they must not hide an empty answer.
    const noAnswers = matchAttempts > 0 && !readers?.size && lists.every(({ similar }) => similar.length === 0);
    const summary = this.learning
      ? {
          weights: Object.fromEntries(lanes.weights),
          events: await this.learnedEvents(userId, rows, requests),
        }
      : undefined;
    return { state: 'ready', sections: buildSections(picks, lists, lanes, now, nonfictionFinished), picks, seeds, disliked, noAnswers, summary };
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
          resolved =
            (await (this.titles.matchTitle
              ? this.titles.matchTitle(work, domain)
              : this.titles.matchSeed({ ...work, unit: -1, rank: i, weight: 0, lukewarm: true }, domain))) ?? undefined;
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
          (resolved.series.length > 0 && primarySeries(resolved)?.index !== FIRST_SERIES_INDEX && !primarySeries(resolved)?.opens))
      )
        continue;
      if (needsMatch && !resolved) continue;
      const picked = resolved ?? title;
      const duplicate = find(picked);
      if (duplicate) {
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
  ): Promise<{ lanes: LaneFit; nonfictionFinished: number }> {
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
    return { lanes, nonfictionFinished };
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
    for (const asin of positiveNeedsLookup) {
      try {
        const titles = await this.titles.firstInSeries(asin, domain);
        skipped.unavailable = false;
        const first = titles.filter((title) => isShowable(title, languages)).sort((a, b) => b.ratingCount - a.ratingCount)[0];
        if (first) firstBooks.set(asin, first);
      } catch (error) {
        skipLookup(error, skipped);
        skipped.series.add(asin);
      }
    }
    return firstBooks;
  }
}
