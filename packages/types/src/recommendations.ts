import type { BookRequestStatus } from "./book-request";

export type DiscoverPersonalState = "ready" | "building" | "needs_seeds" | "source_off";
/**
 * more_like, lighter and series are personal rows named after the reader's own books. because_you_read is the "Next after" row:
 * it keeps its kind so older clients still show it. Clients show a kind they do not know as a plain row.
 */
export type DiscoverSectionKind = "for_you" | "because_you_read" | "more_like" | "lighter" | "series" | "coming_soon" | "genre" | "list" | "award";

/** How a book feels, read from its saved feel profile; no AI call is made to add one. */
export type DiscoverMood = "light" | "dark" | "epic" | "quick" | "funny";

/** A list that the Lists and awards view can open. */
export type DiscoverListId = "npr" | "guardian" | "goodreads_choice" | "hardcover";

/** Where an award or list name on a card leads: that award or list in the Lists and awards view, at that year. */
export type RecommendationLink =
  | { kind: "award"; awardId: DiscoverAwardId; year: number }
  /**
   * key: the entry of GET /discover/lists to open, one per list within a source (NPR has a Sci-fi & fantasy and a Nonfiction list
   * each year). year null: the list is not split by year, so open it as a whole.
   */
  | { kind: "list"; list: DiscoverListId; key: string; year: number | null };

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
  | { kind: "award"; result: "winner" | "nominee" }
  | { kind: "tier_lists"; first: string; second: string; count: number };

export type DiscoverLane = "litrpg" | "science_fiction" | "fantasy" | "nonfiction" | "other";

/** One thing that put a pick on the page, as plain values for each client to word. */
export type DiscoverSignal =
  /** source goodreads: Goodreads readers of the seed also enjoyed it. Absent means Audible. */
  | { kind: "seeds"; seedTitle: string; otherSeedCount: number; source?: "goodreads" }
  | {
      kind: "list";
      listTitle: string;
      year: number | null;
      result: "winner" | "nominee" | null;
      otherListCount: number;
      /** Absent from older servers and for lists the Lists and awards view does not offer. */
      link?: RecommendationLink;
    }
  | { kind: "rating"; source: "audible"; average: number; count: number }
  | { kind: "genre"; lane: Exclude<DiscoverLane, "other"> }
  /** The pick feels like one of the reader's books: one or two traits both share, most telling first. */
  | { kind: "feel"; seedTitle: string; traits: DiscoverFeelTrait[] }
  /** A critic, readers or the publisher compare the pick to one of the reader's books. */
  | { kind: "comparison"; seedTitle: string; by: "critic" | "reader" | "publisher" }
  /** The pick shares reader-made lists, or "books like" threads, with one of the reader's books. */
  | { kind: "shared_lists"; seedTitle: string; count: number; from: "lists" | "threads" };

export type DiscoverFeelTrait =
  | "lighthearted"
  | "dark"
  | "funny"
  | "cosy"
  | "tense"
  | "fast_paced"
  | "slow_burn"
  | "dense"
  | "easy_read"
  | "emotional"
  | "wondrous"
  | "romantic"
  | "progression"
  | "character_driven"
  | "plot_driven"
  | "gentle";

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
  matchSeed?: string;
  tasteMatched?: true;
  tierReason?: Extract<RecommendationReason, { kind: "tier_lists" }>;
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
  saved?: true;
  /** Audible release day in YYYY-MM-DD form. */
  releaseDate?: string;
  /** Distinct web sites that recommend this work. */
  webSiteCount?: number;
  /** Why-line names for a Highly recommended book, for example "Hugo winner" or "NPR 2020". */
  sources?: string[];
  /** Sentiment from saved opinions, when available. */
  sentiment?: DiscoverItemSentiment;
  /** What each part of the score added, out of 100, for a personal pick built while ranking by feel. */
  score?: DiscoverScoreBreakdown;
  /** Absent when the book has no saved feel profile yet, and from older servers. */
  moods?: DiscoverMood[];
}

/** One part of a pick's score: the points it added and the most it can add, both out of 100. */
export interface DiscoverScorePart {
  points: number;
  max: number;
}

