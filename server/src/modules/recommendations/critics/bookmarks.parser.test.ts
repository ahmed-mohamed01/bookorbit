import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseBookMarksPage } from './bookmarks.parser';

const html = readFileSync(join(__dirname, '__fixtures__', 'bookmarks-rave.html'), 'utf8');
const withReviews = (reviews: { outlet?: string; text: unknown }[]) => {
  const rows = reviews.map(({ outlet = 'The Paper', text }) => ({ publisher: { name: outlet }, reviewBody: text }));
  return html.replace(/"review": \[.*\](?=\}\]\})/, () => `"review": ${JSON.stringify(rows).replaceAll('</', '<\\/')}`);
};
const quotesOf = (...texts: unknown[]) => parseBookMarksPage(withReviews(texts.map((text) => ({ text }))))!.quotes;
const byAuthor = (name: string) => parseBookMarksPage(html.replace('<span>Brian Christian</span>', `<span>${name}</span>`))!.authors;

describe('parseBookMarksPage', () => {
  it('reads the book, the overall verdict and the outlets as printed', () => {
    const page = parseBookMarksPage(html)!;
    expect(page).toMatchObject({
      title: 'The Alignment Problem: Machine Learning and Human Values',
      authors: ['Brian Christian'],
      isbns: ['9780393635829'],
      verdict: 'positive',
      starred: false,
      label: null,
      quote: null,
      forAi: [],
      publishedAt: null,
    });
    expect(page.quotes.map(({ outlet }) => outlet)).toEqual(['The Wall Street Journal', 'Publishers Weekly', 'Kirkus']);
    expect(page.quotes[2].text).toBe('... rich but easy to follow ... A made-up look at machines, which move faster than—well, than we do.');
  });

  it.each([
    ['Rave', 'positive'],
    ['Positive', 'positive'],
    ['Mixed', 'mixed'],
    ['Pan', 'negative'],
    ['Not enough reviews', null],
    ['', null],
  ])('reads the overall rating "%s" as %s', (rating, verdict) => {
    expect(parseBookMarksPage(html.replace('>Rave<', `>${rating}<`))?.verdict).toBe(verdict);
  });

  it('takes no verdict from another book on the page', () => {
    expect(parseBookMarksPage(html.replace('stat_total', 'other'))?.verdict).toBeNull();
  });

  it('cuts a long quote after a whole sentence and marks the cut', () => {
    const [{ text }] = parseBookMarksPage(html)!.quotes;
    expect(text.length).toBeLessThanOrEqual(400);
    expect(text).toMatch(/hopes\. …$|count\.' …$/);
    expect(quotesOf(`${'a'.repeat(200)}. Dr. ${'B'.repeat(300)}.`)).toEqual([{ outlet: 'The Paper', text: `${'a'.repeat(200)}. …` }]);
    expect(quotesOf(`${'a'.repeat(399)}.`)[0].text).toHaveLength(400);
    expect(quotesOf(`${'a'.repeat(401)}. Short.`)).toEqual([]);
  });

  it('gives at most six quotes, each with an outlet and text', () => {
    expect(quotesOf(...Array.from({ length: 9 }, (_, i) => `Good ${i}.`))).toHaveLength(6);
    expect(quotesOf('', null, 'Good.')).toEqual([{ outlet: 'The Paper', text: 'Good.' }]);
    expect(parseBookMarksPage(withReviews([{ outlet: ' ', text: 'Good.' }]))?.quotes).toEqual([]);
  });

  it('gives plain text without NUL or lone surrogates', () => {
    expect(quotesOf('A <em>good</em> book &amp;\n\0more\uD83D. <script>bad()</script>')[0].text).toBe('A good book & more.');
  });

  it('lists every author and no translator', () => {
    expect(byAuthor('Ann One, Bo Two Jr. &amp; Cy Three')).toEqual(['Ann One', 'Bo Two Jr.', 'Cy Three']);
    expect(byAuthor('Ann One and Bo Two, Jr.')).toEqual(['Ann One', 'Bo Two']);
    expect(byAuthor('Elena One, Trans. by Ann Two')).toEqual(['Elena One']);
    expect(byAuthor('')).toEqual(['Brian Christian']);
  });

  it('is a page without quotes when it shows none', () => {
    expect(parseBookMarksPage(withReviews([]))).toMatchObject({ verdict: 'positive', quotes: [] });
  });

  it.each([
    ['an empty page', ''],
    ['a page without book data', html.replace('"Book"', '"WebPage"')],
    ['book data without a name', html.replace('"name": "The Alignment', '"other": "The Alignment')],
  ])('gives nothing for %s', (_, text) => {
    expect(parseBookMarksPage(text)).toBeNull();
  });
});
