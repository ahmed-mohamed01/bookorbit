import type { DiscoverItem, DiscoverOpinionsResponse, DiscoverReddit } from '@bookorbit/types';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { RequestUser } from '../../../common/types/request-user';
import { AwardMentionsService } from '../awards/award-mentions.service';
import { DISCOVER_CACHE_VERSION } from '../discover.constants';
import { DiscoverOwnershipRepository, type SavedSiteData } from '../discover-ownership.repository';
import { DiscoverOwnershipService, type OwnedDiscoverItem } from '../discover-ownership.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import type { SavedFeel } from '../feel/feel.service';
import { HARDCOVER_REVIEWS, type ReaderReview, type SavedReviews } from '../feel/reader-reviews';
import { ListStoreRepository, type ListDetail } from '../lists/list-store.repository';
import type { OpinionBook } from '../opinions/opinion-sources';
import { FEEL_PROFILES } from '../pipeline/feel';
import { likedFilter } from '../pipeline/liked-work';
import { isStandIn } from '../pipeline/listed-year';
import { toBuiltItem, type BuiltItem } from '../pipeline/pick-scoring';
import { authorToken, sameWork, seriesToken, workHash, workKey, type WorkRef } from '../pipeline/work-identity';
import { AMAZON_SUMMARIES, type SavedAmazonSummary } from '../providers/amazon-summary-saver.service';
import { normalizeDiscoverAsin, type DiscoverTitle } from '../providers/audible-similar.client';
import { savedBookPage, savedBookPages } from '../providers/goodreads-book-page';
import type { GoodreadsOpen } from '../providers/goodreads-reviews.service';
import { likeListId, SAVED_THREADS, SAVED_THREADS_VERSION, type ThreadBook } from '../threads/thread-books';
import { savedThreadWords, type ThreadWords } from '../threads/thread-words';

const MAX_ALSO_LIKED = 12;
/** How many of the threads' books are looked for among the saved cards. */
const MAX_CARD_CANDIDATES = 60;
/** Marks this book among the cards in the one ownership lookup they share. */
const THIS_BOOK = 'this-book';
/** Never sent: a card here has no reason line. */
const NO_REASON: BuiltItem['reason'] = { kind: 'list', listTitle: '', otherListCount: 0 };

type SiteRatings = NonNullable<DiscoverOpinionsResponse['siteRatings']>;

export interface SavedBookReviews {
  hardcover: ReaderReview[];
  goodreads: ReaderReview[];
  ownGoodreadsIds?: string[];
  amazonSummary?: Pick<SavedAmazonSummary, 'text' | 'url'>;
  siteRatings: SiteRatings;
  comments: ThreadWords[];
  alsoLiked: DiscoverReddit['alsoLiked'];
}

interface Card {
  item: BuiltItem;
  threads: number;
}

/**
 * What other jobs saved about a book from Hardcover, Goodreads and Reddit, for its reviews page. Reads the database only: it
 * asks no site and no AI, and starts no job that would.
 */
