import { describe, expect, it } from 'vitest';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { buildSections, collectPicks, type SeedList } from './pick-scoring';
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
    ...overrides,
  };
}

function list(rank: number, ...similar: DiscoverTitle[]): SeedList {
  const match = book(`Seed ${rank}`);
  const seed = { title: match.title, authors: match.authors, seriesName: null, audibleId: match.asin, rank };
  return { seed, match, similar };
}

const series = { asin: 'B006K1Q7DO', name: 'The Mistborn Saga', index: '1' };
const noExclusions = () => false;
const filler = (count: number) => Array.from({ length: count }, (_, i) => book(`Filler ${i}`));

function mistbornList(rank: number, index: string, ...similar: DiscoverTitle[]): SeedList {
  const title = index === '2' ? 'The Well of Ascension' : 'The Hero of Ages';
  const authors = ['Brandon Sanderson'];
  const match = book(title, { authors, series: [{ ...series, index }] });
  return { match, seed: { title, authors, seriesName: series.name, audibleId: match.asin, rank }, similar };
}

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
    expect(pick.score).toBeCloseTo(1);
    expect(pick.votes).toEqual([
      { seed: well.seed, position: 0 },
      { seed: hero.seed, position: 0, voice: well.seed },
    ]);
    if (basis === 'series and author') {
      hero.match.authors = ['Someone Else'];
      expect(collectPicks([well, hero], new Map(), noExclusions)[0].score).toBeCloseTo(1 + 1 / 1.1);
    }
  });

  it('uses the best seed total after summing the same seed’s votes for suggested series entries', () => {
    const suggested = { ...series, asin: 'B006K1Q7DP', name: 'The Stormlight Archive' };
    const first = book('The Way of Kings', { series: [suggested] });
    const second = book('Words of Radiance', { series: [{ ...suggested, index: '2' }] });
    const well = mistbornList(0, '2', first);
    const hero = mistbornList(1, '3', second, first);
    const picks = collectPicks([well, hero], new Map([[suggested.asin, first]]), noExclusions);
    expect(picks[0].score).toBeCloseTo(1 / 1.1 + 1 / (1.1 * 1.1));
  });

  it('scores a book two seeds suggest above either seed’s own top pick and merges same-work editions', () => {
    const shared = book('Shared', { authors: ['A. Writer'] });
    const lists = [list(0, book('First'), shared), list(1, book('Other'), book('Shared [Audiobook]', { authors: ['A Writer'] }))];
    const picks = collectPicks(lists, new Map(), noExclusions);
    const pick = picks.find(({ title }) => title === shared);
    expect(picks).toHaveLength(3);
    expect(pick?.score).toBeCloseTo(1 / 1.1 + 1 / (1.1 * 1.1));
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
    expect(picks[0].score).toBeCloseTo(1 + 1 / 1.1);
    expect(collectPicks(lists, firstBooks, (title) => title === first)).toEqual([]);
  });

  it('drops book 3 when book 1 is unknown', () => {
    const third = book('Book 3', { series: [{ ...series, index: '3' }] });
    expect(collectPicks([list(0, third)], new Map(), noExclusions)).toEqual([]);
  });
});

