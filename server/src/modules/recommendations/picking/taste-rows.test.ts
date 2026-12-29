import { describe, expect, it } from 'vitest';

import { laneFit } from '../pipeline/genre-lane';
import type { Pick, SeedList, Vote } from '../pipeline/pick-scoring';
import type { FitBook } from '../tastes/taste-fit';
import type { SavedTaste } from '../tastes/taste-identity';
import { TasteJudge } from './taste-judge';
import { TasteMembers } from './taste-members';
import type { JudgedPick } from './taste-placing';
import { tasteRows, type TasteRowsInput } from './taste-rows';
import { fitBook, ownWork, SCALE, savedTaste, scoredPick, seedList, seedOf, vote } from './testing';

// East holds what is near 0 degrees and west what is near 180. At 90 a book is far from both.
const PLACES: Record<string, number> = { E1: 0, E2: 40, E3: -40, W1: 180, W2: 220, W3: 140, N1: 90, N2: 100, N3: 80 };
const east = savedTaste('east', ['E1', 'E2', 'E3']);
const west = savedTaste('west', ['W1', 'W2', 'W3']);
const books = new Map(Object.entries(PLACES).map(([title, at]) => [ownWork(title).key, fitBook(title, at)]));
const e1 = seedOf('E1', 0);
const w1 = seedOf('W1', 1);
const linked = (seed = e1, change: Partial<Vote> = {}) => ({ votes: [vote(seed, change)] });
const THREE = ['One Award', 'Two List', 'Three List'];

interface Book {
  at: number;
  pick: Pick;
  sources?: string[];
  won?: boolean;
  known?: 'blurb';
  bonus?: number;
  communitySources?: number;
}

function rowsOf(
  given: Book[],
  {
    tastes = [east, west],
    disliked = [],
    recent = [],
    ...change
  }: { tastes?: SavedTaste[]; disliked?: FitBook[]; recent?: SeedList[] } & Partial<TasteRowsInput> = {},
) {
  const judge = new TasteJudge(
    tastes,
    disliked,
    recent.map(({ seed }) => ownWork(seed.title).key),
    books,
    SCALE,
  );
  const judged = given.flatMap(({ at, pick, sources = [], won = false, known, bonus, communitySources }): JudgedPick[] => {
    const judgement = judge.judge(fitBook(pick.title.title, at, known ? { point: { ...fitBook('', at).point, known } } : {}));
    return judgement ? [{ pick, judgement, sources, won, communitySources, ...(bonus && { bonus }) }] : [];
  });
  const lists = [seedList(e1), seedList(w1)];
  const members = new TasteMembers(tastes);
  const input = {
    judged,
    judge,
    members,
    lists,
    recent,
    lanes: laneFit([]),
    moods: () => [],
    series: [],
    authorPenalty: () => 1,
    dismissed: () => false,
  };
  const { sections, picks } = tasteRows({ ...input, ...change });
  const row = (id: string) => sections.find((section) => section.id === id);
  return { sections, picks, row, titles: (id: string) => row(id)?.items.map(({ title }) => title), all: JSON.stringify(sections) };
}

const near = (names: string, at: number, change: () => Parameters<typeof scoredPick>[1]): Book[] =>
  names.split(' ').map((name, i) => ({ at: at + i, pick: scoredPick(name, change()) }));
const eastern = (names: string) => near(names, 0, () => linked());
const western = (names: string) => near(names, 180, () => linked(w1));

