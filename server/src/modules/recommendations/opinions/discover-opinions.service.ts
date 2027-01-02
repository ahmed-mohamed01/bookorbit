import type { DiscoverItem, DiscoverItemSentiment, DiscoverOpinionsResponse, DiscoverTone } from '@bookorbit/types';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../../common/types/request-user';
import { amazonOrigin, normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { isAiError, type AiSlotChoice } from '../../ai/ai-client.types';
import type { AiSettingsSnapshot } from '../../ai/ai-settings.service';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { CriticPagesService, type CriticOpenStatus } from '../critics/critic-pages.service';
import { withoutRepeatedQuotes } from '../critics/critic-site';
import type { DiscoverCacheKind } from '../discover-cache';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { aiReviews } from '../feel/reader-reviews';
import { GuardianClient } from '../lists/guardian.client';
import { redditThreads } from '../reviews/reddit-view';
import { RedditBookReviewsService } from '../threads/reddit-book-reviews.service';
import { GoodreadsReviewsService } from '../providers/goodreads-reviews.service';
import { HardcoverOpenService } from '../reviews/hardcover-open.service';
import { SavedReviewsService, type SavedBookReviews } from '../reviews/saved-reviews.service';
import { shownText } from '../reviews/shown-text';
import { AudibleOpinionsService } from './audible-opinions.service';
import { guardianOpinions, withoutPassingMentions } from './guardian-opinions';
import { guardianReviewQuery } from './guardian-query';
import { NprWriteupsService } from './npr-writeups.service';
import { awaitsIdCheck, opinionBook, type AudibleOpinions, type GuardianOpinion, type OpinionBook, type OpinionSources } from './opinion-sources';
import { criticLean, itemSentiment, readersWithCounts, toneCounts, type SavedSentiment } from './opinion-sentiment';
import { OpinionsSummaryService, type OpinionsSummary, type SavedOpinionsSummary } from './opinions-summary.service';
import { NO_SITE_TEXT, textKinds, type SiteText, type TextKind } from './summary-sample';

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

/** Where one book's summary is kept: by its reviews, and as the book's latest. */
interface SummaryPlace {
  key: string;
  latestKey: string;
}

/** What a summary is made from. */
interface SummaryMaterial {
  book: OpinionBook;
  sources: OpinionSources;
  site: SiteText;
  kinds: TextKind[];
}

type RewriteReason = 'sources' | 'tones' | 'version' | 'new_source';

interface LoadedSources {
  sources: OpinionSources;
  /** True when the Guardian was asked for this load. */
  guardianAsked: boolean;
  /** Set when a saved answer was due from Audible alone, and Audible was asked. */
  audibleOnly?: true;
}

interface SourceScope {
  region: string;
  domain: string;
  audibleEnabled: boolean;
}

/** What one warm-up of a book did, for the job's daily caps. */
export interface OpinionWarmResult {
  guardianAsked: boolean;
  audibleOnly?: true;
  summaryCalled: boolean;
  summaryState: DiscoverOpinionsResponse['summaryState'];
}

/** What the warm-up job needs to know about a saved book. */
export interface OpinionSavedState {
  sourcesDue: boolean;
  /** The sources are due, among others or only, for an Audible answer that awaits its ID check. */
  idCheckDue?: true;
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
/** As saved, each review was cut to this length already. */
const MAX_SITE_REVIEW_CHARACTERS = 4_000;
/** The review lists of saved sources: whether a book is due needs none of them, and they make up most of its size. */
const SOURCE_LISTS = [['audible', 'reviews'], ['audible', 'helpful'], ['audible', 'critical'], ['critics']] as const;
const FIRST_LISTENER_REVIEWS = [
  ['audible', 'helpful', '0'],
  ['audible', 'critical', '0'],
  ['audible', 'reviews', '0'],
] as const;

/** True for a saved answer that is still usable: one saved before reader reviews existed is looked up again. */
function usable(cached: OpinionSources | undefined): cached is OpinionSources {
  return !!cached && (!cached.audible || Array.isArray(cached.audible.reviews));
}

/** True when a saved answer is past its refresh age or in an older shape. */
function due(cached: OpinionSources, now: number): boolean {
  return cached.version !== SOURCES_VERSION || cached.savedAt === undefined || now - cached.savedAt >= OPINION_SOURCES_REFRESH_MS;
}

/** An ID the store does not sell was saved with a rating it invents, of a single listener: it is not shown. */
function withoutInventedRating(book: OpinionBook, cached: OpinionSources): OpinionSources {
  if (!awaitsIdCheck(book, cached.audible) || cached.audible.rating?.count !== 1) return cached;
  return { ...cached, audible: { ...cached.audible, rating: null, readers: null } };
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

function summaryResult({ points, audibleReviews, criticReviews, sources }: SavedOpinionsSummary): SummaryResult {
  const summary: OpinionsSummary = { points, audibleReviews, criticReviews, ...(sources ? { sources } : {}) };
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

/**
 * Why a saved summary of these same reviews is written again. For a reader: it was made before every source was read, or a kind of
 * source has text that no summary of this book has read yet, so at most once a kind and never for one more review or comment. The
 * server leaves both alone, or the warm-up would write every saved summary again.
 */
function rewriteReason(summary: SavedOpinionsSummary, kinds: TextKind[], charge: SummaryCharge): RewriteReason | null {
  if (charge === 'server') return toneless(summary) ? 'tones' : null;
  if (!hasUnreadSource(summary, kinds)) return null;
  return summary.read ? 'new_source' : 'version';
}

/** Whether a source has text that this summary may not have read. A summary from before every source was read may have missed any. */
function hasUnreadSource({ read }: SavedOpinionsSummary, kinds: TextKind[]): boolean {
  return !read || kinds.some((kind) => !read.includes(kind));
}

function amazonSummaries(saved: SavedBookReviews['amazonSummary']): Pick<DiscoverOpinionsResponse, 'siteSummaries'> {
  const text = saved && shownText(saved.text, MAX_SITE_REVIEW_CHARACTERS);
  return text ? { siteSummaries: [{ source: 'amazon', text, url: amazonPage(saved.url) }] } : {};
}

function amazonPage(address: string): string | null {
  const url = URL.parse(address);
  // `amazonOrigin` gives amazon.com for a domain it does not know, so the origins then differ.
  return url && amazonOrigin(url.hostname.replace(/^www\./, '')) === url.origin ? url.href : null;
}

function siteFields(
  saved: SavedBookReviews,
  summary: SavedOpinionsSummary | undefined,
): Pick<DiscoverOpinionsResponse, 'siteReviews' | 'siteRatings' | 'siteSummaries' | 'reddit'> {
  const reviews = (source: 'hardcover' | 'goodreads') =>
    saved[source].map(({ id, text, rating, likes }) => ({ source, id, body: shownText(text, MAX_SITE_REVIEW_CHARACTERS), rating, likes }));
  return {
    siteReviews: [...reviews('hardcover'), ...reviews('goodreads')],
    siteRatings: saved.siteRatings,
    ...amazonSummaries(saved.amazonSummary),
    reddit:
      saved.comments.length || saved.alsoLiked.length
        ? { summary: (saved.comments.length && summary?.reddit) || null, ...redditThreads(saved.comments), alsoLiked: saved.alsoLiked }
        : null,
  };
}

function chargeField(charge: SummaryCharge): string {
  return charge === 'server' ? 'charge=server' : `userId=${charge.userId}`;
}

function sameSentiment(a: SavedSentiment, b: SavedSentiment): boolean {
  return (
    a.readersPositive === b.readersPositive &&
    a.critics === b.critics &&
    a.summarized === b.summarized &&
    !!a.needsTones === !!b.needsTones &&
    !!a.fromSites === !!b.fromSites
  );
}

/** The cache key of a book's sources and card sentiment. */
export function opinionKey(book: OpinionBook): string {
  return hash([normalizeTitleText(book.title), normalizeTitleText(book.author), book.audibleId ?? null]);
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
    @Optional() private readonly criticPages?: CriticPagesService,
    @Optional() private readonly savedReviews?: SavedReviewsService,
    @Optional() private readonly redditReviews?: RedditBookReviewsService,
    @Optional() private readonly goodreadsReviews?: GoodreadsReviewsService,
    @Optional() private readonly hardcoverOpen?: HardcoverOpenService,
  ) {}

  /**
   * With `skipSummary` no new AI summary is written: a saved one is returned, else summaryState "deferred". A saved one
   * that has not read every kind of source with text comes as "deferred" with its text while its rewrite is allowed. Without
   * `reader` the answer leaves out what depends on the libraries they can open.
   */
  async get(book: OpinionBook, userId: number, skipSummary = false, reader: RequestUser | null = null): Promise<DiscoverOpinionsResponse> {
    const pending = this.criticPages?.openStatus(book);
    this.criticPages?.open(book);
    this.redditReviews?.open(book);
    const opened = this.hardcoverOpen?.open(book);
    const fields = this.criticStatus(await pending);
    return { ...(await this.answer(book, { userId }, skipSummary, false, reader, opened)).response, ...fields };
  }

  /** What came late for an open book: critic pages, Hardcover and Goodreads reviews, never a summary. */
  async recheckCritics(book: OpinionBook, reader: RequestUser | null): Promise<DiscoverOpinionsResponse> {
    const fields = this.criticStatus(await this.criticPages?.openStatus(book, false));
    const [sites, saved, npr, siteFound] = await Promise.all([
      this.criticPages?.forBook(book),
      this.savedSources(book),
      this.npr.forBook(book),
      this.recheckSites(book, reader),
    ]);
    const other = [...(saved?.critics ?? []), ...npr];
    const critics = withoutRepeatedQuotes([...other, ...(sites ?? [])])
      .slice(other.length)
      .map(({ review }) => review);
    return { audible: null, critics, ...noSummary('nothing'), ...siteFound, ...fields };
  }

  private async recheckSites(
    book: OpinionBook,
    reader: RequestUser | null,
  ): Promise<Pick<DiscoverOpinionsResponse, 'siteReviews' | 'hardcover' | 'goodreads' | 'goodreadsLater'>> {
    if (!this.savedReviews) return {};
    // Asks for nothing new while the book waits, and remembers it again after a restart.
    const status = await this.hardcoverOpen?.open(book);
    const saved = await this.savedReviews.forBook(book, reader, (await this.scope()).region);
    return {
      siteReviews: siteFields(saved, undefined).siteReviews,
      ...(status === 'queued' && !saved.hardcover.length ? { hardcover: 'queued' as const } : {}),
      ...(saved.goodreads.length ? {} : await this.goodreadsStatus(book, saved.ownGoodreadsIds, 'queued')),
    };
  }

  /** A failed read says nothing of the reviews: an open answers "later", a check "queued", so that the page asks again. */
  private async goodreadsStatus(
    book: OpinionBook,
    ownIds: string[] = [],
    unread: 'later' | 'queued' = 'later',
  ): Promise<Pick<DiscoverOpinionsResponse, 'goodreads' | 'goodreadsLater'>> {
    const status = await this.goodreadsReviews?.openStatus(book, ownIds).catch(() => unread);
    return status === 'later' ? { goodreadsLater: true } : status ? { goodreads: status } : {};
  }

  private criticStatus(status: CriticOpenStatus | undefined): Pick<DiscoverOpinionsResponse, 'criticReviews' | 'criticReviewsComplete'> {
    if (status === 'queued') return { criticReviews: 'queued' };
    return status === undefined ? {} : { criticReviewsComplete: status === 'complete' };
  }

  /**
   * Fetches a book's sources when none are saved or the saved copy is due, waiting for them, and with `withSummary`
   * writes its AI summary charged to the server. For the background warm-up, never for a reader's request.
   */
  async warm(book: OpinionBook, withSummary: boolean): Promise<OpinionWarmResult> {
    const { response, guardianAsked, audibleOnly, summaryCalled } = await this.answer(book, 'server', !withSummary, true, null);
    return { guardianAsked, ...(audibleOnly ? { audibleOnly } : {}), summaryCalled, summaryState: response.summaryState };
  }

  /** Whether each book's saved sources are missing or due, and whether its summary is done, by opinion key. Saved data only. */
  async savedState(books: OpinionBook[], now = Date.now()): Promise<Map<string, OpinionSavedState>> {
    const keys = [...new Set(books.map(opinionKey))];
    const { region, domain } = await this.scope();
    const [sources, sentiments] = await Promise.all([
      this.readMany<OpinionSources>('opinion-sources', domain, keys, SOURCE_LISTS),
      this.readMany<SavedSentiment>('opinion-sentiment', region, keys),
    ]);
    const sourcesDue = new Set(
      keys.filter((key) => {
        const saved = sources.get(key);
        return !usable(saved) || due(saved, now);
      }),
    );
    const idCheckDue = await this.awaitingIdCheck(books, sources, domain);
    for (const key of idCheckDue) sourcesDue.add(key);
    return new Map(
      keys.map((key) => {
        const sentiment = sentiments.get(key);
        return [
          key,
          {
            sourcesDue: sourcesDue.has(key),
            ...(idCheckDue.has(key) ? { idCheckDue: true as const } : {}),
            summarized: sentiment?.summarized ?? false,
            needsTones: sentiment?.needsTones ?? false,
          },
        ];
      }),
    );
  }

  /** The books whose saved Audible answer awaits its ID check. The lists were read as empty, so the database says which are. */
  private async awaitingIdCheck(books: OpinionBook[], sources: Map<string, OpinionSources>, domain: string): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const book of books) {
      const key = opinionKey(book);
      if (awaitsIdCheck(book, sources.get(key)?.audible ?? null)) keys.add(key);
    }
    if (!keys.size) return keys;
    const began = Date.now();
    try {
      const reviewed = await this.cache.keysWithAny('opinion-sources', domain, [...keys], FIRST_LISTENER_REVIEWS);
      return new Set([...keys].filter((key) => !reviewed.has(key)));
    } catch (error) {
      this.logCacheFailure('opinion-sources', 'read', began, error);
      return new Set();
    }
  }

  /**
   * Fetches a book's Audible reviews when no saved copy has any or one is due, and asks the Guardian nothing. They are
   * kept as the half answer a later full fetch starts from.
   */
  async warmListeners(book: OpinionBook): Promise<void> {
    const { region, audibleEnabled } = await this.scope();
    if (!audibleEnabled) return;
    const now = Date.now();
    const saved = await this.savedSources(book, true);
    if (saved && (hasAudible(saved.audible) || !due(saved, now)) && !awaitsIdCheck(book, saved.audible)) return;
    const half: OpinionSources = { audible: await this.audible.get(book, region), critics: [], savedAt: now, version: SOURCES_VERSION };
    await this.writeCache('opinion-sources', `${region}:off`, opinionKey(book), half);
  }

  /**
   * The book's saved review sources, or undefined when none are saved. Saved data only, never a fetch. With `orListeners`
   * the half answer without the Guardian stands in for Audible reviews the full one lacks.
   */
  async savedSources(book: OpinionBook, orListeners = false): Promise<OpinionSources | undefined> {
    const { region, domain } = await this.scope();
    const key = opinionKey(book);
    const found = await this.readCache<OpinionSources>('opinion-sources', domain, key);
    const saved = usable(found) ? { ...found, critics: withoutPassingMentions(found.critics, book) } : undefined;
    const withoutGuardian = `${region}:off`;
    if (!orListeners || domain === withoutGuardian || hasAudible(saved?.audible)) return saved;
    const half = await this.readCache<OpinionSources>('opinion-sources', withoutGuardian, key);
    return usable(half) ? { ...half, critics: saved?.critics ?? [] } : saved;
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
    reader: RequestUser | null,
    opened?: Promise<'queued' | undefined>,
  ): Promise<{ response: DiscoverOpinionsResponse; summaryCalled: boolean } & Omit<LoadedSources, 'sources'>> {
    const identity = [normalizeTitleText(book.title), normalizeTitleText(book.author)];
    const key = opinionKey(book);
    const scope = await this.scope();
    const [loaded, npr, previous, sites = [], saved] = await Promise.all([
      share(this.sourceLookups, key, () => this.loadSources(key, book, scope, waitForRefresh)),
      this.npr.forBook(book),
      this.readCache<SavedSentiment>('opinion-sentiment', scope.region, key),
      this.criticPages?.forBook(book),
      // A reader's open fetches Hardcover first, so its saved reviews include what the lookup just found.
      this.savedReviews && opened
        ? opened.then(() => this.savedReviews!.forBook(book, reader, scope.region))
        : this.savedReviews?.forBook(book, reader, scope.region),
    ]);
    const hardcoverQueued = (await opened) === 'queued' && !saved?.hardcover.length;
    // NPR write-ups are read from what the background refresh saved, so they join the answer here, not its cache.
    const sources = { ...loaded.sources, critics: [...loaded.sources.critics, ...npr] };
    const reviews = [...(sources.audible?.helpful ?? []), ...(sources.audible?.critical ?? [])];
    const allCritics = withoutRepeatedQuotes([...sources.critics, ...sites]);
    const sitePages = allCritics.slice(sources.critics.length);
    const site: SiteText = saved
      ? { hardcover: aiReviews(saved.hardcover), goodreads: saved.goodreads, reddit: saved.comments.map(({ text }) => text) }
      : NO_SITE_TEXT;
    let goodreads: Pick<DiscoverOpinionsResponse, 'goodreads' | 'goodreadsLater'> = {};
    if (!waitForRefresh && this.goodreadsReviews && !site.goodreads.length) {
      const ownGoodreadsIds = saved?.ownGoodreadsIds ?? [];
      this.goodreadsReviews.open(book, ownGoodreadsIds);
      goodreads = await this.goodreadsStatus(book, ownGoodreadsIds);
    }
    const material: SummaryMaterial = {
      book,
      sources: { ...sources, critics: allCritics },
      site,
      kinds: textKinds({ ...sources, critics: allCritics }, site),
    };
    // A single roundup can cover several different books. What the other sites said is not in the key: it grows a comment or a page
    // at a time, and each would cost a new summary (see rewriteReason).
    const reviewed = [
      SUMMARY_VERSION,
      identity,
      [...new Set(reviews.map(({ id }) => id))].sort(),
      sources.critics
        .filter(({ excerpt }) => excerpt)
        .map(({ review }) => review.url)
        .sort(),
    ];
    const shared: SummaryPlace = { key: hash(reviewed), latestKey: key };
    // A summary may use Goodreads text only when this reader has access to a saved page for the work.
    const places = site.goodreads.length ? [{ key: hash([...reviewed, 'goodreads']), latestKey: `${key}:goodreads` }, shared] : [shared];
    const outcome: SummaryOutcome = material.kinds.length
      ? await this.summarize(places, material, charge, skipSummary)
      : { result: noSummary('nothing'), called: false };
    const tones = outcome.saved?.criticTones;
    // The tone of Kirkus and Book Marks is their own verdict, never the summary's.
    const critics = [
      ...sources.critics.map(({ review }) => ({
        ...review,
        excerpt: review.excerpt ?? null,
        ...(tones ? { tone: tones[review.url] ?? null } : {}),
      })),
      ...sitePages.map(({ review }) => review),
    ];
    const criticTone = toneCounts(critics.flatMap(({ tone }) => (tone ? [tone] : [])));
    const readers = readersWithCounts(sources.audible?.readers);
    await this.saveSentiment(scope.region, key, previous, {
      readersPositive: readers?.positive ?? null,
      critics: criticLean(criticTone),
      fromSites: !!criticTone && !sources.critics.some(({ review }) => tones?.[review.url]),
      // Either a summary is saved for these sources, or there is nothing to summarize.
      summarized: (!!outcome.saved && !outcome.stale) || !material.kinds.some((kind) => kind !== 'goodreads'),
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
        ...(saved ? siteFields(saved, outcome.saved) : {}),
        ...(hardcoverQueued ? { hardcover: 'queued' as const } : {}),
        ...goodreads,
        ...outcome.result,
      },
      guardianAsked: loaded.guardianAsked,
      audibleOnly: loaded.audibleOnly,
      summaryCalled: outcome.called,
    };
  }

  /**
   * Keeps the card's sentiment in step with the answer. Without a saved summary to read (the AI off, at a limit or
   * failing) the saved critic lean stays, so a passing state does not clear what the cards show; a lean from the sites' own
   * verdicts needs no summary, so it follows them and goes with them.
   */
  private async saveSentiment(
    region: string,
    key: string,
    previous: SavedSentiment | undefined,
    next: {
      readersPositive: number | null;
      critics: DiscoverTone | null;
      fromSites: boolean;
      summarized: boolean;
      needsTones: boolean;
      deferred: boolean;
    },
  ): Promise<void> {
    const replaced = next.summarized || !previous?.critics || !!previous.fromSites;
    const value: SavedSentiment = {
      readersPositive: next.readersPositive,
      critics: replaced ? next.critics : previous.critics,
      // "deferred" means the AI is on and these sources have no saved summary yet, so one is still to write.
      summarized: next.summarized || (!next.deferred && (previous?.summarized ?? false)),
      needsTones: next.summarized ? next.needsTones : !next.deferred && (previous?.needsTones ?? false),
      ...(replaced && next.fromSites ? { fromSites: true } : {}),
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
    const saved = await this.readCache<OpinionSources>('opinion-sources', scope.domain, key);
    if (!usable(saved)) return this.fetchSources(key, book, scope);
    const cached = withoutInventedRating(book, { ...saved, critics: withoutPassingMentions(saved.critics, book) });
    if (!due(cached, Date.now()) && !awaitsIdCheck(book, cached.audible)) return { sources: cached, guardianAsked: false };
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
    const saved =
      usable(listenersOnly) && !due(listenersOnly, began) && !awaitsIdCheck(book, listenersOnly.audible) ? listenersOnly.audible : undefined;
    // A copy that only awaits its ID check keeps its Guardian half.
    const audibleOnly = !!previous && !due(previous, began);

    const [listeners, reviews] = await Promise.allSettled([
      saved !== undefined ? Promise.resolve(saved) : scope.audibleEnabled ? this.audible.get(book, scope.region) : Promise.resolve(null),
      audibleOnly ? previous.critics : this.guardian.reviews(guardianReviewQuery(book)).then((rows) => guardianOpinions(rows, book)),
    ]);
    const asked = { guardianAsked: this.guardian.enabled && !audibleOnly, ...(audibleOnly ? { audibleOnly } : {}) };
    const fresh = { savedAt: began, version: SOURCES_VERSION };
    // An empty Audible answer to a refresh counts as a failed one, so it never wipes saved listener reviews.
    // Neither does one that could not check the book's ID, while an answer that did check it replaces one that had not.
    const audibleLost =
      !!previous &&
      listeners.status === 'fulfilled' &&
      (awaitsIdCheck(book, listeners.value) ||
        (hasAudible(previous.audible) && !hasAudible(listeners.value) && !awaitsIdCheck(book, previous.audible)));
    const critics = reviews.status === 'fulfilled' ? (previous ? mergeCritics(reviews.value, previous.critics) : reviews.value) : undefined;
    if (listeners.status === 'fulfilled' && !audibleLost && critics) {
      const result: OpinionSources = { audible: listeners.value, critics, ...fresh };
      await this.writeCache('opinion-sources', scope.domain, key, result);
      this.failedRefreshes.delete(key);
      if (previous) this.logger.debug(`[discover.opinions_refresh] [end] durationMs=${Date.now() - began} - Book opinion sources refreshed`);
      return { sources: result, ...asked };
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
        ...asked,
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
    return { sources: result, ...asked };
  }

  /** `places` are where this reader's summary may be, the one to write first. */
  private async summarize(places: SummaryPlace[], material: SummaryMaterial, charge: SummaryCharge, skip: boolean): Promise<SummaryOutcome> {
    const began = Date.now();
    const [{ key }] = places;
    let called = false;
    // A summary being rewritten stays the answer until its replacement is saved.
    let kept: SavedOpinionsSummary | undefined;
    let stale = false;
    let rewrite: RewriteReason | null = null;
    const sourcesSavedAt = material.sources.savedAt ?? null;
    const keptOutcome = (): SummaryOutcome => ({ result: summaryResult(kept!), saved: kept, stale, called });
    try {
      const configuration = await this.ai.configuration();
      if (!configuration) return { result: noSummary('ai_off'), called };
      const [byReviews, byBook] = await Promise.all([
        this.readMany<SavedOpinionsSummary>(
          'opinion-summary',
          'opinions',
          places.map((place) => place.key),
        ),
        this.readMany<LatestOpinionsSummary>(
          'opinion-summary',
          LATEST_SUMMARY_DOMAIN,
          places.map((place) => place.latestKey),
        ),
      ]);
      const found = places.find((place) => byReviews.has(place.key));
      const cached = found && byReviews.get(found.key);
      const latest = places.map((place) => byBook.get(place.latestKey)).find((summary) => summary !== undefined);
      // Summaries saved before the latest one was kept by book start it here.
      if (cached && !latest) await this.writeCache('opinion-summary', LATEST_SUMMARY_DOMAIN, found.latestKey, { ...cached, sourcesSavedAt });
      kept = cached ?? latest;
      if (kept) {
        // A refresh that changed the reviews leaves the book's last summary on show, rewritten at most once per refresh.
        stale = !cached && latest?.sourcesSavedAt !== sourcesSavedAt;
        rewrite = stale ? 'sources' : cached || charge !== 'server' ? rewriteReason(kept, material.kinds, charge) : null;
        if (skip && hasUnreadSource(kept, material.kinds) && (await this.mayRewrite(configuration, key, charge))) {
          // The apps ask again without skip only after "deferred"; until the new summary is there they show this one.
          return { ...keptOutcome(), result: { ...summaryResult(kept), summaryState: 'deferred' } };
        }
        if (skip || !rewrite) return keptOutcome();
      }
      // With skip nothing is spent from the reader's AI allowance; the summary is written when a client asks again without it.
      if (skip) return { result: noSummary('deferred'), called };
      if (this.failedLately(key)) return kept ? keptOutcome() : { result: noSummary('failed'), called };
      this.failedSummaries.delete(key);

      const active = this.summaries.get(key);
      if (active) return { ...(await active), called };
      // A summary written ahead of readers is the server's: no reader's allowance is checked or spent.
      const choice = charge === 'server' ? await this.ai.serverChoice(configuration) : await this.ai.choice(configuration, charge.userId);
      if (choice === 'limit') return kept ? keptOutcome() : { result: noSummary('limit'), called };
      called = true;
      const read = kept?.read ?? [];
      return await share(this.summaries, key, () => this.buildSummary(places[0], material, choice, charge, read));
    } catch (error) {
      const code = isAiError(error) ? error.code : 'unknown';
      if (kept) {
        // A failed rewrite keeps the saved summary on show; nothing was written over it. Every failure waits, a spent cap too: "deferred"
        // would otherwise bring each open of the book back here.
        this.failedSummaries.set(key, Date.now());
        this.logger.warn(
          `[discover.opinions_summary] [fail] ${chargeField(charge)} rewrite=${rewrite ?? 'none'} durationMs=${Date.now() - began} ${errorFields(error)} - Summary rewrite failed, saved summary kept`,
        );
        return keptOutcome();
      }
      if (code === 'off' || code === 'slot-empty') return { result: noSummary('ai_off'), called };
      if (code === 'budget') return { result: noSummary('limit'), called };
      // Opening a page asked for no summary, so it holds back none.
      if (!skip) this.failedSummaries.set(key, Date.now());
      this.logger.warn(
        `[discover.opinions_summary] [fail] ${chargeField(charge)} durationMs=${Date.now() - began} ${errorFields(error)} - Book opinion summary failed`,
      );
      return { result: noSummary('failed'), called };
    }
  }

  private failedLately(key: string): boolean {
    const failedAt = this.failedSummaries.get(key);
    return failedAt !== undefined && Date.now() - failedAt < SUMMARY_RETRY_MS;
  }

  /** Whether a rewrite asked for now would reach the AI. Asks the AI nothing, and a failure here holds back no later request. */
  private async mayRewrite(configuration: AiSettingsSnapshot, key: string, charge: SummaryCharge): Promise<boolean> {
    if (charge === 'server' || this.failedLately(key)) return false;
    const began = Date.now();
    try {
      return (await this.ai.choice(configuration, charge.userId)) !== 'limit';
    } catch (error) {
      this.logger.warn(
        `[discover.opinions_summary] [fail] ${chargeField(charge)} operation=allowance durationMs=${Date.now() - began} ${errorFields(error)} - Could not tell whether a summary may be rewritten`,
      );
      return false;
    }
  }

  /** `read` holds the kinds of source an earlier summary of the book read, kept so that one gone and back is not new again. */
  private async buildSummary(
    { key, latestKey }: SummaryPlace,
    { book, sources, site, kinds }: SummaryMaterial,
    choice: AiSlotChoice,
    charge: SummaryCharge,
    read: TextKind[],
  ): Promise<SummaryOutcome> {
    const cached = await this.readCache<SavedOpinionsSummary>('opinion-summary', 'opinions', key);
    if (cached && !rewriteReason(cached, kinds, charge)) return { result: summaryResult(cached), saved: cached, called: false };

    const began = Date.now();
    this.logger.debug(`[discover.opinions_summary] [start] ${chargeField(charge)} sources=${kinds.length} - Book opinion summary started`);
    const written = await this.ai.summarize(book, sources, choice, charge === 'server' ? undefined : charge.userId, site);
    const summary: SavedOpinionsSummary = { ...written, read: [...new Set([...read, ...kinds])] };
    await this.writeCache('opinion-summary', 'opinions', key, summary);
    await this.writeCache('opinion-summary', LATEST_SUMMARY_DOMAIN, latestKey, { ...summary, sourcesSavedAt: sources.savedAt ?? null });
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
