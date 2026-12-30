import { describe, expect, it } from 'vitest';
import { reviewBook, reviewKey } from './reddit-review-book';

const emberfall = { title: 'Emberfall 15', author: 'Korvath' };

describe('Reddit review volume checks', () => {
  it.each([
    'I read this book two years ago',
    'finished the book 3 days ago',
    'I read this book 6 weeks ago',
    'I finished book 3 months ago',
    'This book 10/10',
    'I rated this book 3/7',
    'I rated this book 3.5 / 7',
    'read this book five times',
    'I gave this book 4 stars',
    'read this book 3 years in a row',
    'my #1 book of the year',
    'my number one favourite this year',
    'my number one favorite novel',
    'my #1 fantasy pick',
    'my #1 read',
    'Part 2 of the book was a slog',
    'better than Emberfall 14, Emberfall 15 is great',
  ])('keeps a comment about volume 15: %s', (comment) => {
    expect(reviewBook(emberfall).acceptsComment(comment)).toBe(true);
  });

  it.each([
    'Emberfall 14 was a slog',
    'Emberfall II was a slog',
    'Part 2 was a slog',
    'Books 2 and 3 were bad',
    'Emberfall 14 was a slog. Emberfall is great as a series.',
    'Emberfall 14 was a slog. Candlelock book 15 was better.',
  ])('drops a comment about another volume: %s', (comment) => {
    expect(reviewBook(emberfall).acceptsComment(comment)).toBe(false);
  });

  it('checks numbers attached to a distinct series and recognises a listed volume', () => {
    const match = reviewBook({ title: 'Ashes at Dusk: Emberfall, Book 3', author: 'Korvath', seriesName: 'Emberfall' });
    expect(match.acceptsComment('Emberfall 2 was a slog. Ashes at Dusk has a nice cover.')).toBe(false);
    expect(match.acceptsComment('Emberfall 2 was a slog, but Emberfall 3 is great.')).toBe(true);
    expect(match.acceptsComment('Books 2 and 3 were bad.')).toBe(true);
    expect(match.acceptsComment('Emberfall books 2 and 3 were bad.')).toBe(true);
  });

  it.each(['Emberfall', 'Emberfall, Book 1'])('refuses other volumes in comments and threads for %s', (title) => {
    const match = reviewBook({ ...emberfall, title });
    for (const other of ['Emberfall 2', 'Emberfall 1-15', 'Emberfall 1–15', 'Emberfall 1 to 15', 'Emberfall 15.5', 'Emberfall Fifteen']) {
      expect.soft(match.acceptsComment(`${other} was a slog`), other).toBe(false);
      expect.soft(match.scanTitle(`${other} by Korvath`).readable, other).toBe(false);
    }
    expect(match.acceptsComment('Emberfall is great')).toBe(true);
    expect(match.scanTitle('Emberfall #1 by Korvath').readable).toBe(true);
  });

  it.each(['Emberfall Book 3 weeks ago', 'Emberfall 3/7', 'Emberfall 4 stars', 'Emberfall #1 book of the year'])(
    'ignores non-volume numbers in thread titles: %s',
    (title) => {
      expect(reviewBook({ ...emberfall, title: 'Emberfall' }).scanTitle(`${title} by Korvath`).readable).toBe(true);
    },
  );

  it('keeps a slash-separated number when it is the book title', () => {
    expect(reviewBook({ ...emberfall, title: '23/41/95' }).scanTitle('23/41/95 by Korvath').readable).toBe(true);
  });
});

describe('Reddit review search and thread titles', () => {
  it.each([
    ["The Beacon's Song for Every Rainbound Traveler: Last Bell", `("Beacon's Song for Every" OR "Last Bell")`],
    [
      "The Beacon's Song for Every Rainbound Traveler 15",
      `("Beacon's Song for Every Rainbound Traveler 15" OR "Beacon's Song for Every Rainbound Traveler book 15")`,
    ],
  ])('searches using the written title words for %s', (title, query) => {
    expect(reviewBook({ title, author: 'Korvath' }).searchText).toContain(`${query} "Korvath" (review`);
  });

  it.each([
    ['C. J. Marrow', '("C. J. Marrow" OR "Marrow")'],
    ['C.J. Marrow', '("C.J. Marrow" OR "Marrow")'],
    ['C. J. Marrow aka ', '("C. J. Marrow" OR "Marrow")'],
    ['Corin Marrow aka ', '"Corin Marrow"'],
  ])('builds the author search for %j', (author, query) => {
    expect(reviewBook({ title: 'The Final Lamp', author }).searchText).toContain(`"Final Lamp" ${query} (review`);
  });

  const lamp = reviewBook({ title: 'The Final Lamp', author: 'C. J. Marrow' });

  it.each([
    'Blown away by The Final Lamp',
    'disappointed by The Final Lamp',
    'The Final Lamp narrated by Mera Bell',
    'The Final Lamp read by Mera Bell',
    'Looking for thoughts on The Final Lamp',
  ])('allows a relevant thread title: %s', (title) => {
    expect(lamp.scanTitle(title).readable).toBe(true);
  });

  it.each([
    'The Final Lamp by Someone Else',
    'The Final Lamp narrated by Mera Bell, written by Someone Else',
    'Looking for something like The Final Lamp',
    'Looking for books like The Final Lamp',
  ])('refuses a different author or a recommendation request: %s', (title) => {
    expect(lamp.scanTitle(title).readable).toBe(false);
  });
});

