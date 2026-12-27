import { describe, expect, it } from 'vitest';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { tierEvidenceWeight } from '../tiers/tier-score';
import { laneFit } from './genre-lane';
import { buildSections, collectPicks, scorePicks, toBuiltItem, type Candidate, type ScoreContext, type SeedList } from './pick-scoring';
import { partPoints } from './score';
import { workKey } from './work-identity';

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

function list(rank: number, ...similar: DiscoverTitle[]): SeedList {
  const match = book(`Seed ${rank}`);
  const seed = { title: match.title, authors: match.authors, seriesName: null, audibleId: match.asin, rank, unit: rank, weight: 1, lukewarm: false };
  return { seed, match, similar };
}

const series = { asin: 'B006K1Q7DO', name: 'The Mistborn Saga', index: '1' };
const noExclusions = () => false;
const filler = (count: number) => Array.from({ length: count }, (_, i) => book(`Filler ${i}`));

function mistbornList(rank: number, index: string, ...similar: DiscoverTitle[]): SeedList {
  const title = index === '2' ? 'The Well of Ascension' : 'The Hero of Ages';
  const authors = ['Brandon Sanderson'];
  const match = book(title, { authors, series: [{ ...series, index }] });
  return { match, seed: { title, authors, seriesName: series.name, audibleId: match.asin, rank, unit: rank, weight: 1, lukewarm: false }, similar };
}

const noLanes = laneFit([]);
const plain: ScoreContext = { lanes: noLanes, awards: () => [], authorPenalty: () => 1 };
const scored = (candidates: Candidate[], context: Partial<ScoreContext> = {}) => scorePicks(candidates, { ...plain, ...context });
const similarOf = (...votes: number[]) => 1 - Math.exp(-votes.reduce((sum, vote) => sum + vote, 0) / 1.2);

describe('collectPicks', () => {
  it.each(['ASIN', 'series and author'] as const)('treats the Mistborn votes for Arcanum Unbounded as one voice by %s', (basis) => {
    const arcanum = book('Arcanum Unbounded: The Cosmere Collection', { authors: ['Brandon Sanderson'] });
    const well = mistbornList(0, '2', arcanum);
    const hero = mistbornList(1, '3', arcanum);
    if (basis === 'ASIN') hero.match.series[0].name = 'Mistborn Era One';
    else {
      hero.match.series[0] = { ...hero.match.series[0], asin: 'B006K1Q7DP', name: 'Mistborn' };
      hero.match.authors = ['Brandon Sanderson.'];
    }
    const [pick] = collectPicks([well, hero], new Map(), noExclusions);
    expect(scored([pick])[0].parts.similar).toBeCloseTo(similarOf(1));
    expect(pick.votes).toEqual([
      { seed: well.seed, position: 0 },
      { seed: hero.seed, position: 0, voice: well.seed },
    ]);
    if (basis === 'series and author') {
      hero.match.authors = ['Someone Else'];
      expect(scored(collectPicks([well, hero], new Map(), noExclusions))[0].parts.similar).toBeCloseTo(similarOf(1, 1));
    }
  });

  it('keeps only the best vote of one series, however many books of the suggested series it lists', () => {
    const suggested = { ...series, asin: 'B006K1Q7DP', name: 'The Stormlight Archive' };
    const first = book('The Way of Kings', { series: [suggested] });
    const second = book('Words of Radiance', { series: [{ ...suggested, index: '2' }] });
    const well = mistbornList(0, '2', first);
    const hero = mistbornList(1, '3', second, first);
    const picks = collectPicks([well, hero], new Map([[suggested.asin, first]]), noExclusions);
    expect(scored(picks)[0].parts.similar).toBeCloseTo(similarOf(1));
  });

  it('scores a book two seeds suggest above either seed’s own top pick and merges same-work editions', () => {
    const shared = book('Shared', { authors: ['A. Writer'] });
    const lists = [list(0, book('First'), shared), list(1, book('Other'), book('Shared [Audiobook]', { authors: ['A Writer'] }))];
    const picks = scored(collectPicks(lists, new Map(), noExclusions));
    const pick = picks.find(({ title }) => title === shared);
    expect(picks).toHaveLength(3);
    expect(pick?.parts.similar).toBeCloseTo(similarOf(1 / 1.1, 1 / 1.1));
    expect(pick?.score).toBeGreaterThan(Math.max(...picks.filter((p) => p !== pick).map((p) => p.score)));
  });

  it('turns book 3 into book 1, adds both votes, and only excludes after replacement', () => {
    const first = book('Book 1', { series: [series] });
    const third = book('Book 3', { series: [{ ...series, index: '3' }] });
    const lists = [list(0, third, first)];
    const firstBooks = new Map([[series.asin, first]]);
    const picks = collectPicks(lists, firstBooks, (title) => title === third);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({ title: first, votes: [{ position: 0 }, { position: 1 }] });
    expect(scored(picks)[0].parts.similar).toBeCloseTo(similarOf(1));
    expect(collectPicks(lists, firstBooks, (title) => title === first)).toEqual([]);
  });

  it('drops book 3 when book 1 is unknown', () => {
    const third = book('Book 3', { series: [{ ...series, index: '3' }] });
    expect(collectPicks([list(0, third)], new Map(), noExclusions)).toEqual([]);
  });
});