@Injectable()
export class SavedReviewsService {
  private readonly logger = new Logger(SavedReviewsService.name);

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly ownership: DiscoverOwnershipService,
    @Inject(DiscoverOwnershipRepository) private readonly library: Pick<DiscoverOwnershipRepository, 'savedSiteData'>,
    private readonly lists: ListStoreRepository,
    private readonly awards: AwardMentionsService,
  ) {}

  /** Without a reader only what every reader may see is given. A source that cannot be read gives nothing, never an error. */
  async forBook(book: OpinionBook, reader: RequestUser | null, region: string): Promise<SavedBookReviews> {
    const work = { title: book.title, authors: [book.author] };
    const key = workKey(work);
    const [hardcover, feel, comments, cards, publicMatch] = await Promise.all([
      this.saved(key, 'hardcover', () => this.cache.get<SavedReviews>('feel', HARDCOVER_REVIEWS, key)),
      reader ? this.saved(key, 'hardcover_rating', () => this.cache.get<SavedFeel>('feel', FEEL_PROFILES, key)) : undefined,
      this.saved(key, 'reddit', () => savedThreadWords(this.cache, key)),
      reader ? this.saved(key, 'cards', () => this.cards(work, key, reader, region)) : undefined,
      this.saved(key, 'goodreads_open', () => this.cache.get<GoodreadsOpen>('feel', 'goodreads-open', key)),
    ]);
    const forReader = reader ? await this.saved(key, 'library', () => this.readerData(book, reader, cards ?? [])) : undefined;
    const ownGoodreads = forReader?.goodreads ?? [];
    const publicGoodreads =
      !ownGoodreads.length && publicMatch?.goodreadsId
        ? await this.saved(key, 'goodreads_page', () => savedBookPage(this.cache, publicMatch.goodreadsId))
        : undefined;
    const siteRatings: SiteRatings = [
      ...(feel?.rating ? [{ source: 'hardcover' as const, rating: feel.rating.rating, count: feel.rating.count }] : []),
      ...(forReader?.ratings ?? []),
    ];
    return {
      hardcover: hardcover?.reviews ?? [],
      goodreads: ownGoodreads.length ? ownGoodreads : (publicGoodreads?.reviews ?? []),
      ...(forReader?.ownGoodreadsIds.length ? { ownGoodreadsIds: forReader.ownGoodreadsIds } : {}),
      ...(forReader?.amazonSummary ? { amazonSummary: forReader.amazonSummary } : {}),
      siteRatings: siteRatings.filter(({ source }, index) => siteRatings.findIndex((rating) => rating.source === source) === index),
      comments: comments ?? [],
      alsoLiked: forReader?.alsoLiked ?? [],
    };
  }

  /** The saved cards of the books recommended in this book's threads, most threads first. */
  private async cards(work: WorkRef, key: string, reader: RequestUser, region: string): Promise<Card[]> {
    const saved = await this.cache.get<{ version: number; books: ThreadBook[] }>('feel', SAVED_THREADS, key);
    if (saved?.version !== SAVED_THREADS_VERSION) return [];
    const books = saved.books
      .map((book) => ({ ...book, authors: [book.author] }))
      .filter((book) => !sameWork(work, book))
      .sort((a, b) => b.threads - a.threads || b.topScore - a.topScore)
      .slice(0, MAX_CARD_CANDIDATES);
    if (!books.length) return [];
    const matchKey = (book: WorkRef) => `${workHash(book)}@${DISCOVER_CACHE_VERSION}`;
    const [[list], matches] = await Promise.all([
      this.lists.saved([likeListId(key)]),
      this.cache.getMany<DiscoverTitle | null>('match', region, books.map(matchKey)),
    ]);
    const details = (list?.details ?? []).filter((detail) => detail !== null);
    const found = new Map<string, Card>();
    for (const book of books) {
      const detail = details.find((card) => sameWork(book, card)) ?? firstVolume(details.filter((card) => isOfSeries(card, book)));
      const title = matches.get(matchKey(book));
      const item = detail ? cardFields(detail) : title && !title.placeholder && !isStandIn(title) ? toBuiltItem(title, NO_REASON) : undefined;
      if (item && !found.has(item.workKey) && !sameWork(work, item)) found.set(item.workKey, { item, threads: book.threads });
    }
    // Content filters may hide most of them, which only the ownership lookup can tell.
    return [...found.values()].slice(0, this.ownership.isRestricted(reader) ? MAX_CARD_CANDIDATES : MAX_ALSO_LIKED);
  }

  /** What depends on the libraries this reader can open. One ownership lookup serves the book and the cards. */
  private async readerData(
    book: OpinionBook,
    reader: RequestUser,
    cards: Card[],
  ): Promise<Pick<SavedBookReviews, 'goodreads' | 'alsoLiked' | 'amazonSummary'> & { ratings: SiteRatings; ownGoodreadsIds: string[] }> {
    const annotated = await this.ownership.annotate([thisBook(book), ...cards.map(({ item }) => item)], reader);
    const own = annotated.find((item) => item.workKey === THIS_BOOK);
    const bookIds = [...new Set([own?.ebook.ownedBookId, own?.audiobook.ownedBookId].filter((id) => typeof id === 'number'))];
    const [site, alsoLiked] = await Promise.all([
      this.siteData(book, bookIds),
      this.alsoLiked(
        annotated.filter((item) => item.workKey !== THIS_BOOK),
        cards,
        reader,
      ),
    ]);
    return { ...site, alsoLiked };
  }

  private async siteData(
    book: OpinionBook,
    bookIds: number[],
  ): Promise<Pick<SavedBookReviews, 'goodreads' | 'amazonSummary'> & { ratings: SiteRatings; ownGoodreadsIds: string[] }> {
    const rows = bookIds.length ? (await this.library.savedSiteData(bookIds)).filter((row) => isCopyOf(row, book)) : [];
    const pageIds = [...new Set(rows.flatMap(({ goodreadsId }) => goodreadsId ?? []))];
    const pages = pageIds.length ? await savedBookPages(this.cache, pageIds) : undefined;
    const goodreads = pageIds.map((id) => pages?.get(id)?.reviews ?? []).find((reviews) => reviews.length) ?? [];
    const ratings = (['hardcover', 'goodreads', 'amazon'] as const).flatMap((source) => {
      const [best] = rows
        .flatMap(({ provider, rating, count }) => (provider === source && rating ? [{ source, rating, count }] : []))
        .sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
      return best ? [best] : [];
    });
    const asins = [...new Set(rows.flatMap(({ amazonId }) => normalizeDiscoverAsin(amazonId) ?? []))];
    const key = workKey({ title: book.title, authors: [book.author] });
    const amazonSummary = asins.length ? await this.saved(key, 'amazon_summary', () => this.amazonSummary(asins)) : undefined;
    return { goodreads, ratings, ownGoodreadsIds: pageIds, amazonSummary };
  }

  private async amazonSummary(asins: string[]): Promise<SavedBookReviews['amazonSummary']> {
    const saved = await this.cache.getMany<SavedAmazonSummary>('feel', AMAZON_SUMMARIES, asins);
    const [latest] = [...saved.values()].sort((a, b) => b.savedAt - a.savedAt);
    return latest && { text: latest.text, url: latest.url };
  }

  private async alsoLiked(items: OwnedDiscoverItem[], cards: Card[], reader: RequestUser): Promise<DiscoverReddit['alsoLiked']> {
    if (!items.length) return [];
    const [awardsOf, likes] = await Promise.all([this.awards.lookup(), this.cache.likes(reader.id)]);
    const liked = likedFilter(likes);
    const threads = new Map(cards.map(({ item, threads: count }) => [item.workKey, count]));
    return items.slice(0, MAX_ALSO_LIKED).map((item) => {
      const book: DiscoverItem = { ...item, reason: null, awards: awardsOf(item), ...(liked(item) ? { liked: true } : {}) };
      return { book, threads: threads.get(item.workKey) ?? 0 };
    });
  }

  private async saved<T>(key: string, source: string, read: () => Promise<T>): Promise<T | undefined> {
    const startedAt = Date.now();
    try {
      return await read();
    } catch (error) {
      // Only the class is logged: a database error's message can repeat the saved text.
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[discover.saved_reviews] [fail] workKey=${key} source=${source} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="read failed" - could not read a saved source for the reviews page`,
      );
      return undefined;
    }
  }
}

/** The lookup also accepts the first book of a series named like this one, whose reviews are not this book's. */
function isCopyOf({ title, audibleId }: SavedSiteData, book: OpinionBook): boolean {
  const asin = normalizeDiscoverAsin(book.audibleId);
  if (asin && normalizeDiscoverAsin(audibleId) === asin) return true;
  return !!title && sameWork({ title, authors: [book.author] }, { title: book.title, authors: [book.author] });
}

/** A thread's book may be named after its series. */
function isOfSeries(card: ListDetail, book: WorkRef): boolean {
  const writers = new Set(card.authors.map(authorToken));
  return (
    !!card.seriesName && seriesToken(card.seriesName) === seriesToken(book.title) && book.authors.some((author) => writers.has(authorToken(author)))
  );
}

function firstVolume(cards: ListDetail[]): ListDetail | undefined {
  const volume = ({ seriesIndex }: ListDetail) => {
    const number = Number.parseFloat(seriesIndex ?? '');
    // Below one is a prequel or a short story.
    return number >= 1 ? number : Infinity;
  };
  return cards.reduce<ListDetail | undefined>((first, card) => (first && volume(first) <= volume(card) ? first : card), undefined);
}

/** Only what a card shows: a list entry also holds how it was looked up. */
function cardFields(card: ListDetail): BuiltItem {
  const { title, subtitle, authors, seriesName, seriesIndex, coverUrl, year, description, audibleId, isbn13, language } = card;
  return {
    workKey: card.workKey,
    title,
    subtitle,
    authors,
    seriesName,
    seriesIndex,
    coverUrl,
    year,
    description,
    audibleId,
    isbn13,
    language,
    reason: NO_REASON,
  };
}

function thisBook({ title, author, audibleId }: OpinionBook): BuiltItem {
  return {
    workKey: THIS_BOOK,
    title,
    subtitle: null,
    authors: [author],
    seriesName: null,
    seriesIndex: null,
    coverUrl: null,
    year: null,
    description: null,
    audibleId: audibleId ?? null,
    isbn13: null,
    language: null,
    reason: NO_REASON,
  };
}
