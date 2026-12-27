import type {
  DiscoverAwardId,
  DiscoverItem,
  DiscoverLatestCard,
  DiscoverLatestCover,
  DiscoverLatestReason,
  DiscoverLatestSource,
  RecommendationLink,
} from '@bookorbit/types';

import { DAY_MS } from '../discover.constants';

/** A card as saved with the reader's ranking. */
export type LatestStoredCard = Omit<DiscoverLatestCard, 'openedAt' | 'saved'>;

export const LATEST_MAX_CARDS = 30;
export const LATEST_MAX_OPENED = 20;
/** A list or award year leaves the feed this long after the date it is shown with; it stays in the year chips. */
export const LATEST_LIST_WINDOW_DAYS = 120;
/** Made lists are about what the reader did lately, so they go sooner. */
export const LATEST_MADE_WINDOW_DAYS = 30;
/** Fewer matches than this and the list says nothing about this reader. */
export const LATEST_MIN_MATCHED = 2;
/** Books added to a list already seen that make it news again. */
export const LATEST_MIN_ADDED = 2;
export const LATEST_MIN_MADE = 4;
/** Ranked again after this long even with nothing new, so old cards age out. */
export const LATEST_RERANK_DAYS = 7;
const FRESH_HALF_LIFE_DAYS = 21;
const FIT_WEIGHT = 0.7;
const COVERS = 4;
/** Diversity: at most this many cards of one source, and of one lane, in any run of `window` cards. */
const SAME_SOURCE = { max: 2, window: 6 };
const SAME_LANE = { max: 3, window: 6 };
const MADE_RUN = { max: 1, window: 3 };

/** Where a card comes from, before the reader's books are counted. Later card sources plug in here. */
export interface LatestDraft {
  id: string;
  kind: 'list' | 'made' | 'web_consensus';
  source: DiscoverLatestSource;
  awardId?: DiscoverAwardId;
  sourceName: string;
  title: string;
  /** The source's own date. */
  publishedAt: Date | null;
  /** The year the list is for. */
  year: number | null;
  /** Without a date of its own, roughly when in its year it comes out (awards). */
  month?: number;
  lane: string | null;
  link?: RecommendationLink;
  articleUrl?: string;
  links?: DiscoverLatestCard['links'];
  reason?: DiscoverLatestReason;
}

export interface LatestSeen {
  firstSeenAt: Date;
  baseline: boolean;
  entries: Record<string, string>;
}

export interface CountedBook {
  item: Pick<DiscoverItem, 'workKey' | 'title' | 'coverUrl' | 'ebook' | 'audiobook'>;
  /** The match score, out of 100, when the book matches the reader. */
  fit?: number;
  /** The reader's book behind the match. */
  by?: string;
}

export interface LatestCandidate extends LatestStoredCard {
  lane: string | null;
  score: number;
}

function endOfYear(year: number): Date {
  return new Date(Date.UTC(year, 11, 31, 23, 59, 59));
}

/**
 * When a card is dated, honestly: the source's own date; when there is none, when BookOrbit first saw it, but never
 * later than the end of its year; and a list seen on the feed's first run, which may be years old, by its year alone.
 */
export function cardDate(draft: LatestDraft, seen: LatestSeen | undefined, now: Date): Pick<DiscoverLatestCard, 'datedAt' | 'dated'> {
  if (draft.publishedAt) return { datedAt: draft.publishedAt.toISOString(), dated: 'published' };
  if (draft.year !== null && (!seen || seen.baseline)) {
    const estimate = new Date(Date.UTC(draft.year, (draft.month ?? 12) - 1, 1));
    return { datedAt: new Date(Math.min(estimate.getTime(), now.getTime())).toISOString(), dated: 'year' };
  }
  const first = seen?.firstSeenAt ?? now;
  const capped = draft.year !== null ? new Date(Math.min(first.getTime(), endOfYear(draft.year).getTime())) : first;
  return { datedAt: capped.toISOString(), dated: 'first_seen' };
}

