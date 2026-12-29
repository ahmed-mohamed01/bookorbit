import { describe, expect, it } from 'vitest';

import { laneFit } from '../pipeline/genre-lane';
import { buildItem, rankPick, type Pick } from '../pipeline/pick-scoring';
import { ratingPart, similarPart } from '../pipeline/score';
import { authorToken } from '../pipeline/work-identity';
import { fitPart, TasteJudge } from './taste-judge';
import { TasteMembers } from './taste-members';
import { placed, praisePart, type AuthorPenalty } from './taste-placing';
import { fitBook, ownWork, SCALE, savedTaste, scoredPick, seedOf, vote } from './testing';

// East holds what is near 0 degrees and west what is near 180.
const PLACES: Record<string, number> = { E1: 0, E2: 40, E3: -40, W1: 180, W2: 220, W3: 140 };
const tastes = [savedTaste('east', ['E1', 'E2', 'E3']), savedTaste('west', ['W1', 'W2', 'W3'])];
const books = new Map(Object.entries(PLACES).map(([title, at]) => [ownWork(title).key, fitBook(title, at)]));
const members = new TasteMembers(tastes);

interface Given {
  at?: number;
  sources?: string[];
  won?: boolean;
  dismissed?: ReturnType<typeof fitBook>[];
  rated?: ReturnType<typeof fitBook>[];
  authorPenalty?: AuthorPenalty;
}

function place(pick: Pick, { at = 0, sources = [], won = false, dismissed = [], rated = [], authorPenalty = () => 1 }: Given = {}) {
  const judge = new TasteJudge(tastes, rated, [], books, SCALE, dismissed);
  const judgement = judge.judge(fitBook(pick.title.title, at))!;
  return { judge, judgement, found: placed({ pick, judgement, sources, won }, judge, members, authorPenalty) };
}

const linked = (title: string, seed = seedOf('E1', 0)) => scoredPick(title, { votes: [vote(seed, { position: 10 })] });
const westerly = (title: string) => linked(title, seedOf('W1', 1));

describe('the score of a book in a taste', () => {
  it('is its fit, links, plain Audible rating and praise, and nothing for critics or genre', () => {
    const { title } = scoredPick('Book');
    const pick = scoredPick('Book', {
      title: { ...title, rating: 4.6, ratingCount: 3000 },
      votes: [vote(seedOf('E1', 0), { position: 10 }), vote(seedOf('W1', 1))],
      parts: { rating: 0.05, curated: 0.9, critics: 1, genre: 1 },
    });
    const { judgement, found } = place(pick, { sources: ['One Award', 'A list'], won: true });
    const parts = {
      feel: fitPart(judgement.fits[0]!, 0),
      // The tenth place counts half, and so does a link from another taste.
      similar: similarPart([0.5, 0.5]),
      rating: ratingPart(4.6, 3000),
      curated: 1 - Math.exp(-(1 + 0.35 * 2) / 1.2),
    };
    expect(found!.pick.parts).toMatchObject(
      Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, expect.closeTo(value, 8) as number])),
    );
    expect(found!.pick.score).toBeCloseTo(100 * (0.45 * parts.feel + 0.2 * parts.similar + 0.13 * parts.rating + 0.17 * parts.curated), 8);
  });

  it('counts a win for more than a source, and each source for less once there are several', () => {
    const part = (won: boolean, count: number) => praisePart({ won, sources: Array.from({ length: count }, (_, i) => `Source ${i}`) });
    expect(part(false, 0)).toBe(0);
    expect(part(true, 0)).toBeGreaterThan(part(false, 2));
    expect(part(false, 2) - part(false, 1)).toBeLessThan(part(false, 1));
  });

  it('still names an award and a good rating on the card, and gives the points of each part out of its weight', () => {
    const { title } = scoredPick('Book');
    const award = { awardId: 'hugo', title: 'Hugo Award', year: 2020, result: 'winner' } as unknown as Pick['awards'][number];
    const pick = scoredPick('Book', { title: { ...title, rating: 4.7, ratingCount: 9000 }, awards: [award], parts: { rating: 0 } });
    const { found } = place(pick, { sources: ['Hugo'], won: true });
    const item = buildItem(rankPick(found!.pick, new Map()), undefined, laneFit([]), new Map());
    expect(item.signals?.map(({ kind }) => kind)).toEqual(['list', 'rating']);
    expect(item.score).toMatchObject({
      taste: { max: 45 },
      readers: { max: 20 },
      reception: { max: 13 },
      awards: { max: 17 },
      critics: { points: 0, max: 0 },
    });
  });
});