describe('buildSections', () => {
  const sectionsFor = (lists: SeedList[]) => buildSections(collectPicks(lists, new Map(), noExclusions), lists);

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
      seedTitle: 'The Well of Ascension',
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
    expect(sections[0].items.map(({ title }) => title)).toEqual(['First', 'Another standalone', 'Second by author', 'Standalone']);
  });

  it('leaves For you out at 3 picks and shows it at 4', () => {
    expect(sectionsFor([list(0, ...filler(3))])).toEqual([]);
    expect(sectionsFor([list(0, ...filler(4))])[0]).toMatchObject({ id: 'for_you', kind: 'for_you', title: 'For you' });
  });

  it('keeps For you books out of Because rows and keeps positions 6 through 10', () => {
    const source = list(0, ...filler(10));
    const [forYou, because] = sectionsFor([source]);
    expect(forYou.items).toHaveLength(5);
    expect(because).toMatchObject({
      id: `because:${workKey(source.seed)}`,
      kind: 'because_you_read',
      title: 'Because you read Seed 0',
    });
    expect(because.items.map(({ title }) => title)).toEqual(source.similar.slice(5).map(({ title }) => title));
    expect(sectionsFor([list(0, ...source.similar.slice(0, 9))])).toHaveLength(1);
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

    const [, ...because] = sectionsFor([empire, bounceHouse]);
    expect(because.map(({ title }) => title)).toEqual(['Because you read Operation Bounce House']);
  });

  it('uses the matched and cleaned Final Empire title in both labels while keeping the section ID', () => {
    const source = list(0, ...filler(10));
    source.seed.title = 'The Final Empire (1 of 3) [Dramatized Adaptation]';
    source.match.title = 'Mistborn: The Final Empire (Unabridged Edition)';
    const [forYou, because] = sectionsFor([source]);
    const shown = 'Mistborn: The Final Empire';

    expect(forYou.items[0].reason).toMatchObject({ seedTitle: shown });
    expect(because).toMatchObject({ id: `because:${workKey(source.seed)}`, title: `Because you read ${shown}` });
    expect(because.items.every(({ reason }) => reason.kind === 'seeds' && reason.seedTitle === shown)).toBe(true);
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
    const section = sectionsFor([allSystemsRed, bounceHouse]).find(({ title }) => title === 'Because you read Operation Bounce House');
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
    expect(sectionsFor([bounceHouse]).map(({ kind }) => kind)).toEqual(['for_you']);

    bounceHouse.similar[7] = book('Dominion of Blades');
    const [, section] = sectionsFor([bounceHouse]);
    expect(section?.items).toHaveLength(5);
    expect(section?.items.filter(({ authors }) => authors.includes('John Scalzi')).map(({ audibleId }) => audibleId)).toEqual(
      scalzi.slice(0, 2).map(({ asin }) => asin),
    );
  });

  it('gives The Well of Ascension and The Hero of Ages only one Because row', () => {
    const well = mistbornList(0, '2', ...filler(10));
    const hero = mistbornList(1, '3', ...Array.from({ length: 10 }, (_, i) => book(`Hero suggestion ${i}`)));
    expect(
      sectionsFor([hero, well])
        .slice(1)
        .map(({ title }) => title),
    ).toEqual(['Because you read The Well of Ascension']);
    well.similar = well.similar.slice(0, 9);
    expect(
      sectionsFor([hero, well])
        .slice(1)
        .map(({ title }) => title),
    ).toEqual(['Because you read The Hero of Ages']);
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

  it('caps Because at three rows in seed order', () => {
    const lists = [3, 2, 1, 0].map((rank) => {
      const top = book(`Top pick for seed ${rank}`);
      const others = Array.from({ length: 22 }, (_, i) => book(`Seed ${rank} suggestion ${i}`));
      return list(rank, top, top, top, top, top, ...others);
    });

    const [, ...because] = sectionsFor(lists);
    expect(because.map(({ title }) => title)).toEqual(['Because you read Seed 0', 'Because you read Seed 1', 'Because you read Seed 2']);
    expect(because.map(({ items }) => items.length)).toEqual([5, 5, 5]);
  });

  it('breaks For you score ties by rating count, then title', () => {
    const sources = [list(0), list(1)];
    const picks = [
      { title: book('Z', { ratingCount: 5 }), votes: [{ seed: sources[0].seed, position: 0 }], score: 1 },
      { title: book('A'), votes: [{ seed: sources[0].seed, position: 0 }], score: 1 },
      { title: book('X', { ratingCount: 5 }), votes: [{ seed: sources[0].seed, position: 0 }], score: 1 },
      { title: book('B'), votes: [{ seed: sources[0].seed, position: 0 }], score: 1 },
    ];
    expect(buildSections(picks, sources)[0].items.map(({ title }) => title)).toEqual(['X', 'Z', 'A', 'B']);
  });
});
