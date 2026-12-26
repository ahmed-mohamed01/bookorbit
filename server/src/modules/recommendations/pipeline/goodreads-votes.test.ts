import { describe, expect, it } from 'vitest';

import type { ListBook } from '../lists/list-book';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { addGoodreadsVotes } from './goodreads-votes';
import type { Candidate, SeedList } from './pick-scoring';

function title(name: string, authors = [`Author of ${name}`]): DiscoverTitle {
  return {
    asin: `B-${name}`,
    title: name,
    subtitle: null,
    authors,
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
  };
}
const candidate = (name: string): Candidate => ({ title: title(name), votes: [], against: [] });
const answer = (name: string, authors = [`Author of ${name}`]): ListBook => ({ title: name, authors, seriesName: null, seriesIndex: null });
function seedList(rank: number, weight: number, goodreadsId: string | null): SeedList {
  const match = title(`Seed ${rank}`);
  return {
    seed: {
      title: match.title,
      authors: match.authors,
      seriesName: null,
      audibleId: match.asin,
      goodreadsId,
      rank,
      unit: rank,
      weight,
      lukewarm: false,
    },
    match,
    similar: [],
  };
}

describe('addGoodreadsVotes', () => {
  it('votes for a known candidate, an alias and a list candidate, with its place and the seed as voice', () => {
    const [known, aliased, listed] = [candidate('Known'), candidate('Aliased'), candidate('Listed')];
    const liked = seedList(1, 1, 'gr-1');
    const answers = new Map([['gr-1', [answer('Known: A Novel', known.title.authors), answer('Old Name', aliased.title.authors), answer('Listed')]]]);
    addGoodreadsVotes(
      [known, aliased],
      [listed],
      [[{ title: 'Old Name', authors: aliased.title.authors }, aliased]],
      [liked],
      [],
      answers,
      () => true,
    );
    expect([known, aliased, listed].map(({ votes }) => votes)).toEqual([
      [{ seed: liked.seed, position: 0, source: 'goodreads', voice: liked.seed }],
      [{ seed: liked.seed, position: 1, source: 'goodreads', voice: liked.seed }],
      [{ seed: liked.seed, position: 2, source: 'goodreads', voice: liked.seed }],
    ]);
  });

  it('adds an unknown answer of a liked seed as a book still to match, once, unless it is not allowed', () => {
    const curated: Candidate[] = [];
    const answers = new Map([
      ['gr-1', [answer('New'), answer('Blocked')]],
      ['gr-2', [answer('New')]],
    ]);
    addGoodreadsVotes([], curated, [], [seedList(1, 1, 'gr-1'), seedList(2, 1, 'gr-2')], [], answers, ({ title }) => title !== 'Blocked');
    expect(curated).toHaveLength(1);
    expect(curated[0]).toMatchObject({ title: { title: 'New', authors: ['Author of New'] }, needsMatch: true });
    expect(curated[0].votes.map(({ seed, position }) => [seed.rank, position])).toEqual([
      [1, 0],
      [2, 0],
    ]);
  });

  it('counts a disliked seed against a known candidate and never adds a book for it', () => {
    const known = candidate('Known');
    const curated: Candidate[] = [];
    const disliked = seedList(9, -1, 'gr-9');
    addGoodreadsVotes([known], curated, [], [], [disliked], new Map([['gr-9', [answer('Unknown'), answer('Known')]]]), () => true);
    expect(known.against).toEqual([{ seed: disliked.seed, position: 1, source: 'goodreads' }]);
    expect(known.votes).toEqual([]);
    expect(curated).toEqual([]);
  });

  it('skips a seed with no Goodreads match', () => {
    const known = candidate('Known');
    addGoodreadsVotes([known], [], [], [seedList(1, 1, null)], [], new Map([['', [answer('Known')]]]), () => true);
    expect(known.votes).toEqual([]);
  });
});