describe('Reddit review numbers in comments', () => {
  const book = { title: 'Hollow Crown', author: 'Mira Vance', seriesName: 'The Ashen Court' };
  const crown = reviewBook(book);

  it.each(['Book 1 was a slog', 'Ashen Court book 1 was a slog', 'Ashen Court vol. 1 was a slog'])('requires a known volume for %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(false);
  });

  it('recognises volume one from the title or from a series of the same name', () => {
    expect(reviewBook({ ...book, seriesName: null }).acceptsComment('Book 1 was a slog')).toBe(false);
    expect(reviewBook({ ...book, title: 'Hollow Crown, Book 1' }).acceptsComment('Book 1 was a slog')).toBe(true);
    expect(reviewBook({ ...book, seriesName: 'Hollow Crown' }).acceptsComment('Book 1 was a slog')).toBe(true);
  });

  it('recognises volume one when the full title is also the series name', () => {
    const match = reviewBook({ ...book, title: 'Hollow Crown: The Ashen Court', seriesName: 'Hollow Crown: The Ashen Court' });
    expect(match.acceptsComment('Book 1 was a slog')).toBe(true);
    expect(match.acceptsComment('Book 2 was a slog')).toBe(false);
  });

  it.each([
    'Hollow Crown 10 out of 10',
    'Hollow Crown 100% deserves the praise',
    'Hollow Crown 100%',
    'I read Hollow Crown 3 or 4 times',
    'I read this book 3 or 4 times',
    'Hollow Crown two thumbs up',
    'Hollow Crown one of my favourites',
    'My best book 2024',
    'My best book 2023-2024',
    'Loved Hollow Crown. 10 out of 10 for me',
    'I loved Hollow Crown. 2 friends also liked it',
    'I loved Hollow Crown! 2 friends also liked it',
    'Anyone else read Hollow Crown? 2 friends also liked it',
    'I loved Hollow Crown\n2 friends also liked it',
    'I finished the book. 2 friends also liked it',
  ])('keeps ordinary numbers in a review: %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(true);
  });

  it('ignores a rating that happens to equal the requested volume', () => {
    const match = reviewBook({ ...emberfall, title: 'Emberfall 10' });
    expect(match.acceptsComment('Emberfall 9 was a slog. Emberfall 10 out of 10 for the series.')).toBe(false);
  });

  it.each([
    'Hollow Crown (Ashen Court Book 9) was great',
    'Book 1 was a slog, but Hollow Crown was great',
    'Ashen Court book 1 was a slog, but Hollow Crown was great',
  ])('keeps a named book with unknown series position: %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(true);
  });

  it.each([
    'Hollow Crown Vol. 2 was a slog',
    'Hollow Crown Book 2 was a slog',
    'I read Hollow Crown 2. Days later I still had nothing good to say.',
    'Ashen Court Book 9 was a slog',
  ])('still drops %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(false);
  });

  it.each([
    'My biggest problem with this book was we left book 4 with urgency.',
    'This one had more convincing dialogue. Book 4 set my expectations too high.',
    'This novel was sharper than Ashen Court Book 4.',
    'This book was a relief after Hollow Crown 4.',
    'Book 4 set a low bar, and this novel cleared it.',
    'This one was sharper than Ashen Court vol. 4.',
  ])('keeps a nearby comparison with the requested book: %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(true);
  });

  it.each([
    'Book 4 was a slog.',
    'This book 4 was a slog.',
    'This one #4 was a slog.',
    'This novel 4 was a slog.',
    'This book was a slog. I finished it late. Book 4 was worse.',
    'Book 4 was a slog. This novel reads better.',
    'This book reads well. Book 4 was a slog. Book 5 was worse.',
  ])('still drops a separate or numbered reference: %s', (comment) => {
    expect(crown.acceptsComment(comment)).toBe(false);
  });

  it('does not use a phrase tied to a written number as evidence for the requested volume', () => {
    expect(reviewBook(emberfall).acceptsComment('This book fourteen was a slog.')).toBe(false);
    expect(reviewBook(emberfall).acceptsComment('This novel fourteen was a slog.')).toBe(false);
  });
});

