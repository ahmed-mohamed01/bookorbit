import type { DiscoverLane, DiscoverMood } from '@bookorbit/types';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import type { ListLane } from '../lists/list-book';

export interface BookAnchor {
  title: string;
  authors: string[];
  seriesName: string | null;
  lane: ListLane | null;
}

/** What the queries are built from: public book facts, genres and moods. */
export interface QueryTaste {
  weights: Partial<Record<DiscoverLane, number>>;
  /** Books recently finished or loved, newest first. */
  recent: BookAnchor[];
  moods: DiscoverMood[];
}

interface QueryText {
  text: string;
  /** The lane a list found by this query belongs to, when the query names one. */
  lane: ListLane | null;
}

export type WebQuery = QueryText & ({ kind: 'lane' | 'mood' } | { kind: 'book'; anchor: BookAnchor });

const LANE_WORDS: Record<ListLane, string> = {
  fantasy: 'fantasy',
  science_fiction: 'science fiction',
  litrpg: 'LitRPG progression fantasy',
  nonfiction: 'nonfiction',
};

const MOOD_WORDS: Record<DiscoverMood, string> = {
  dark: 'dark',
  light: 'cozy',
  epic: 'epic',
  quick: 'fast-paced',
  funny: 'funny',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const LANE_TEMPLATES = [
  (lane: string, now: Date) => `best new ${lane} books ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()}`,
  (lane: string, now: Date) => `best ${lane} books of ${now.getUTCFullYear()} list`,
  (lane: string) => `underrated ${lane} books recommendations`,
  (lane: string, now: Date) => `most anticipated ${lane} books ${now.getUTCFullYear()}`,
];
const BOOK_TEMPLATES = [(title: string) => `books like ${title}`, (title: string) => `what to read after ${title}`];

const LANES = Object.keys(LANE_WORDS) as ListLane[];
/** A search is a few words; a long title is cut rather than sent as a paragraph. */
const MAX_TITLE_WORDS = 8;

export function rankedLanes(weights: QueryTaste['weights']): ListLane[] {
  return LANES.filter((lane) => (weights[lane] ?? 0) > 0).sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0) || a.localeCompare(b));
}

function shortTitle(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}' :-]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_TITLE_WORDS)
    .join(' ');
}

/**
 * Up to `limit` queries: books just finished or loved first (at most half), then the reader's lanes by weight, with
 * a mood now and then. `run` rotates the wording, so day after day the same taste asks different questions.
 */
export function planQueries(taste: QueryTaste, now: Date, run: number, limit: number): WebQuery[] {
  const queries: WebQuery[] = [];
  const texts = new Set<string>();
  const add = (query: WebQuery) => {
    const key = query.text.toLowerCase();
    if (queries.length >= limit || texts.has(key) || !query.text.trim()) return;
    texts.add(key);
    queries.push(query);
  };

  const seenBooks = new Set<string>();
  const books = taste.recent.flatMap((anchor) => {
    const name = anchor.seriesName || anchor.title;
    const title = shortTitle(name);
    const author = shortTitle(anchor.authors[0] ?? '');
    const key = anchor.seriesName ? `series:${normalizeTitleText(name)}` : `book:${title.toLowerCase()}:${author.toLowerCase()}`;
    if (!title || seenBooks.has(key)) return [];
    seenBooks.add(key);
    return [{ anchor, terms: [title, author, anchor.lane && LANE_WORDS[anchor.lane]].filter(Boolean).join(' ') }];
  });
  const bookSlots = Math.min(books.length, Math.ceil(limit / 2));
  for (let index = 0; index < bookSlots; index++) {
    const { anchor, terms } = books[(run + index) % books.length];
    add({ text: BOOK_TEMPLATES[(run + index) % BOOK_TEMPLATES.length](terms), lane: anchor.lane, kind: 'book', anchor });
  }

  const lanes = rankedLanes(taste.weights);
  if (!lanes.length) lanes.push('fantasy', 'science_fiction');
  const moods = [...new Set(taste.moods)];
  for (let step = 0; queries.length < limit && step < limit * 3; step++) {
    // The top lane comes round most often: lanes are taken in weight order, the first twice per cycle.
    const cycle = [lanes[0], ...lanes];
    const lane = cycle[step % cycle.length];
    const words = LANE_WORDS[lane];
    const mood = moods.length && step % 3 === 2 ? moods[(run + step) % moods.length] : undefined;
    if (mood) add({ text: `${MOOD_WORDS[mood]} ${words} books recommendations`, lane, kind: 'mood' });
    else add({ text: LANE_TEMPLATES[(run + step) % LANE_TEMPLATES.length](words, now), lane, kind: 'lane' });
  }
  return queries;
}