function ageDays(at: string, now: Date): number {
  return Math.max(0, (now.getTime() - new Date(at).getTime()) / DAY_MS);
}

function inLibrary({ ebook, audiobook }: CountedBook['item']): boolean {
  return ebook.ownedBookId !== null || audiobook.ownedBookId !== null;
}

/** Up to [limit] matches, best first, then every other book in the list's own order. */
export function splitMatches<T extends CountedBook>(books: T[], limit = Infinity): { best: T[]; rest: T[] } {
  const best = books
    .map((book, index) => ({ book, index }))
    .filter(({ book }) => book.fit !== undefined)
    .sort((a, b) => (b.book.fit ?? 0) - (a.book.fit ?? 0) || a.index - b.index)
    .slice(0, limit)
    .map(({ book }) => book);
  const shown = new Set(best);
  return { best, rest: books.filter((book) => !shown.has(book)) };
}

function covers(books: CountedBook[], consensus: boolean): DiscoverLatestCover[] {
  const { best, rest } = splitMatches(books);
  const ordered = consensus ? books : [...best, ...rest];
  const withCover = [...ordered.filter(({ item }) => item.coverUrl), ...ordered.filter(({ item }) => !item.coverUrl)];
  return withCover.slice(0, COVERS).map(({ item }) => ({ workKey: item.workKey, title: item.title, coverUrl: item.coverUrl }));
}

/** The reader's book behind at least half the matches, for "after X". */
function leadingSeed(books: CountedBook[]): string | undefined {
  const counts = new Map<string, number>();
  const matched = books.filter(({ fit }) => fit !== undefined);
  for (const { by } of matched) if (by) counts.set(by, (counts.get(by) ?? 0) + 1);
  const [title, count] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  return title && count! * 2 >= matched.length ? title : undefined;
}

function additionsSince(seen: LatestSeen, openedAt: Date | undefined, keys?: ReadonlySet<string>): number[] {
  const since = Math.max(seen.firstSeenAt.getTime(), openedAt?.getTime() ?? 0);
  return Object.entries(seen.entries)
    .filter(([key, at]) => (!keys || keys.has(key)) && new Date(at).getTime() > since)
    .map(([, at]) => new Date(at).getTime());
}

/**
 * Whether a draft could still be in the feed, from its date and the entries seen alone: lets the feed skip counting
 * the books of lists long past their window.
 */
export function latestInWindow(draft: LatestDraft, seen: LatestSeen | undefined, now: Date, openedAt?: Date): boolean {
  if (draft.kind === 'web_consensus' || draft.source === 'book_clubs') return true;
  const window = draft.kind === 'made' ? LATEST_MADE_WINDOW_DAYS : LATEST_LIST_WINDOW_DAYS;
  if (ageDays(cardDate(draft, seen, now).datedAt, now) <= window) return true;
  if (draft.kind === 'made' || !seen) return false;
  const additions = additionsSince(seen, openedAt).filter((at) => ageDays(new Date(at).toISOString(), now) <= window);
  return additions.length >= LATEST_MIN_ADDED;
}

/**
 * Counts one draft's books for the reader and decides whether it belongs in the feed: dated within its window,
 * enough matches, and for an old list, enough books added since it was first seen. Returns undefined to leave it out.
 */
