import { describe, expect, it } from 'vitest';

import type { DiscoverTitle } from '../providers/audible-similar.client';
import { FEEL_VERSION, type FeelAxes, type FeelProfile } from './feel';
import { SCORE_WEIGHTS } from '../discover.constants';
import { laneFit } from './genre-lane';
import { buildSections, collectPicks, scorePicks, type FeelContext, type Pick, type ScoreContext, type SeedList } from './pick-scoring';
import { addRelatedVotes, comparisonBooks } from './related-votes';
import { ratingPart } from './score';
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
    ratingCount: 1000,
    rating: 4.6,
    genres: [],
    ...overrides,
  };
}

const profile = (values: Partial<Record<keyof FeelAxes, number>>): FeelProfile => ({
  version: FEEL_VERSION,
  axes: Object.fromEntries(Object.entries(values).map(([axis, value]) => [axis, { value, confidence: 0.9 }])),
  themes: [],
});

const cosy = profile({ tone: 0.9, humour: 0.8, stakes: 0.15, pace: 0.5, density: 0.2, progression: 0.9 });
const grim = profile({ tone: 0.05, humour: 0.05, stakes: 0.95, pace: 0.3, density: 0.6, progression: 0.8 });

const slime = book('That Time I Got Reincarnated as a Slime');
const lighthearted = book('Beware of Chicken');
const quiet = book('Quiet Reincarnation');
const seedList: SeedList = {
  seed: { title: slime.title, authors: slime.authors, seriesName: null, audibleId: slime.asin, rank: 0, unit: 0, weight: 1, lukewarm: false },
  match: slime,
  // Audible lists the grim book first, so on votes alone it wins.
  similar: [quiet, lighthearted],
};

function feelContext(profiles: [WorkRef, FeelProfile][]): FeelContext {
  const byKey = new Map(profiles.map(([work, value]) => [workKey(work), value]));
  return { anchors: [{ profile: cosy, weight: 1, title: slime.title }], profile: (work) => byKey.get(workKey(work)) };
}

const context = (feel?: FeelContext): ScoreContext => ({ lanes: laneFit([]), awards: () => [], authorPenalty: () => 1, ...(feel ? { feel } : {}) });

describe('votes from saved lists', () => {
  it('move the score, but never make a More like row or a "like" reason out of a list the books share', () => {
    const others = Array.from({ length: 8 }, (_, index) => book(`On the same list ${index}`));
    const seed = { ...seedList.seed, finishedAt: new Date(), rating: 5 };
    const lists: SeedList[] = [{ ...seedList, seed, similar: [] }];
    const candidates = others.map((title) => ({ title, votes: [], against: [] }) as Parameters<typeof scorePicks>[0][number]);
    const related = others.map((work) => ({ seed, work, kind: 'lists' as const, weight: 0.5, count: 1, storedList: true as const }));
    const before = scorePicks(structuredClone(candidates), context());
    addRelatedVotes(candidates, [], lists, [...related, { ...related[0], work: book('Never suggested elsewhere') }], () => true);
    expect(candidates).toHaveLength(8);
    const picks = scorePicks(candidates, context());
    expect(picks[0].score).toBeGreaterThan(before[0].score);
    const sections = buildSections(picks, lists, laneFit([]));
    expect(sections.filter(({ kind }) => kind === 'more_like' || kind === 'because_you_read')).toEqual([]);
    expect(sections.flatMap(({ items }) => items).filter(({ reason }) => reason?.kind === 'seeds')).toEqual([]);
  });
});