describe('a loved book', () => {
  const ratedAt = (rating: number | null) => new Map([...books].map(([key, book]) => [key, key === ownWork('E1').key ? { ...book, rating } : book]));
  const scoreAt = (at: number, rating: number | null) => {
    const judge = new TasteJudge(tastes, [], [], ratedAt(rating), SCALE);
    const judgement = judge.judge(fitBook('Near', at))!;
    const found = placed({ pick: linked('Near'), judgement, sources: [], won: false }, judge, members, () => 1);
    return { score: found?.pick.score ?? null, fit: judgement.fits[0], passes: judge.passes(judgement, 0) };
  };

  it('lifts the score of a book near it, more the more it is loved, and leaves the fit and what passes alone', () => {
    const [finished, eight, nine, ten] = [null, 8, 9, 10].map((rating) => scoreAt(0, rating));
    expect(eight.score!).toBeGreaterThan(finished.score!);
    expect(nine.score!).toBeGreaterThan(eight.score!);
    expect(ten.score!).toBeGreaterThan(nine.score!);
    for (let at = 0; at < 180; at += 5) {
      const [plain, loved] = [scoreAt(at, null), scoreAt(at, 10)];
      expect([loved.fit, loved.passes]).toEqual([plain.fit, plain.passes]);
      expect(loved.score ?? 0).toBeGreaterThanOrEqual(plain.score ?? 0);
    }
  });

  it('adds nothing at a lower rating or none', () => {
    for (const rating of [1, 5, 7.5]) expect(scoreAt(0, rating)).toEqual(scoreAt(0, null));
  });
});

describe('a dismissed book', () => {
  const inEast = fitBook('Turned Down', 62);
  const scoreOf = (pick: Pick, given: Given) => place(pick, given).found?.pick.score;

  it('lowers what is close to it in its own taste, and nothing else there', () => {
    const close = { at: 60 };
    expect(scoreOf(linked('Close'), { ...close, dismissed: [inEast] })!).toBeLessThan(scoreOf(linked('Close'), close)!);
    expect(scoreOf(linked('Middle'), { dismissed: [inEast] })).toBe(scoreOf(linked('Middle'), {}));
  });

  it('leaves another taste as it was, though a book there is close to it, unlike one that was rated low', () => {
    // Its own taste is east, and this book of the west is nearer to it than to the west.
    const near = fitBook('Turned Down', 80);
    const at = 115;
    const before = scoreOf(westerly('Neighbour'), { at });
    expect(before).toBeGreaterThan(0);
    expect(scoreOf(westerly('Neighbour'), { at, dismissed: [near] })).toBe(before);
    expect(scoreOf(westerly('Neighbour'), { at, rated: [near] })!).toBeLessThan(before!);
  });

  it('is itself lowered in every taste', () => {
    const itself = fitBook('Turned Down', 80);
    const { judgement } = place(linked('Turned Down'), { at: 80, dismissed: [itself] });
    expect(judgement.dismissed).toEqual([expect.closeTo(2, 5), expect.closeTo(2, 5)]);
  });

  it('counts in the closest taste when it passes none, in a hidden one too, and in none when it compares with none', () => {
    const authors = (book: ReturnType<typeof fitBook>, of = tastes) => {
      const judge = new TasteJudge(of, [], [], books, SCALE, [book]);
      return of.map((_, taste) => judge.dismissedAuthors([taste]).size);
    };
    expect(authors(fitBook('Far', 85))).toEqual([1, 0]);
    expect(authors(fitBook('West', 175), [tastes[0], { ...tastes[1], hidden: true }])).toEqual([0, 1]);
    const { point } = inEast;
    expect(authors(fitBook('Silent', 0, { point: { ...point, readers: null } }))).toEqual([0, 0]);
  });

  it('costs its author’s other books points in its own taste only', () => {
    const { title } = scoredPick('Other');
    const by = (pick: Pick) => ({ ...pick, title: { ...title, title: pick.title.title, authors: inEast.authors } });
    const authorPenalty: AuthorPenalty = ({ authors }, dismissed) => (authors.some((author) => dismissed?.has(authorToken(author))) ? 0.7 : 1);
    const at = (degrees: number, pick: Pick, given: Given) => scoreOf(by(pick), { at: degrees, authorPenalty, ...given });
    expect(at(180, westerly('Other'), { dismissed: [inEast] })).toBe(at(180, westerly('Other'), {}));
    expect(at(-30, linked('Other'), { dismissed: [inEast] })).toBeCloseTo(0.7 * at(-30, linked('Other'), {})!, 8);
  });
});
