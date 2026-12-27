import { describe, expect, it } from 'vitest';

import {
  cardDate,
  latestCandidate,
  LATEST_LIST_WINDOW_DAYS,
  rankLatest,
  splitMatches,
  type CountedBook,
  type LatestCandidate,
  type LatestDraft,
  type LatestSeen,
} from './latest-cards';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-26T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);

function draft(overrides: Partial<LatestDraft> = {}): LatestDraft {
  return {
    id: 'list:npr:2026:sff',
    kind: 'list',
    source: 'npr',
    sourceName: 'NPR',
    title: 'NPR Books We Love 2026: Sci-fi & fantasy',
    publishedAt: null,
    year: 2026,
    lane: 'fantasy',
    ...overrides,
  };
}

function book(key: string, fit?: number, owned = false, by?: string): CountedBook {
  return {
    item: {
      workKey: key,
      title: `Book ${key}`,
      coverUrl: `https://covers.example/${key}.jpg`,
      ebook: { ownedBookId: owned ? 1 : null, requestId: null, requestStatus: null },
      audiobook: { ownedBookId: null, requestId: null, requestStatus: null },
    },
    ...(fit !== undefined ? { fit } : {}),
    ...(by ? { by } : {}),
  };
}

const seen = (firstSeenAt: Date, baseline = false, entries: Record<string, string> = {}): LatestSeen => ({ firstSeenAt, baseline, entries });

describe('cardDate', () => {
  it("uses the source's own date first", () => {
    expect(cardDate(draft({ publishedAt: daysAgo(3), year: null }), undefined, now)).toEqual({
      datedAt: daysAgo(3).toISOString(),
      dated: 'published',
    });
  });

  it('dates a list seen on the first run by its year, so a 2019 list is never new', () => {
    const old = cardDate(draft({ year: 2019 }), seen(now, true), now);
    expect(old.dated).toBe('year');
    expect(new Date(old.datedAt).getUTCFullYear()).toBe(2019);
    const award = cardDate(draft({ year: 2026, month: 8 }), seen(now, true), now);
    expect(award).toEqual({ datedAt: '2026-08-01T00:00:00.000Z', dated: 'year' });
  });

  it('dates a list first seen later by that sighting, never past the end of its year', () => {
    expect(cardDate(draft({ year: 2026 }), seen(daysAgo(2)), now)).toEqual({ datedAt: daysAgo(2).toISOString(), dated: 'first_seen' });
    const late = cardDate(draft({ year: 2025 }), seen(new Date('2026-03-01T00:00:00Z')), now);
    expect(late).toEqual({ datedAt: '2025-12-31T23:59:59.000Z', dated: 'first_seen' });
  });
});

