import type { BookRequestStatus } from "./book-request";

export type DiscoverPersonalState = "ready" | "building" | "needs_seeds" | "source_off";
export type DiscoverSectionKind = "for_you" | "because_you_read" | "genre" | "list" | "award";

export type DiscoverAwardId =
  | "hugo"
  | "nebula"
  | "clarke"
  | "world_fantasy"
  | "booker"
  | "womens_prize"
  | "locus_sf"
  | "locus_fantasy"
  | "national_book"
  | "pulitzer"
  | "edgar"
  | "stoker"
  | "bsfa"
  | "rita"
  | "audie_year"
  | "audie_fiction"
  | "audie_fantasy"
  | "audie_sf"
  | "audie_mystery"
  | "audie_thriller"
  | "audie_romance"
  | "audie_history";

export interface DiscoverAwardMention {
  awardId: DiscoverAwardId;
  title: string;
  category: string | null;
  year: number;
  result: "winner" | "nominee";
}

export type RecommendationReason =
  | { kind: "seeds"; seedTitle: string; otherSeedCount: number }
  | { kind: "list"; listTitle: string; otherListCount: number }
  | { kind: "award"; result: "winner" | "nominee" };

export type DiscoverLane = "litrpg" | "science_fiction" | "fantasy" | "nonfiction" | "other";

/** One thing that put a pick on the page, as plain values for each client to word. */
export type DiscoverSignal =
  /** source goodreads: Goodreads readers of the seed also enjoyed it. Absent means Audible. */
  | { kind: "seeds"; seedTitle: string; otherSeedCount: number; source?: "goodreads" }
  | { kind: "list"; listTitle: string; year: number | null; result: "winner" | "nominee" | null; otherListCount: number }
  | { kind: "rating"; source: "audible"; average: number; count: number }
  | { kind: "genre"; lane: Exclude<DiscoverLane, "other"> };

export interface DiscoverFormatState {
  ownedBookId: number | null;
  /** Set only for a request the reader made or joined, not for another reader's. */
  requestId: number | null;
  requestStatus: BookRequestStatus | null;
}

export interface DiscoverItem {
  workKey: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  seriesName: string | null;
  seriesIndex: string | null;
  coverUrl: string | null;
  year: number | null;
  description: string | null;
  audibleId: string | null;
  isbn13: string | null;
  language: string | null;
  /** Null when the reason would name a book the reader may no longer see. */
  reason: RecommendationReason | null;
  /** What counted most for a personal pick, strongest first, at most three. Missing on builds saved before it existed. */
  signals?: DiscoverSignal[];
  /** Every award the server knows of for this book, winners first, then newest first. */
  awards: DiscoverAwardMention[];
  ebook: DiscoverFormatState;
  audiobook: DiscoverFormatState;
  /** True when the reader has finished this book. Only list and award rows keep such books; absent from older servers. */
  read?: boolean;
  /** True when the reader liked this book ("more like this"); absent otherwise and from older servers. */
  liked?: boolean;
  /** Why-line names for a Highly recommended book, for example "Hugo winner" or "NPR 2020". */
  sources?: string[];
  /** Sentiment from saved opinions, when available. */
  sentiment?: DiscoverItemSentiment;
}

export interface DiscoverSection {
  id: string;
  kind: DiscoverSectionKind;
  title: string;
  subtitle?: string;
  /** Only on a genre row. */
  lane?: Exclude<DiscoverLane, "other">;
  /** Only on a list row: the page the list came from. */
  sourceUrl?: string;
  /** Where the row's books came from, main source first. Absent from older servers. */
  sources?: DiscoverSource[];
  items: DiscoverItem[];
}

/**
 * audible: Audible listeners also enjoyed; goodreads: Goodreads readers also enjoyed; the rest name a list or award page.
 * Clients show a source they do not know by nothing, so a newer server can add one.
 */
export type DiscoverSource = "audible" | "goodreads" | "npr" | "goodreads_choice" | "goodreads_shelf" | "guardian" | "hardcover" | "wikipedia";

