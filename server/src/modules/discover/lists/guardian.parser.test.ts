import { describe, expect, it } from 'vitest';

import search from './__fixtures__/guardian-search.json';
import { parseGuardianLists } from './guardian.parser';

const ROUNDUP = 'The best recent science fiction, fantasy and horror \u2013 review roundup';
const PLAIN = ['One', 'Two', 'Three'].map((name) => `<p><strong>${name} by A Writer (Press, £9)</strong><br>Review text.</p>`).join('');

function response(body: string, webTitle = ROUNDUP, overrides: object = {}) {
  return {
    response: { results: [{ id: 'books/2026/dec/11/a-list', webTitle, webPublicationDate: '2026-12-11T12:00:05Z', fields: { body }, ...overrides }] },
  };
}

function firstBook(heading: string) {
  const lists = parseGuardianLists(response(`<p>${heading}</p>${PLAIN}`));
  return lists?.[0].books.find(({ title }) => !['One', 'Two', 'Three'].includes(title));
}

describe('parseGuardianLists', () => {
  it('reads every heading of every roundup', () => {
    const lists = parseGuardianLists(search) ?? [];
    const read = lists.map(({ publishedAt, books }) => [
      publishedAt?.slice(0, 10),
      books.map(({ title, authors }) => `${title} / ${authors.join(' + ')}`),
    ]);
    expect(read).toEqual([
      [
        '2026-12-11',
        [
          'Frankenstein Rex / Adam Roberts',
          'The Statuary Gardens / Jacques Abeille',
          'The Best of Adrian Tchaikovsky / Adrian Tchaikovsky',
          'The Evol Algorithm / KM Moke',
        ],
      ],
      [
        '2026-12-01',
        [
          'The Rouse / China Miéville',
          'Moon Over Brendle / Jeff Noon',
          'The Strangers / Naomi Alderman',
          'Loss Protocol / Paul McAuley',
          'Animal Spiral / Luis Othoniel Rosa',
        ],
      ],
      [
        '2026-11-11',
        [
          // The Guardian's own slip: an Armenian letter stands where the Icelandic one belongs.
          'Alfa / Lilja Sigurծardóttir',
          'The Lost Spectacular / Zoé Duhaime',
          'Look What the Cat Dragged In / Jason Rekulak',
          'China +100: Stories from a Century after the Outbreak / Xueting C Ni',
          'Everything Happens So Much / Andrew H Murray',
        ],
      ],
      [
        '2026-10-09',
        [
          'The Ballad of Black Tom / Victor LaValle',
          'As You Wake, Break the Shell / Becky Chambers',
          'The Eye of Goliath / Diego Muzzio',
          'Our Cut of Salt / Deena Helm',
        ],
      ],
      [
        '2026-09-11',
        [
          'Massif / Garth Nix',
          'Revolution in the Heart: Stories Inspired By Ursula K Le Guin / Jonathan Strahan',
          'An Immaculate Deception / Isabela Livino',
          'Serenity Falls / CJ Tudor',
          'Scion / James Islington',
        ],
      ],
      ['2026-08-07', ['The Salt King / Natasha Pulley', 'A Trade of Blood / Robert Jackson Bennett', 'Netherwood / Jake Arnott', 'Fawn / CN Vair']],
      [
        '2026-07-10',
        [
          'Sublimation / Isabel J Kim',
          'Last Day of a Prior Life / Andrés Barba',
          'Dead But Dreaming of Electric Sheep / Paul Tremblay',
          'The Carrier / Ruth Newton',
          'Time to Burn / Ellery Lloyd',
        ],
      ],
      [
        '2026-06-12',
        [
          'Not With a Bang / Temi Oh',
          'Tillinghast / Clare Cavenagh',
          'Atomic Coffin / Benedict Anning',
          'The Unicorn Hunters / Katherine Arden',
          'Bad Things Happen Here / Mark Morris',
        ],
      ],
      [
        '2026-05-08',
        [
          'The Republic of Memory / Mahmud El Sayed',
          'The Rainshadow Orphans / Naomi Ishiguro',
          'No Ghosts / Max Lury',
          'Palaces of the Crow / Ray Nayler',
          'Moon Over Brendle / Jeff Noon',
        ],
      ],
      [
        '2026-04-10',
        [
          'Loss Protocol / Paul McAuley',
          'Night Babies / Lucie McKnight Hardy',
          'Honeysuckle / Bar Fridman-Tell',
          'Japanese Gothic / Kylie Lee Baker',
        ],
      ],
      [
        '2026-03-13',
        [
          'The Library of Traumatic Memory / Neil Jordan',
          'The Red Winter / Cameron Sullivan',
          'Travel Light / Naomi Mitchison',
          'Between Two Fires / Christopher Buehlman',
          'Spoiled Milk / Avery Curran',
        ],
      ],
      [
        '2026-02-13',
        [
          'Nowhere Burning / Catriona Ward',
          'Pagans / James Alistair Henry',
          'Pedro the Vast / Simón López Trujillo',
          'Operation Bounce House / Matt Dinniman',
          'A Beast Slinks Towards Beijing / Alice Evelyn Yang',
        ],
      ],
    ]);
  });

  it('keeps titles, authors, the ISBN of the shop link, the date and the address, and no text', () => {
    const lists = parseGuardianLists(search) ?? [];
    expect(lists[0]).toMatchObject({
      listId: 'guardian:books/2026/dec/11/the-best-recent-science-fiction-fantasy-and-horror-review-roundup',
      source: 'guardian',
      title: 'The Guardian: The best recent science fiction, fantasy and horror',
      lane: null,
      year: null,
      url: 'https://www.theguardian.com/books/2026/dec/11/the-best-recent-science-fiction-fantasy-and-horror-review-roundup',
    });
    expect(lists[0].books[0].isbn13).toBe('9781399617727');
    expect(lists[1].year).toBe(2026);
    expect(JSON.stringify(lists)).not.toContain('Review text');
  });

  it.each([
    ['Five of the best science fiction books of 2025', 'science_fiction'],
    ['Five of the best fantasy books of 2025', 'fantasy'],
    ['Five of the best sci-fi and fantasy books of 2025', null],
    ['Five of the best history books of 2025', 'nonfiction'],
    ['Five of the best science and nature books of 2025', 'nonfiction'],
    ['The best biographies and memoirs of 2024', 'nonfiction'],
    ['Five of the best politics books of 2025 \u2013 chosen by critics', 'nonfiction'],
  ])('puts "%s" in its lane', (title, lane) => {
    expect(parseGuardianLists(response(PLAIN, title))?.[0]).toMatchObject({ lane, books: { length: 3 } });
  });

  it.each([
    'Five of the best crime and thriller books of 2025',
    "Five of the best children's books of 2025",
    'Five of the best food books of 2025',
    'Five of the best history and poetry books of 2025',
    'Five of the best books about science',
    'The best books of 2025',
    'A review of the best recent science fiction',
    'The best recent science fiction and celebrity memoirs',
    'The best recent sci-fi and sport books',
    'Light in the dark: 20 long books for short winter days',
  ])('leaves out "%s"', (title) => {
    expect(parseGuardianLists(response(PLAIN, title))).toEqual([]);
  });

  it('reads the title to its own last "by"', () => {
    expect(firstBook('<strong>Murder by Candlelight by Ann Smith (Orbit, £9)</strong>')).toMatchObject({
      title: 'Murder by Candlelight',
      authors: ['Ann Smith'],
    });
    expect(firstBook('<strong><a href="/x">Tales Inspired by Le Guin</a> edited by Ann Smith (Orbit, £9)</strong>')).toMatchObject({
      title: 'Tales Inspired by Le Guin',
      authors: ['Ann Smith'],
    });
    expect(firstBook('<strong><a href="/x">Derby County</a></strong><strong>by Ann Smith (Orbit, £9)</strong>')).toMatchObject({
      title: 'Derby County',
      authors: ['Ann Smith'],
    });
  });

  it('drops a heading that disagrees with its link rather than guess', () => {
    expect(firstBook('<strong>Wrong by Ann <a href="/x">Another Title</a> (Orbit, £9)</strong>')).toBeUndefined();
  });

  it.each([
    ['prose that names a book', 'Her last novel was Something by Ann Smith (Orbit, £9).'],
    ['bold text inside a sentence', 'Try <strong>Something by Ann Smith (Orbit, £9)</strong> next.'],
    ['a bold heading without a publisher', '<strong>Something by Ann Smith</strong><br>Review text.'],
    ['a parenthetical comment instead of a priced credit', '<strong>Something by Ann Smith (not a review credit)</strong>'],
    ['a bold lead-in above plain text', '<strong>Something</strong><br>Ann Smith (Orbit) is back.'],
    ['a credit that is not a name', '<strong>Something by 10 writers (Orbit, £9)</strong>'],
  ])('reads no book from %s', (_name, heading) => {
    expect(firstBook(heading)).toBeUndefined();
  });

  it('takes no ISBN from a link whose words are another title', () => {
    const link = '<a href="https://guardianbookshop.com/another-book-9781399617727/">Something</a>';
    expect(firstBook(`<strong>${link} by Ann Smith (Orbit, £9)</strong>`)).toEqual({
      title: 'Something',
      authors: ['Ann Smith'],
      seriesName: null,
      seriesIndex: null,
    });
  });

  it('leaves out an article with fewer than three books, outside books, or without a date', () => {
    expect(parseGuardianLists(response(PLAIN.slice(0, PLAIN.lastIndexOf('<p>'))))).toEqual([]);
    expect(parseGuardianLists(response(PLAIN, ROUNDUP, { id: 'film/2026/dec/11/a-list' }))).toEqual([]);
    expect(parseGuardianLists(response(PLAIN, ROUNDUP, { id: 'books/../../x?y' }))).toEqual([]);
    expect(parseGuardianLists(response(PLAIN, ROUNDUP, { webPublicationDate: 'soon' }))).toEqual([]);
    expect(parseGuardianLists(response(PLAIN, ROUNDUP, { fields: undefined }))).toEqual([]);
  });

  it.each([[undefined], [{}], [{ response: { results: null } }]])('tells an unrecognised answer from one without lists', (body) => {
    expect(parseGuardianLists(body)).toBeNull();
  });
});
