export const MAX_SEEDS = 30;
export const MAX_SEED_MATCH_ATTEMPTS = 60;
export const MAX_SEEDS_PER_SERIES = 2;
export const MAX_SEEDS_PER_AUTHOR = 3;
export const MAX_DISLIKED_SEEDS = 5;
export const MAX_READER_TITLES = 1000;

export const SEED_WEIGHTS = {
  ratedFive: 1,
  ratedFour: 0.8,
  rereading: 0.9,
  keptGoing: 0.8,
  finished: 0.6,
  ratedThree: 0.3,
  ratedTwo: -0.5,
  abandoned: -0.7,
  ratedOne: -1,
} as const;
export const KEPT_GOING_SERIES_BOOKS = 3;
export const UNIT_SERIES_BONUS = 0.25;
export const MAX_UNIT_WEIGHT = 1.5;
export const RECENCY_HALF_LIFE_DAYS = 365;
export const MIN_RECENCY = 0.25;
/** Shorter than for seeds: a book once loved stays a good lead, while the genre in the mood for moves on. */
export const LANE_HALF_LIFE_DAYS = 120;
export const MIN_LANE_RECENCY = 0.05;

export const SCORE_WEIGHTS = { similar: 0.45, genre: 0.2, rating: 0.15, curated: 0.2 } as const;
/**
 * With ranking by feel on, the six parts of `2026-12-19-discover-scoring-design.md`: readers linking the pick to the
 * reader's books (similar), taste match (feel), reader reception (rating), critics, awards and lists (curated) and lane
 * fit (genre). Starting values, to tune with the reader.
 */
export const FEEL_SCORE_WEIGHTS = { similar: 0.3, feel: 0.2, rating: 0.18, critics: 0.1, curated: 0.12, genre: 0.1 } as const;
export const DISLIKED_VOTE_FACTOR = 0.5;
export const SIMILAR_SATURATION = 1.2;
export const CURATED_SATURATION = 1.5;
export const AUDIBLE_RATING_PRIOR = { count: 500, average: 4.3 } as const;
export const AUDIBLE_RATING_FLOOR = 4;
export const AUDIBLE_RATING_SPAN = 0.8;
export const MISSING_RATING_PART = 0.4;
export const LANE_PRIOR = 1;
export const UNKNOWN_LANE_PART = 0.5;
export const AWARD_WEIGHTS = { winner: 1, nominee: 0.6 } as const;
export const DISMISSED_AUTHOR_PENALTY = 0.7;
/** A liked book's author gets a small lift; any penalty on the author wins over it. */
export const LIKED_AUTHOR_BOOST = 1.1;
export const RATED_ONE_AUTHOR_PENALTY = 0.5;
export const MIN_FOR_YOU_SCORE = 35;
export const MIN_CURATED_WITHOUT_VOTES = 0.5;
export const MAX_SIGNALS = 3;
export const MIN_SIGNAL_PART = 0.5;

export const AUDIBLE_ASIN_PATTERN = /^[A-Z0-9]{10}$/;
export const AUDIBLE_SEARCH_LIMIT = 5;
/** While the new engine is on: a store can list a series' later volumes before the book asked for. */
export const AUDIBLE_TASTE_SEARCH_LIMIT = 20;
/** The most Audible allows. It often has fewer. */
export const AUDIBLE_SIMILAR_LIMIT = 50;
export const AUDIBLE_PRODUCTS_BATCH_SIZE = 40;
/** The stores with English catalogs large enough to be worth asking about another store's ID. */
export const READER_TITLE_DOMAINS = ['com', 'co.uk'] as const;
export const AUDIBLE_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;
export const AUDIBLE_REQUEST_SPACING_MS = 300;
export const AUDIBLE_TITLE_RESPONSE_GROUPS = 'product_desc,product_attrs,contributors,media,series,rating,category_ladders';
export const WIKIPEDIA_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const DISCOVER_MAX_BUILD_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const DISCOVER_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const DISCOVER_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const DISCOVER_READER_TITLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Part of every cache key. Raise it when DiscoverTitle gains a field, so saved answers without it are asked for again. */
export const DISCOVER_CACHE_VERSION = 3;
/** The same for Goodreads answers, apart because each costs part of a small daily budget to ask again. */
export const GOODREADS_CACHE_VERSION = 2;
export const DISCOVER_EMPTY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DISCOVER_CLAIM_LEASE_MS = 60 * 60 * 1000;
export const DISCOVER_RETRY_MS = 60 * 60 * 1000;
export const DISCOVER_SOURCE_FAILURE_RETRY_MS = DISCOVER_RETRY_MS + 5 * 60 * 1000;
export const DISCOVER_DISMISSAL_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

