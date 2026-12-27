import { describe, expect, it, vi } from 'vitest';

import type { ListBook } from '../lists/list-book';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { SeedList } from './pick-scoring';
import { sharedListBooks, specificity, type SharedList } from './shared-lists';
import * as identity from './work-identity';

const title = (name: string, author = `Author of ${name}`): DiscoverTitle => ({
  asin: name,
  title: name,
  subtitle: null,
  authors: [author],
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
});

const seedList = (rank: number, name: string, weight = 1): SeedList => {
  const match = title(name);
  return {
    seed: { title: name, authors: match.authors, seriesName: null, audibleId: name, rank, unit: rank, weight, lukewarm: false },
    match,
    similar: [],
  };
};

const book = (name: string): ListBook => ({ title: name, authors: [`Author of ${name}`], seriesName: null, seriesIndex: null });
const list = (id: string, size: number, ...names: string[]): SharedList => ({ id, size, books: names.map(book) });

const anathem = seedList(0, 'Anathem');
const blindsight = seedList(1, 'Blindsight');

describe('sharedListBooks', () => {
  it('weighs a small list holding several favourites above a big one holding one', () => {
    const related = sharedListBooks(
      [anathem, blindsight],
      [],
      new Map([
        [0, [list('small', 30, 'Anathem', 'Blindsight', 'Diaspora'), list('big', 450, 'Anathem', 'Ready Player One')]],
        [1, [list('small', 30, 'Anathem', 'Blindsight', 'Diaspora')]],
      ]),
    );
    const weight = (name: string, rank = 0) => related.find(({ work, seed }) => work.title === name && seed.rank === rank)?.weight ?? 0;
    expect(weight('Diaspora')).toBeGreaterThan(weight('Ready Player One') * 2);
    expect(related.find(({ work }) => work.title === 'Diaspora')?.count).toBe(1);
    expect(related.some(({ work }) => work.title === 'Anathem' || work.title === 'Blindsight')).toBe(false);
  });

  it('gives nothing for a list where likes and dislikes cancel', () => {
    const disliked = [seedList(5, 'Bad Book', -1), seedList(6, 'Worse Book', -1)];
    const related = sharedListBooks([anathem], disliked, new Map([[0, [list('l', 20, 'Anathem', 'Bad Book', 'Worse Book', 'Other')]]]));
    expect(related.find(({ work }) => work.title === 'Other')?.weight ?? 0).toBe(0);
  });

  it('preserves the legacy vote order, weights and counts for the same reader lists', () => {
    const query = seedList(2, 'Original Title');
    query.match = title('Translation', 'Author of Original Title');
    const disliked = seedList(5, 'Bad Book', -1);
    const translation = { ...book('Translation: Subtitle'), authors: ['Co-author', ...query.match.authors] };
    const readerLists = ['a', 'b', 'c', 'd', 'e'].map((id) => list(id, 30, 'Dune'));
    readerLists[0].books.push(translation, book('Bad Book'), book('Diaspora'), book('Diaspora'));
    const bySeed = new Map([[anathem.seed.rank, readerLists]]);
    const vote = (seed: SeedList['seed'], name: string, count: number, sum: number, damping = 1) => ({
      seed,
      work: { title: name, authors: book(name).authors },
      kind: 'lists',
      weight: 0.6 * seed.weight * (1 - Math.exp(-sum / 1.5)) * damping,
      count,
    });
    // The first list has two liked seeds and one dislike. For the other four, the holder is outside the preview.
    const first = (1 / 5) * 1.5;
    const other = 1 / 5;
    expect(sharedListBooks([anathem, query], [disliked], bySeed)).toEqual([
      vote(anathem.seed, 'Dune', 5, first + other + other + other + other, 0.4),
      vote(query.seed, 'Dune', 1, first, 0.4),
      vote(anathem.seed, 'Diaspora', 1, first),
      vote(query.seed, 'Diaspora', 1, first),
    ]);
  });

  it('bounds work comparisons across 240 lists of 100 books', () => {
    const liked = [anathem, ...Array.from({ length: 29 }, (_, i) => seedList(i + 1, `Seed ${i}`))];
    const disliked = Array.from({ length: 20 }, (_, i) => seedList(i + 30, `Disliked ${i}`, -1));
    const lists = Array.from({ length: 240 }, (_, i) => list(String(i), 100, 'Anathem', ...Array.from({ length: 99 }, (_, j) => `Book ${j}`)));
    const sameWork = vi.spyOn(identity, 'sameWork');
    try {
      const votes = sharedListBooks(liked, disliked, new Map([[0, lists]]));
      expect(votes).toHaveLength(99);
      expect(votes[0].count).toBe(240);
      expect(sameWork).toHaveBeenCalled();
      expect(sameWork.mock.calls.length).toBeLessThan(1000);
    } finally {
      sameWork.mockRestore();
    }
  });

  it('votes from unkeyed stored lists, with negative affinity for dislike-heavy lists', () => {
    const disliked = [seedList(0, 'Bad Book', -1), seedList(1, 'Worse Book', -1), seedList(2, 'Third Bad Book', -1)];
    const positive = list('web:positive', 14, 'Anathem', 'Positive Pick');
    const negative = list('award:hugo:2026', 14, 'Bad Book', 'Worse Book', 'Third Bad Book', 'Negative Pick');
    const neutral = list('web:neutral', 14, 'Neutral Pick');
    const affinities = new Map<string, number>();
    const votes = sharedListBooks([anathem], disliked, new Map(), [positive, negative, neutral], affinities);
    expect(votes.map(({ work }) => work.title)).toEqual(['Positive Pick', 'Negative Pick', 'Negative Pick', 'Negative Pick']);
    expect(votes[0]).toMatchObject({ seed: anathem.seed, kind: 'lists', storedList: true, weight: expect.any(Number) });
    expect(votes[0].weight).toBeGreaterThan(0);
    expect(votes.slice(1).map(({ seed, storedList }) => [seed, storedList])).toEqual(disliked.map(({ seed }) => [seed, true]));
    expect(votes.slice(1).every(({ weight }) => weight < 0)).toBe(true);
    expect(Object.fromEntries(affinities)).toEqual({ 'web:positive': 0.25, 'award:hugo:2026': -0.375, 'web:neutral': 0 });
  });

  it('damps a book that is on nearly every list', () => {
    const lists = ['a', 'b', 'c', 'd', 'e'].map((id) => list(id, 50, 'Anathem', 'Dune', `Niche ${id}`));
    const related = sharedListBooks([anathem], [], new Map([[0, lists]]));
    const dune = related.find(({ work }) => work.title === 'Dune')!;
    const niche = related.find(({ work }) => work.title === 'Niche a')!;
    expect(dune.count).toBe(5);
    // Dune is on every list, so it keeps 40% of what five shared lists would give.
    expect(dune.weight).toBeLessThan(niche.weight * 2);
  });

  it('still damps a famous book on the reader lists when many stored lists are scanned too', () => {
    const lists = ['a', 'b', 'c', 'd', 'e'].map((id) => list(id, 50, 'Anathem', 'Dune'));
    const stored = Array.from({ length: 60 }, (_, index) => list(`web:${index}`, 50, `Unrelated ${index}`));
    const dune = (extra: SharedList[]) => sharedListBooks([anathem], [], new Map([[0, lists]]), extra).find(({ work }) => work.title === 'Dune')!;
    expect(dune(stored).weight).toBeCloseTo(dune([]).weight);
  });

  it('counts smaller lists for more', () => {
    expect(specificity(20)).toBeGreaterThan(specificity(400) * 1.9);
  });
});
