import type { AwardConfig } from './award.config';
import { readWikiTables } from './wikitext-table';

export interface AwardBook {
  title: string;
  authors: string[];
  result: 'winner' | 'nominee';
}

export interface AwardResult {
  /** The year the award was given. */
  year: number;
  books: AwardBook[];
}

const MIN_BOOKS = 3;

function authorNames(cell: string): string[] {
  const [name, note] = cell.replaceAll('*', '').split(' (');
  const penName = note?.startsWith('as ') ? note.slice(3).replace(')', '').trim() : '';
  return [penName, name.trim()].filter(Boolean);
}

export function parseAward(wikitext: string, config: AwardConfig): AwardResult | null {
  const years = new Map<number, AwardBook[]>();

  for (const { header, rows } of readWikiTables(wikitext)) {
    const authorColumn = header.findIndex((name) => name.startsWith('author'));
    const titleColumn = header.findIndex((name) => name === 'novel' || name === 'title');
    const resultColumn = header.findIndex((name) => name === 'award' || name === 'result');
    // Retro-Hugos carry a second year column, and their first one repeats years of the main table.
    const awardedLater = header.slice(1).some((name) => name.startsWith('year'));
    if (header[0] !== 'year' || authorColumn === -1 || titleColumn === -1 || awardedLater) continue;

    for (const row of rows) {
      const year = Number(/^\d{4}\b/.exec(row[0])?.[0]);
      const author = row[authorColumn];
      const title = row[titleColumn].split(' (also ', 1)[0];
      // A row whose cells have shifted shows a year in the author column.
      if (!year || !title || !/\p{L}/u.test(author)) continue;

      const label = resultColumn === -1 ? '' : row[resultColumn].toLowerCase();
      if (label.startsWith('longlist')) continue;
      const result = (resultColumn === -1 ? author.includes('*') : label.includes('winner')) ? 'winner' : 'nominee';

      const books = years.get(year) ?? [];
      years.set(year, books);
      const previous = books.at(-1);
      if (previous?.title === title) {
        previous.authors.push(...authorNames(author).filter((name) => !previous.authors.includes(name)));
        if (result === 'winner') previous.result = result;
      } else {
        books.push({ title, authors: authorNames(author), result });
      }
    }
  }

  for (const [year, books] of [...years].sort(([a], [b]) => b - a)) {
    const winners = books.filter((book) => book.result === 'winner');
    if (!winners.length || books.length < MIN_BOOKS) continue;
    return { year: year + config.yearOffset, books: [...winners, ...books.filter((book) => book.result === 'nominee')] };
  }
  return null;
}