/** The parts add up to the pick's score before penalties for repeats and turned-down authors. */
export interface DiscoverScoreBreakdown {
  /** Readers link it to the reader's books: also-liked lists, comparisons, shared lists and threads. */
  readers: DiscoverScorePart;
  taste: DiscoverScorePart;
  reception: DiscoverScorePart;
  critics: DiscoverScorePart;
  awards: DiscoverScorePart;
  lane: DiscoverScorePart;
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
  /** The reader's book a because_you_read or more_like row is named after. */
  seed?: { title: string };
  items: DiscoverItem[];
}

/**
 * One book a day for the reader, fixed for the whole day (the server's timezone) even when the picks are rebuilt. It is replaced the same day only
 * when the reader turns it down. It stays in its row as sent: a client that shows it as a header leaves it out of the rows there.
 */
export interface DiscoverTodaysPick {
  item: DiscoverItem;
  /** The row it was taken from. */
  sectionId: string;
  /** YYYY-MM-DD in the server's timezone. */
  day: string;
}

/**
 * audible: Audible listeners also enjoyed; goodreads: Goodreads readers also enjoyed; the rest name a list or award page.
 * Clients show a source they do not know by nothing, so a newer server can add one.
 */
export type DiscoverSource =
  "audible" | "goodreads" | "npr" | "goodreads_choice" | "goodreads_shelf" | "guardian" | "hardcover" | "book_clubs" | "wikipedia";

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
  /** Missing when there are no personal picks, and from older servers. */
  today?: DiscoverTodaysPick;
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

/** A critic's review of a book: a Guardian or Kirkus review, an NPR staff write-up, or Book Marks' page of what other outlets said. */
export interface DiscoverCriticReview {
  /** "npr" is a staff write-up from NPR's Books We Love. Older servers send only "guardian"; drop a source you do not know. */
  source: "guardian" | "npr" | "kirkus" | "bookmarks";
  /** Guardian: the article headline. NPR: "NPR Books We Love <year>". Kirkus and Book Marks: the book's title. */
  title: string;
  /** Guardian: https://www.theguardian.com/... NPR: https://apps.npr.org/best-books/#year=<year>&book=<id> Kirkus and Book Marks: the review's page. */
  url: string;
  /** Who wrote it, when the source names them (NPR). Absent from older servers. */
  byline?: string | null;
  /** Out of five, when the critic gave stars. */
  stars: number | null;
  /** NPR gives only the list's year, sent as <year>-12-01T00:00:00.000Z: show the year alone. Empty when Kirkus or Book Marks gave no date. */
  publishedAt: string;
  /** Guardian: the review's own standfirst. NPR: the whole staff write-up. Kirkus: its closing line. Book Marks: use `quotes`. Unchanged apart from markup removed. Absent from older servers. */
  excerpt?: string | null;
  /** How the review leans. Guardian and NPR: labelled by the AI when it writes the book's summary, null or absent until then. Kirkus and Book Marks: the site's own verdict, null when it gave none. Absent from older servers. */
  tone?: DiscoverTone | null;
  /** Kirkus: true when it gave the book its star. Absent otherwise, and from older servers. */
  starred?: boolean;
  /** Book Marks: exact quotes from the outlets it collects, without those from a critic already in the list. Absent from other sources and older servers. */
  quotes?: { outlet: string; text: string }[];
}

/** GET and PUT /recommendations/taste-ranking answer this: picks from the reader's tastes, and the model that compares books. */
export interface DiscoverTasteRanking {
  enabled: boolean;
  /** A connection from AI settings with an OpenAI-compatible API type. */
  connectionId: number | null;
  model: string | null;
}

/** The models that can compare books, by connection. */
export interface DiscoverMatchModels {
  /** The model BookOrbit picks by itself. Null when no connection lists one it was tuned on. */
  suggested: { connectionId: number; model: string } | null;
  /** `models` is null when the connection could not list them. */
  connections: { id: number; name: string; models: string[] | null }[];
}

export interface DiscoverTasteBook {
  workKey: string;
  title: string;
  authors: string[];
  seriesName?: string;
}

/** One kind of book the reader likes. PUT /recommendations/tastes/:id answers this. */
export interface DiscoverTaste {
  id: string;
  name: string;
  /** One sentence on what its books have in common. Empty while it is named after two of them. */
  shares: string;
  hidden: boolean;
  /** The books it is made of, the most typical first. One book speaks for a series. */
  core: DiscoverTasteBook[];
  /** Books that fit it as well, though another taste may hold them. */
  also: DiscoverTasteBook[];
}

