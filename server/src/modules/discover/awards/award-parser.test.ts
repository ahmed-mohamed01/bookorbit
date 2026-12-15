import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AWARDS, type AwardId } from './award.config';
import { parseAward, parseAwardYears } from './award-parser';

const FIXTURES: Record<AwardId, string> = {
  hugo: 'hugo',
  nebula: 'nebula',
  clarke: 'clarke',
  world_fantasy: 'world-fantasy',
  booker: 'booker',
  womens_prize: 'womens-prize',
  locus_sf: 'locus-sf',
  locus_fantasy: 'locus-fantasy',
  national_book: 'national-book',
  pulitzer: 'pulitzer',
  edgar: 'edgar',
  stoker: 'stoker',
  bsfa: 'bsfa',
  rita: 'rita',
  audie_year: 'audie-year',
  audie_fiction: 'audie-fiction',
  audie_fantasy: 'audie-fantasy',
  audie_sf: 'audie-sf',
  audie_mystery: 'audie-mystery',
  audie_thriller: 'audie-thriller',
  audie_romance: 'audie-romance',
  audie_history: 'audie-history',
};

const config = (id: AwardId) => AWARDS.find((award) => award.id === id)!;
const page = (id: AwardId) => readFileSync(join(__dirname, '__fixtures__', `${FIXTURES[id]}.wikitext`), 'utf8');

const tableOf = (header: string, rows: string[]) => `{|\n! ${header}\n${rows.map((row) => `|-\n| ${row}\n`).join('')}|}`;
const starred = (...rows: string[]) => tableOf('Year !! Author !! Novel', rows);
const judged = (...rows: string[]) => tableOf('Year !! Award !! Author !! Title', rows);

