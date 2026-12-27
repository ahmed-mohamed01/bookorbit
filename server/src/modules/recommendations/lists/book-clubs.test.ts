import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { clubCards, clubList } from './book-clubs';
import { parseGroupPage } from './goodreads-pages.parser';
import type { ListBook } from './list-book';
import type { StoredList } from './list-store.repository';

const fixture = readFileSync(join(__dirname, '__fixtures__', 'goodreads-group.html'), 'utf8');
const now = new Date('2026-12-31T23:30:00-01:00');
const book = (title: string): ListBook => ({ title, authors: ['Ada Paper'], seriesName: null, seriesIndex: null });

function stored(id: string, period: string, title: string, books: ListBook[]): StoredList {
  return { ...clubList(id, period, title, 'https://example.com', books), details: books.map(() => null), refreshedAt: now };
}

describe('Goodreads book club groups', () => {
  it('reads the current picks and bookshelf in separate sections and takes the first author', () => {
    expect(parseGroupPage(fixture)).toEqual({
      name: 'Imaginary Orbit Book Club',
      current: [
        { title: 'Library & Lantern', authors: ['Ada Paper'], goodreadsBookId: '10001', seriesName: 'Moon Shelves', seriesIndex: '1' },
        { title: 'Starlit Index', authors: [], goodreadsBookId: '10002', seriesName: null, seriesIndex: null },
      ],
      past: [
        { title: 'Ink at Dawn', authors: ['P. Vellum'], goodreadsBookId: '10004', seriesName: null, seriesIndex: null },
        { title: 'The Paper Sky', authors: ['T. Quill'], goodreadsBookId: '10005', seriesName: null, seriesIndex: null },
      ],
    });
    expect(parseGroupPage(fixture.replace(/<meta[^>]+>/, ''))?.name).toBe('Imaginary Orbit Book Club');
    expect(parseGroupPage('<title>No specific group</title>')).toBeNull();
  });

  it('bounds both sections and rejects untrusted hrefs and overlong labels', () => {
    const entry = (id: string, title: string, href = `/book/show/${id}-fake`) =>
      `<div class="groupBook"><a class="bookTitle" href="${href}">${title}</a><span class="authorLinks"><a class="authorName">${'a'.repeat(200)}</a></span></div>`;
    const books = Array.from({ length: 20 }, (_, i) => entry(String(i + 1), `Paper &amp; &#x202e;Shelves ${i}`)).join('');
    const hostile = entry('99', 'Untrusted link', 'https://example.com/book/show/99') + entry('98', 'x'.repeat(1001));
    const result = parseGroupPage(
      `<title>${'n'.repeat(200)}</title><div id="currentAndUpcoming"><div id="currentlyReading">${hostile}${books}</div></div><div id="bookshelf">${books}</div>`,
    );
    expect(result?.name).toHaveLength(120);
    expect(result?.current).toHaveLength(8);
    expect(result?.past).toHaveLength(12);
    expect(result?.current[0]).toMatchObject({ title: 'Paper & Shelves 0', authors: ['a'.repeat(160)], goodreadsBookId: '1' });
  });
});

describe('Book club cards', () => {
  it('uses the UTC month and ranks one work picked by multiple clubs before single-club picks', () => {
    const shared = book('Shared moon');
    const cards = clubCards(
      [
        stored('4170', '2027-01', 'Sword & Laser', [book('Solo moon'), shared]),
        stored('1865', '2027-01', 'SciFi and Fantasy Book Club', [shared]),
        stored('106876', '2026-12', 'Dragons & Jetpacks', [book('December moon')]),
      ],
      now,
    );
    expect(cards.map(({ id, title }) => [id, title])).toEqual([
      ['book_clubs:2027-01', 'What book clubs are reading in January'],
      ['book_clubs:past', 'Book club picks so far'],
    ]);
    expect(cards[0].items.map(({ title, reason }) => [title, reason])).toEqual([
      ['Shared moon', { kind: 'list', listTitle: 'SciFi and Fantasy Book Club and Sword & Laser picks', otherListCount: 0 }],
      ['Solo moon', { kind: 'list', listTitle: 'Sword & Laser pick', otherListCount: 0 }],
    ]);
    expect(cards[1].items.map(({ title }) => title)).toEqual(['December moon']);
  });

  it('caps the past picks at 50 with previous months first, then bookshelves in their source order', () => {
    const books = (name: string, count: number) => Array.from({ length: count }, (_, i) => book(`${name} ${i + 1}`));
    const cards = clubCards(
      [
        stored('1865', 'shelf', 'SciFi and Fantasy Book Club', books('Shelf', 12)),
        ...[8, 9, 10, 11, 12].map((month) => stored('4170', `2026-${String(month).padStart(2, '0')}`, 'Sword & Laser', books(`Month ${month}`, 9))),
      ],
      now,
    );
    expect(cards).toHaveLength(1);
    const items = cards[0].items.map(({ title }) => title);
    expect(items).toHaveLength(50);
    expect(items.slice(0, 10)).toEqual([...books('Month 12', 9).map(({ title }) => title), 'Month 11 1']);
    expect(items.slice(-5)).toEqual(books('Shelf', 5).map(({ title }) => title));
  });
});