describe('ranking by feel', () => {
  const profiles: [WorkRef, FeelProfile][] = [
    [slime, cosy],
    [lighthearted, cosy],
    [quiet, grim],
  ];

  it('puts the book that feels like the seed above the one that only shares its premise', () => {
    const off = scorePicks(
      collectPicks([seedList], new Map(), () => false),
      context(),
    );
    expect(off.sort((a, b) => b.score - a.score)[0].title.title).toBe(quiet.title);

    const on = scorePicks(
      collectPicks([seedList], new Map(), () => false),
      context(feelContext(profiles)),
    );
    const [first, second] = on.sort((a, b) => b.score - a.score);
    expect(first.title.title).toBe(lighthearted.title);
    expect(second.title.title).toBe(quiet.title);
    // The typical vote here sits between the two, so the unlike one keeps well under all of its value.
    expect(second.votes[0].feel).toBeLessThan(0.65);
    expect(first.votes[0].feel).toBeCloseTo(1);
  });

  it("keeps today's scores when ranking by feel is off", () => {
    const picks = scorePicks(
      collectPicks([seedList], new Map(), () => false),
      context(),
    );
    expect(picks.every(({ parts }) => parts.feel === undefined && parts.critics === undefined)).toBe(true);
    // Audible 4.6 from 1,000 ratings settles at 4.5 against the 4.3 prior of 500, a part of 0.625; places 0 and 1 vote 1 and 1/1.1.
    const genre = laneFit([]).part(null);
    const expected = (vote: number) =>
      100 * (SCORE_WEIGHTS.similar * (1 - Math.exp(-vote / 1.2)) + SCORE_WEIGHTS.genre * genre + SCORE_WEIGHTS.rating * 0.625);
    expect(picks.map(({ title, lane, score }) => [title.title, lane, score])).toEqual([
      [quiet.title, null, expect.closeTo(expected(1), 6)],
      [lighthearted.title, null, expect.closeTo(expected(1 / 1.1), 6)],
    ]);
    expect(picks[0].score).toBeGreaterThan(picks[1].score);
  });

  it("lets Audible stars stand in for a pick the reader's scale can't read", () => {
    const picks = scorePicks(
      collectPicks([seedList], new Map(), () => false),
      {
        ...context(feelContext(profiles)),
        tasteRating: (work) => (work.title === lighthearted.title ? { part: 1, count: 10_000, rating: 4.9 } : undefined),
      },
    );
    const byTitle = new Map(picks.map((pick) => [pick.title.title, pick]));
    expect(byTitle.get(quiet.title)!.parts.rating).toBeCloseTo(ratingPart(quiet.rating, quiet.ratingCount));
    expect(byTitle.get(quiet.title)).not.toHaveProperty('tasteRating');
    expect(byTitle.get(lighthearted.title)!.parts.rating).toBeCloseTo(1);
  });

  it('shows critics as neutral, not empty, when no sentiment is saved', () => {
    const fuller = { ...seedList, similar: [...seedList.similar, book('Filler 1'), book('Filler 2'), book('Filler 3')] };
    const picks = scorePicks(
      collectPicks([fuller], new Map(), () => false),
      context(feelContext(profiles)),
    );
    expect(picks.every(({ parts }) => parts.critics === 0.5)).toBe(true);
    const [item] = buildSections(picks, [fuller], laneFit([]))[0].items;
    expect(item.score?.critics).toEqual({ points: 5, max: 10 });
  });

  it('keeps a lane row in lane-score order while varying it by feel', () => {
    const books = Array.from({ length: 7 }, (_, index) => book(`Essay ${index}`));
    const candidates = books.map((title) => ({ title, votes: [{ seed: seedList.seed, position: 0 }], against: [] }));
    const picks = scorePicks(candidates, context(feelContext(profiles))).map((pick, index): Pick => ({
      ...pick,
      lane: 'nonfiction',
      score: 20 + index,
      laneScore: 40 - index,
    }));
    expect(picks.every(({ parts }) => parts.feel !== undefined)).toBe(true);
    const row = buildSections(picks, [seedList], laneFit([])).find(({ id }) => id === 'genre:nonfiction');
    expect(row?.items.map(({ title }) => title)).toEqual(books.map(({ title }) => title));
  });

  it('says what a pick feels like, naming the anchor', () => {
    const fuller = { ...seedList, similar: [...seedList.similar, book('Filler 1'), book('Filler 2'), book('Filler 3')] };
    const picks = scorePicks(
      collectPicks([fuller], new Map(), () => false),
      context(feelContext(profiles)),
    );
    const sections = buildSections(picks, [fuller], laneFit([]));
    const item = sections.flatMap(({ items }) => items).find(({ title }) => title === lighthearted.title);
    expect(item?.signals?.[0]).toEqual({ kind: 'feel', seedTitle: slime.title, traits: ['lighthearted', 'progression'] });
  });

  it('scores a reversed publisher comparison without claiming the pick was pitched to fans of the seed', () => {
    const fuller = { ...seedList, similar: [...seedList.similar, book('Filler 1'), book('Filler 2'), book('Filler 3')] };
    const candidates = collectPicks([fuller], new Map(), () => false);
    candidates.find(({ title }) => title === lighthearted)!.votes = [];
    const seedProfile: FeelProfile = {
      ...cosy,
      comparisons: [{ title: lighthearted.title, author: lighthearted.authors[0], by: 'publisher', count: 1, quote: 'Like this book' }],
    };
    const feel = feelContext([
      [slime, seedProfile],
      [lighthearted, cosy],
      [quiet, grim],
    ]);
    const { related } = comparisonBooks(candidates, [fuller], feel.profile);
    addRelatedVotes(candidates, [], [fuller], related, () => true);
    const picks = scorePicks(candidates, context(feel)).map((pick) => ({ ...pick, score: 80 }));
    const pick = picks.find(({ title }) => title === lighthearted);
    expect(pick?.votes).toContainEqual(expect.objectContaining({ kind: 'comparison', by: 'publisher', reversed: true }));
    const item = buildSections(picks, [fuller], laneFit([]))
      .flatMap(({ items }) => items)
      .find(({ title }) => title === lighthearted.title);
    expect(item?.signals).toBeDefined();
    expect(item?.signals).not.toContainEqual(expect.objectContaining({ kind: 'comparison', by: 'publisher' }));
  });

  it('does not call a stored critic list a reader list', () => {
    const fuller = { ...seedList, similar: [...seedList.similar, book('Filler 1'), book('Filler 2'), book('Filler 3')] };
    const candidates = collectPicks([fuller], new Map(), () => false);
    candidates
      .find(({ title }) => title === lighthearted)!
      .votes.push({
        seed: fuller.seed,
        position: 0,
        kind: 'lists',
        weight: 5,
        storedList: true,
      });
    const picks = scorePicks(candidates, context()).map((pick) => ({ ...pick, score: 80 }));
    const item = buildSections(picks, [fuller], laneFit([]))
      .flatMap(({ items }) => items)
      .find(({ title }) => title === lighthearted.title);
    expect(item?.signals).toBeDefined();
    expect(item?.signals).not.toContainEqual(expect.objectContaining({ kind: 'shared_lists', from: 'lists' }));
  });

  it('leaves a book with no profile neutral', () => {
    const picks = scorePicks(
      collectPicks([seedList], new Map(), () => false),
      context(feelContext([[slime, cosy]])),
    );
    for (const pick of picks) {
      expect(pick.parts.feel).toBe(0.5);
      expect(pick.votes[0].feel).toBe(1);
    }
  });

  it('gives a book with no profile the typical feel part, not a penalty', () => {
    const unknown = book('Unprofiled');
    const withUnknown = { ...seedList, similar: [...seedList.similar, unknown] };
    const picks = scorePicks(
      collectPicks([withUnknown], new Map(), () => false),
      context(feelContext(profiles)),
    );
    const parts = new Map(picks.map(({ title, parts }) => [title.title, parts.feel ?? 0]));
    const known = [parts.get(lighthearted.title)!, parts.get(quiet.title)!].sort((a, b) => a - b);
    expect(parts.get(unknown.title)).toBeCloseTo((known[0] + known[1]) / 2);
    expect(picks.find(({ title }) => title.title === unknown.title)?.votes[0].feel).toBe(1);
  });
});
