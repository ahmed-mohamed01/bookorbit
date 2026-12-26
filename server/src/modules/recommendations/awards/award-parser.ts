import { workKey } from '../pipeline/work-identity';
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
const CREDIT_NOTE = /(?:,\s*(?:translated|adapted|illustrated|edited|preface|foreword|introduction) by| with) .*$/i;
const RELEASE_NOTE = /\s+\(\d{4}(?:[–-]\d{4})?\)$/;

/** Pen names go first, since a book is found under the name on its cover. */
function authorNames(cells: string[], audiobookNotes = false): string[] {
  const penNames: string[] = [];
  const names = cells.map((cell) => {
    const plain = cell.replace(/[*§]/g, '');
    const [name, note] = (audiobookNotes ? plain.replace(CREDIT_NOTE, '') : plain).split(' (');
    if (note?.startsWith('as ')) penNames.push(note.slice(3).replace(')', '').trim());
    return name.trim();
  });
  return [...new Set([...penNames, ...names])].filter(Boolean);
}

/**
 * Every complete result, newest first. An author or title that cannot be read in the newest result or a later year
 * gives none, since the page would otherwise lose a book or seem to end a year early.
 */
export function parseAwardYears(wikitext: string, config: AwardConfig): AwardResult[] {
  const years = new Map<number, { books: AwardBook[]; byKey: Map<string, AwardBook>; previous?: AwardBook }>();
  const minBooks = config.minBooks ?? (config.winnersOnly ? 1 : MIN_BOOKS);
  const titleNote = config.winnersOnly ? / \((?:also|i\.e\.) / : ' (also ';
  let unreadableYear = 0;

  for (const { header, rows } of readWikiTables(wikitext)) {
    const authorColumn = header.findIndex((name) => name.startsWith('author') || name === config.authorHeader);
    const titleColumn = header.findIndex(
      (name) => name === 'novel' || name === 'title' || name === config.titleHeader || (config.winnersOnly && name === 'work'),
    );
    const winnerColumn = config.winnerHeader ? header.indexOf(config.winnerHeader) : -1;
    const resultColumn = header.findIndex((name) => name === 'award' || name === 'result');
    // Retro-Hugos carry a second year column, and their first one repeats years of the main table.
    const awardedLater = header.slice(1).some((name) => name.startsWith('year'));
    if (
      (header[0] !== 'year' && header[0] !== config.yearHeader) ||
      authorColumn === -1 ||
      titleColumn === -1 ||
      awardedLater ||
      (config.winnerHeader && winnerColumn === -1)
    )
      continue;

    for (const row of rows) {
      const year = Number(/^\d{4}\b/.exec(row[0].text)?.[0]);
      const author = row[authorColumn];
      const titleText = row[titleColumn].text.split(titleNote, 1)[0];
      // Some pages mark the winner after the title instead of after the author.
      const unstarred = titleText.replace(/\s*\*+$/, '');
      const title = config.audiobookNotes ? unstarred.replace(RELEASE_NOTE, '') : unstarred;
      // A title it cannot read would drop the book, and with a winner the whole year, as an author would.
      if (year && row[titleColumn].unreadable) unreadableYear = Math.max(unreadableYear, year);
      if (!year || !title || (config.winnersOnly && title.toLowerCase() === 'not awarded')) continue;
      // One cell across the author and title is a note, such as "not awarded" or "no runners up".
      if (row[authorColumn] === row[titleColumn]) continue;

      const label = resultColumn === -1 ? '' : row[resultColumn].text.toLowerCase();
      if (label.startsWith('longlist')) continue;
      if (author.unreadable) unreadableYear = Math.max(unreadableYear, year);
      // A row whose cells have shifted shows a year in the author column.
      if (!/\p{L}/u.test(author.text)) continue;
      const isWinner =
        config.winnersOnly ||
        (winnerColumn !== -1
          ? !!row[winnerColumn].text
          : resultColumn === -1
            ? author.text.includes('*') || unstarred !== titleText
            : label.includes('winner'));
      const result = isWinner ? 'winner' : 'nominee';

      const listed = years.get(year) ?? { books: [], byKey: new Map<string, AwardBook>() };
      years.set(year, listed);
      const book: AwardBook = { title, authors: authorNames(author.names, config.audiobookNotes), result };
      const keys = book.authors.map((name) => workKey({ title, authors: [name] }));
      // Authors of one book may have a row each, and a winner may be listed again in the shortlist.
      const earlier = listed.previous?.title === title ? listed.previous : keys.map((key) => listed.byKey.get(key)).find(Boolean);
      if (earlier) {
        earlier.authors.push(...book.authors.filter((name) => !earlier.authors.includes(name)));
        if (result === 'winner') earlier.result = result;
      } else {
        listed.books.push(book);
      }
      listed.previous = earlier ?? book;
      for (const key of keys) listed.byKey.set(key, listed.previous);
    }
  }

  const results = [...years]
    .sort(([a], [b]) => b - a)
    .flatMap(([year, { books }]): AwardResult[] => {
      const winners = books.filter((book) => book.result === 'winner');
      if (!winners.length || books.length < minBooks) return [];
      return [{ year: year + config.yearOffset, books: [...winners, ...books.filter((book) => book.result === 'nominee')] }];
    });
  return results.length && unreadableYear + config.yearOffset >= results[0].year ? [] : results;
}

export function parseAward(wikitext: string, config: AwardConfig): AwardResult | null {
  return parseAwardYears(wikitext, config)[0] ?? null;
}
