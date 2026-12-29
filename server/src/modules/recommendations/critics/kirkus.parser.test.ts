import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { criticOpinion } from './critic-site';
import { parseKirkusPage } from './kirkus.parser';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');
const inside = fixture('kirkus-closing-in-paragraph.html');
const after = fixture('kirkus-closing-after-paragraph.html');
const CLOSING = 'A blunt made-up guide to holding on.';
const PLAIN_COVER = '<div class="cover-container ">';

describe('parseKirkusPage', () => {
  it("reads the book's own review, with its subtitle and both authors", () => {
    expect(parseKirkusPage(inside)).toMatchObject({
      title: "THE DICTATOR'S HANDBOOK: WHY BAD BEHAVIOR IS ALMOST ALWAYS GOOD POLITICS",
      authors: ['Bruce Bueno de Mesquita', 'Alastair Smith'],
      isbns: ['9781610390446'],
      verdict: null,
      quotes: [],
      quote: CLOSING,
      publishedAt: '2011-07-26T00:00:00.000Z',
    });
  });

  it('reads a closing line set after the last paragraph, and leaves out the illustrator', () => {
    expect(parseKirkusPage(after)).toMatchObject({
      title: 'THE PAINTED GIRLS: A HIDDEN HISTORY OF ART & WAR',
      authors: ['Ann Painter'],
      quote: 'One picture opens a sad, wide story.',
      publishedAt: '2026-05-18T00:00:00.000Z',
    });
  });

  it('gives no closing line when none is set apart', () => {
    const noLine = (html: string) => parseKirkusPage(html)?.quote;
    expect(noLine(inside.replace(`\n${CLOSING}`, ` ${CLOSING}`))).toBeNull();
    expect(noLine(inside.replace('Their case', 'Their\ncase'))).toBeNull();
    expect(noLine(inside.replace(`system.\n${CLOSING}`, `system\n${CLOSING}`))).toBeNull();
    expect(noLine(after.replace('One picture opens a sad, <em>wide</em> story. ', '<div>One picture opens a sad story.</div>'))).toBeNull();
    expect(noLine(after.replace('One picture opens a sad, <em>wide</em> story. ', ''))).toBeNull();
  });

  it('does not take the star or the verdict of another book on the page', () => {
    expect(inside).toContain('kirkus-star');
    expect(inside).toContain('GET IT');
    expect(parseKirkusPage(inside)).toMatchObject({ starred: false, label: null });
  });

  it('reads the star and the verdict beside its own cover', () => {
    const verdict = '<div><p class="title metacritic-verdict">Our Verdict</p><ul><li><p class="title count">SKIP IT</p></li></ul></div>';
    const likes = '<div><p class="title metacritic-vote">Likes</p><p class="count">12</p></div>';
    const starred = inside.replace(PLAIN_COVER, `${likes}${verdict}<div class="cover-container  kirkus-star ">`);
    expect(parseKirkusPage(starred)).toMatchObject({ starred: true, label: 'SKIP IT' });
  });

  it("does not take a star from another book's cover inside its own review", () => {
    const related = '<div class="cover-container kirkus-star"><a href="/book-reviews/a/b/"></a></div>';
    expect(parseKirkusPage(inside.replace(PLAIN_COVER, `${related}${PLAIN_COVER}`))?.starred).toBe(false);
  });

  it.each([inside, after])('gives the AI whole sentences, the closing line first, and at most 35% of the review', (html) => {
    const { forAi, quote } = parseKirkusPage(html)!;
    const text = /<div class="first-alphabet[^>]*>([\s\S]*?)<\/div>/.exec(html)![1];
    const review = text
      .replace(/<[^>]+>/g, '')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replace(/\s+/g, ' ')
      .trim();
    expect(forAi[0]).toBe(quote);
    expect(forAi.length).toBeGreaterThan(1);
    for (const sentence of forAi) {
      expect(review).toContain(sentence);
      expect(sentence).toMatch(/[.!?…]["'”’)\]]*$/);
    }
    expect(criticOpinion('kirkus', 'https://k.test', parseKirkusPage(html)!).excerpt.length).toBeLessThanOrEqual(review.length * 0.35);
  });

  it.each([
    ['a long closing line', 'Good. Fine.\nA long closing line that is most of this very short old review indeed.', null],
    ['one sentence only', 'A review of one sentence.', null],
    ['a short closing line', `${'It tells its tale plainly and well. '.repeat(6).trim()}\nGood.`, 'Good.'],
  ])('keeps the closing line and the text for the AI within 35%% together: %s', (_, body, quote) => {
    const short = parseKirkusPage(inside.replace(/(<div class="first-alphabet[^>]*>)[\s\S]*?<\/div>/, `$1<p>${body}</p></div>`))!;
    const kept = [...new Set([...(short.quote ? [short.quote] : []), ...short.forAi])].join(' ');
    expect(short.quote).toBe(quote);
    expect(kept.length).toBeLessThanOrEqual(body.length * 0.35);
  });

  it('takes the earlier of the two review dates, and never the release date', () => {
    const at = (posted: string, issue: string) =>
      parseKirkusPage(inside.replace('July 26, 2011', posted).replace('Aug. 15, 2011', issue))?.publishedAt;
    expect(at('June 24, 2010', 'Sept. 1, 1995')).toBe('1995-09-01T00:00:00.000Z');
    expect(at('', 'May 1, 1995')).toBe('1995-05-01T00:00:00.000Z');
    expect(at('Feb. 31, 2010', 'soon')).toBeNull();
  });

  it('is a page without a quote when the review has no paragraphs', () => {
    const bare = inside.replace(/(<div class="first-alphabet[^>]*>)[\s\S]*?<\/div>/, '$1</div>');
    expect(parseKirkusPage(bare)).toMatchObject({ quote: null, forAi: [] });
  });

  it.each([
    ['an empty page', ''],
    ['a page without book data', inside.replace('"Book"', '"WebPage"')],
    ['broken book data', inside.replace('"@type": "Book",', '')],
    ['data about another page', inside.replace(/"url": "[^"]+"/, '"url": "https://www.kirkusreviews.com/book-reviews/a/b/"')],
    ['a page without a review text', inside.replaceAll('book-content', 'other')],
    ['a page without a title', inside.replaceAll('article-title', 'other')],
  ])('gives nothing for %s', (_, html) => {
    expect(parseKirkusPage(html)).toBeNull();
  });

  it('does not cut a long title through a character', () => {
    const long = parseKirkusPage(inside.replace(">THE DICTATOR'S HANDBOOK</h1>", `>${'a'.repeat(299)}😀</h1>`))!;
    expect(long.title.split(':')[0]).toBe('a'.repeat(299));
  });

  it('keeps no HTML, NUL or lone surrogate', () => {
    const odd = inside.replace('The rules are few.', 'The &lt;rules&gt;\0 <script>bad()</script>are &#xD83D;few.');
    const text = JSON.stringify(parseKirkusPage(odd));
    expect(text).not.toMatch(/bad\(|\\u0000|\\ud83d|<em>|&amp;/);
  });
});
