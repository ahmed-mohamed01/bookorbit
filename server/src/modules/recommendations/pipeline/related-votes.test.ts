import { describe, expect, it } from 'vitest';

import { VOTE_AGREEMENT_WEIGHT } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { FEEL_VERSION, type FeelComparison, type FeelProfile } from './feel';
import { laneFit } from './genre-lane';
import { scorePicks, type Candidate, type SeedList } from './pick-scoring';
import { addRelatedVotes, comparisonBooks, COMPARISON_WEIGHTS, MAX_RELATED_LOOKUPS, type RelatedBook } from './related-votes';
import { similarPart } from './score';
import { workKey, type WorkRef } from './work-identity';

let nextId = 0;
function book(title: string, overrides: Partial<DiscoverTitle> = {}): DiscoverTitle {
  return {
    asin: `B${String(++nextId).padStart(9, '0')}`,
    title,
    subtitle: null,
    authors: [`Author of ${title}`],
    language: 'english',
    series: [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 0,
    rating: null,
    genres: [],
    ...overrides,
  };
}

function list(rank: number, title: string, overrides: Partial<SeedList['seed']> = {}): SeedList {
  const match = book(title);
  return {
    seed: { title, authors: match.authors, seriesName: null, audibleId: match.asin, rank, unit: rank, weight: 1, lukewarm: false, ...overrides },
    match,
    similar: [],
  };
}

const comparison = (title: string, by: FeelComparison['by'], count = 1, author?: string): FeelComparison => ({
  title,
  by,
  count,
  quote: `like ${title}`,
  ...(author ? { author } : {}),
});

function profiles(entries: [WorkRef, FeelComparison[]][]): (work: WorkRef) => FeelProfile | undefined {
  const byKey = new Map(
    entries.map(([work, comparisons]): [string, FeelProfile] => [workKey(work), { version: FEEL_VERSION, axes: {}, themes: [], comparisons }]),
  );
  return (work) => byKey.get(workKey(work));
}

const candidate = (title: DiscoverTitle): Candidate => ({ title, votes: [], against: [] });

describe('comparisonBooks', () => {
  it('votes for a candidate whose reviews name a liked seed, only once readers agree', () => {
    const anathem = list(0, 'Anathem Archive');
    const disliked = list(1, 'Disliked', { weight: -1 });
    const [critic, oneReader, twoReaders, againstDisliked] = [book('Critic pick'), book('One reader'), book('Two readers'), book('Disliked twin')];
    const { votes } = comparisonBooks(
      [critic, oneReader, twoReaders, againstDisliked].map(candidate),
      [anathem, disliked],
      profiles([
        [critic, [comparison(anathem.seed.title, 'critic')]],
        [oneReader, [comparison(anathem.seed.title, 'reader', 1)]],
        [twoReaders, [comparison(anathem.seed.title, 'reader', 2)]],
        [againstDisliked, [comparison('Disliked', 'critic')]],
      ]),
    );
    expect(votes.map(([{ title }, vote]) => [title.title, vote])).toEqual([
      [critic.title, { seed: anathem.seed, position: 0, kind: 'comparison', weight: COMPARISON_WEIGHTS.critic, by: 'critic' }],
      [twoReaders.title, { seed: anathem.seed, position: 0, kind: 'comparison', weight: COMPARISON_WEIGHTS.reader, by: 'reader' }],
    ]);
  });

  it('requires an author when the comparison title has only one significant word', () => {
    const seed = list(0, 'The Stand');
    const [withoutAuthor, withAuthor] = [book('First pick'), book('Second pick')];
    const { votes } = comparisonBooks(
      [withoutAuthor, withAuthor].map(candidate),
      [seed],
      profiles([
        [withoutAuthor, [comparison(seed.seed.title, 'critic')]],
        [withAuthor, [comparison(seed.seed.title, 'critic', 1, seed.seed.authors[0])]],
      ]),
    );
    expect(votes.map(([{ title }]) => title)).toEqual([withAuthor]);
  });

  it("turns the books a seed's own reviews name into related books, when they name an author", () => {
    const anathem = list(0, 'Anathem');
    const { related } = comparisonBooks(
      [],
      [anathem],
      profiles([[anathem.seed, [comparison('Cryptonomicon', 'publisher', 1, 'Neal Stephenson'), comparison('No author', 'critic')]]]),
    );
    expect(related).toEqual([
      {
        seed: anathem.seed,
        work: { title: 'Cryptonomicon', authors: ['Neal Stephenson'] },
        kind: 'comparison',
        weight: COMPARISON_WEIGHTS.publisher,
        by: 'publisher',
        reversed: true,
      },
    ]);
  });

  it("gives a series twin's comparison vote the series' voice, so it counts once beside the twin's Audible vote", () => {
    const first = list(0, 'Mistborn');
    const second = list(1, 'The Well of Ascension', { unit: 0 });
    const pick = book('Elantris');
    const pickCandidate: Candidate = { ...candidate(pick), votes: [{ seed: first.seed, position: 0 }] };
    const { votes } = comparisonBooks([pickCandidate], [first, second], profiles([[pick, [comparison('The Well of Ascension', 'critic')]]]));
    expect(votes).toHaveLength(1);
    expect(votes[0][1].voice).toBe(first.seed);
    pickCandidate.votes.push(votes[0][1]);
    const [scored] = scorePicks([pickCandidate], { lanes: laneFit([]), awards: () => [], authorPenalty: () => 1 });
    expect(scored.parts.similar).toBeCloseTo(similarPart([COMPARISON_WEIGHTS.critic + VOTE_AGREEMENT_WEIGHT * 1]));
  });
});

describe('addRelatedVotes', () => {
  const related = (seed: SeedList['seed'], title: string, weight: number, author = `Author of ${title}`): RelatedBook => ({
    seed,
    work: { title, authors: [author] },
    kind: 'threads',
    weight,
    count: 3,
  });

  it("adds a vote to a candidate already in the pool and looks up the rest, never the reader's own books", () => {
    const seedList = list(0, 'Anathem');
    const known = book('Known');
    const candidates = [candidate(known)];
    const curated: Candidate[] = [];
    addRelatedVotes(
      candidates,
      curated,
      [seedList],
      [
        related(seedList.seed, 'Known', 1),
        related(seedList.seed, 'New', 0.8),
        related(seedList.seed, 'Anathem', 2),
        related(seedList.seed, 'Blocked', 0.5),
      ],
      (title) => title.title !== 'Blocked',
    );
    expect(candidates[0].votes).toEqual([{ seed: seedList.seed, position: 0, kind: 'threads', weight: 1, count: 3 }]);
    expect(curated).toHaveLength(1);
    expect(curated[0]).toMatchObject({ title: { title: 'New' }, needsMatch: true, votes: [{ seed: seedList.seed, kind: 'threads', weight: 0.8 }] });
  });

  it("gives a series twin's vote the series' voice", () => {
    const first = list(0, 'Mistborn');
    const second = list(1, 'The Well of Ascension', { unit: 0 });
    const known = book('Known');
    const candidates = [candidate(known)];
    addRelatedVotes(candidates, [], [first, second], [related(second.seed, 'Known', 1)], () => true);
    expect(candidates[0].votes[0].voice).toBe(first.seed);
  });

  it('counts negative list votes against existing picks without introducing new picks', () => {
    const liked = list(0, 'Liked');
    const disliked = list(0, 'Disliked', { weight: -1, unit: 1 });
    const candidates = [{ ...candidate(book('Pick')), votes: [{ seed: liked.seed, position: 0 }] }];
    const curated: Candidate[] = [];
    const context = { lanes: laneFit([]), awards: () => [], authorPenalty: () => 1 };
    const [before] = scorePicks(candidates, context);
    addRelatedVotes(
      candidates,
      curated,
      [liked],
      [
        { ...related(disliked.seed, 'Pick', -0.5), kind: 'lists' },
        { ...related(disliked.seed, 'Absent', -0.5), kind: 'lists' },
      ],
      () => true,
    );
    expect(curated).toEqual([]);
    expect(candidates[0].against).toMatchObject([{ seed: disliked.seed, kind: 'lists', weight: 0.5 }]);
    expect(scorePicks(candidates, context)[0].parts.similar).toBeLessThan(before.parts.similar);
  });

  it(`looks up at most ${MAX_RELATED_LOOKUPS} new books, strongest first`, () => {
    const seedList = list(0, 'Anathem');
    const curated: Candidate[] = [];
    const books = Array.from({ length: MAX_RELATED_LOOKUPS + 5 }, (_, index) => related(seedList.seed, `Lookup ${index}`, 1 + index));
    addRelatedVotes([], curated, [seedList], books, () => true);
    expect(curated).toHaveLength(MAX_RELATED_LOOKUPS);
    expect(curated.map(({ title }) => title.title)).toEqual(
      books
        .slice(5)
        .reverse()
        .map(({ work }) => work.title),
    );
  });
});
