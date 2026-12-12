export const MAX_SEEDS = 20;
export const MAX_SEED_MATCH_ATTEMPTS = 40;
export const MAX_SEEDS_PER_SERIES = 2;
export const MAX_SEEDS_PER_AUTHOR = 3;

export const AUDIBLE_ASIN_PATTERN = /^[A-Z0-9]{10}$/;
export const AUDIBLE_SEARCH_LIMIT = 5;
export const AUDIBLE_SIMILAR_LIMIT = 20;
export const AUDIBLE_PRODUCTS_BATCH_SIZE = 40;
export const AUDIBLE_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;
export const AUDIBLE_REQUEST_SPACING_MS = 300;
export const AUDIBLE_TITLE_RESPONSE_GROUPS = 'product_desc,product_attrs,contributors,media,series,rating';
export const WIKIPEDIA_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const DISCOVER_MAX_BUILD_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const DISCOVER_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const DISCOVER_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const DISCOVER_DISMISSAL_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

export const FIRST_SERIES_INDEX = '1';
export const PODCAST_DELIVERY_TYPE_PATTERN = /^podcast/i;
export const EXCLUDED_PICK_TITLE_PATTERN =
  /\b(?:dramati[sz]ed|bbc\s+radio|(?:full-cast|radio)\s+dramas?|box(?:ed)?\s+set|omnibus|complete\s+series|books\s+\d+\s*[-–]\s*\d+)\b|\(\s*\d+\s+of\s+\d+\s*\)/i;

export const VOTE_WEIGHT_DECAY = 0.1;
export const SINGLE_SEED_POSITION_LIMIT = 5;
export const MAX_PICKS_PER_SECTION = 20;
export const MAX_FOR_YOU_PER_AUTHOR = 2;
export const MIN_FOR_YOU_PICKS = 4;
export const MAX_BECAUSE_SECTIONS = 3;
export const MIN_BECAUSE_PICKS = 5;
export const BECAUSE_POSITION_LIMIT = 10;
