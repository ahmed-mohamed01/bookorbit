import { describe, expect, it } from 'vitest';

import { JOIN, SECOND, SECOND_ON_SUBJECT } from './taste-constants';
import { carryTastes, groupTastes, lowerQuartile, nearnessOf, type GroupBook, type HeldTaste, type PairLikeness } from './taste-groups';

const book = (key: string, change: Partial<GroupBook> = {}): GroupBook => ({ key, verdict: 0.5, weight: 1, top: false, ...change });
/** Alike by the same amount in every part. */
const even = (total: number): PairLikeness => ({ total, moodless: total, subject: total });
/** Likeness by the first letter, unless a pair is given. */
const alike =
  (pairs: Record<string, number> = {}, same = 2, other = -0.5) =>
  (a: GroupBook, b: GroupBook) =>
    even(pairs[`${a.key} ${b.key}`] ?? pairs[`${b.key} ${a.key}`] ?? (a.key[0] === b.key[0] ? same : other));
const keys = (books: GroupBook[]) => books.map(({ key }) => key);

function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

describe('taste groups', () => {
  it('lists a book once though two of the saved ones are now the same', () => {
    const start: HeldTaste = { core: ['a1', 'a1', 'a2'], also: ['b1', 'b1'], settled: new Set() };
    const { tastes } = carryTastes([book('a1'), book('a2'), book('b1')], [start], new Set(), alike());
    expect(tastes.map(({ core }) => keys(core).sort())).toEqual([['a1', 'a2']]);
  });

  it('groups alike books, strongest first, and leaves the rest alone', () => {
    const books = [book('a1'), book('b1', { verdict: 1 }), book('a2'), book('b2', { verdict: 1 }), book('c1')];
    const { tastes, alone } = groupTastes(books, alike());
    expect(tastes.map(({ core, strength }) => [keys(core), strength])).toEqual([
      [['b1', 'b2'], 2],
      [['a1', 'a2'], 1],
    ]);
    expect(keys(alone)).toEqual(['c1']);
  });

  it('makes a taste of one book only when it is among the best', () => {
    const { tastes, alone } = groupTastes([book('a1', { top: true }), book('b1')], alike());
    expect(tastes.map(({ core, also }) => [keys(core), also])).toEqual([[['a1'], []]]);
    expect(tastes[0].nearness.get('a1')).toBe(0);
    expect(keys(alone)).toEqual(['b1']);
  });

  it('joins on the average over all pairs, not on one close pair', () => {
    const books = [book('a1'), book('a2'), book('b1'), book('b2')];
    const oneClose = groupTastes(books, alike({ 'a1 b1': 1.9 }, 2, -1));
    expect(oneClose.tastes).toHaveLength(2);
    expect(groupTastes(books, alike({}, 2, JOIN)).tastes).toHaveLength(1);
  });

  it('puts a book in a second taste only when it is as near as that taste’s own books', () => {
    const books = [book('a1'), book('a2'), book('a3'), book('b1'), book('b2')];
    const pairs = (likeness: number) => ({
      'b1 b2': 3,
      'b1 a1': likeness,
      'b1 a2': likeness,
      'b1 a3': likeness,
      'b2 a1': -3,
      'b2 a2': -3,
      'b2 a3': -3,
    });
    const also = (likeness: number, same: number) => {
      const { tastes } = groupTastes(books, alike(pairs(likeness), same));
      return keys(tastes.find(({ core }) => core.some(({ key }) => key === 'a1'))!.also);
    };
    expect(also(1.5, 2)).toEqual([]);
    expect(also(1.5, 1.4)).toEqual(['b1']);
    expect(also(SECOND - 0.05, 0.7)).toEqual([]);
  });

  it('gives the same answer every time', () => {
    const next = random(7);
    const books = Array.from({ length: 40 }, (_, i) => book(`${String.fromCharCode(97 + (i % 20))}${i}`, { verdict: next() }));
    const first = groupTastes(books, alike());
    expect(first.tastes).toHaveLength(20);
    expect(groupTastes(books, alike())).toEqual(first);
  });

  it('gives what working out every average again would, for 200 books in well under a second', () => {
    const next = random(11);
    const at = Array.from({ length: 200 }, () => [next(), next(), next()]);
    const books = at.map((_, i) => book(String(i), { top: true }));
    const likenessOf = (a: GroupBook, b: GroupBook) =>
      1.5 - 4 * Math.hypot(...at[Number(a.key)].map((value, axis) => value - at[Number(b.key)][axis]));
    const startedAt = performance.now();
    const { tastes } = groupTastes(books, (a, b) => ({ ...even(likenessOf(a, b)), moodless: null, subject: null }));
    expect(performance.now() - startedAt).toBeLessThan(500);

    const groups = books.map((one) => [one]);
    for (;;) {
      let best = { average: -Infinity, a: 0, b: 0 };
      for (let a = 0; a < groups.length; a++) {
        for (let b = a + 1; b < groups.length; b++) {
          const pairs = groups[a].flatMap((x) => groups[b].map((y) => likenessOf(x, y)));
          const average = pairs.reduce((sum, value) => sum + value, 0) / pairs.length;
          if (average > best.average) best = { average, a, b };
        }
      }
      if (best.average < JOIN) break;
      groups[best.a].push(...groups.splice(best.b, 1)[0]);
    }
    const plain = (cores: GroupBook[][]) => cores.map((core) => keys(core).sort().join()).sort();
    const largest = groups.map(({ length }) => length).sort((a, b) => b - a);
    expect(tastes.map(({ core }) => core.length)).toEqual(largest.slice(0, tastes.length));
    expect(plain(groups)).toEqual(expect.arrayContaining(plain(tastes.map(({ core }) => core))));
  }, 20_000);

  /** Four books of one subject, a fifth that reads like them, and a second group of its own subject. */
  const subjects = (change: (a: GroupBook, b: GroupBook, pair: PairLikeness) => Partial<PairLikeness> | undefined, extra: string[] = []) => {
    const books = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', ...extra].map((key) => book(key));
    const result = groupTastes(books, (a, b) => {
      const pair = alike()(a, b);
      return { ...pair, ...(change(a, b, pair) ?? change(b, a, pair)) };
    });
    const taste = (key: string) => result.tastes.find(({ core }) => core.some((member) => member.key === key))!;
    return { ...result, taste };
  };

  it('lets a book leave that reads alike but is on another subject, and never takes it back', () => {
    const odd = (subject: number | null, total = 2) =>
      subjects((a, b) => (a.key === 'a9' && b.key[0] === 'a' ? { total, moodless: total, subject } : undefined), ['a9']);
    const left = odd(-0.35);
    expect(keys(left.taste('a1').core)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(left.taste('a1').also).toEqual([]);
    expect(keys(left.alone)).toEqual(['a9']);
    expect(keys(odd(-0.2).taste('a1').core)).toContain('a9');
    // A little behind on both counts as much as far behind on one.
    expect(keys(odd(0.8, 0.8).alone)).toEqual(['a9']);
    expect(keys(odd(1.2, 1.2).taste('a1').core)).toContain('a9');
    expect(keys(odd(null).taste('a1').core)).toContain('a9');
  });

  it('lets a book that left join another taste', () => {
    const { taste, alone } = subjects((a, b) => (a.key !== 'a9' ? undefined : b.key[0] === 'a' ? { ...even(2.1), subject: -1 } : even(2)), ['a9']);
    expect(keys(taste('a1').core)).not.toContain('a9');
    expect(keys(taste('a1').also)).toEqual([]);
    expect(keys(taste('b1').also)).toEqual(['a9']);
    expect(alone).toEqual([]);
  });

  it('loses nobody from three books', () => {
    const books = ['a1', 'a2', 'a3'].map((key) => book(key));
    const { tastes } = groupTastes(books, (a, b) => ({ ...even(2), subject: a.key === 'a3' || b.key === 'a3' ? -5 : 2 }));
    expect(keys(tastes[0].core)).toEqual(['a1', 'a2', 'a3']);
  });

  it('puts a gentler book on the same subject in both tastes', () => {
    const gentle = (pair: PairLikeness) => keys(subjects((a, b) => (a.key === 'b1' && b.key[0] === 'a' ? pair : undefined)).taste('a1').also);
    const total = SECOND * SECOND_ON_SUBJECT;
    expect(gentle({ total, moodless: 2, subject: 2 })).toEqual(['b1']);
    expect(gentle({ total, moodless: 2, subject: null })).toEqual(['b1']);
    expect(gentle({ total: total - 0.01, moodless: 2, subject: 2 })).toEqual([]);
    expect(gentle({ total, moodless: 1.9, subject: 2 })).toEqual([]);
    expect(gentle({ total, moodless: 2, subject: 1.9 })).toEqual([]);
  });

  it('never puts two books that must stay apart in one taste, as core or as second', () => {
    const apart = { ...even(2), total: -Infinity };
    const kept = subjects((a, b) => (a.key === 'a9' && b.key === 'a1' ? apart : undefined), ['a9']);
    expect(keys(kept.taste('a1').core)).toEqual(['a1', 'a2', 'a3', 'a4']);
    // Near to every other book there, which would be enough for a second taste.
    expect(kept.taste('a1').also).toEqual([]);
    expect(keys(kept.alone)).toEqual(['a9']);
  });

  it('takes the five nearest, and the lower quartile', () => {
    expect(nearnessOf([1, 9, 8, 7, 6, 5, -9])).toBe(7);
    expect(nearnessOf([2, 4])).toBe(3);
    expect(nearnessOf([])).toBeNull();
    expect(lowerQuartile([5, 1, 3, 2, 4])).toBe(2);
    expect(lowerQuartile([])).toBeNull();
  });

  describe('carried forward', () => {
    const held = (core: string, also = '', settled: Iterable<string> = []): HeldTaste => ({
      core: core.split(' '),
      also: also ? also.split(' ') : [],
      settled: new Set(settled),
    });
    const cores = (result: ReturnType<typeof carryTastes>) => result.tastes.map(({ core }) => keys(core).sort().join(' ')).sort();
    const carry = (names: string, saved: HeldTaste[], likenessOf: Parameters<typeof carryTastes>[3] = alike(), passed: string[] = []) =>
      carryTastes(
        names.split(' ').map((key) => book(key)),
        saved,
        new Set(passed),
        likenessOf,
      );
    /** Builds again from what each build saved. */
    const builds = (books: GroupBook[], first: HeldTaste[] | null, likenessOf: Parameters<typeof carryTastes>[3], count: number) => {
      const results = [first ? carryTastes(books, first, new Set(), likenessOf) : groupTastes(books, likenessOf)];
      while (results.length < count) {
        const { tastes, homeless } = results.at(-1)!;
        const saved = tastes.map(({ core, also }) => ({ core: keys(core), also: keys(also), settled: new Set(keys(core)) }));
        results.push(carryTastes(books, saved, new Set(keys(homeless)), likenessOf));
      }
      return results.map(cores);
    };
    /** Likeness from random places, so that many books are near a bound. */
    const scattered = (count: number, seed: number) => {
      const next = random(seed);
      const at = Array.from({ length: count }, () => [next(), next(), next(), next()]);
      const between = (a: GroupBook, b: GroupBook, axes: number[]) =>
        2.6 - 4.5 * Math.hypot(...axes.map((axis) => at[Number(a.key)][axis] - at[Number(b.key)][axis]));
      return {
        books: at.map((_, i) => book(String(i), { top: i % 9 === 0 })),
        likenessOf: (a: GroupBook, b: GroupBook) => ({
          total: between(a, b, [0, 1, 2]),
          moodless: between(a, b, [0, 1]),
          subject: between(a, b, [1, 3]),
        }),
      };
    };

    it('moves nothing on a second build of the same books, however they were first grouped', () => {
      for (let seed = 1; seed <= 25; seed++) {
        const { books, likenessOf } = scattered(60, seed);
        const [first, ...rest] = builds(books, null, likenessOf, 4);
        for (const later of rest) expect(later).toEqual(first);
        const start = [held('0 1 2 3 4 5 6 7'), held('10 11 12 13 14')];
        const [carried, ...more] = builds(books, start, likenessOf, 4);
        for (const later of more) expect(later).toEqual(carried);
        expect(carryTastes(books, start, new Set(), likenessOf)).toEqual(carryTastes(books, start, new Set(), likenessOf));
      }
    });

    it('sheds one book that trails and does not then shed the next', () => {
      // Each book is a little further from the first ones than the one before.
      const step = (a: GroupBook, b: GroupBook) => even(3 - 0.45 * Math.abs(Number(a.key.slice(1)) - Number(b.key.slice(1))));
      const books = Array.from({ length: 9 }, (_, i) => book(`a${i + (i === 8 ? 3 : 0)}`));
      const [first, ...rest] = builds(books, [held(keys(books).join(' '))], step, 5);
      expect(first).toEqual(['a0 a1 a2 a3 a4 a5 a6 a7']);
      for (const later of rest) expect(later).toEqual(first);
    });

    it('judges a settled book again only when it is no longer settled', () => {
      const odd = (a: GroupBook, b: GroupBook) => even([a.key, b.key].includes('a9') ? 0 : 2);
      const saved = (settled: string) => carry('a1 a2 a3 a4 a9', [held('a1 a2 a3 a4 a9', '', settled.split(' '))], odd);
      expect(cores(saved('a1 a2 a3 a4 a9'))).toEqual(['a1 a2 a3 a4 a9']);
      expect(cores(saved('a1 a2 a3 a4'))).toEqual(['a1 a2 a3 a4']);
      expect(saved('a1 a2 a3 a4').tastes[0].also).toEqual([]);
    });

    it('changes no core when unrelated liked books arrive, and gives them a taste of their own', () => {
      const saved = [held('a1 a2 b9'), held('b1 b2')];
      const settled = saved.map((taste) => ({ ...taste, settled: new Set(taste.core) }));
      const result = carry('a1 a2 b9 b1 b2 c1 c2 d1', settled);
      expect(cores(result)).toEqual(['a1 a2 b9', 'b1 b2', 'c1 c2']);
      expect(result.tastes.map(({ from }) => from).sort()).toEqual([0, 1, null]);
      expect(keys(result.alone)).toEqual(['d1']);
    });

    it('asks more of a new taste than of a first one', () => {
      const loose = alike({}, 0.7);
      expect(cores(groupTastes([book('c1'), book('c2')], loose) as never)).toEqual(['c1 c2']);
      expect(cores(carry('a1 a2 c1 c2', [held('a1 a2')], loose))).toEqual(['a1 a2']);
    });

    it('drops a book that is no longer liked, and a taste with none left', () => {
      const result = carry('a1 a2 b1', [held('a1 a2 a3'), held('b1 b2'), held('c1 c2')]);
      expect(cores(result)).toEqual(['a1 a2', 'b1']);
      expect(result.tastes.map(({ from }) => from)).toEqual([0, 1]);
    });

    it('gives a new book the nearest taste, measured on the saved books alone', () => {
      const pairs = { 'x1 a1': 1.5, 'x1 a2': 1.5, 'x1 b1': 1.2, 'x1 b2': 1.2, 'x2 x1': 5, 'x2 a1': 0.5, 'x2 a2': 0.5 };
      const saved = [held('a1 a2'), held('b1 b2')];
      const near = alike(pairs, 1, -0.5);
      expect(cores(carry('a1 a2 b1 b2 x1 x2', saved, near))).toEqual(['a1 a2 x1', 'b1 b2']);
      expect(cores(carry('x2 x1 b2 b1 a2 a1', saved, near))).toEqual(['a1 a2 x1', 'b1 b2']);
    });

    it('moves the odd one of a mixed taste only to another taste of its kind', () => {
      const kinds = (a: GroupBook, b: GroupBook) => (a.kind !== b.kind ? { ...even(2), total: -Infinity } : alike()(a, b));
      const of = (names: string, kind: GroupBook['kind']) => names.split(' ').map((key) => book(key, { kind, top: true }));
      const mixed = [...of('a1 a2 a3', 'fiction'), ...of('n1', 'nonfiction')];
      const kept = carryTastes(mixed, [held('a1 a2 a3 n1', '', ['n1'])], new Set(), kinds);
      expect(kept.tastes.map(({ core }) => keys(core))).toEqual([['a1', 'a2', 'a3', 'n1']]);
      expect(JSON.parse(JSON.stringify([...kept.tastes[0].nearness.values()]))).toEqual([2, 2, 2, -9]);
      const taken = carryTastes([...mixed, ...of('n2 n3', 'nonfiction')], [held('a1 a2 a3 n1'), held('n2 n3')], new Set(), kinds);
      expect(cores(taken)).toEqual(['a1 a2 a3', 'n1 n2 n3']);
    });

    it('keeps a second place while the book is still near', () => {
      const second = (likeness: number) =>
        carry('a1 a2 b1 b2', [held('a1 a2', 'b1'), held('b1 b2')], alike({ 'b1 a1': likeness, 'b1 a2': likeness })).tastes.find(
          ({ from }) => from === 0,
        )!;
      expect(keys(second(SECOND).also)).toEqual(['b1']);
      expect(keys(second(SECOND - 0.05).also)).toEqual([]);
    });

    it('leaves books that were passed over until a new one joins them', () => {
      const saved = [held('a1 a2')];
      expect(cores(carry('a1 a2 a3 c1 c2', saved, alike(), ['a3', 'c1', 'c2']))).toEqual(['a1 a2']);
      expect(cores(carry('a1 a2 a3 c1 c2 c3', saved, alike(), ['a3', 'c1', 'c2']))).toEqual(['a1 a2', 'c1 c2 c3']);
    });
  });
});
