const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;

/** Fetches look like any polite crawler: named, with no browser disguise. */
export const WEB_USER_AGENT = 'BookOrbit (book list finder)';

export const WEB_DEFAULT_MODEL = 'qwen3:8b';
export const WEB_DEFAULT_LOCAL_TIMEOUT_SECONDS = 120;
export const WEB_MIN_LOCAL_TIMEOUT_SECONDS = 15;
/** With the cloud try after it, still inside a ten-minute background turn. */
export const WEB_MAX_LOCAL_TIMEOUT_SECONDS = 300;
export const WEB_DEFAULT_INTERVAL_HOURS = 24;
export const WEB_DEFAULT_QUERIES = 6;
export const WEB_MAX_QUERIES = 10;
export const WEB_MIN_INTERVAL_HOURS = 6;
export const WEB_MAX_INTERVAL_HOURS = 24 * 14;

export const WEB_EXCLUDED_HOSTS = {
  'reddit.com': 'Reddit threads reader',
  'redd.it': 'Reddit threads reader',
  'audible.com': 'Audible store',
  'amazon.com': 'Amazon store',
} as const;

/** Search results read per query, after those already read or refused are passed over. */
export const WEB_PAGES_PER_QUERY = 3;
/** Between one outbound request and the next, so a run never bursts at a search engine or a site. */
export const WEB_REQUEST_SPACING_MS = 4 * SECOND_MS;
export const WEB_SEARCH_TIMEOUT_MS = 30 * SECOND_MS;
export const WEB_SEARCH_MAX_BYTES = 2 * 1024 * 1024;
export const WEB_PAGE_TIMEOUT_MS = 20 * SECOND_MS;
export const WEB_PAGE_MAX_BYTES = 3 * 1024 * 1024;
export const WEB_ROBOTS_MAX_BYTES = 256 * 1024;
export const WEB_MAX_REDIRECTS = 4;
/** About 4000 tokens: a long list fits, and a model with an 8k window still has room to answer. */
export const WEB_PART_MAX_CHARS = 16_000;
export const WEB_TEXT_MAX_CHARS = 80_000;
export const WEB_MODEL_TIMEOUT_MS = 180 * SECOND_MS;
export const WEB_MODEL_MAX_BOOKS = 60;
/** Fewer real books than this and the page is not a list worth a card. */
export const WEB_MIN_BOOKS = 4;

/** A page read before is read again after this, as lists get updated. */
export const WEB_RECHECK_MS = 30 * DAY_MS;
/** An unfinished reread of an older list is tried daily this often, then waits like any other page. */
export const WEB_UNFINISHED_TRIES = 3;
/** A refusal is respected this long before the page is tried again. */
export const WEB_REFUSED_MS = 90 * DAY_MS;
/** Errors stretch the wait before the next run, doubling up to this. */
export const WEB_MAX_BACKOFF_MS = 7 * DAY_MS;
/** A search where more than this share of its engines failed counts as a failed search. */
export const WEB_FAILED_ENGINE_SHARE = 0.5;
/** Stored web lists drop out of the feed once this old, as Latest does with any list. */
export const WEB_LIST_MAX_AGE_MS = 120 * DAY_MS;
/** Latest reads at most this many web lists, newest first, so their books stay a bounded read. */
export const WEB_LISTS_SHOWN = 40;
/** A run stops starting new work after this, well inside its lease, so two runs never overlap. */
export const WEB_RUN_BUDGET_MS = 75 * 60 * SECOND_MS;
export const WEB_RUN_LEASE_MS = 2 * HOUR_MS;
/** Books looked up per page: the rest are retried on later runs. */
export const WEB_MAX_LOOKUPS_PER_PAGE = 40;
export const WEB_TICK_MS = 10 * 60 * SECOND_MS;
export const WEB_DAY_MS = DAY_MS;
export const WEB_HOUR_MS = HOUR_MS;
