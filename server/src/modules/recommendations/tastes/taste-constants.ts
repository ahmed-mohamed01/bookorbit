/** Every number that decides a reader's tastes. Likeness is in standard scores: 0 is an ordinary pair of books. */

/** Two groups join while their books are on average this alike. Only for a reader's first tastes. */
export const JOIN = 0.5;
/** The same for a new taste beside saved ones: those had the first choice of its books. */
export const JOIN_NEW = 0.9;
/** A book joins a second taste when it is at least this near to its core. */
export const SECOND = 0.9;
/** The share of SECOND that is enough for a book on the taste's own subject: another mood may cost it the rest. */
export const SECOND_ON_SUBJECT = 0.7;
/** A book leaves a taste once it trails the usual book there by this much, on nearness and subject together. */
export const TRAIL = 1.7;
/** Smaller tastes lose nobody: there is no usual book to trail. */
export const TRAIL_FROM_BOOKS = 4;
/** A book is as near to a taste as to its nearest few books there. */
export const NEAREST = 5;
export const MAX_TASTES = 12;
/** From this verdict a single book can be a taste: five stars, or read again. */
export const TOP_VERDICT = 0.9;

/** The least fit that lets a book into a taste, and into a taste of one book. */
export const FIT_FLOOR = 0.9;
export const FIT_FLOOR_ALONE = 1.2;
/** Added to either, and to what the taste's own books reach. Below zero, as the order puts a weaker fit further down. */
export const FIT_MARGIN = -0.5;
/** A book counts against itself by a share of what its likeness to a disliked book is above this. */
export const AGAINST_FROM = 1;
export const AGAINST_SHARE = 0.5;
/** How much more like the disliked book than like the taste it must be: one book is often nearer than the mean of several. */
export const AGAINST_OVER_FIT = 0.5;
/**
 * What a loved book adds to the score of books near it: this share of how much nearer they are to it than to the taste, for
 * each point of its rating over PULL_OVER. So 0.3 at ten out of ten, and nothing below PULL_FROM. A fit is a mean of five
 * books, so a book beside one loved book alone would else gain nothing from it, and more than this would let one book lead.
 */
export const PULL_STEP = 0.1;
export const PULL_OVER = 7;
export const PULL_FROM = 8;
/** Tastes stay as saved when under this share of the books they were judged on still have a record. */
export const JUDGED_SHARE = 0.8;
