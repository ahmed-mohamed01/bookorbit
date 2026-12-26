import type { DiscoverCriticReview, DiscoverOpinionsResponse, DiscoverReaderReview, DiscoverReaderSentiment } from '@bookorbit/types';

import { normalizeTitleText } from '../../../common/text-match/title-match';
import { parseAuthors } from '../lists/list-authors';

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

/** The first credited author's name as compared words, without a Jr, Sr or III that would stand in for the surname. */
export function firstAuthorTokens(author: string): string[] {
  const tokens = normalizeTitleText(parseAuthors(author)[0] ?? author)
    .split(' ')
    .filter(Boolean);
  while (tokens.length > 1 && NAME_SUFFIXES.has(tokens.at(-1)!)) tokens.pop();
  return tokens;
}

/** The first credited author's surname as written: the Guardian's search tells "Márquez" from "Marquez". */
export function authorSurname(author: string): string {
  const words = (parseAuthors(author)[0] ?? author).split(/\s+/).filter((word) => normalizeTitleText(word));
  while (words.length > 1 && NAME_SUFFIXES.has(normalizeTitleText(words.at(-1)!))) words.pop();
  return words.at(-1) ?? '';
}

export interface OpinionBook {
  title: string;
  author: string;
  audibleId?: string;
}

export interface AudibleReview {
  id: string;
  title: string;
  body: string;
  ratings: { overall: number | null; story: number | null; performance: number | null };
  submittedAt: string | null;
}

export interface AudibleOpinions {
  rating: DiscoverOpinionsResponse['audible'];
  helpful: AudibleReview[];
  critical: AudibleReview[];
  reviews?: DiscoverReaderReview[];
  /** The whole rating spread. Absent from answers saved before it existed. */
  readers?: DiscoverReaderSentiment | null;
}

/** A critic's review with the text the summary may read. */
export interface GuardianOpinion {
  review: DiscoverCriticReview;
  excerpt: string;
}

export interface OpinionSources {
  audible: AudibleOpinions | null;
  critics: GuardianOpinion[];
  /** When the sources were fetched (ms). Absent from answers saved before copies were kept long term. */
  savedAt?: number;
  /** The shape the answer was saved in; an older one is kept on show but fetched again in the background. */
  version?: number;
}