/** A finished book the reader has not rated yet. */
export interface DiscoverRateBook {
  bookId: number;
  title: string;
  authors: string[];
}

/** Something the reader did lately that the picks now go by, newest first. */
export interface DiscoverLearned {
  kind: "finished" | "rated" | "requested" | "dismissed";
  title: string;
  /** Only with `rated`, from 1 to 5. */
  rating?: number;
}

export interface RecommendationsResponse {
  generatedAt: string | null;
  personal: DiscoverPersonalState;
  /** The account has content filters, so it gets only books the library has and they allow. */
  restricted: boolean;
  sections: DiscoverSection[];
  /** At most three. Missing or empty when there is nothing to rate. */
  rateNext?: DiscoverRateBook[];
  /** At most five. Missing or empty before the first build that knows. */
  learned?: DiscoverLearned[];
}

export interface DiscoverAwardYearSummary {
  year: number;
  winners: number;
  nominees: number;
}

export interface DiscoverAward {
  id: DiscoverAwardId;
  title: string;
  category: string | null;
  /** What the award is: one line, then a few sentences behind "More". Absent from older servers. */
  about?: { summary: string; details: string };
  /** Every year this reader can open, newest first, with how many books each will list. */
  years: DiscoverAwardYearSummary[];
}

export interface DiscoverAwardsResponse {
  awards: DiscoverAward[];
}

/** Winners first. The reason is always the award kind. */
export interface DiscoverAwardYear {
  year: number;
  items: DiscoverItem[];
}

export interface DiscoverAwardYearsResponse {
  years: DiscoverAwardYear[];
}

/**
 * The awards of every library book the reader can see that has any, by book ID: the same mentions, in the same order, as a
 * Discover item's `awards`, whatever the reader's Discover settings. A book with no award is left out.
 */
export interface DiscoverLibraryAwardsResponse {
  books: Record<string, DiscoverAwardMention[]>;
}

/** A critic's review of a book: a Guardian review or an NPR staff write-up. */
export interface DiscoverCriticReview {
  /** "npr" is a staff write-up from NPR's Books We Love; older servers send only "guardian". */
  source: "guardian" | "npr";
  /** Guardian: the article headline. NPR: "NPR Books We Love <year>". */
  title: string;
  /** Guardian: https://www.theguardian.com/... NPR: https://apps.npr.org/best-books/#year=<year>&book=<id> */
  url: string;
  /** Who wrote it, when the source names them (NPR). Absent from older servers. */
  byline?: string | null;
  /** Out of five, when the critic gave stars. */
  stars: number | null;
  /** NPR gives only the list's year, sent as <year>-12-01T00:00:00.000Z: show the year alone. */
  publishedAt: string;
  /** Guardian: the review's own standfirst. NPR: the whole staff write-up. Unchanged apart from markup removed. Absent from older servers. */
  excerpt?: string | null;
  /** How the review leans, labelled by the AI when it writes the book's summary. Null or absent until then, and on older servers. */
  tone?: DiscoverTone | null;
}

export type DiscoverTone = "positive" | "mixed" | "negative";

/** Shares of a book's Audible ratings, in whole percent adding to 100: 4-5 stars positive, 3 mixed, 1-2 negative. */
export interface DiscoverReaderSentiment {
  positive: number;
  mixed: number;
  negative: number;
  /** Every rating counted, not a sample. */
  count: number;
  /** How many ratings fall in each group, adding to `count`. Absent from older servers. */
  counts?: { positive: number; mixed: number; negative: number };
}

/** What a book's saved reviews say, for a card: no request is made to work it out. */
export interface DiscoverItemSentiment {
  /** Percent of Audible ratings that are 4 or 5 stars; null when Audible has none saved. */
  readersPositive: number | null;
  /** The critics' overall lean; null when no labelled critic review is saved. */
  critics: DiscoverTone | null;
}