describe('Reddit review names with sentence punctuation', () => {
  it.each(['“The Last Lantern?”', '¿The Last Lantern?', '“The Last Lantern!”'])('matches a title with a leading mark: %s', (title) => {
    const match = reviewBook({ title, author: 'Rudi Malone' });
    const written = title.includes('?') ? 'The Last Lantern?' : 'The Last Lantern!';
    expect(match.acceptsComment(`I loved ${written}`)).toBe(true);
    expect(match.acceptsComment(`${written} 2 was a slog`)).toBe(false);
  });

  it.each(['Why Not?', 'Run, Hollis!'])('treats the punctuation of %s as part of the name', (title) => {
    const match = reviewBook({ title, author: 'Rudi Malone' });
    expect.soft(match.acceptsComment(`${title} 2 was a slog`)).toBe(false);
    expect.soft(match.acceptsComment(`I loved ${title}. 2 friends liked it too.`)).toBe(true);
  });

  it('keeps an internal title mark from splitting a comparison into three sentences', () => {
    const match = reviewBook({ title: 'Go! Into the Hollow 3', author: 'Rudi Malone' });
    expect(match.acceptsComment('This book lived up to Go! Into the Hollow. Book 2 had put me off sequels.')).toBe(true);
  });

  it('keeps a real question boundary after a title without a question mark', () => {
    const match = reviewBook({ title: 'Why Not', author: 'Rudi Malone' });
    expect(match.acceptsComment('Anyone else read Why Not? 2 friends liked it.')).toBe(true);
  });
});

describe('Reddit review titles ending in decimals', () => {
  const book = { title: 'The Lantern Atlas 2.0', author: 'Owen Pike' };
  const match = reviewBook(book);

  it('searches and keys the name without its decimal suffix', () => {
    const bare = { ...book, title: 'The Lantern Atlas' };
    expect.soft(match.searchText).toBe(reviewBook(bare).searchText);
    expect.soft(reviewKey(book)).toBe(reviewKey(bare));
  });

  it.each(['The Lantern Atlas', 'The Lantern Atlas 2.0'])('matches the thread and comment form %s', (title) => {
    expect.soft(match.scanTitle(`${title} by Owen Pike`).readable).toBe(true);
    expect.soft(match.acceptsComment(`${title} was great`)).toBe(true);
    expect.soft(match.acceptsComment(`${title} was great until I finished Book 4.`)).toBe(true);
  });

  it('keeps nearby volumes distinct', () => {
    expect.soft(match.scanTitle('The Lantern Atlas 2 by Owen Pike').readable).toBe(false);
    expect.soft(match.scanTitle('The Lantern Atlas 2.1 by Owen Pike').readable).toBe(false);
    expect.soft(match.acceptsComment('The Lantern Atlas 2.1 was great')).toBe(false);
    expect.soft(reviewKey(book)).not.toBe(reviewKey({ ...book, title: 'The Lantern Atlas 2' }));
  });

  it('also treats a trailing decimal after a volume marker as optional', () => {
    const markedBook = { ...book, title: 'The Lantern Atlas, Book 2.0' };
    const marked = reviewBook(markedBook);
    expect.soft(marked.searchText).toBe(match.searchText);
    expect.soft(reviewKey(markedBook)).toBe(reviewKey(book));
    expect.soft(marked.scanTitle('The Lantern Atlas by Owen Pike').readable).toBe(true);
    expect(marked.scanTitle('The Lantern Atlas Book 2.0 by Owen Pike').readable).toBe(true);
    expect(marked.acceptsComment('The Lantern Atlas Book 2.0 was great.')).toBe(true);
    expect(marked.acceptsComment('The Lantern Atlas Book 2 was a slog.')).toBe(false);
  });

  it('keeps optional decimals from a series suffix out of the work key', () => {
    const seriesBook = { ...book, title: 'The Lantern Atlas: Stormlit Voyages, Book 2.0' };
    const series = reviewBook(seriesBook);
    expect.soft(reviewKey(seriesBook)).toBe(reviewKey(book));
    expect.soft(series.scanTitle('The Lantern Atlas (Stormlit Voyages Book 2.0)').readable).toBe(true);
    expect.soft(series.scanTitle('The Lantern Atlas (Stormlit Voyages Book 2)').readable).toBe(false);
    expect.soft(series.acceptsComment('Stormlit Voyages Book 2.0 was great.')).toBe(true);
    expect.soft(series.acceptsComment('Stormlit Voyages Book 2 was a slog.')).toBe(false);
  });
});
