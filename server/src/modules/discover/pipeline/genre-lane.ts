import type { DiscoverLane } from '@bookorbit/types';

import { LANE_PRIOR, UNKNOWN_LANE_PART } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';

/** In the order a book is tried against them. */
export const LANES: readonly DiscoverLane[] = ['litrpg', 'science_fiction', 'fantasy', 'nonfiction', 'other'];

// Audible has no such category, so only the book's own words tell.
const LITRPG_PATTERN = /\blit\s?rpg\b|gamelit|progression fantasy|cultivation|dungeon core|system apocalypse/i;
// Words that also name other things, such as a book about politics called The System, so they count only for speculative fiction.
const SPECULATIVE_LITRPG_PATTERN = /isekai|xianxia|wuxia|\bprogression\b|\blevel(?:s|ing)? up\b|\bthe system\b/i;
const DESCRIPTION_LENGTH = 300;
const SPECULATIVE_DESCRIPTION_LENGTH = 600;
const SPECULATIVE_CATEGORY = 'Science Fiction & Fantasy';

export const FICTION_CATEGORIES: ReadonlySet<string> = new Set([
  SPECULATIVE_CATEGORY,
  "Children's Audiobooks",
  'Comedy & Humour',
  'Erotica',
  'LGBTQ+',
  'Literature & Fiction',
  'Mystery, Thriller & Suspense',
  'Romance',
  'Teen & Young Adult',
]);

// Listed by name, so a category this does not know counts as "other" and never as nonfiction.
export const NONFICTION_CATEGORIES: ReadonlySet<string> = new Set([
  'Arts & Entertainment',
  'Biographies & Memoirs',
  'Business & Careers',
  'Computers & Technology',
  'Education & Learning',
  'Health & Wellness',
  'History',
  'Home & Garden',
  'Money & Finance',
  'Politics & Social Sciences',
  'Relationships, Parenting & Personal Development',
  'Religion & Spirituality',
  'Science & Engineering',
  'Sports & Outdoors',
  'Travel & Tourism',
]);

export type LaneBook = Pick<DiscoverTitle, 'title' | 'subtitle' | 'series' | 'description' | 'genres'>;

/** Null when nothing says what kind of book it is. */
export function bookLane(
  { title, subtitle, series, description, genres }: LaneBook,
  tags: readonly (DiscoverLane | null)[] = [],
): DiscoverLane | null {
  const words = (length: number) => [title, subtitle ?? '', ...series.map(({ name }) => name), description?.slice(0, length) ?? ''].join('\n');
  if (tags.includes('litrpg') || LITRPG_PATTERN.test(words(DESCRIPTION_LENGTH))) return 'litrpg';
  const speculative = genres.filter(([top]) => top === SPECULATIVE_CATEGORY).map(([, next]) => next);
  if (speculative.length && SPECULATIVE_LITRPG_PATTERN.test(words(SPECULATIVE_DESCRIPTION_LENGTH))) return 'litrpg';
  // Many fantasies carry one science fiction category beside several of their own, so the larger share decides.
  const count = (name: string, lane: DiscoverLane) => speculative.filter((next) => next === name).length + tags.filter((tag) => tag === lane).length;
  const science = count('Science Fiction', 'science_fiction');
  const fantasy = count('Fantasy', 'fantasy');
  if (science || fantasy) return science >= fantasy ? 'science_fiction' : 'fantasy';
  if (tags.includes('nonfiction')) return 'nonfiction';
  if (!genres.length) return null;
  const fiction = genres.some(([top]) => FICTION_CATEGORIES.has(top));
  return !fiction && genres.some(([top]) => NONFICTION_CATEGORIES.has(top)) ? 'nonfiction' : 'other';
}

/** The lane most of these books are in, or null when none of them has one. */
export function commonLane(lanes: (DiscoverLane | null)[]): DiscoverLane | null {
  const count = (lane: DiscoverLane) => lanes.filter((entry) => entry === lane).length;
  return LANES.reduce<DiscoverLane | null>((best, lane) => (count(lane) > (best ? count(best) : 0) ? lane : best), null);
}

export interface LaneFit {
  /** The reader's weight in each lane, 0 where they finished nothing they liked. */
  weights: ReadonlyMap<DiscoverLane, number>;
  part(lane: DiscoverLane | null): number;
}

export function laneFit(finished: { lane: DiscoverLane | null; weight: number }[]): LaneFit {
  const weights = new Map<DiscoverLane, number>(
    LANES.map((lane) => [
      lane,
      Math.max(
        0,
        finished.reduce((sum, unit) => (unit.lane === lane ? sum + unit.weight : sum), 0),
      ),
    ]),
  );
  // The design divides both sides by the same total plus prior, which the ratio to the best lane cancels out.
  const best = Math.max(...weights.values()) + LANE_PRIOR;
  return { weights, part: (lane) => (lane ? (weights.get(lane)! + LANE_PRIOR) / best : UNKNOWN_LANE_PART) };
}