/** GET /recommendations/tastes: the reader's own, strongest first. */
export interface DiscoverTastesResponse {
  tastes: DiscoverTaste[];
  /** Liked books that fit no taste. */
  alone: DiscoverTasteBook[];
  /** Liked books whose readers are not known yet. */
  unknown: DiscoverTasteBook[];
  /** Null until they were first worked out. */
  builtAt: string | null;
}

/** The site refused BookOrbit. */
export type DiscoverCriticOffReason = "blocked";

/** GET and PUT /recommendations/critic-sites/settings answer this: the critic sites an admin can turn on. */
export interface DiscoverCriticSettings {
  kirkus: boolean;
  bookmarks: boolean;
  /** Set for a site its own answers turned off, not an admin. */
  offReason: {
    kirkus?: DiscoverCriticOffReason;
    bookmarks?: DiscoverCriticOffReason;
  };
  /** Since when a site has given no readable page, once that has lasted for days. Absent from older servers. */
  failingSince?: { kirkus?: string; bookmarks?: string };
  /** Whether Discover's search server is set; no review can be found without one. */
  searchReady: boolean;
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

/** A review from a site other than Audible. Kept apart from `reviews`, which older apps show as Audible's. */
export interface DiscoverSiteReview {
  source: "hardcover" | "goodreads";
  id: string;
  /** As written, markup removed. */
  body: string;
  /** Out of five. */
  rating: number;
  likes: number;
}

export interface DiscoverRedditComment {
  id: string;
  text: string;
  score: number;
}

export interface DiscoverRedditThread {
  id: string;
  title: string;
  subreddit: string;
  /** https://www.reddit.com/r/<subreddit>/comments/<id>/ */
  url: string;
  score: number;
  /** "warn" when every comment advises against the book, "neutral" for mixed opinions without a recommendation. */
  lean: "recommend" | "warn" | "neutral";
  comments: DiscoverRedditComment[];
}

export interface DiscoverReddit {
  /** At most three sentences. Null until the AI has written it. */
  summary: string | null;
  /** Best thread first. */
  threads: DiscoverRedditThread[];
  /** Comments saved before their thread was kept. */
  otherComments: DiscoverRedditComment[];
  /** Books recommended alongside this one, most threads first, at most twelve. Only those the server can already draw as a card. */
  alsoLiked: { book: DiscoverItem; threads: number }[];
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
  /** Counts of critic reviews by tone. Null while none has one: the AI has not labelled them, or no site gave a verdict. Absent from older servers. */
  criticTone?: { positive: number; mixed: number; negative: number } | null;
  /** Hardcover's and Goodreads' reviews. Absent from older servers. */
  siteReviews?: DiscoverSiteReview[];
  goodreads?: "queued" | "unavailable";
  /** Goodreads' page for this book is not read yet, and will not be for now: Goodreads is off or paused. Absent from older servers. */
  goodreadsLater?: true;
  /** Hardcover's reviews are being fetched for this open; absent from older servers. */
  hardcover?: "queued";
  criticReviews?: "queued";
  /** Whether every enabled critic site has answered for this work, when the server supplies critic lookup status. */
  criticReviewsComplete?: boolean;
  /** A site's own overall rating, when one is saved. Absent from older servers. */
  siteRatings?: { source: "hardcover" | "goodreads" | "amazon"; rating: number; count: number | null }[];
  /** A summary a site wrote from its own reviews. Never counts as a review; absent when there is none. */
  siteSummaries?: { source: "amazon"; text: string; url: string | null }[];
  /** Null when no Reddit comment and no also-liked book is saved. Absent from older servers. */
  reddit?: DiscoverReddit | null;
  summary: {
    /** Each is "Topic: text"; the topic "Narration", from Audible reviews only, comes last. */
    points: string[];
    audibleReviews: number;
    criticReviews: number;
    /** How many reviews from each source the summary read. Absent from older servers and older summaries. */
    sources?: { audible: number; hardcover: number; goodreads: number; reddit: number; critics: number };
  } | null;
  summaryState: "ready" | "nothing" | "ai_off" | "limit" | "failed" | "deferred";
}

/** A tab on the Discover browse page. `awards` also covers each single award id. */
export type DiscoverBrowseSource = "for_you" | "top_picks" | "npr" | "goodreads" | "guardian" | "collider" | "hardcover" | "book_clubs" | "awards";

/** newest: latest year first; oldest: earliest first; source: grouped by source. */
export type DiscoverBrowseSort = "newest" | "oldest" | "source";

/** The kinds of list the browse headers can be narrowed to. */
export type DiscoverBrowseGroup = "readers" | "critics" | "awards";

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
  /** Personal rows and, for earlier builds, the shared Highly recommended row. Only on page 1. */
  pinned: DiscoverBrowseHeader[];
  /** Shared Highly recommended row for Lists and awards. Only on page 1 of a taste build. */
  everyone?: DiscoverBrowseHeader;
  rateNext?: DiscoverRateBook[];
  learned?: DiscoverLearned[];
  /** Only on page 1. Missing when there are no personal picks, and from older servers. */
  today?: DiscoverTodaysPick;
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

/** One year of a list, opened with GET /discover/browse/headers/:headerId. */
export interface DiscoverListYear {
  year: number | null;
  headerId: string;
  total: number;
}

/**
 * GET /discover/lists: the lists this reader can open in the Lists and awards view, each with its years, newest first.
 * One entry per list within a source, for example NPR Sci-fi & fantasy and NPR Nonfiction, so each year appears once.
 */
export interface DiscoverListsResponse {
  lists: {
    /** Stable and unique, for example "npr:sff", "goodreads_choice:fantasy", "guardian" or "hardcover:<list>". */
    key: string;
    /** The source the list comes from; several entries can share one. */
    id: DiscoverListId;
    /** Names the category where the source has several, for example "NPR Books We Love: Sci-fi & fantasy". */
    title: string;
    about: string;
    years: DiscoverListYear[];
  }[];
}

/**
 * Where a Latest card comes from. Clients show a source they do not know with `sourceName` alone, so later sources
 * (article feeds, pasted links) need no client change. web: a list a web search found; `sourceName` is the site's
 * own name and `articleUrl` the page, and there is no `link`, as Lists and awards does not hold these.
 */
export type DiscoverLatestGroup = "web" | "readers" | "critics" | "clubs" | "awards";

export type DiscoverLatestSource = DiscoverListId | "award" | "made_for_you" | "web" | "book_clubs";

/**
 * list: a list or award year that came out; update: books were added to a list already seen; made: a list the
 * taste engine built for this reader. Clients show a kind they do not know as a list.
 */
export type DiscoverLatestKind = "list" | "update" | "made" | "web_consensus";

/** Why a made list, or a list's matches, is there: plain values for each client to word. */
export type DiscoverLatestReason =
  | { kind: "finished"; title: string }
  | { kind: "rated"; title: string; rating: number }
  | { kind: "liked"; title: string }
  | { kind: "reading"; title: string }
  | { kind: "seed"; title: string };

export interface DiscoverLatestCover {
  workKey: string;
  title: string;
  coverUrl: string | null;
}

/** One list in the Latest feed. */
export interface DiscoverLatestCard {
  /** Stable across loads and builds, for example "list:npr:sff:2026", "award:hugo:2026" or "made:more_like:<workKey>". */
  id: string;
  kind: DiscoverLatestKind;
  source: DiscoverLatestSource;
  /** Only when source is "award". */
  awardId?: DiscoverAwardId;
  /** The source's name in English, for a client that does not know the source. */
  sourceName: string;
  title: string;
  /** When the card is dated, as an ISO time. */
  datedAt: string;
  /**
   * published: the source's own date; first_seen: the source gives none, so when BookOrbit first saw it; year: only
   * the year the list is for is known, so show the year alone.
   */
  dated: "published" | "first_seen" | "year";
  /** Up to four, best matches first, then the list's own order. */
  covers: DiscoverLatestCover[];
  books?: DiscoverItem[];
  group?: DiscoverLatestGroup;
  /** Matched books on the list this reader can see. */
  total: number;
  /** Visible entries on the full web article list, including entries without a provider match. */
  articleTotal?: number;
  /** How many match this reader's taste. Equals total on a made list. */
  matched: number;
  /** How many are already in a library this reader can open. */
  inLibrary: number;
  /** Only on an update: books added since the reader last opened it, or since it was first seen. */
  added?: number;
  /** Always on a made list; on a list when one of the reader's books is behind most of its matches. */
  reason?: DiscoverLatestReason;
  /** Opens the same list or award year in the Lists and awards view. Absent on a made list. */
  link?: RecommendationLink;
  /** The source's own page. Absent on a made list. */
  articleUrl?: string;
  links?: { name: string; url: string }[];
  /** Only in `opened`: when this reader last opened it. */
  openedAt?: string;
  saved?: true;
}

/** GET /discover/latest. The same `rankedAt` means the same cards in the same order. */
export interface DiscoverLatestResponse {
  rankedAt: string;
  personal: DiscoverPersonalState;
  restricted: boolean;
  /** Not yet opened by this reader, best first. At most 30. */
  cards: DiscoverLatestCard[];
  /** Opened by this reader and still current, last opened first. At most 20. */
  opened: DiscoverLatestCard[];
  pick?: { item: DiscoverItem; cardId: string };
}

export interface DiscoverArticleBook {
  position: number;
  title: string;
  author: string;
  series: string | null;
}

export interface DiscoverWebArticle {
  entries: ({ position: number; workKey: string } | DiscoverArticleBook)[];
  shown: number;
  named: number | null;
}

/** GET /discover/latest/cards/:cardId?page= */
export interface DiscoverLatestCardPage {
  card: DiscoverLatestCard;
  /** The best 50 matches, best first, on page 1 only. */
  best: DiscoverItem[];
  /** Every other book in the list's own order, matches past the first 50 included, 50 a page. */
  rest: DiscoverItem[];
  article?: DiscoverWebArticle;
  page: number;
  /** Pages of `rest`, at least 1. */
  pageCount: number;
  /** True when the reader has content limits, as on the feed: a saved copy should not keep a book the server now hides. */
  restricted: boolean;
}

export interface DiscoverSavedResponse {
  savableLists?: ("award" | "list")[];
  books: Array<DiscoverItem & { savedAt: string }>;
  lists: Array<DiscoverLatestCard & { savedAt: string }>;
  page: number;
  pageCount: number;
}

export interface DiscoverDismissalsResponse {
  books: Array<Pick<DiscoverItem, "workKey" | "title" | "authors"> & { seriesName?: string; coverUrl?: string; hiddenAt: string }>;
  page: number;
  pageCount: number;
}

export interface DiscoverMyReviewsSettings {
  enabled: boolean;
  /** Ranking by taste and the opinions AI are on, so notes may be sent and the switch is shown. */
  available: boolean;
  /** The reader has been shown that their notes are sent. Nothing is sent before. */
  shown: boolean;
}

/** What the last search for book lists on the web came to, as the Discovery settings show it. */
export interface DiscoverWebListsRun {
  startedAt: string;
  lists: { listId: string; title: string; url: string; books: string[] }[];
  /** Why the run stopped early, when it did. */
  stopped?: "search" | "model" | "error" | "time";
}

/** More Reddit lookup failures than this in 24 hours alerts the admins. */
export const DISCOVER_LOOKUP_FAILURE_ALERT = 50;

export type DiscoverLookupFailure = "timeout" | "server_error" | "rate_limit" | "ai" | "other";

export interface DiscoverReviewFetching {
  settings: {
    /** Enables unattended Goodreads review lookups across the library. Defaults to false. */
    goodreadsReviews: boolean;
    redditReadsPerMonth: number | null;
    redditBooksPerDay: number;
  };
  goodreads: {
    enabled: boolean;
    /** The saved setting for unattended lookups. */
    on: boolean;
    booksWithReviews: number;
    lastStop: { at: string; status: number | null; reason: "challenge" | "refused" | "too many requests" } | null;
    /** Goodreads stopped the worker twice and it needs an administrative restart. */
    off: boolean;
  };
  reddit: {
    enabled: boolean;
    month: string;
    reads: number;
    cap: number;
    defaultReads: number;
    reviewReads: number;
    reviewCap: number;
    readsKeptForOpens: number;
    booksToday: number;
    /** Lookups that failed in the last 24 hours; absent when none did. */
    failures?: { count: number; reason: DiscoverLookupFailure; at: string };
    background: "off" | "waiting" | "resting" | "monthly_reserve" | "stopped";
    stopped: "credit" | "cap" | null;
  };
}

export type DiscoverReviewFetchingUpdate = Partial<DiscoverReviewFetching["settings"]> & { restartGoodreads?: boolean };