describe('buildSections', () => {
  const now = new Date('2026-12-13');
  const recent = (...sources: SeedList[]) => {
    for (const source of sources) source.seed.finishedAt = now;
  };
  const sectionsFor = (lists: SeedList[]) => buildSections(scored(collectPicks(lists, new Map(), noExclusions)), lists, noLanes, now);

  it('keeps the Like reason and adds a Goodreads signal for the seed that contributed that vote', () => {
    const titles = filler(4);
    const audible = list(0, ...titles);
    const goodreads = list(1);
    const candidates = collectPicks([audible, goodreads], new Map(), noExclusions);
    candidates[0].votes.push({ source: 'goodreads', seed: goodreads.seed, position: 0 });
    const [section] = buildSections(scored(candidates), [audible, goodreads], noLanes);
    const pick = section.items.find(({ title }) => title === titles[0].title);
    expect(pick?.reason).toMatchObject({ kind: 'seeds', seedTitle: audible.seed.title });
    expect(pick?.signals).toContainEqual({ kind: 'seeds', source: 'goodreads', seedTitle: goodreads.seed.title, otherSeedCount: 0 });
    expect(pick?.voteSources).toEqual(['audible', 'goodreads']);
  });

  it('drops a lone suggestion at position 5 and keeps one at position 4', () => {
    const fourth = book('Position four');
    const fifth = book('Position five');
    const sections = sectionsFor([list(0, ...filler(4), fourth, fifth)]);
    expect(sections[0].items.map(({ title }) => title)).toContain(fourth.title);
    expect(sections[0].items.map(({ title }) => title)).not.toContain(fifth.title);
  });

  it('uses one voice for Arcanum Unbounded’s position cutoff and otherSeedCount', () => {
    const arcanum = book('Arcanum Unbounded: The Cosmere Collection');
    const well = mistbornList(0, '2', ...filler(5), arcanum);
    const hero = mistbornList(1, '3', ...filler(5), arcanum);
    expect(sectionsFor([well, hero])[0].items.map(({ title }) => title)).not.toContain(arcanum.title);

    hero.similar = [...filler(4), arcanum];
    expect(sectionsFor([well, hero])[0].items.find(({ title }) => title === arcanum.title)?.reason).toEqual({
      kind: 'seeds',
      seedTitle: 'The Hero of Ages',
      otherSeedCount: 0,
    });
  });

  it('uses the best position and counts repeated votes from the same seed once', () => {
    const first = book('Best position');
    const late = book('Late repeated suggestion');
    const sections = sectionsFor([list(0, ...filler(4), first, late, first, late)]);
    expect(sections[0].items.find(({ title }) => title === first.title)?.reason).toMatchObject({ otherSeedCount: 0 });
    expect(sections[0].items.map(({ title }) => title)).not.toContain(late.title);
  });

  it('shows two per author and one per series', () => {
    const books = [
      book('First', { authors: ['A. Writer'], series: [series] }),
      book('Second in series', { series: [series] }),
      book('Second by author', { authors: ['A Writer'] }),
      book('Third by author', { authors: ['Coauthor', 'A Writer'] }),
      book('Standalone'),
    ];
    const sections = sectionsFor([list(0, ...books), list(1, book('Another standalone'))]);
    expect(sections[0].items.map(({ title }) => title)).toEqual(['Another standalone', 'First', 'Second by author', 'Standalone']);
  });

  it('leaves For you out at 3 picks and shows it at 4', () => {
    expect(sectionsFor([list(0, ...filler(3))])).toEqual([]);
    expect(sectionsFor([list(0, ...filler(4))])[0]).toMatchObject({ id: 'for_you', kind: 'for_you', title: 'Picked for you' });
  });

  it('keeps For you books out of Next after and keeps positions 6 through 10', () => {
    const source = list(0, ...filler(10));
    recent(source);
    const [forYou, because] = sectionsFor([source]);
    expect(forYou.items).toHaveLength(5);
    expect(because).toMatchObject({
      id: `because:${workKey(source.seed)}`,
      kind: 'because_you_read',
      title: 'Next after Seed 0',
      seed: { title: 'Seed 0' },
    });
    expect(because.items.map(({ title }) => title)).toEqual(source.similar.slice(5).map(({ title }) => title));
    expect(sectionsFor([list(0, ...source.similar.slice(0, 9))])).toHaveLength(1);
  });

  it('orders Next after by vote alone, keeping the recent finish as its heading', () => {
    const source = list(0, ...filler(10));
    const now = new Date('2026-12-13');
    source.seed.finishedAt = now;
    const ranked = scored(collectPicks([source], new Map(), noExclusions));
    const row = buildSections(ranked, [source], noLanes, now).find(({ kind }) => kind === 'because_you_read');
    expect(row?.title).toBe('Next after Seed 0');
    expect(row?.items.map(({ title }) => title)).toEqual(source.similar.slice(5).map(({ title }) => title));
  });

  it('skips The Final Empire when its fifth remaining pick is Restarting the Apocalypse at position 13', () => {
    const top = filler(5);
    const empire = list(
      0,
      ...top,
      book('Blood of Elves'),
      book('The Shadow of What Was Lost'),
      book("Shaman's Crossing"),
      book("One Man's Wilderness"),
      top[0],
      top[1],
      top[2],
      book('Restarting the Apocalypse'),
    );
    empire.seed.title = 'The Final Empire';
    empire.match.title = empire.seed.title;
    const bounceHouse = list(1, ...top, ...Array.from({ length: 5 }, (_, index) => book(`Bounce House suggestion ${index}`)));
    bounceHouse.match.title = 'Operation Bounce House';

    recent(empire, bounceHouse);
    const [, ...because] = sectionsFor([empire, bounceHouse]);
    expect(because.map(({ title }) => title)).toEqual(['Next after Operation Bounce House']);
  });

  it('uses the matched and cleaned Final Empire title in both labels while keeping the section ID', () => {
    const source = list(0, ...filler(10));
    source.seed.title = 'The Final Empire (1 of 3) [Dramatized Adaptation]';
    source.match.title = 'Mistborn: The Final Empire (Unabridged Edition)';
    recent(source);
    const [forYou, because] = sectionsFor([source]);
    const shown = 'Mistborn: The Final Empire';

    expect(forYou.items[0].reason).toMatchObject({ seedTitle: shown });
    expect(because).toMatchObject({ id: `because:${workKey(source.seed)}`, title: `Next after ${shown}` });
    expect(because.items.every(({ reason }) => reason.kind === 'seeds' && reason.seedTitle === shown)).toBe(true);
  });

  it('keeps the library book behind each reason so its visibility can be checked later', () => {
    const source = list(0, ...filler(10));
    const { title, authors } = source.seed;
    for (const { items } of sectionsFor([source])) {
      for (const { seed } of items) expect(seed).toEqual({ title, authors, audibleId: source.match.asin });
    }
  });

  it('names the strongest single vote and counts the rest', () => {
    const shared = book('Shared');
    const lists = [list(0, ...filler(4), shared, shared), list(1, shared)];
    const [forYou] = sectionsFor(lists);
    expect(forYou.items[0].reason).toEqual({ kind: 'seeds', seedTitle: 'Seed 1', otherSeedCount: 1 });
  });

  it('names Operation Bounce House in its row even when All Systems Red voted more strongly for Kaiju', () => {
    const kaiju = book('The Kaiju Preservation Society', { authors: ['John Scalzi'] });
    const top = book('Starter Villain', { authors: kaiju.authors });
    const otherTop = book('Lock In (Narrated by Wil Wheaton)', { authors: kaiju.authors });
    const allSystemsRed = list(0, top, top, otherTop, otherTop, ...filler(4), kaiju);
    allSystemsRed.match.title = allSystemsRed.seed.title = 'All Systems Red';
    const bounceHouse = list(1, ...filler(9), kaiju);
    bounceHouse.match.title = bounceHouse.seed.title = 'Operation Bounce House';
    bounceHouse.seed.weight = 0.2;
    recent(allSystemsRed, bounceHouse);
    const section = sectionsFor([allSystemsRed, bounceHouse]).find(({ title }) => title === 'Next after Operation Bounce House');
    expect(section?.items.find(({ title }) => title === kaiju.title)?.reason).toEqual({
      kind: 'seeds',
      seedTitle: bounceHouse.seed.title,
      otherSeedCount: 1,
    });
    expect(section?.items.every(({ reason }) => reason.kind === 'seeds' && reason.seedTitle === bounceHouse.seed.title)).toBe(true);
  });

  it('caps John Scalzi at two picks in Operation Bounce House and checks the minimum after the cap', () => {
    const scalzi = ['Lock In (Narrated by Wil Wheaton)', 'Starter Villain', 'The Kaiju Preservation Society'].map((title) =>
      book(title, { authors: ['John Scalzi'] }),
    );
    const top = filler(4);
    const bounceHouse = list(0, ...top, top[0], ...scalzi, book('Dark Matter'), book('The Hole'));
    bounceHouse.match.title = bounceHouse.seed.title = 'Operation Bounce House';
    recent(bounceHouse);
    expect(sectionsFor([bounceHouse]).map(({ kind }) => kind)).toEqual(['for_you']);

    bounceHouse.similar[7] = book('Dominion of Blades');
    const [, section] = sectionsFor([bounceHouse]);
    expect(section?.items).toHaveLength(5);
    expect(section?.items.filter(({ authors }) => authors.includes('John Scalzi')).map(({ audibleId }) => audibleId)).toEqual(
      scalzi.slice(0, 2).map(({ asin }) => asin),
    );
  });

  it('gives The Well of Ascension and The Hero of Ages only one Next after row', () => {
    const well = mistbornList(0, '2', ...filler(10));
    const hero = mistbornList(1, '3', ...Array.from({ length: 10 }, (_, i) => book(`Hero suggestion ${i}`)));
    recent(well, hero);
    expect(
      sectionsFor([hero, well])
        .slice(1)
        .map(({ title }) => title),
    ).toEqual(['Next after The Well of Ascension']);
    well.similar = well.similar.slice(0, 9);
    expect(
      sectionsFor([hero, well])
        .slice(1)
        .map(({ title }) => title),
    ).toEqual(['Next after The Hero of Ages']);
  });

  it('drops display edition notes from A Knight of the Seven Kingdoms and preserves We Are Legion (We Are Bob)', () => {
    const source = list(
      0,
      book('A Knight of the Seven Kingdoms (HBO Tie-In Edition)'),
      book('We Are Legion (We Are Bob)'),
      book('Lock In (Narrated by Wil Wheaton)'),
      book('Dune [Collector’s Edition]'),
      book('The Expanse {TV (Tie-In)}'),
    );
    expect(sectionsFor([source])[0].items.map(({ title }) => title)).toEqual([
      'A Knight of the Seven Kingdoms',
      'We Are Legion (We Are Bob)',
      'Lock In',
      'Dune',
      'The Expanse',
    ]);
  });

  it('omits Next after when no finish falls inside the window', () => {
    const lists = [3, 2, 1, 0].map((rank) => {
      const top = book(`Top pick for seed ${rank}`);
      const others = Array.from({ length: 22 }, (_, i) => book(`Seed ${rank} suggestion ${i}`));
      return list(rank, top, top, top, top, top, ...others);
    });

    lists[0].seed.finishedAt = new Date('2026-11-12');
    expect(sectionsFor(lists).map(({ kind }) => kind)).toEqual(['for_you']);
  });

  it('orders Next after, More like, Something lighter and series before genres without repeating earlier picks', () => {
    const unique = (name: string, n: number) =>
      Array.from({ length: n }, (_, i) => book(`${name} ${i}`, { genres: [['Science Fiction & Fantasy', 'Fantasy']] }));
    const [a, b, c, d] = [
      list(0, ...unique('Recent', 10)),
      list(2, ...unique('Favourite', 10)),
      list(1, ...unique('Other', 10)),
      list(3, ...unique('Lukewarm', 10)),
    ];
    const lists = [a, b, c, d];
    recent(a);
    a.seed.rating = 5;
    b.seed.rating = 5;
    b.seed.weight = 2;
    c.seed.rating = 5;
    d.seed.rating = 5;
    d.seed.weight = 3;
    d.seed.lukewarm = true;
    const extra = unique('Lighter', 6);
    const picks = scored(collectPicks(lists, new Map(), noExclusions)).map((pick) => ({ ...pick, score: 60 }));
    picks.push(
      ...scored(extra.map((title) => ({ title, votes: [{ seed: c.seed, position: 0 }], against: [] }))).map((pick) => ({
        ...pick,
        score: 30,
        laneScore: 65,
      })),
    );
    const sequel = toBuiltItem(book('Sequel'), { kind: 'list', listTitle: 'A series', otherListCount: 0 });
    const rows = buildSections(picks, lists, noLanes, now, 0, () => ['funny'], [sequel]);
    const [forYou, next, more, lighter, seriesRow, fantasy] = rows;
    expect(rows.map(({ kind }) => kind)).toEqual(['for_you', 'because_you_read', 'more_like', 'lighter', 'series', 'genre']);
    expect(next).toMatchObject({ title: 'Next after Seed 0', seed: { title: 'Seed 0' } });
    expect(more).toMatchObject({
      id: `more_like:${workKey(b.seed)}`,
      title: 'More like Seed 2',
      subtitle: 'Because you rated it 5 stars',
      seed: { title: 'Seed 2' },
    });
    expect(lighter).toMatchObject({ title: 'Something lighter', subtitle: 'Funny and lighthearted, between bigger books' });
    expect(lighter.items.length).toBeGreaterThanOrEqual(3);
    const named = [forYou, next, more, lighter].flatMap(({ items }) => items.map(({ workKey }) => workKey));
    expect(new Set(named).size).toBe(named.length);
    expect(seriesRow.items).toEqual([sequel]);
    expect(fantasy.lane).toBe('fantasy');
  });

  it('requires three light or funny books and excludes dark comedies from Something lighter', () => {
    const books = filler(9);
    const source = list(0, ...books);
    const picks = scored(collectPicks([source], new Map(), noExclusions)).map((pick) => ({ ...pick, score: 50 }));
    const light = new Set(books.slice(5, 7).map(({ title }) => title));
    const moods = ({ title }: { title: string }) => (light.has(title) ? ['light' as const] : (['dark', 'funny'] as const));
    expect(buildSections(picks, [source], noLanes, now, 0, moods).some(({ kind }) => kind === 'lighter')).toBe(false);
    light.add(books[7].title);
    expect(
      buildSections(picks, [source], noLanes, now, 0, moods)
        .find(({ kind }) => kind === 'lighter')
        ?.items.map(({ title }) => title),
    ).toEqual([...light]);
  });

  it('adds a linked list signal to a personal pick', () => {
    const books = filler(4);
    const source = list(0, ...books);
    const picks = scored(collectPicks([source], new Map(), noExclusions), {
      mentions: () => [{ list: 'goodreads-choice:2025:fantasy', title: 'Choice Fantasy', weight: 1, year: 2025, result: 'winner', lane: null }],
    });
    const [row] = buildSections(picks, [source], noLanes);
    expect(row.items[0].signals).toContainEqual(
      expect.objectContaining({
        kind: 'list',
        link: { kind: 'list', list: 'goodreads_choice', key: 'goodreads_choice:fantasy', year: 2025 },
      }),
    );
  });

  it('breaks For you score ties by rating count, then title', () => {
    const sources = [list(0), list(1)];
    const titles = [book('Z', { ratingCount: 5 }), book('A'), book('X', { ratingCount: 5 }), book('B')];
    const candidates = titles.map((title) => ({ title, votes: [{ seed: sources[0].seed, position: 0 }], against: [] }));
    const picks = scored(candidates).map((pick) => ({ ...pick, score: 40 }));
    expect(buildSections(picks, sources, noLanes)[0].items.map(({ title }) => title)).toEqual(['X', 'Z', 'A', 'B']);
  });
});