describe('latestCandidate', () => {
  it('counts matches and library books and puts matched covers first', () => {
    const card = latestCandidate(draft({ publishedAt: daysAgo(1) }), [book('a'), book('b', 50, true), book('c', 80), book('d')], undefined, now);
    expect(card).toMatchObject({ total: 4, matched: 2, inLibrary: 1, kind: 'list', dated: 'published' });
    expect(card!.covers.map(({ workKey }) => workKey)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('leaves out a list with fewer than two matches, and one older than the window', () => {
    expect(latestCandidate(draft({ publishedAt: daysAgo(1) }), [book('a', 90), book('b')], undefined, now)).toBeUndefined();
    const old = draft({ publishedAt: daysAgo(LATEST_LIST_WINDOW_DAYS + 1) });
    expect(latestCandidate(old, [book('a', 90), book('b', 90)], undefined, now)).toBeUndefined();
  });

  it('brings an old list back as an update for books added after it was first seen and after the reader last opened it', () => {
    const entries = { a: daysAgo(400).toISOString(), b: daysAgo(5).toISOString(), c: daysAgo(3).toISOString(), d: daysAgo(1).toISOString() };
    const old = draft({ year: 2024 });
    const books = [book('a', 90), book('b', 70), book('c', 60), book('d')];
    const card = latestCandidate(old, books, seen(daysAgo(400), true, entries), now);
    expect(card).toMatchObject({ kind: 'update', added: 3, dated: 'first_seen', datedAt: daysAgo(1).toISOString() });
    // Opened four days ago: only c and d are new since, which is still two.
    expect(latestCandidate(old, books, seen(daysAgo(400), true, entries), now, daysAgo(4))).toMatchObject({ added: 2 });
    expect(latestCandidate(old, books, seen(daysAgo(400), true, entries), now, daysAgo(2))).toBeUndefined();
  });

  it('counts every book of a made list as a match, gives its reason, and drops it after its shorter window', () => {
    const made = draft({
      id: 'made:more_like:x',
      kind: 'made',
      source: 'made_for_you',
      year: null,
      lane: null,
      reason: { kind: 'rated', title: 'Mistborn', rating: 5 },
    });
    const books = [book('a', 60), book('b'), book('c'), book('d')];
    expect(latestCandidate(made, books, seen(daysAgo(2)), now)).toMatchObject({
      matched: 4,
      total: 4,
      reason: { kind: 'rated', title: 'Mistborn', rating: 5 },
    });
    expect(latestCandidate(made, books, seen(daysAgo(31)), now)).toBeUndefined();
    expect(latestCandidate(made, books.slice(0, 3), seen(daysAgo(2)), now)).toBeUndefined();
  });

  it("names the reader's book behind at least half the matches", () => {
    const books = [book('a', 80, false, 'Anathem'), book('b', 70, false, 'Anathem'), book('c', 60, false, 'Dune')];
    expect(latestCandidate(draft({ publishedAt: daysAgo(1) }), books, undefined, now)?.reason).toEqual({ kind: 'seed', title: 'Anathem' });
  });

  it('scores a better fit above a fresher list with fewer matches', () => {
    const strong = latestCandidate(
      draft({ id: 'strong', publishedAt: daysAgo(40) }),
      [1, 2, 3, 4, 5, 6].map((n) => book(`s${n}`, 80)),
      undefined,
      now,
    )!;
    const weak = latestCandidate(
      draft({ id: 'weak', publishedAt: daysAgo(1) }),
      [book('w1', 40), book('w2', 40), ...[3, 4, 5, 6, 7, 8].map((n) => book(`w${n}`))],
      undefined,
      now,
    )!;
    expect(strong.score).toBeGreaterThan(weak.score);
  });
});

describe('rankLatest', () => {
  const candidate = (
    id: string,
    score: number,
    source: LatestCandidate['source'] = 'npr',
    kind: LatestCandidate['kind'] = 'list',
    lane: string | null = null,
  ) =>
    ({
      id,
      score,
      source,
      kind,
      lane,
      sourceName: '',
      title: id,
      datedAt: now.toISOString(),
      dated: 'published',
      covers: [],
      total: 5,
      matched: 2,
      inLibrary: 0,
    }) as LatestCandidate;

  it('lets no source take more than two places in any six', () => {
    const ranked = rankLatest([
      candidate('n1', 0.9),
      candidate('n2', 0.89),
      candidate('n3', 0.88),
      candidate('g1', 0.5, 'guardian'),
      candidate('h1', 0.4, 'hardcover'),
    ]);
    expect(ranked.map(({ id }) => id)).toEqual(['n1', 'n2', 'g1', 'h1', 'n3']);
  });

  it('spaces made lists one in three', () => {
    const ranked = rankLatest([
      candidate('m1', 0.95, 'made_for_you', 'made', 'made'),
      candidate('m2', 0.94, 'made_for_you', 'made', 'made'),
      candidate('n1', 0.5),
      candidate('g1', 0.4, 'guardian'),
    ]);
    expect(ranked.map(({ id }) => id)).toEqual(['m1', 'n1', 'g1', 'm2']);
  });

  it('gives the same order for the same cards in any input order and drops the ranking fields', () => {
    const cards = [candidate('b', 0.5), candidate('a', 0.5, 'guardian'), candidate('c', 0.7, 'hardcover')];
    const first = rankLatest(cards);
    expect(rankLatest([...cards].reverse())).toEqual(first);
    expect(first.map(({ id }) => id)).toEqual(['c', 'a', 'b']);
    expect(first[0]).not.toHaveProperty('score');
    expect(first[0]).not.toHaveProperty('lane');
  });
});

describe('splitMatches', () => {
  it('puts matches best first and keeps the rest in list order', () => {
    const { best, rest } = splitMatches([book('a'), book('b', 40), book('c'), book('d', 90)]);
    expect(best.map(({ item }) => item.workKey)).toEqual(['d', 'b']);
    expect(rest.map(({ item }) => item.workKey)).toEqual(['a', 'c']);
  });
});
