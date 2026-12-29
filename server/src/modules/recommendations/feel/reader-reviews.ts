import { load } from 'cheerio';

import type { AudibleOpinions, AudibleReview, GuardianOpinion, OpinionSources } from '../opinions/opinion-sources';

export const RECORD_SOURCES = ['audible', 'guardian', 'npr', 'kirkus', 'bookmarks', 'hardcover', 'goodreads', 'reddit'] as const;
export type RecordSource = (typeof RECORD_SOURCES)[number];

export interface ReaderReview {
  id: string;
  text: string;
  rating: number;
  likes: number;
}

/** Hardcover's saved reviews in the feel cache, by work key. */
export const HARDCOVER_REVIEWS = 'hardcover-reviews';

export interface SavedReviews {
  savedAt: number;
  reviews: ReaderReview[];
}

export interface MoreText {
  /** NPR, Kirkus and Book Marks. */
  critics: GuardianOpinion[];
  hardcover: ReaderReview[];
  goodreads: ReaderReview[];
  /** Reddit comments naming the book. Thread talk, not reviews. */
  threads: string[];
}

export const NO_MORE_TEXT: MoreText = { critics: [], hardcover: [], goodreads: [], threads: [] };
export const MAX_REVIEWS_PER_SIDE = 15;

const MIN_REVIEW_CHARACTERS = 80;
/** A record reads 24,000 characters in all. */
const MAX_REVIEW_CHARACTERS = 4_000;
/** Finding the tags takes time that grows with the square of the length, and anyone can write a review. */
const MAX_HTML_CHARACTERS = 20_000;
const FAVOURABLE_RATING = 4;
const TITLES = { goodreads: 'Goodreads review', hardcover: 'Hardcover review' } as const;
type ExtraReaders = keyof typeof TITLES;

const TAG = /<(\/?)([a-z][a-z0-9-]*)(?![a-z0-9-])((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
const SPOILER_CLASS = /[\s"'/]class\s*=\s*(?:"(?:[^"]*\s)?|'(?:[^']*\s)?)?spoiler(?:container)?(?=["'\s/]|$)/i;
const WRITTEN_SPOILER = /<(\/?)spoiler(?![a-z0-9-])[^<>]*>|\((view|hide) spoiler\)\]?/gi;
const BLOCKS = 'blockquote,div,h1,h2,h3,h4,h5,h6,hr,li,ol,p,pre,table,td,th,tr,ul';

/** A review as plain text without its spoilers, or null when too little is left to learn from. */
export function usableReview(html: string): string | null {
  const $ = load(withoutSpoilers(storable(cut(html, MAX_HTML_CHARACTERS))), undefined, false);
  $('script,style,noscript,template').remove();
  $('br').replaceWith(' ');
  $(BLOCKS).before(' ').after(' ');
  const text = withoutWrittenSpoilers($.root().text().replace(/\s+/g, ' ')).replace(/\s+/g, ' ').trim();
  return text.length >= MIN_REVIEW_CHARACTERS ? cut(text, MAX_REVIEW_CHARACTERS).trimEnd() : null;
}

/** Without NUL characters and lone surrogates: a saved row that holds one cannot be read as jsonb. */
export function storable(text: string): string {
  return text.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '');
}

/** Never ends in half of a surrogate pair. */
function cut(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
}

/**
 * Works on the tags as written, not on a parsed tree: a parser ends an inline spoiler at the next paragraph, which would show the
 * rest of it.
 */
function withoutSpoilers(html: string): string {
  let kept = '';
  let from = 0;
  let hiding: string | null = null;
  let depth = 0;
  for (const tag of html.matchAll(TAG)) {
    const name = tag[2].toLowerCase();
    const closing = tag[1] === '/';
    if (hiding === null) {
      if (closing || (name !== 'spoiler' && !SPOILER_CLASS.test(tag[3]))) continue;
      kept += `${html.slice(from, tag.index)} `;
      hiding = name;
      depth = 1;
    } else if (name === hiding) {
      depth += closing ? -1 : 1;
      if (depth > 0) continue;
      hiding = null;
      from = tag.index + tag[0].length;
    }
  }
  return hiding === null ? kept + html.slice(from) : kept;
}

/** Removes spoilers whose markers are part of the text: an escaped spoiler tag, or Goodreads' own "(view spoiler)[... (hide spoiler)]". */
function withoutWrittenSpoilers(text: string): string {
  let kept = '';
  let from = 0;
  let hiding: 'tag' | 'link' | null = null;
  let depth = 0;
  for (const marker of text.matchAll(WRITTEN_SPOILER)) {
    const kind = marker[2] === undefined ? 'tag' : 'link';
    const closing = marker[1] === '/' || marker[2]?.toLowerCase() === 'hide';
    if (hiding === null) {
      if (closing) continue;
      kept += `${text.slice(from, marker.index)} `;
      hiding = kind;
      depth = 1;
    } else if (kind === hiding) {
      depth += closing ? -1 : 1;
      if (depth > 0) continue;
      hiding = null;
      from = marker.index + marker[0].length;
    }
  }
  return hiding === null ? kept + text.slice(from) : kept;
}

/** Adds the readers to Audible's two lists, sources taking turns, each side cut to 15; adds the other critics after the Guardian's. */
export function withMoreReviews(sources: OpinionSources | undefined, more: MoreText): OpinionSources {
  const audible: AudibleOpinions = sources?.audible ?? { rating: null, helpful: [], critical: [] };
  const critics = [...(sources?.critics ?? []), ...more.critics];
  if (!more.goodreads.length && !more.hardcover.length) return { ...sources, audible, critics };

  const side = (saved: AudibleReview[], belongs: (review: ReaderReview) => boolean) =>
    takeTurns([saved, asAudible('goodreads', more.goodreads.filter(belongs)), asAudible('hardcover', more.hardcover.filter(belongs))]);
  return {
    ...sources,
    audible: {
      ...audible,
      helpful: side(audible.helpful, ({ rating }) => rating >= FAVOURABLE_RATING),
      critical: side(audible.critical, ({ rating }) => rating < FAVOURABLE_RATING),
    },
    critics,
  };
}

/** Which source a review in the mixed lists came from. */
export function readerSource({ id }: AudibleReview): RecordSource {
  if (id.startsWith('goodreads:')) return 'goodreads';
  return id.startsWith('hardcover:') ? 'hardcover' : 'audible';
}

function asAudible(source: ExtraReaders, reviews: ReaderReview[]): AudibleReview[] {
  return reviews.map(({ id, text, rating }) => ({
    id: `${source}:${id}`,
    title: TITLES[source],
    body: text,
    ratings: { overall: rating, story: null, performance: null },
    submittedAt: null,
  }));
}

function takeTurns(lists: AudibleReview[][]): AudibleReview[] {
  const longest = Math.max(...lists.map(({ length }) => length));
  return Array.from({ length: longest }, (_, turn) => lists.flatMap((list) => list.slice(turn, turn + 1)))
    .flat()
    .slice(0, MAX_REVIEWS_PER_SIDE);
}
