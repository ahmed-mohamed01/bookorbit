import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AWARDS, type AwardId } from './award.config';
import { parseAward } from './award-parser';

const FIXTURES: Record<AwardId, string> = {
  hugo: 'hugo',
  nebula: 'nebula',
  clarke: 'clarke',
  world_fantasy: 'world-fantasy',
  booker: 'booker',
  womens_prize: 'womens-prize',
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

  it('finishes quickly on a megabyte of unclosed templates', () => {
    const started = performance.now();
    expect(parseAward(`{|\n! Year !! Author !! Novel\n|-\n| ${'{{'.repeat(500_000)}`, config('hugo'))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
