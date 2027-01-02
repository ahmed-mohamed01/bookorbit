import * as cheerio from 'cheerio';

import { extractReviewSummary } from './amazon-review-summary';
import { parseBookPage } from './amazon.scraper';

const disclaimer = '<div data-testid="ai-disclaimer"><span>AI Generated from the text of customer reviews</span></div>';
const block = (text: string) =>
  `<div data-testid="overall-summary" class="x"><!-- c --><span style="white-space: pre-line;"><!-- c -->${text}<!-- c --></span></div>`;
const summary = (html: string) => extractReviewSummary(cheerio.load(html));

describe('extractReviewSummary', () => {
  it('gives the summary as plain text, without comments, with entities decoded', () => {
    expect(summary(block('Readers find it&#x27;s a <b>lively</b> tale &amp; more.') + disclaimer)).toBe("Readers find it's a lively tale & more.");
  });

  it('collapses whitespace', () => {
    expect(summary(block('  Readers\n\n  like \t it.  ') + disclaimer)).toBe('Readers like it.');
  });

  it('separates words at a line break and leaves out script and style text', () => {
    const $ = cheerio.load(block('Readers<br>like<br/>it.<script>var a = 1;</script><style>.a{}</style>') + disclaimer);
    const before = $.html();
    expect(extractReviewSummary($)).toBe('Readers like it.');
    expect($.html()).toBe(before);
  });

  it('takes only the text of the span inside the summary block', () => {
    const html = '<div data-testid="overall-summary"><h3>A heading</h3><span>Readers like it.</span><a>More</a></div>';
    expect(summary(html + disclaimer)).toBe('Readers like it.');
  });

  it('caps at 1500 characters without splitting a surrogate pair', () => {
    expect(summary(block('a'.repeat(2_000)) + disclaimer)).toBe('a'.repeat(1_500));
    expect(summary(block(`${'a'.repeat(1_499)}\u{1F600}tail`) + disclaimer)).toBe('a'.repeat(1_499));
  });

  it('needs the AI disclaimer on the page', () => {
    expect(summary(block('Readers like it.'))).toBeUndefined();
  });

  it('gives nothing for a page without a summary or with an empty one', () => {
    expect(summary(disclaimer)).toBeUndefined();
    expect(summary(block('  ') + disclaimer)).toBeUndefined();
  });

  it('never throws', () => {
    expect(
      extractReviewSummary((() => {
        throw new Error('broken');
      }) as never),
    ).toBeUndefined();
  });

  it('is part of the parsed book page', () => {
    const html = `<span id="productTitle">Invented Title</span>${block('Readers like it.')}${disclaimer}`;
    expect(parseBookPage(html)).toMatchObject({ title: 'Invented Title', reviewSummary: 'Readers like it.' });
  });
});