describe('scorePicks', () => {
  const fantasy = [['Science Fiction & Fantasy', 'Fantasy']];
  const pickFor = (lists: SeedList[], disliked: SeedList[] = []) => collectPicks(lists, new Map(), noExclusions, undefined, disliked);

  it('gives full tier evidence the reader points of one ordinary seed vote', () => {
    const [tierOnly, single, shared] = [book('Tier only'), book('One seed'), book('Two seeds')];
    const candidates = pickFor([list(0, single), list(1, shared), list(2, shared)]);
    const weight = tierEvidenceWeight({ agreeingHigh: 15, score: 0.2, base: 0 });
    const [tierPick, singlePick, sharedPick] = scored([{ title: tierOnly, votes: [], against: [], tier: { weight } }, ...candidates]);

    expect(partPoints(tierPick.parts).similar).toBe(partPoints(singlePick.parts).similar);
    expect(sharedPick.score).toBeGreaterThan(tierPick.score);
  });

  it('adds the four parts and applies the author penalty', () => {
    const title = book('Shared', { genres: fantasy, rating: 5, ratingCount: 1_000_000 });
    const awards = () => [
      { awardId: 'hugo' as const, title: 'Hugo Award', category: 'Best Novel', year: 2024, result: 'winner' as const },
      { awardId: 'hugo' as const, title: 'Hugo Award', category: 'Best Novel', year: 2023, result: 'nominee' as const },
    ];
    const lanes = laneFit([{ lane: 'fantasy', weight: 2 }]);
    const [pick] = scored(pickFor([list(0, title)]), { lanes, awards });
    expect(pick).toMatchObject({ lane: 'fantasy', parts: { genre: 1, rating: 1 } });
    expect(pick.parts.curated).toBeCloseTo(1 - Math.exp(-1 / 1.5));
    expect(pick.score).toBeCloseTo(45 * similarOf(1) + 20 + 15 + 20 * pick.parts.curated);
    const [penalised] = scored(pickFor([list(0, title)]), { lanes, awards, authorPenalty: () => 0.5 });
    expect(penalised.score).toBeCloseTo(pick.score * 0.5);
    expect(penalised).not.toHaveProperty('exposure');
  });

  it('takes half of a disliked vote off, and makes no pick of a title only a disliked book suggests', () => {
    const [shared, alone] = [book('Shared'), book('Alone')];
    const bad = list(0, shared, alone);
    bad.seed = { ...bad.seed, unit: 9, weight: -1 };
    const [pick, ...others] = scored(pickFor([list(0, shared)], [bad]));
    expect(others).toEqual([]);
    expect(pick.parts.similar).toBeCloseTo(similarOf(0.5));
  });

  it('gives two seeds of one library series one vote even when Audible puts them in different series', () => {
    const shared = book('Shared');
    const lists = [list(0, shared), list(1, shared)];
    lists[1].seed.unit = 0;
    expect(scored(pickFor(lists))[0].parts.similar).toBeCloseTo(similarOf(1));
  });

  it('leaves For you picks out under 35 points, and ones the disliked votes cancel unless lists carry them', () => {
    const weak = list(0, ...filler(4));
    weak.seed.weight = 0.5;
    const sections = (context: Partial<ScoreContext> = {}, disliked: SeedList[] = []) =>
      buildSections(scored(pickFor([weak], disliked), context), [weak], noLanes);
    expect(sections()).toEqual([]);

    weak.seed.weight = 1;
    const bad = list(0, ...weak.similar);
    bad.seed = { ...bad.seed, unit: 9, weight: -2 };
    const listed = (count: number) => () =>
      (['hugo', 'nebula', 'clarke', 'booker'] as const)
        .slice(0, count)
        .map((awardId) => ({ awardId, title: awardId, category: null, year: 2024, result: 'winner' as const }));
    expect(sections()).toHaveLength(1);
    const lanes = laneFit([{ lane: 'fantasy', weight: 5 }]);
    for (const title of weak.similar) Object.assign(title, { genres: fantasy, rating: 5, ratingCount: 1_000_000 });
    expect(sections({ lanes }, [bad])).toEqual([]);
    const [forYou] = sections({ lanes, awards: listed(2) }, [bad]);
    expect(forYou.items).toHaveLength(4);
    expect(forYou.items[0].signals?.map(({ kind }) => kind)).not.toContain('seeds');
  });

  it('says what counted, strongest first and at most three', () => {
    const title = book('Shared', { genres: fantasy, rating: 4.8, ratingCount: 1000 });
    const source = list(0, title, ...filler(3));
    const lanes = laneFit([{ lane: 'fantasy', weight: 2 }]);
    const awards = () => [
      { awardId: 'hugo' as const, title: 'Hugo Award', category: 'Best Novel', year: 2024, result: 'winner' as const },
      { awardId: 'nebula' as const, title: 'Nebula Award', category: 'Best Novel', year: 2024, result: 'nominee' as const },
    ];
    const first = (context: Partial<ScoreContext>) => buildSections(scored(pickFor([source]), context), [source], lanes)[0].items[0];
    const seeds = { kind: 'seeds', seedTitle: 'Seed 0', otherSeedCount: 0 };
    const rating = { kind: 'rating', source: 'audible', average: 4.8, count: 1000 };
    expect(first({ lanes }).signals).toEqual([seeds, { kind: 'genre', lane: 'fantasy' }, rating]);
    expect(first({ lanes, awards }).signals).toEqual([
      seeds,
      { kind: 'genre', lane: 'fantasy' },
      { kind: 'list', listTitle: 'Hugo Award', year: 2024, result: 'winner', otherListCount: 1 },
    ]);
    expect(first({ lanes }).reason).toEqual(seeds);
  });

  it('never names a row after a book rated 3', () => {
    const source = list(0, ...filler(10));
    source.seed.lukewarm = true;
    expect(buildSections(scored(pickFor([source])), [source], noLanes).map(({ kind }) => kind)).toEqual(['for_you']);
  });
});

describe('toBuiltItem', () => {
  it.each(['Saga (Book 2, Special Edition)', 'Saga [Narrated by A Reader, Vol. 3]', 'Saga (Book 2)', 'Saga (Special Edition)'])(
    'keys %s by the title it shows, which is the title a dismissal or request sends back',
    (title) => {
      const built = toBuiltItem(book(title, { authors: ['A. Writer'] }), { kind: 'list', listTitle: 'A list', otherListCount: 0 });
      expect(built.workKey).toBe(workKey({ title: built.title, authors: built.authors }));
    },
  );
});
