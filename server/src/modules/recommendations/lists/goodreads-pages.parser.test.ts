import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { choiceUrl, parseChoicePage, parseShelfPage, parseSimilarPage } from './goodreads-pages.parser';
import { CHOICE_CATEGORIES, GOODREADS_SHELVES } from './list.config';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');
const [FANTASY, SCIENCE_FICTION] = CHOICE_CATEGORIES;
const [LITRPG, PROGRESSION] = GOODREADS_SHELVES;
const WORK_ID = '79106958';
const CHALLENGE = '<html><head><title></title></head><body><div id="challenge-container"></div></body></html>';

describe('choiceUrl', () => {
  it('uses the readers-favorite pages from 2024 and the older best-of pages before', () => {
    const [fantasy, , , history] = CHOICE_CATEGORIES;
    expect(choiceUrl(fantasy, 2025)).toBe('https://www.goodreads.com/choiceawards/readers-favorite-fantasy-books-2025');
    expect(choiceUrl(history, 2024)).toBe('https://www.goodreads.com/choiceawards/readers-favorite-history-bio-books-2024');
    expect(choiceUrl(fantasy, 2023)).toBe('https://www.goodreads.com/choiceawards/best-fantasy-books-2023');
    expect(choiceUrl(history, 2011)).toBe('https://www.goodreads.com/choiceawards/best-history-biography-books-2011');
  });
});

describe('parseChoicePage', () => {
  const html = fixture('goodreads-choice.html');

  it('reads the nominees and marks the winner', () => {
    const list = parseChoicePage(html, FANTASY, 2025);
    expect(list).toMatchObject({
      listId: 'goodreads-choice:2025:fantasy',
      lane: 'fantasy',
      year: 2025,
      url: 'https://www.goodreads.com/choiceawards/readers-favorite-fantasy-books-2025',
    });
    expect(list?.books).toHaveLength(20);
    expect(list?.books[0]).toEqual({
      title: 'Bury Our Bones in the Midnight Soil',
      authors: ['V.E. Schwab'],
      seriesName: null,
      seriesIndex: null,
      result: 'winner',
    });
    expect(list?.books.filter(({ result }) => result === 'winner')).toHaveLength(1);
    expect(list?.books.map(({ title }) => title)).toContain('Brigands & Breadknives');
    expect(list?.books.flatMap(({ authors }) => authors)).toContain('Joe Hill');
  });

  it('marks no winner while the vote is open', () => {
    const open = parseChoicePage(html.replace('winningTitle', 'otherTitle'), FANTASY, 2025);
    expect(open?.books.every(({ result }) => result === 'nominee')).toBe(true);
  });

  it('rejects a Choice page with ten copies of one nominee', () => {
    const nominee = '<div class="pollAnswer"><a class="pollAnswer__bookLink"><img alt="Unsouled by Will Wight"></a></div>';
    const page = `<title>Readers' Favorite Fantasy 2025 Books</title>${nominee.repeat(10)}`;
    expect(parseChoicePage(page, FANTASY, 2025)).toBeNull();
  });

  it('refuses the page of another category or year, a challenge and a page without its books', () => {
    expect(parseChoicePage(html, SCIENCE_FICTION, 2025)).toBeNull();
    expect(parseChoicePage(html, FANTASY, 2026)).toBeNull();
    expect(parseChoicePage(CHALLENGE, FANTASY, 2025)).toBeNull();
    expect(parseChoicePage(html.replaceAll('pollAnswer__bookLink', 'renamed'), FANTASY, 2025)).toBeNull();
  });
});

describe('parseShelfPage', () => {
  const html = fixture('goodreads-shelf.html');

  it('reads titles with their series', () => {
    const list = parseShelfPage(html, PROGRESSION);
    expect(list).toMatchObject({ listId: 'goodreads-shelf:progression-fantasy', lane: 'litrpg', year: null });
    expect(list?.books).toHaveLength(13);
    expect(list?.books[0]).toEqual({ title: 'Unsouled', authors: ['Will Wight'], seriesName: 'Cradle', seriesIndex: '1' });
    expect(list?.books.find(({ title }) => title === 'Mirror Image')).toMatchObject({ seriesName: 'Schooled in Magic', seriesIndex: '18' });
  });

  it('names no translator or narrator as an author', () => {
    const credit = '<div class="authorName__container"><span itemprop="name">A. Other</span> <span>(Translator)</span></div></div>';
    expect(parseShelfPage(html.replace('</div></div>', `</div>${credit}`), PROGRESSION)?.books[0].authors).toEqual(['Will Wight']);
  });

  it('rejects a shelf page with ten copies of one book', () => {
    const entry =
      '<div class="elementList"><a class="bookTitle">Unsouled</a><span class="authorName__container"><span itemprop="name">Will Wight</span></span></div>';
    const page = `<link rel="canonical" href="https://www.goodreads.com/shelf/show/progression-fantasy">${entry.repeat(10)}`;
    expect(parseShelfPage(page, PROGRESSION)).toBeNull();
  });

  it('refuses another shelf, a challenge and a page without its books', () => {
    expect(parseShelfPage(html, LITRPG)).toBeNull();
    expect(parseShelfPage(CHALLENGE, PROGRESSION)).toBeNull();
    expect(parseShelfPage(html.replaceAll('elementList', 'renamed'), PROGRESSION)).toBeNull();
  });
});

describe('parseSimilarPage', () => {
  const html = fixture('goodreads-similar.html');

  it("keeps the ranking and leaves out the page's own book", () => {
    const list = parseSimilarPage(html, WORK_ID);
    expect(list).toMatchObject({ listId: `goodreads-similar:${WORK_ID}`, lane: null });
    expect(list?.books.map(({ title, seriesIndex }) => [title, seriesIndex])).toEqual([
      ['Dungeon Crawler Carl', '1'],
      ['Yesteryear', null],
      ["Carl's Doomsday Scenario", '2'],
      ['The Correspondent', null],
      ['Threshing Day', '3.5'],
      ['The Unselected Journals of Emma M. Lion, Vol. 1', '1'],
    ]);
  });

  it('still leaves the book out when the work was merged into another', () => {
    expect(parseSimilarPage(html, '1')?.books.map(({ title }) => title)).not.toContain('Project Hail Mary');
  });

  it('refuses a challenge, unreadable data and a page with nothing but its own book', () => {
    expect(parseSimilarPage(CHALLENGE, WORK_ID)).toBeNull();
    expect(parseSimilarPage(html.replaceAll('{&quot;similarBooks', 'broken'), WORK_ID)).toBeNull();
    expect(parseSimilarPage(html.replace(/(Project Hail Mary&quot;[^\n]*\n)[^]*<\/body>/, '$1</body>'), WORK_ID)).toBeNull();
  });
});