describe('parseAward', () => {
  it.each([
    ['hugo', 2026, 6, 'The Everlasting', 'Alix E. Harrow'],
    ['nebula', 2026, 7, 'The Buffalo Hunter Hunter', 'Stephen Graham Jones'],
    ['clarke', 2026, 6, 'When There Are Wolves Again', 'E. J. Swift'],
    ['world_fantasy', 2026, 5, 'Once Was Willem', 'M. R. Carey'],
    ['booker', 2026, 6, 'The End of Everything', 'M. John Harrison'],
    ['womens_prize', 2026, 6, 'The Correspondent', 'Virginia Evans'],
  ] as const)('reads the latest %s result', (id, year, count, title, author) => {
    const result = parseAward(page(id), config(id));

    expect(result?.year).toBe(year);
    expect(result?.books).toHaveLength(count);
    expect(result?.books[0]).toEqual({ title, authors: [author], result: 'winner' });
    expect(result?.books.slice(1).every((book) => book.result === 'nominee')).toBe(true);
    for (const book of result!.books) expect(`${book.title}${book.authors.join('')}`).not.toMatch(/[[\]{}<>|*]|''/);
  });

  it.each([
    {
      id: 'locus_sf',
      firstYear: 1980,
      count: 47,
      unawarded: undefined,
      winners: [
        [1980, 'Titan', 'John Varley'],
        [1983, "Foundation's Edge", 'Isaac Asimov'],
        [2026, 'Death of the Author', 'Nnedi Okorafor'],
      ],
    },
    {
      id: 'locus_fantasy',
      firstYear: 1978,
      count: 48,
      unawarded: 1979,
      winners: [
        [1978, 'The Silmarillion', 'J. R. R. Tolkien'],
        [2025, 'A Sorceress Comes to Call', 'T. Kingfisher'],
        [2026, 'The Everlasting', 'Alix E. Harrow'],
      ],
    },
  ] as const)('reads every ceremony with a winner for $id', ({ id, firstYear, count, unawarded, winners }) => {
    const text = page(id);
    const years = parseAwardYears(text, config(id));
    const lastYear = 2026;

    expect(years).toHaveLength(count);
    expect(years.map(({ year }) => year)).toEqual(
      Array.from({ length: lastYear - firstYear + 1 }, (_, index) => lastYear - index).filter((year) => year !== unawarded),
    );
    expect(parseAward(text, config(id))).toEqual(years[0]);
    for (const [year, title, author] of winners) {
      expect(years.find((result) => result.year === year)?.books).toEqual([{ title, authors: [author], result: 'winner' }]);
    }
    for (const { books } of years) {
      expect(books).toHaveLength(1);
      for (const book of books) {
        expect(book.result).toBe('winner');
        expect(book.authors.length).toBeGreaterThan(0);
        for (const field of [book.title, ...book.authors]) expect(field).not.toMatch(/[[\]{}<>|]|''/);
      }
    }
  });

  it('reads the Baroque Cycle title without its list of volumes', () => {
    const years = parseAwardYears(page('locus_sf'), config('locus_sf'));
    expect(years.find(({ year }) => year === 2005)?.books).toEqual([{ title: 'The Baroque Cycle', authors: ['Neal Stephenson'], result: 'winner' }]);
  });

  it('keeps the page order after the winner', () => {
    expect(parseAward(page('clarke'), config('clarke'))?.books.map(({ title, authors }) => [title, ...authors])).toEqual([
      ['When There Are Wolves Again', 'E. J. Swift'],
      ['Dungeon Crawler Carl', 'Matt Dinniman'],
      ['The Dream Hotel', 'Laila Lalami'],
      ['Luminous', 'Silvia Park'],
      ['There Is No Antimemetics Division', 'qntm'],
      ['The Salt Oracle', 'Lorraine Wilson'],
    ]);
  });

  it('joins the authors who share a title and drops its other name', () => {
    const hugo = page('hugo');
    const until1955 = hugo.slice(0, hugo.indexOf('!scope="rowgroup" align="center" rowspan="5"'));
    const text = `${until1955}| 1955 || A. Writer || One\n|-\n| 1955 || B. Writer || Two\n|}`;

    expect(parseAward(text, config('hugo'))).toEqual({
      year: 1955,
      books: [
        { title: "They'd Rather Be Right", authors: ['Mark Clifton', 'Frank Riley'], result: 'winner' },
        { title: 'One', authors: ['A. Writer'], result: 'nominee' },
        { title: 'Two', authors: ['B. Writer'], result: 'nominee' },
      ],
    });
  });

  it('puts a pen name before the legal name', () => {
    const text = starred('2026 || [[Ursula Vernon]] (as T. Kingfisher)* || One', '2026 || B || Two', '2026 || C || Three');
    expect(parseAward(text, config('hugo'))?.books[0]).toEqual({ title: 'One', authors: ['T. Kingfisher', 'Ursula Vernon'], result: 'winner' });
  });

  it.each([
    ['A. One<br>B. Two', ['A. One', 'B. Two']],
    ['{{sortname|A.|One}} and {{sortname|B.|Two}}', ['A. One', 'B. Two']],
    ['A. One & B. Two', ['A. One', 'B. Two']],
    ['{{sortname|Ann and Bob|Pair}}', ['Ann and Bob Pair']],
    ['A. One and B. Two (as C. Pen)', ['C. Pen', 'A. One', 'B. Two']],
  ])('reads the authors in one cell: %s', (cell, authors) => {
    const text = starred(`2026 || ${cell}* || One`, '2026 || B || Two', '2026 || C || Three');
    expect(parseAward(text, config('hugo'))?.books[0]).toEqual({ title: 'One', authors, result: 'winner' });
  });

  it('reads names and titles inside the templates pages use', () => {
    const text = starred(
      "2026 || {{ill|Ana Autora|es}}* || ''Ana{{'}}s War, 1914{{ndash}}1918''",
      '2026 || {{interlanguage link|Bo Autor|de}} || Home{{snd}}Away',
      '2026 || {{nobr|C. Three}} || {{nobr|A Long Title}}',
    );
    expect(parseAward(text, config('hugo'))?.books.map(({ title, authors }) => [title, ...authors])).toEqual([
      ["Ana's War, 1914\u20131918", 'Ana Autora'],
      ['Home \u2013 Away', 'Bo Autor'],
      ['A Long Title', 'C. Three'],
    ]);
  });

  it('lists a winner repeated in the shortlist once', () => {
    const text = judged(
      '2026 || Shortlist || A || One',
      '2026 || Shortlist || B || Two',
      '2026 || Shortlist || C || Three',
      "2026 || Winner || A || ''One''",
      '2026 || Winner || D || One',
    );
    expect(parseAward(text, config('booker'))?.books).toEqual([
      { title: 'One', authors: ['A', 'D'], result: 'winner' },
      { title: 'Two', authors: ['B'], result: 'nominee' },
      { title: 'Three', authors: ['C'], result: 'nominee' },
    ]);
  });

  it('joins the authors of a repeated book to its first mention', () => {
    const text = judged(
      '2026 || Winner || A || One',
      '2026 || Winner || D || One',
      '2026 || Shortlist || B || Two',
      '2026 || Shortlist || A || One',
      '2026 || Shortlist || D || One',
      '2026 || Shortlist || E || One',
      '2026 || Shortlist || C || Three',
    );
    expect(parseAward(text, config('booker'))?.books.map(({ title, authors }) => [title, ...authors])).toEqual([
      ['One', 'A', 'D', 'E'],
      ['Two', 'B'],
      ['Three', 'C'],
    ]);
  });

  it('does not count a repeated winner towards a complete result', () => {
    const text = judged('2026 || Winner || A || One', '2026 || Shortlist || B || Two', '2026 || Shortlist || A || One');
    expect(parseAward(text, config('booker'))).toBeNull();
  });

  it('keeps two books that share a title but no author', () => {
    const text = starred('2026 || A* || One', '2026 || B || Two', '2026 || C || One');
    expect(parseAward(text, config('hugo'))?.books).toHaveLength(3);
  });

  it('lists joint winners first', () => {
    const text = judged('2026 || Shortlist || A || One', '2026 || Winner || B || Two', '2026 || Winner (joint) || C || Three');
    expect(parseAward(text, config('booker'))?.books.map(({ title, result }) => [title, result])).toEqual([
      ['Two', 'winner'],
      ['Three', 'winner'],
      ['One', 'nominee'],
    ]);
  });

  it.each([
    ['no winner', starred('2026 || A || One', '2026 || B || Two', '2026 || C || Three')],
    ['a winner still to be named', starred('2026 || * || ', '2026 || A || One', '2026 || B || Two', '2026 || C || Three')],
    ['two books', starred('2026 || A* || One', '2026 || B || Two')],
  ])('falls back a year when the newest has %s', (_name, newest) => {
    const older = starred('2025 || D* || Four', '2025 || E || Five', '2025 || F || Six');
    expect(parseAward(`${older}\n${newest}`, config('hugo'))).toMatchObject({ year: 2025, books: [{ title: 'Four', result: 'winner' }, {}, {}] });
  });

  it.each([
    ['in the newest result', '2026 || {{unheard of|D}} || Seven'],
    ['of the newest winner', '2026 || {{unheard of|D}}* || Seven'],
    ['in a newer year without a winner', '2027 || {{unheard of|D}} || Seven'],
  ])('rejects a page with an author it cannot read %s', (_name, row) => {
    const older = starred('2025 || D* || Four', '2025 || E || Five', '2025 || F || Six');
    const newest = starred('2026 || A* || One', '2026 || B || Two', '2026 || C || Three', row);
    expect(parseAward(`${older}\n${newest}`, config('hugo'))).toBeNull();
  });

  it.each([
    ['in the newest result', '2026 || D || {{unheard of|Seven}}'],
    ['of the newest winner', '2026 || D* || {{unheard of|Seven}}'],
    ['in a newer year without a winner', '2027 || D* || {{unheard of|Seven}}'],
  ])('rejects a page with a title it cannot read %s', (_name, row) => {
    const older = starred('2025 || D* || Four', '2025 || E || Five', '2025 || F || Six');
    const newest = starred('2026 || A || One', '2026 || B || Two', '2026 || C || Three', row);
    expect(parseAward(`${older}\n${newest}`, config('hugo'))).toBeNull();
  });

  it('reads a winner marked after its title', () => {
    const older = starred('2025 || D* || Four', '2025 || E || Five', '2025 || F || Six');
    const newest = starred("2026 || A || ''One''*", '2026 || B || Two', '2026 || C || Three');
    expect(parseAward(`${older}\n${newest}`, config('hugo'))).toMatchObject({ year: 2026, books: [{ title: 'One', result: 'winner' }, {}, {}] });
  });

  it.each([
    ['an earlier year has an author it cannot read', '2025 || {{unheard of|D}} || Four'],
    ['a row has no author at all', '2026 ||  || Four'],
    ['a row has neither title nor author', '2026 || {{unheard of}} || '],
  ])('still reads a page where %s', (_name, row) => {
    const text = starred(row, '2026 || A* || One', '2026 || B || Two', '2026 || C || Three');
    expect(parseAward(text, config('hugo'))?.books).toHaveLength(3);
  });

  it('lists every complete year, newest first', () => {
    const years = [2023, 2025, 2024].map((year) => starred(`${year} || A* || One`, `${year} || B || Two`, `${year} || C || Three`));
    const text = [...years, starred('2022 || A* || One')].join('\n');
    expect(parseAwardYears(text, config('nebula')).map(({ year }) => year)).toEqual([2026, 2025, 2024]);
  });

  it('does not count a longlist towards a complete result', () => {
    const text = judged('2026 || Winner || A || One', '2026 || Shortlist || B || Two', '2026 || Longlist || C || Three');
    expect(parseAward(text, config('booker'))).toBeNull();
  });

  it('skips the table of awards given decades later', () => {
    const rows = ['1954 || 2004 || A* || One', '1954 || 2004 || B || Two', '1954 || 2004 || C || Three'];
    expect(parseAward(tableOf('Year !! Year awarded !! Author(s) !! Novel', rows), config('hugo'))).toBeNull();
  });

  it('drops a row whose columns moved', () => {
    const rows = ['2026 || A* || One', '2026 || B || Two', '2026 || C || Three', '2026 || 2025 || D* || Four'];
    expect(parseAward(starred(...rows), config('hugo'))?.books).toHaveLength(3);
  });

  it.each([
    ['no table', 'The page was blanked.'],
    ['an unrelated table', tableOf('Year !! Host', ['2026 || A*'])],
    ['two books', starred('2026 || A* || One', '2026 || B || Two')],
    ['a cut-off page', page('hugo').slice(0, 6_000)],
    ['a page cut off in its last table', page('womens_prize').slice(0, 15_000)],
  ])('returns null for %s', (_name, text) => {
    expect(parseAward(text, config('womens_prize'))).toBeNull();
  });

  it('finishes quickly on a megabyte of books in one year', () => {
    const rows = Array.from({ length: 40_000 }, (_, index) => `2026 || Author ${index}* || Book ${index}`);
    const started = performance.now();
    expect(parseAward(starred(...rows), config('hugo'))?.books).toHaveLength(40_000);
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it('finishes quickly on a megabyte of unclosed templates', () => {
    const started = performance.now();
    expect(parseAward(`{|\n! Year !! Author !! Novel\n|-\n| ${'{{'.repeat(500_000)}`, config('hugo'))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('parseAwardYears for the awards added later', () => {
  const years = (id: AwardId) => parseAwardYears(page(id), config(id));
  const summary = (id: AwardId, year: number) =>
    years(id)
      .find((result) => result.year === year)
      ?.books.map(({ title, authors, result }) => [title, authors.join(', '), result]);

  it.each([
    ['national_book', [2026, 2025, 2024, 1981, 1980], 'Paradiso 17', 'Hannah Lillith Assadi'],
    ['pulitzer', [2026, 2025, 2024, 2023, 2022, 1919, 1918], 'Angel Down', 'Daniel Kraus'],
    ['edgar', [2026, 2025, 2024], 'The Big Empty', 'Robert Crais'],
    ['stoker', [2026, 2025, 2024, 1988], 'The Buffalo Hunter Hunter', 'Stephen Graham Jones'],
    ['bsfa', [2026, 2025, 2024, 2014], 'When There Are Wolves Again', 'E. J. Swift'],
    ['rita', [2019, 2018, 1990], 'Lady in Waiting', 'Marie Tremayne'],
    ['audie_year', [2026, 2024], 'Sunrise on the Reaping', 'Suzanne Collins'],
    ['audie_fiction', [2026, 2025, 2024], 'Atmosphere', 'Taylor Jenkins Reid'],
    ['audie_fantasy', [2026, 2025, 2024], 'Anima Rising', 'Christopher Moore'],
    ['audie_sf', [2026, 2025, 2024], 'Simultaneous', 'Eric Heisserer'],
    ['audie_thriller', [2026, 2025, 2024], "Don't Let Him In", 'Lisa Jewell'],
    ['audie_romance', [2026, 2025, 2024], 'King of Envy', 'Ana Huang'],
    ['audie_history', [2026, 2025, 2024], 'Baldwin: A Love Story', 'Nicholas Boggs'],
  ] as const)('reads the %s page', (id, expected, title, author) => {
    const results = years(id);

    expect(results.map(({ year }) => year)).toEqual(expected);
    expect(results[0].books[0]).toEqual({ title, authors: [author], result: 'winner' });
    for (const { books } of results) {
      for (const book of books) {
        expect(book.authors.length).toBeGreaterThan(0);
        for (const field of [book.title, ...book.authors]) expect(field).not.toMatch(/[[\]{}<>|§]|''/);
      }
    }
  });

  it('reads an Audie winner credited to two authors', () => {
    expect(years('audie_mystery')[0].books[0]).toEqual({
      title: 'Gone Before Goodbye',
      authors: ['Reese Witherspoon', 'Harlan Coben'],
      result: 'winner',
    });
  });

  it('drops the release year from Audie titles and the translator and adapter from their authors', () => {
    expect(summary('audie_sf', 2026)?.slice(1, 3)).toEqual([
      ['All-Star Superman', 'Grant Morrison, Frank Quitely', 'nominee'],
      ['The Dark Forest', 'Cixin Liu', 'nominee'],
    ]);
  });

  it('drops a preface credit from an Audie author', () => {
    expect(summary('audie_history', 2024)?.[0]).toEqual([
      'Goodbye Christopher Robin: A.A. Milne and the Making of Winnie-the-Pooh',
      'Ann Thwaite',
      'winner',
    ]);
  });

  it('keeps a bracketed year and a co-writer on pages that are not audiobook awards', () => {
    const page = `{|\n! Year !! Author !! Novel\n|-\n| 2026 || Anna Smith with Ben Jones* || Nineteen (2020)\n|-\n| 2026 || Cara Lee || Second\n|-\n| 2026 || Dan Moe || Third\n|}`;
    expect(parseAward(page, config('hugo'))?.books[0]).toEqual({
      title: 'Nineteen (2020)',
      authors: ['Anna Smith with Ben Jones'],
      result: 'winner',
    });
  });

  it('skips an Audie year whose page marks no winner', () => {
    expect(years('audie_year').map(({ year }) => year)).not.toContain(2025);
  });

  it('tells Pulitzer winners from finalists by the genre only winners carry', () => {
    expect(summary('pulitzer', 2025)).toEqual([
      ['James', 'Percival Everett', 'winner'],
      ['Headshot: A Novel', 'Rita Bullwinkel', 'nominee'],
      ['Mice 1961', 'Stacey Levine', 'nominee'],
      ['The Unicorn Woman', 'Gayl Jones', 'nominee'],
    ]);
    expect(summary('pulitzer', 2023)).toEqual([
      ['Demon Copperhead', 'Barbara Kingsolver', 'winner'],
      ['Trust', 'Hernan Diaz', 'winner'],
      ['The Immortal King Rao', 'Vauhini Vara', 'nominee'],
    ]);
  });

  it('keeps the early Pulitzer years that named only a winner, and skips a year with none', () => {
    expect(summary('pulitzer', 1918)).toEqual([['His Family', 'Ernest Poole', 'winner']]);
    expect(years('pulitzer').some(({ year }) => year === 1920)).toBe(false);
  });

  it('reads the hardcover and paperback National Book Award winners of one year', () => {
    const winners = years('national_book')
      .find(({ year }) => year === 1980)
      ?.books.filter(({ result }) => result === 'winner')
      .map(({ title }) => title);
    expect(winners).toEqual(["Sophie's Choice", 'The World According to Garp']);
  });

  it('dates the Stoker and BSFA awards by their ceremony, a year after publication', () => {
    expect(summary('stoker', 1988)?.filter(([, , result]) => result === 'winner')).toEqual([
      ['Misery', 'Stephen King', 'winner'],
      ['Swan Song', 'Robert R. McCammon', 'winner'],
    ]);
    expect(summary('bsfa', 2014)?.slice(0, 2)).toEqual([
      ['Ancillary Justice', 'Ann Leckie', 'winner'],
      ['Ack-Ack Macaque', 'Gareth L. Powell', 'winner'],
    ]);
  });

  it('drops the mark of a declined nomination from the author', () => {
    expect(summary('bsfa', 2025)).toContainEqual(['Alien Clay', 'Adrian Tchaikovsky', 'nominee']);
  });

  it('lists one winner for each RITA category', () => {
    const latest = years('rita')[0];
    expect(latest.books).toHaveLength(13);
    expect(latest.books.every(({ result }) => result === 'winner')).toBe(true);
  });

  it('skips a note that spans the author and title columns', () => {
    const text = `{|\n! Year !! Author !! Title !! Result\n|-\n| 2026 || A || One || Winner\n|-\n| 2026 || colspan="3" | No finalists were named\n|-\n| 2026 || B || Two || Finalist\n|-\n| 2026 || C || Three || Finalist\n|}`;
    expect(parseAward(text, config('national_book'))?.books.map(({ title }) => title)).toEqual(['One', 'Two', 'Three']);
  });

  it('skips a Pulitzer table without its genre column, since it could not tell the winner', () => {
    const text = tableOf('Year !! Author !! Work', ['2026 || A || One', '2026 || B || Two', '2026 || C || Three']);
    expect(parseAward(text, config('pulitzer'))).toBeNull();
  });
});
