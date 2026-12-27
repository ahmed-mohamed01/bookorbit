import { significantTokens, tokenizeTitleText } from '../../../common/text-match/title-match';
import { unmatchedItem } from '../awards/award-matcher.service';
import { listTitle } from '../lists/list-ranking';
import type { FeelComparison, FeelProfile } from './feel';
import type { Candidate, SeedList, Vote, VoteKind } from './pick-scoring';
import { seedVoices } from './seed-voices';
import { indexWorksByAuthor, worksByAuthor } from './shared-lists';
import { authorToken, sameWork, workTitleParts, type WorkRef } from './work-identity';

/** A comparison counts as a vote this strongly, against an Audible vote at the top of its list: a reader or critic who links two books on purpose says more than an "also bought" list. Publisher copy is marketing. */
export const COMPARISON_WEIGHTS = { critic: 1.5, publisher: 0.7, reader: 1.5 } as const;
/** One reader's passing mention says little; this many readers making the same comparison counts. */
export const MIN_READER_COMPARISONS = 2;
/** New books a build may look up from comparisons, lists or threads, on top of the Audible ones. */
export const MAX_RELATED_LOOKUPS = 50;

/** A book one of the reader's seeds is related to, by a review, shared lists or "books like" threads. */
export interface RelatedBook {
  seed: SeedList['seed'];
  work: WorkRef;
  kind: VoteKind;
  /** The vote's value before the feel check, the seed's weight included. */
  weight: number;
  by?: Vote['by'];
  count?: number;
  reversed?: true;
  storedList?: true;
}

function sameTitle(a: string, b: string): boolean {
  const left = workTitleParts(a);
  const right = workTitleParts(b);
  return !!left.full && (left.full === right.full || (left.bare && left.full === right.main) || (right.bare && right.full === left.main));
}

function counts(comparison: FeelComparison): boolean {
  return comparison.by !== 'reader' || comparison.count >= MIN_READER_COMPARISONS;
}

function matchesSeed(comparison: FeelComparison, seed: WorkRef): boolean {
  if (!sameTitle(comparison.title, seed.title)) return false;
  if (!comparison.author) return significantTokens(tokenizeTitleText(workTitleParts(comparison.title).full)).length >= 2;
  const authors = new Set(seed.authors.map(authorToken));
  return authors.has(authorToken(comparison.author));
}

/**
 * Comparisons both ways: a candidate whose reviews name one of the reader's seeds ("fans of Anathem") gets a vote from
 * that seed, and the books a seed's own reviews name ("if you liked this, try X") become related books. Only
 * comparisons that pass the consensus rule count.
 */
export function comparisonBooks(
  candidates: Candidate[],
  lists: SeedList[],
  profile: (work: WorkRef) => FeelProfile | undefined,
): { votes: [Candidate, Vote][]; related: RelatedBook[] } {
  const votes: [Candidate, Vote][] = [];
  const voices = seedVoices(lists);
  const positive = lists.filter(({ seed }) => seed.weight > 0);
  for (const candidate of candidates) {
    for (const comparison of profile(candidate.title)?.comparisons ?? []) {
      if (!counts(comparison)) continue;
      const seed = positive.find(({ seed, match }) => matchesSeed(comparison, seed) || matchesSeed(comparison, match))?.seed;
      if (!seed) continue;
      const weight = seed.weight * COMPARISON_WEIGHTS[comparison.by];
      const voice = voices.get(seed.rank);
      votes.push([candidate, { seed, position: 0, kind: 'comparison', weight, by: comparison.by, ...(voice && voice !== seed ? { voice } : {}) }]);
    }
  }
  const related: RelatedBook[] = positive.flatMap(({ seed, match }) =>
    (profile(seed)?.comparisons ?? profile(match)?.comparisons ?? []).flatMap((comparison) =>
      counts(comparison) && comparison.author
        ? [
            {
              seed,
              work: { title: comparison.title, authors: [comparison.author] },
              kind: 'comparison' as const,
              weight: seed.weight * COMPARISON_WEIGHTS[comparison.by],
              by: comparison.by,
              ...(comparison.by === 'publisher' ? { reversed: true as const } : {}),
            },
          ]
        : [],
    ),
  );
  return { votes, related };
}

/**
 * Adds related books as votes: to the candidate already in the pool when there is one, otherwise as a new candidate
 * the build looks up on Audible, at most MAX_RELATED_LOOKUPS of them, strongest first.
 */
export function addRelatedVotes(
  candidates: Candidate[],
  curated: Candidate[],
  lists: SeedList[],
  related: RelatedBook[],
  allowed: (title: Candidate['title']) => boolean,
): void {
  const byAuthor = new Map<string, Candidate[]>();
  const index = (candidate: Candidate) => {
    for (const token of new Set(candidate.title.authors.map(authorToken).filter(Boolean))) {
      byAuthor.set(token, [...(byAuthor.get(token) ?? []), candidate]);
    }
  };
  const find = (work: WorkRef) =>
    work.authors.map((author) => byAuthor.get(authorToken(author))?.find(({ title }) => sameWork(title, work))).find(Boolean);
  for (const candidate of [...candidates, ...curated]) index(candidate);

  const voices = seedVoices(lists);
  const own = indexWorksByAuthor(lists.flatMap(({ seed, match }) => [seed, match]));
  let added = 0;
  for (const book of [...related].sort((a, b) => b.weight - a.weight)) {
    if ([...worksByAuthor(book.work, own)].some((work) => sameWork(work, book.work))) continue;
    let candidate = find(book.work);
    if (!candidate) {
      // A shared list alone is no reason to look a new book up: it only moves books something else suggested.
      if (book.weight < 0 || book.storedList) continue;
      if (added >= MAX_RELATED_LOOKUPS) continue;
      const title = listTitle(unmatchedItem(book.work, { kind: 'seeds', seedTitle: book.seed.title, otherSeedCount: 0 }));
      if (!allowed(title)) continue;
      candidate = { title, votes: [], against: [], needsMatch: true };
      curated.push(candidate);
      index(candidate);
      added++;
    }
    const voice = voices.get(book.seed.rank);
    const votes = book.weight < 0 ? candidate.against : candidate.votes;
    votes.push({
      seed: book.seed,
      position: 0,
      kind: book.kind,
      weight: Math.abs(book.weight),
      ...(book.by ? { by: book.by } : {}),
      ...(book.count ? { count: book.count } : {}),
      ...(book.reversed ? { reversed: book.reversed } : {}),
      ...(book.storedList ? { storedList: book.storedList } : {}),
      ...(voice && voice !== book.seed ? { voice } : {}),
    });
  }
}