export const FIRST_SERIES_INDEX = '1';
export const PODCAST_DELIVERY_TYPE_PATTERN = /^podcast/i;
// A novel can say "As Dramatised by the BBC" or "BBC Radio 4 Book of the Week", and "Book 1 of 3" is a whole book.
export const EXCLUDED_PICK_TITLE_PATTERN =
  /\b(?:(?<!\b(?:as|now)\s+)dramati[sz](?:ed|ations?)|bbc\s+radio(?!\s+\d(?:['’]s)?\s+book\b)|(?:full-cast|radio)\s+dramas?|box(?:ed)?[\s-]*sets?|omnibus|complete\s+(?:series|trilogy|saga)|(?:books|volumes)\s+\d+\s*(?:[-–—&]|to|through|and)\s*\d+|part\s+\d+\s+of\s+\d+)\b|\(\s*\d+\s+of\s+\d+\s*\)/i;
/** The part of it that holds even for a collection offered as the start of its series. */
export const OTHER_EDITION_PATTERN =
  /\b(?:(?<!\b(?:as|now)\s+)dramati[sz](?:ed|ations?)|bbc\s+radio(?!\s+\d(?:['’]s)?\s+book\b)|(?:full-cast|radio)\s+dramas?|box(?:ed)?[\s-]*sets?|complete\s+(?:series|trilogy|saga)|part\s+\d+\s+of\s+\d+)\b|\(\s*\d+\s+of\s+\d+\s*\)/i;
export const COMPANION_TITLE_PATTERN = /\b(?:study guide|summary|analysis|workbook|graphic novel|preview|sampler|sneak peek|excerpt)\b/i;

export const VOTE_WEIGHT_DECAY = 0.1;
export const SINGLE_SEED_POSITION_LIMIT = 5;
export const MAX_PICKS_PER_SECTION = 20;
export const MAX_FOR_YOU_PER_AUTHOR = 2;
export const MIN_FOR_YOU_PICKS = 4;
export const MIN_BECAUSE_PICKS = 5;
export const MIN_LIGHTER_PICKS = 3;
export const BECAUSE_POSITION_LIMIT = 10;

export const CURATED_LIST_WEIGHTS = { winner: 0.8, nominee: 0.4, npr: 0.6, guardian: 0.7, shelf: 0.5, hardcover: 0.5 } as const;
export const BROWSE_HEADER_CAP = 8;
/** For you drops owned and read books from this row, so it gets enough to still fill one. */
export const HIGHLY_RECOMMENDED_FULL_CAP = 40;
export const BROWSE_SHOW_ALL_PAGE_SIZE = 50;
export const HIGHLY_RECOMMENDED_MIN_SOURCES = 3;
export const MIN_LANE_PICKS = 6;
export const MAX_LANE_PICKS = 12;
export const MIN_LANE_SCORE = 25;
export const MIN_LIST_PICKS = 4;
export const NONFICTION_PERSONAL_MIN = 5;
export const NONFICTION_WEIGHTS = { curated: 0.55, rating: 0.35, recent: 0.1 };
export const MAX_CURATED_LOOKUPS = 60;
export const GOODREADS_VOTE_WEIGHT = 0.7;
export const VOTE_AGREEMENT_WEIGHT = 0.3;
export const BECAUSE_FINISHED_DAYS = 30;
export const DAY_MS = 86_400_000;
export const EXPOSURE_ROTATION_HEAD = 4;
export const EXPOSURE_ROTATION_WINDOW = 8;
// A recent appearance discounts a match by at most 65%. Recovery takes 2 to 6 days by strength.
export const EXPOSURE_ROTATION_FLOOR = 0.35;
export const EXPOSURE_RECOVERY_DAYS = 3;
export const REQUEST_SEED_LIMIT = 5;
export const REQUEST_SEED_DAYS = 90;
export const REQUEST_SEED_WEIGHT = 0.5;
/** A like is the reader saying "more like this", as strong as a recent five-star read. */
export const LIKED_SEED_WEIGHT = SEED_WEIGHTS.ratedFive;
export const MAX_LIKED_SEEDS = 10;
/** A like asks for a rebuild after a short wait, so a run of likes becomes one build. */
export const DISCOVER_LIKE_BUILD_DELAY_MS = 2 * 60 * 1000;
export const PASS_GAP_MS = 5 * 60 * 1000;
export const REVIEWS_WAITING_BUILD_DELAY_MS = 15 * 60 * 1000;
/** No note is sent sooner after the reader was told, so that they can still turn it off. */
export const REVIEW_NOTICE_WAIT_MS = 10 * 60 * 1000;
export const RATE_NEXT_DAYS = 60;
export const RATE_NEXT_LIMIT = 3;