export function latestCandidate(
  draft: LatestDraft,
  books: CountedBook[],
  seen: LatestSeen | undefined,
  now: Date,
  openedAt?: Date,
  /** Describe the card even when it does not belong in the feed, for a card opened from elsewhere. */
  force = false,
): LatestCandidate | undefined {
  const made = draft.kind === 'made';
  const counted = made ? books.map((book) => ({ ...book, fit: book.fit ?? 0 })) : books;
  const matched = counted.filter(({ fit }) => fit !== undefined).length;
  const consensus = draft.kind === 'web_consensus';
  const club = draft.source === 'book_clubs';
  const eligible = consensus || club ? counted.length > 0 : made ? counted.length >= LATEST_MIN_MADE : matched >= LATEST_MIN_MATCHED;
  if (!force && !eligible) return undefined;

  let date = cardDate(draft, seen, now);
  let kind: DiscoverLatestCard['kind'] = draft.kind;
  let added: number | undefined;
  const window = made ? LATEST_MADE_WINDOW_DAYS : LATEST_LIST_WINDOW_DAYS;
  if (!force && !consensus && !club && ageDays(date.datedAt, now) > window) {
    if (made || !seen) return undefined;
    // An old list is news again only for books added after it was first seen, and after the reader last opened it.
    const additions = additionsSince(seen, openedAt, new Set(counted.map(({ item }) => item.workKey)));
    if (additions.length < LATEST_MIN_ADDED) return undefined;
    const newest = new Date(Math.max(...additions)).toISOString();
    if (ageDays(newest, now) > window) return undefined;
    date = { datedAt: newest, dated: 'first_seen' };
    kind = 'update';
    added = additions.length;
  }

  const fits = counted.flatMap(({ fit }) => (fit === undefined ? [] : [fit]));
  const average = fits.reduce((total, fit) => total + fit, 0) / Math.max(1, fits.length);
  const fitPart = 0.5 * Math.min(1, matched / 5) + 0.2 * (matched / Math.max(1, counted.length)) + 0.3 * Math.min(1, average / 100);
  const fresh = 0.5 ** (ageDays(date.datedAt, now) / FRESH_HALF_LIFE_DAYS);
  const seed = draft.kind === 'list' ? leadingSeed(counted) : undefined;
  const reason = consensus ? undefined : (draft.reason ?? (seed ? ({ kind: 'seed', title: seed } as const) : undefined));
  return {
    id: draft.id,
    kind,
    source: draft.source,
    ...(draft.awardId ? { awardId: draft.awardId } : {}),
    sourceName: draft.sourceName,
    title: draft.title,
    ...date,
    covers: covers(counted, consensus),
    total: counted.length,
    matched,
    inLibrary: counted.filter(({ item }) => inLibrary(item)).length,
    ...(added !== undefined ? { added } : {}),
    ...(reason ? { reason } : {}),
    ...(draft.link ? { link: draft.link } : {}),
    ...(draft.articleUrl ? { articleUrl: draft.articleUrl } : {}),
    ...(draft.links ? { links: draft.links } : {}),
    lane: made ? 'made' : draft.lane,
    score: FIT_WEIGHT * fitPart + (1 - FIT_WEIGHT) * fresh,
  };
}

function tooMany(placed: LatestCandidate[], { max, window }: { max: number; window: number }, same: (card: LatestCandidate) => boolean): boolean {
  return placed.slice(-(window - 1)).filter(same).length >= max;
}

/**
 * Best first by taste fit and freshness, then placed so no source, lane or run of made lists takes over: each card
 * goes to the first place where it breaks no rule, or last when it breaks one everywhere. Ties fall back to the id,
 * so the same inputs always give the same order.
 */
export function rankLatest(candidates: LatestCandidate[]): LatestStoredCard[] {
  const pending = [...candidates].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const placed: LatestCandidate[] = [];
  while (pending.length) {
    const index = pending.findIndex(
      (card) =>
        !tooMany(placed, SAME_SOURCE, ({ source }) => source === card.source) &&
        !(card.lane && tooMany(placed, SAME_LANE, ({ lane }) => lane === card.lane)) &&
        !(card.kind === 'made' && tooMany(placed, MADE_RUN, ({ kind }) => kind === 'made')),
    );
    placed.push(...pending.splice(Math.max(0, index), 1));
  }
  return placed.map(withoutRanking);
}

/** The card as stored and served, without what only ranking needs. */
export function withoutRanking(card: LatestCandidate | LatestStoredCard): LatestStoredCard {
  const copy: Partial<LatestCandidate> = { ...card };
  delete copy.lane;
  delete copy.score;
  return copy as LatestStoredCard;
}
