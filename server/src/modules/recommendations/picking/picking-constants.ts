/** Every number that decides which books are picked by taste. A fit is in standard scores, as in `tastes/`. */

/**
 * The parts of a pick's score. `feel` is the fit to the taste here, and `curated` what awards and lists say. The fit already
 * covers the genre, and critics only keep out what was poorly received.
 */
export const TASTE_SCORE_WEIGHTS = { feel: 0.45, similar: 0.2, rating: 0.13, curated: 0.17, critics: 0, genre: 0 } as const;
/** What each award body or list source that names a book counts beside an award it won. */
export const SOURCE_SHARE = 0.35;
/** Higher needs more awards and lists for the same part of the score. */
export const PRAISE_SATURATION = 1.2;
/** The fit, less what counts against the book, that takes its part to 1. */
export const FIT_RANGE = 2.5;
/** Starting books each shown taste gets before the rest are chosen by strength. */
export const SEEDS_PER_TASTE = 2;
/** What a link from a book the reader liked counts in another of their tastes. */
export const OTHER_TASTE_SHARE = 0.5;
/** An Audible rating this high from this many people speaks for a book by itself. */
export const LOVED_RATING = 4.3;
export const LOVED_RATING_COUNT = 5_000;
/** Keep a taste's rating bar from relying on just one or two of its books. */
export const MIN_RATED_TASTE_BOOKS = 3;
/** Even the smallest tastes need this many listeners for a rating to stand alone. */
export const MIN_TASTE_RATING_COUNT = 500;
/** Use the lower quartile so a few popular books cannot set the count for a taste. */
export const TASTE_RATING_COUNT_QUANTILE = 0.25;
/** Use the taste's median stars to keep the bar in line with its own books. */
export const TASTE_RATING_QUANTILE = 0.5;
/** The source and list family identify a saved list across editions. */
export const LIST_IDENTITY_PARTS = 2;
/** Different award bodies and list sources that speak for a book by themselves. */
export const MIN_SOURCES = 3;
/** An Audible rating this many people gave is settled enough to call a book poorly received. */
export const POOR_RATING_COUNT = 100;
export const MAX_OUTSIDE_PICKS = 8;
/** Picks with a record that get their vectors in the build itself, best first. The rest wait for a later one. */
export const MAX_FILLED_PICKS = 300;
export const JUDGE_PAGE = 200;