describe('rows by taste', () => {
  it('uses review points for score and order while keeping row membership and backing identical', () => {
    const given = [...eastern('a b c d e f g h i j k l m n o p q r s'), ...western('t u v w x y z')];
    const absent = { at: 90, pick: scoredPick('Away from both', linked()) };
    const unsupported = { at: 0, pick: scoredPick('Silent') };
    const plain = rowsOf([...given, absent, unsupported]);
    const target = plain.picks[1].title.title;
    const boosted = rowsOf([
      ...given.map((book) => (book.pick.title.title === target ? { ...book, bonus: 6 } : book)),
      { ...absent, bonus: 6 },
      { ...unsupported, bonus: 6 },
    ]);
    const membership = (result: typeof plain) => result.sections.map(({ id, items }) => [id, items.map(({ title }) => title).sort()]);
    expect(membership(boosted)).toEqual(membership(plain));
    expect(boosted.picks[0].title.title).toBe(target);
    const base = plain.picks[1];
    expect(boosted.picks[0]).toEqual({ ...base, score: base.score + 6 });
    expect(boosted.picks).toHaveLength(plain.picks.length);
  });

  it('keep a winner that fits no taste out of every personal row but Outside your usual', () => {
    const others = [...eastern('a b c d e f'), ...western('t u v w x y')];
    const period: Book = { at: 90, pick: scoredPick('Period Piece', linked()), won: true };
    expect(rowsOf([...others, period]).all).not.toContain('Period Piece');
    const praised = rowsOf([...others, { ...period, sources: THREE }]);
    expect(praised.sections.filter(({ items }) => items.some(({ title }) => title === 'Period Piece')).map(({ id }) => id)).toEqual([
      'outside-usual',
    ]);
    expect(praised.picks.map(({ title }) => title.title)).not.toContain('Period Piece');
  });

  it('take a winner that fits, or one that three sources name, with no reader link; one nomination or two sources are not enough', () => {
    const alone = (name: string, change: Partial<Book> = {}): Book => ({ at: 0, pick: scoredPick(name), ...change });
    const nominee = scoredPick('Nominee', { awards: [{ awardId: 'hugo', result: 'nominee' }] as unknown as Pick['awards'] });
    const { picks } = rowsOf([
      alone('Winner', { won: true }),
      alone('Named', { sources: THREE }),
      alone('Twice', { sources: THREE.slice(1) }),
      alone('Silent'),
      { at: 0, pick: nominee, sources: ['One Award'] },
    ]);
    expect(picks.map(({ title }) => title.title).sort()).toEqual(['Named', 'Winner']);
    const taste = rowsOf([...eastern('a b c d e'), alone('Winner', { won: true })], { tastes: [east] });
    expect(taste.all).toContain('Winner');
  });

  it('count what readers of the reader’s liked books said as a link, half of it from another taste', () => {
    const others: [string, Partial<Vote>, typeof e1?][] = [
      ['saved list', { storedList: true }],
      ['publisher', { kind: 'comparison', by: 'publisher', weight: 1 }],
      ['book not liked', {}, seedOf('Neither', 2)],
    ];
    for (const [name, change, seed] of others) expect(rowsOf([{ at: 0, pick: scoredPick(name, linked(seed, change)) }]).picks).toEqual([]);
    for (const change of [
      { source: 'goodreads' },
      { kind: 'lists', weight: 0.3 },
      { kind: 'threads', weight: 0.3 },
      { kind: 'comparison', by: 'reader', weight: 0.3 },
    ] as const)
      expect(rowsOf([{ at: 0, pick: scoredPick('good', linked(e1, change)) }]).picks).toHaveLength(1);
    const [pick] = rowsOf([{ at: 0, pick: scoredPick('both', { votes: [vote(e1), vote(w1), vote(e1, { storedList: true })] }) }]).picks;
    expect(pick.votes.map(({ seed, feel }) => [seed.title, feel])).toEqual([
      ['E1', 1],
      ['W1', 0.5],
    ]);
    const liked = new TasteMembers([east, west], [ownWork('Alone')]);
    const besides = [{ at: 0, pick: scoredPick('beside', linked(seedOf('Alone', 2))) }];
    expect(rowsOf(besides, { members: liked }).picks[0].votes[0].feel).toBe(0.5);
    expect(rowsOf(besides).picks).toEqual([]);
  });

  it('never count a link from the book’s own series', () => {
    const own = seedOf('E1', 0, { seriesName: 'Ash', authors: ['A Writer'] });
    const title = { ...scoredPick('Second').title, authors: ['A Writer'], series: [{ asin: 'B0SERIES00', name: 'Ash', index: '1' }] };
    const members = new TasteMembers([{ core: [ownWork('E1', { authors: ['A Writer'], seriesName: 'Ash' })], also: [] }, west]);
    expect(rowsOf([{ at: 0, pick: scoredPick('Second', { ...linked(own), title }) }], { members }).picks).toEqual([]);
  });

  it('take a book many listeners love with nothing else for it, and count its rating as for any other', () => {
    const rated = (name: string, rating: number, ratingCount: number, change: Partial<Book> = {}, votes: Vote[] = []): Book => {
      const { title } = scoredPick(name);
      return { at: 0, pick: scoredPick(name, { title: { ...title, rating, ratingCount }, parts: { rating: 1 }, votes }), ...change };
    };
    const { picks } = rowsOf([
      rated('Loved', 4.3, 5000),
      rated('Few', 4.9, 4999),
      rated('Liked less', 4.2, 90_000),
      rated('Far', 4.9, 90_000, { at: 90 }),
      rated('Linked', 4, 10, {}, [vote(w1, { position: 90 })]),
      rated('Winner', 4, 10, { won: true }),
    ]);
    expect(picks.map(({ title }) => title.title).sort()).toEqual(['Linked', 'Loved', 'Winner']);
    const loved = picks.find(({ title }) => title.title === 'Loved')!;
    expect(loved.ratingAlone).toBe(true);
    expect(loved.score).toBeCloseTo(45 * loved.parts.feel! + 13 * loved.parts.rating, 8);
  });

  it('lower only what is more like a disliked book than like the taste, so that one cannot sink it', () => {
    const own = ['Middle', 'Beside', 'Edge'].map((name, i): Book => ({ at: [0, 30, 60][i], pick: scoredPick(name, linked()) }));
    const scores = (disliked: FitBook[]) => new Map(rowsOf(own, { disliked }).picks.map(({ title, score }) => [title.title, score]));
    const [before, after] = [scores([]), scores([fitBook('Turned down', 62)])];
    expect(after.size).toBe(3);
    expect(after.get('Edge')!).toBeLessThan(before.get('Edge')!);
    for (const title of ['Middle', 'Beside']) expect(after.get(title)).toBe(before.get(title));
  });

  it('leave out what was poorly received, but not what was never reviewed', () => {
    const poor = (change: Parameters<typeof scoredPick>[1]) =>
      rowsOf([{ at: 0, pick: scoredPick('Book', { ...linked(), ...change }), sources: THREE }]).picks.length;
    const title = scoredPick('Book').title;
    expect(poor({ title: { ...title, rating: 2, ratingCount: 5000 } })).toBe(0);
    expect(poor({ title: { ...title, rating: 2, ratingCount: 5 } })).toBe(1);
    expect(poor({ parts: { critics: 0.3 } })).toBe(0);
    expect(poor({ title: { ...title, rating: null, ratingCount: 0 } })).toBe(1);
  });

  it('hold no book known only from its blurb', () => {
    const { all } = rowsOf([...eastern('a b c d e'), { at: 0, pick: scoredPick('Cover Only', linked()), sources: THREE, won: true, known: 'blurb' }]);
    expect(all).not.toContain('Cover Only');
  });

  it('put a pick near a disliked book below its twin that is not', () => {
    const twins: Book[] = [
      { at: 55, pick: scoredPick('Near the disliked', linked()) },
      { at: -55, pick: scoredPick('Twin', linked()) },
    ];
    const order = (disliked: FitBook[]) => rowsOf(twins, { disliked }).picks.map(({ title }) => title.title);
    expect(order([])).toEqual(['Near the disliked', 'Twin']);
    expect(order([fitBook('Bad', 60)])).toEqual(['Twin', 'Near the disliked']);
  });

  it('take the best of each taste in turn, and show a book once below that', () => {
    const { sections, titles } = rowsOf([
      ...eastern([...'abcdefghijklmnop'].join(' ')),
      ...western([...'qrstuvwxyz'].join(' ')),
      ...eastern('aa bb cc dd ee ff gg'),
    ]);
    expect(sections.map(({ id }) => id)).toEqual(['for_you', 'taste:east', 'taste:west']);
    expect(titles('taste:west')).toEqual(['x', 'y', 'z']);
    const forYou = titles('for_you')!;
    expect(forYou.slice(0, 2)).toEqual(['a', 'q']);
    expect(forYou).toHaveLength(20);
    const turns = forYou.slice(0, 14);
    expect(turns.filter((_, i) => i % 2 === 0).every((title) => !'qrstuvwxyz'.includes(title))).toBe(true);
    expect(turns.filter((_, i) => i % 2 === 1).every((title) => 'qrstuvwxyz'.includes(title))).toBe(true);
    expect(titles('taste:east')!.some((title) => forYou.includes(title))).toBe(false);
    expect(sections[1]).toMatchObject({ kind: 'genre', title: 'Kind east', subtitle: 'Like E1 and E2', names: [{ title: 'E1' }, { title: 'E2' }] });
    expect(sections[1]).not.toHaveProperty('lane');
  });

  it('give Picked for you the best of each taste, and keep its last three for the taste’s own row', () => {
    const few = rowsOf([...eastern('a b c'), ...western([...'nopqrstuvwxyz'].join(' '))]);
    expect(few.titles('taste:east')).toEqual(['a', 'b', 'c']);
    expect(few.titles('for_you')).toEqual([...'nopqrstuvw']);
    expect(few.titles('taste:west')).toEqual(['x', 'y', 'z']);
    const four = rowsOf([...eastern('a b c d'), ...western('p q r s t u')]);
    expect(four.titles('for_you')).toEqual(['a', 'p', 'q', 'r']);
    expect(four.titles('taste:east')).toEqual(['b', 'c', 'd']);
    expect(four.titles('taste:west')).toEqual(['s', 't', 'u']);
    // One book is too few for the row across tastes, so it stays in its own.
    const both = rowsOf([...eastern('a b c d'), ...western('w x y')]);
    expect(both.sections.map(({ id }) => id)).toEqual(['taste:east', 'taste:west']);
    expect(both.titles('taste:east')).toEqual(['a', 'b', 'c', 'd']);
    // A taste too small for a row gives its books to Picked for you.
    expect(rowsOf([...eastern('a b'), ...western('s t u v w')]).titles('for_you')).toEqual(['a', 's', 'b', 't']);
  });

  it('show the best books a taste has left after Picked for you, from tastes of 4, 8 and 30', () => {
    const north = savedTaste('north', ['N1', 'N2', 'N3']);
    const numbered = (kind: string, count: number) => Array.from({ length: count }, (_, i) => `${kind}${i + 1}`);
    const [easts, wests, norths] = [numbered('east', 4), numbered('west', 8), numbered('north', 30)];
    const { titles } = rowsOf([...eastern(easts.join(' ')), ...western(wests.join(' ')), ...near(norths.join(' '), 90, () => linked())], {
      tastes: [east, west, north],
    });
    const forYou = titles('for_you')!;
    expect(forYou).toHaveLength(20);
    expect(forYou.slice(0, 3)).toEqual(['east1', 'west1', 'north1']);
    expect(forYou.filter((title) => easts.includes(title))).toEqual(['east1']);
    expect(forYou).toEqual(expect.arrayContaining(wests.slice(0, 5)));
    expect(titles('taste:east')).toEqual(easts.slice(1));
    expect(titles('taste:west')).toEqual(wests.slice(5));
    expect(titles('taste:north')).toEqual(norths.slice(14));
  });

  it('keep the author and series limits in Picked for you', () => {
    const series = [{ asin: 'B0SERIES00', name: 'One Series', index: '1' }];
    const by = (name: string, change: object): Book => ({
      at: 0,
      pick: scoredPick(name, { ...linked(), title: { ...scoredPick(name).title, ...change } }),
    });
    const given = [
      ...['p', 'q', 'r'].map((name) => by(name, { authors: ['Same Author'] })),
      ...['s', 't'].map((name) => by(name, { series })),
      ...eastern('a b c d').map((book) => ({ ...book, at: 20 })),
    ];
    const { titles } = rowsOf(given);
    const forYou = titles('for_you')!;
    expect(forYou.filter((title) => 'pqr'.includes(title))).toHaveLength(2);
    expect(forYou.filter((title) => 'st'.includes(title))).toHaveLength(1);
    // What the limits passed over heads what its taste has left.
    expect(titles('taste:east')).toEqual(['r', 't', 'b', 'c', 'd']);
  });

  it('give a hidden taste no picks, and no Outside book that fits it', () => {
    const hidden = { ...west, hidden: true };
    const given = [
      ...eastern('a b c d e f g h'),
      ...western('q r s').map((book) => ({ ...book, sources: THREE, won: true })),
      { at: 90, pick: scoredPick('Far'), sources: THREE },
    ];
    const { sections, titles, all } = rowsOf(given, { tastes: [east, hidden] });
    for (const title of ['q', 'r', 's']) expect(sections.flatMap(({ items }) => items.map((item) => item.title))).not.toContain(title);
    expect(all).not.toContain('taste:west');
    expect(titles('outside-usual')).toEqual(['Far']);
  });

  it('keep a book off the taste’s shelves out of every personal row, though it is as near as any', () => {
    const shelved = new Map([...books].map(([key, book]) => [key, { ...book, shelves: new Set(['speculative'] as const) }]));
    const judge = new TasteJudge([east, west], [], [ownWork('E1').key], shelved, SCALE);
    const judgement = judge.judge(fitBook('Spy', 0, { shelves: new Set(['thriller'] as const) }))!;
    expect(judgement).toMatchObject({ fits: [null, null], recentFits: [null] });
    expect(judge.over(judgement)).toBeNull();
    expect(judge.passesRecent(judgement, 0)).toBe(false);
    expect(judge.isOutside(judgement)).toBe(true);
    expect(judge.over(judge.judge(fitBook('Unknown', 0))!)).toBeGreaterThan(0);
  });

  it('keep a near copy of a dismissed book that belongs to no taste out of Outside your usual', () => {
    const shelved = new Map([...books].map(([key, book]) => [key, { ...book, shelves: new Set(['speculative'] as const) }]));
    const spy = (title: string, at: number) => fitBook(title, at, { shelves: new Set(['thriller'] as const) });
    const judge = new TasteJudge([east, west], [], [], shelved, SCALE, [spy('Turned down', 0)]);
    const copy = judge.judge(spy('Copy', 1))!;
    expect(judge.isOutside(copy)).toBe(false);
    expect(judge.isOutside(judge.judge(spy('Unlike', 90))!)).toBe(true);
    expect(copy.dismissed).toEqual([0, 0]);
    expect(judge.dislikedIn(copy, [0, 1])).toBe(0);
  });

  it('call no book outside a taste that only its unknown shelf keeps it from', () => {
    const shelved = new Map([...books].map(([key, book]) => [key, { ...book, shelves: new Set(['speculative'] as const) }]));
    const judge = new TasteJudge([east], [], [], shelved, SCALE);
    const near = judge.judge(fitBook('Untold', 70))!;
    expect(judge.over(near)).toBeNull();
    expect(judge.isOutside(near)).toBe(false);
    expect(judge.isOutside(judge.judge(fitBook('Far untold', 90))!)).toBe(true);
  });

  it('place a dismissed book of unknown shelf by its fit, not by what the shelf takes off it', () => {
    const shelves = new Set(['speculative'] as const);
    const shelved = new Map([...books].map(([key, book]) => [key, east.core.some((own) => own.key === key) ? { ...book, shelves } : book]));
    // A little nearer to east than to west, which asks for no shelf.
    const judge = new TasteJudge([east, west], [], [], shelved, SCALE, [fitBook('Turned down', 85)]);
    expect(judge.judge(fitBook('Near it', 80))!.dismissed.map((alike) => alike > 0)).toEqual([true, false]);
  });

  it('name Outside books by their sources, best praised first, away from disliked books and with no link to the reader’s', () => {
    const far = (name: string, sources: number, change: Partial<Book> = {}): Book => ({
      at: 90,
      pick: scoredPick(name, linked()),
      sources: Array.from({ length: sources }, (_, i) => `Source ${i}`),
      ...change,
    });
    const given = [far('Three', 3), far('Six', 6), far('Two', 2), far('Close to fitting', 6, { at: 55 })];
    const { row, titles } = rowsOf(given);
    expect(titles('outside-usual')).toEqual(['Six', 'Three']);
    const [first] = row('outside-usual')!.items;
    expect(first.sources).toHaveLength(6);
    expect(JSON.stringify(first)).not.toContain('E1');
    expect(rowsOf(given, { disliked: [fitBook('Bad', 90)] }).row('outside-usual')).toBeUndefined();
    expect(rowsOf(Array.from({ length: 12 }, (_, i) => far(`Far ${i}`, 3))).titles('outside-usual')).toHaveLength(8);
  });

  it('order Highly recommended for you by how well a book fits, with its sources on the card', () => {
    const praised = (name: string, at: number, sources = THREE): Book => ({ at, pick: scoredPick(name, linked()), sources });
    const { row, titles } = rowsOf([praised('Edge', 30), praised('Middle', 0), praised('Two sources', 0, THREE.slice(1))]);
    expect(titles('taste-highly')).toEqual(['Middle', 'Edge']);
    expect(row('taste-highly')).toMatchObject({
      kind: 'genre',
      subtitle: 'Praised widely, and close to what you like',
      items: [{ sources: THREE }, { sources: THREE }],
    });
  });

  it('count community lists for a book in Highly recommended for you, as in every other row', () => {
    const praised = (communitySources?: number) =>
      rowsOf([{ at: 0, pick: scoredPick('Praised', linked()), sources: THREE, communitySources }]).row('taste-highly')!.items[0];
    expect(praised(6).score!.awards.points).toBeGreaterThan(praised().score!.awards.points);
  });

  it('follow a book just finished with what fits it or its taste and is linked to it', () => {
    const finished = seedList(e1);
    const given = [
      ...eastern('a b c d e f g h i j k l'),
      { at: 90, pick: scoredPick('Linked only', linked()) },
      { at: 0, pick: scoredPick('Fits only', { votes: [] }), won: true },
    ];
    const more = Array.from({ length: 20 }, (_, i): Book => ({
      at: 2,
      pick: scoredPick(`Better ${i}`, { score: 90 }),
      sources: THREE,
      won: true,
    }));
    const { row, titles } = rowsOf([...given, ...more], { recent: [finished] });
    const next = row(`because:${ownWork('E1').key}`)!;
    expect(next).toMatchObject({ kind: 'because_you_read', title: 'Next after E1' });
    expect(next.items.length).toBeGreaterThanOrEqual(5);
    const shown = next.items.map(({ title }) => title);
    expect(shown).not.toContain('Linked only');
    expect(shown).not.toContain('Fits only');
    expect((titles('taste:east') ?? []).some((title) => shown.includes(title))).toBe(false);
    expect(rowsOf([...given, ...more], { recent: [finished], tastes: [{ ...east, hidden: true }, west] }).all).not.toContain('Next after');
  });

  it('score a book after one just finished as any other row would, a dismissed one counting only in its own taste', () => {
    const better = Array.from({ length: 24 }, (_, i): Book => ({ at: 2, pick: scoredPick(`Better ${i}`), sources: THREE, won: true }));
    const given = [...eastern('a b c d e f g h').map((book) => ({ ...book, at: 58, sources: THREE.slice(1) })), ...better];
    const first = (dismissedAt?: number) => {
      const dismissed = dismissedAt === undefined ? [] : [fitBook('Bad', dismissedAt)];
      const judge = new TasteJudge([east, west], [], [ownWork('E1').key], books, SCALE, dismissed);
      const judged = given.map(({ at, pick, sources = [], won = false }) => {
        const judgement = judge.judge(fitBook(pick.title.title, at))!;
        return { pick, judgement, sources, won };
      });
      const authorPenalty: TasteRowsInput['authorPenalty'] = (_, authors) => (authors?.size ? 0.7 : 1);
      const { picks, row } = rowsOf(given, { recent: [seedList(e1)], judged, judge, authorPenalty });
      return { item: row(`because:${ownWork('E1').key}`)!.items[0], pick: picks.find(({ title }) => title.title === 'a')! };
    };
    const plain = first();
    expect(plain.item.title).toBe('a');
    expect(plain.item.score!.awards.points).toBeCloseTo(17 * plain.pick.parts.curated, 0);
    expect(plain.item.score!.awards.points).toBeCloseTo(17 * (1 - Math.exp(-0.7 / 1.2)), 0);
    expect(first(62).item.score!.taste.points).toBeLessThan(plain.item.score!.taste.points);
    expect(first(180).item.score).toEqual(plain.item.score);
  });

  it('come in one order: the best picks, the widely praised, what to read next, then the tastes and the rest', () => {
    // Further off than what fills Picked for you.
    const praised = near('Px Qx Rx', 55, () => linked()).map((book) => ({ ...book, sources: THREE }));
    const given = [
      ...eastern([...'abcdefghijklmnopqrstuvw'].join(' ')),
      ...western([...'abcdefghijklmno'].map((name) => `w${name}`).join(' ')),
      ...praised,
    ];
    const outside: Book = { at: 90, pick: scoredPick('Far'), sources: THREE };
    const { sections, row } = rowsOf([...given, outside], { recent: [seedList(e1)] });
    const next = `because:${ownWork('E1').key}`;
    expect(sections.map(({ id }) => id)).toEqual(['for_you', 'taste-highly', next, 'taste:east', 'taste:west', 'outside-usual']);
    expect(row('for_you')!.subtitle).toBe('The best matches from each of your tastes');
    expect(row(next)).toMatchObject({ title: 'Next after E1', subtitle: 'Where readers of E1 went next, matched to your tastes' });
  });

  it('leave a dismissed book out of every row and fill its place, though it is still a candidate', () => {
    const names = [...'abcdefghijklmnopqrstuvwxyz'];
    const given = [...eastern(names.join(' ')), { at: 90, pick: scoredPick('Far'), sources: THREE }];
    const dismissed = ({ title }: { title: string }) => title === 'a' || title === 'Far';
    const { titles, all, picks } = rowsOf(given, { tastes: [east], dismissed });
    expect(titles('for_you')).toHaveLength(20);
    expect(all).not.toContain('"title":"a"');
    expect(all).not.toContain('Far');
    expect(picks).toHaveLength(names.length - 1);
    expect(rowsOf(eastern('a b c'), { tastes: [east], dismissed }).sections).toEqual([]);
  });

  it('say More like for a taste of one book or without a name, and drop a row of two', () => {
    const lone = savedTaste('lone', ['E1']);
    const picks = eastern([...'abcdefghijklmnopqrstuvwx'].join(' '));
    expect(rowsOf(picks, { tastes: [lone] }).row('taste:lone')).toMatchObject({ title: 'More like E1' });
    const unnamed = rowsOf(picks, { tastes: [{ ...east, namedFor: null }] }).row('taste:east')!;
    expect(unnamed.title).toBe('More like E1 and E2');
    expect(unnamed.subtitle).toBeUndefined();
    expect(rowsOf([...picks.slice(0, 2), ...western('q r s t u')], { tastes: [east, west] }).row('taste:east')).toBeUndefined();
  });

  it('offer something lighter only from what passed both tests', () => {
    const picks = [
      ...eastern([...'abcdefghijklmnopqrstuvwx'].join(' ')),
      { at: 90, pick: scoredPick('Far', linked()) },
      { at: 0, pick: scoredPick('Unbacked') },
    ];
    const { titles } = rowsOf(picks, { moods: () => ['light'] });
    expect(titles('lighter')).toHaveLength(4);
    expect(titles('lighter')).not.toContain('Far');
    expect(titles('lighter')).not.toContain('Unbacked');
  });
});