/** A reader's review, shown as written (markup removed). No reviewer names are sent. */
export interface DiscoverReaderReview {
  source: "audible";
  /** helpful: among Audible's most helpful; critical: among its most critical. */
  kind: "helpful" | "critical";
  title: string;
  body: string;
  /** Out of five; story and performance are null when the reviewer left them out. */
  rating: number;
  story: number | null;
  performance: number | null;
  submittedAt: string;
}

/**
 * GET /discover/opinions?title=&author=&audibleId=&summary=skip answers this, for a book's details.
 * With summary=skip the server writes no new summary: it sends a saved one if there is one, else summaryState "deferred".
 * Clients ask with summary=skip when details open, and again without it when the reader expands the block. Older servers ignore it.
 * `audible` is null when Audible has no ratings for the book; `critics` may be empty.
 * `summary` is null when there was nothing to summarize or the AI could not write one; `summaryState` says why.
 */
export interface DiscoverOpinionsResponse {
  audible: { rating: number; count: number; url: string } | null;
  critics: DiscoverCriticReview[];
  /** At most fifty, most helpful first, then most critical. Older servers send fifteen or three; absent from older still. */
  reviews?: DiscoverReaderReview[];
  /** From every Audible rating, not a sample. Null when Audible has no ratings; absent from older servers. */
  readers?: DiscoverReaderSentiment | null;
  /** Counts of critic reviews by tone. Null until the AI has labelled them, or when there are no critic reviews; absent from older servers. */
  criticTone?: { positive: number; mixed: number; negative: number } | null;
  summary: { points: string[]; audibleReviews: number; criticReviews: number } | null;
  summaryState: "ready" | "nothing" | "ai_off" | "limit" | "failed" | "deferred";
}

/** A tab on the Discover browse page. `awards` also covers each single award id. */
export type DiscoverBrowseSource = "for_you" | "top_picks" | "npr" | "goodreads" | "guardian" | "hardcover" | "awards";

/** newest: latest year first; oldest: earliest first; source: grouped by source. */
export type DiscoverBrowseSort = "newest" | "oldest" | "source";

/** What the reader chose to hide or how to page the browse view. */
export interface DiscoverBrowseSettings {
  sourcesOff: DiscoverBrowseSource[];
  awardsOff: DiscoverAwardId[];
  pageSize: 10 | 20 | 50;
  libraryId: number | null;
}

/** One header on the browse page: a source, list, award year or Highly recommended, with its first books. */
export interface DiscoverBrowseHeader {
  id: string;
  kind: "highly_recommended" | DiscoverSectionKind;
  source: DiscoverBrowseSource;
  awardId?: DiscoverAwardId;
  title: string;
  subtitle?: string;
  sourceUrl?: string;
  year: number | null;
  /** Personal rows: where the books came from, main source first, for the line under the title. Absent from older servers. */
  sources?: DiscoverSource[];
  /** Only on a personal genre row. Absent from older servers. */
  lane?: Exclude<DiscoverLane, "other">;
  /** Only on an award header: one line on what the award is and who picks it. Absent from older servers. */
  about?: string;
  /** All books under this header; `items` holds only the first few. */
  total: number;
  items: DiscoverItem[];
}

/** GET /discover/browse: one page of headers, with the pinned block on page 1. */
export interface DiscoverBrowseResponse {
  generatedAt: string | null;
  personal: DiscoverPersonalState;
  restricted: boolean;
  page: number;
  pageCount: number;
  headerCount: number;
  /** Rate strip, Highly recommended and personal rows. Only on page 1. */
  pinned: DiscoverBrowseHeader[];
  rateNext?: DiscoverRateBook[];
  learned?: DiscoverLearned[];
  headers: DiscoverBrowseHeader[];
  settings: DiscoverBrowseSettings;
  /** The tabs and awards this server offers this reader. */
  offered: { sources: DiscoverBrowseSource[]; awards: DiscoverAwardId[] };
}

/** GET /discover/browse/headers/:id: one page of a header's books, up to 50. */
export interface DiscoverHeaderPage {
  header: DiscoverBrowseHeader;
  page: number;
  pageCount: number;
}
