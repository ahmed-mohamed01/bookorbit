import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';

import type { AudibleReview, GuardianOpinion, OpinionSources } from '../opinions/opinion-sources';
import { aiReviews, NO_MORE_TEXT, usableHardcoverReview, usableReview, withMoreReviews, type ReaderReview } from './reader-reviews';

const LONG = 'A long and thoughtful opinion about the people, the place and the pace of this book.';

const audible = (id: string): AudibleReview => ({
  id,
  title: 't',
  body: LONG,
  ratings: { overall: 5, story: 5, performance: 5 },
  submittedAt: null,
});
const readers = (count: number, rating: number): ReaderReview[] =>
  Array.from({ length: count }, (_, i) => ({ id: String(i), text: `${LONG} ${i}`, rating, likes: 0 }));
const list = (count: number, prefix = 'a') => Array.from({ length: count }, (_, i) => audible(`${prefix}${i}`));
const sources = (helpful: number, critical = 0): OpinionSources => ({
  audible: { rating: null, helpful: list(helpful), critical: list(critical, 'c') },
  critics: [],
});
const critic = (source: 'guardian' | 'npr'): GuardianOpinion => ({
  excerpt: `${source} praises the setting.`,
  review: { source, title: 'Review', url: 'https://example.com/review', stars: null, publishedAt: '2026-12-01' },
});

/** LONG and an empty tag, `length` characters in all. */
const padded = (length: number) => `${LONG}<i title="${'p'.repeat(length - LONG.length - 16)}"></i>`;

describe('usableReview', () => {
  it('strips tags, decodes entities and collapses spaces', () => {
    expect(usableReview(`<b>Loved</b>  it &amp;\n more &lt;3 than &gt; most. ${LONG}`)).toBe(`Loved it & more <3 than > most. ${LONG}`);
  });
  it('keeps words apart at line breaks and paragraphs', () => {
    expect(usableReview(`<p>One</p><p>two<br>three<br />four</p>${LONG}`)).toBe(`One two three four ${LONG}`);
  });
  it('removes the text a spoiler tag hides', () => {
    expect(usableReview(`${LONG} <spoiler>Kal <b>dies</b></spoiler>Read it.`)).toBe(`${LONG} Read it.`);
    expect(usableReview(`${LONG} <span class="big spoiler">Kal <span>really</span> dies</span>Read it.`)).toBe(`${LONG} Read it.`);
    expect(usableReview(`${LONG} <span class='spoilerContainer'>Kal dies</span>Read it.`)).toBe(`${LONG} Read it.`);
  });
  it('removes a spoiler that runs across paragraphs', () => {
    expect(usableReview(`<p>${LONG}<spoiler>Kal</p><p>dies</spoiler> Read it.</p>`)).toBe(`${LONG} Read it.`);
  });
  it('drops the rest after a spoiler that is never closed', () => {
    expect(usableReview(`<p>${LONG}<spoiler>Kal</p><p>dies</p>`)).toBe(LONG);
  });
  it('removes the spoiler markup Goodreads serves', () => {
    const page = readFileSync(join(__dirname, '../providers/__fixtures__/goodreads-book-way-of-kings.html'), 'utf8');
    const state = (JSON.parse(load(page)('#__NEXT_DATA__').text()) as { props: { pageProps: { apolloState: Record<string, { text?: string }> } } })
      .props.pageProps.apolloState;
    const html = Object.values(state).find(({ text }) => text?.includes('class="spoiler"'))!.text!;
    const hidden = html.replace(/(<label[^>]*class="spoiler"[^>]*>)/, '$1Kal dies');
    expect(hidden).not.toBe(html);
    const text = usableReview(hidden)!;
    expect(text).not.toContain('Kal dies');
    expect(text).toContain('Several members achieved');
  });
  it('reads only the first 20,000 characters', () => {
    expect(usableReview(`${padded(19_990)}${'x'.repeat(30)}`)).toBe(`${LONG}${'x'.repeat(10)}`);
    expect(usableReview(`${padded(19_999)}😀`)).toBe(LONG);
  });
  it('drops NUL characters and lone surrogates, which the database cannot read back', () => {
    expect(usableReview(`${LONG} a\0b \uD83Dc \uDE00d 😀 end`)).toBe(`${LONG} ab c d 😀 end`);
    const decoded = usableReview(`${LONG} &#0;&#xD83D; end`)!;
    expect(decoded).not.toContain('\0');
    expect(decoded).not.toMatch(/\p{Surrogate}/u);
  });
  it('keeps at most 4,000 characters, never half of a pair', () => {
    expect(usableReview('x'.repeat(4_001))).toBe('x'.repeat(4_000));
    expect(usableReview(`${'x'.repeat(3_999)}😀`)).toBe('x'.repeat(3_999));
    expect(usableReview(`${'x'.repeat(3_998)}😀`)).toBe(`${'x'.repeat(3_998)}😀`);
  });
  it('keeps a spoiler hidden when it crosses the cut', () => {
    const start = padded(19_900);
    for (const [open, close] of [
      ['<spoiler>', '</spoiler>'],
      ['<label class="spoiler">', '</label>'],
      ['&lt;spoiler&gt;', '&lt;/spoiler&gt;'],
      ['(view spoiler)[', '(hide spoiler)]'],
    ]) {
      expect(usableReview(`${start}${open}${'Kal dies '.repeat(50)}${close} Read it.`)).toBe(LONG);
    }
  });
  it('removes spoilers written as text', () => {
    expect(usableReview(`${LONG} &lt;spoiler&gt;Kal <b>dies</b>&lt;/spoiler&gt; Read it.`)).toBe(`${LONG} Read it.`);
    expect(usableReview(`${LONG} &lt;Spoiler&gt;Kal &lt;spoiler&gt;really&lt;/spoiler&gt; dies&lt;/spoiler&gt; Read it.`)).toBe(`${LONG} Read it.`);
    expect(usableReview(`${LONG} (view spoiler)[Kal<br>dies (hide spoiler)] Read it.`)).toBe(`${LONG} Read it.`);
  });
  it('drops the rest after a written spoiler that is never closed', () => {
    expect(usableReview(`${LONG} &lt;spoiler&gt;Kal dies (hide spoiler)] Read it.`)).toBe(LONG);
    expect(usableReview(`${LONG} (view spoiler)[Kal dies &lt;/spoiler&gt; Read it.`)).toBe(LONG);
  });
  it('measures a review after its written spoilers are gone', () => {
    expect(usableReview(`Short. (view spoiler)[${LONG} (hide spoiler)]`)).toBeNull();
  });
  it('finds a spoiler class with no space before it', () => {
    expect(usableReview(`${LONG} <span id="a"class="spoiler">Kal dies</span>Read it.`)).toBe(`${LONG} Read it.`);
    expect(usableReview(`${LONG} <span id='a'class='spoiler'>Kal dies</span>Read it.`)).toBe(`${LONG} Read it.`);
  });
  it('hides a spoiler whose tag holds another opening bracket', () => {
    expect(usableReview(`${LONG} <spoiler <b>Kal dies</spoiler>Read it.`)).toBe(`${LONG} Read it.`);
  });
  it('wants 80 characters of plain text', () => {
    expect(usableReview(`<b>${'x'.repeat(79)}</b>`)).toBeNull();
    expect(usableReview(`<b>${'x'.repeat(80)}</b>`)).toBe('x'.repeat(80));
  });
});

describe('usableHardcoverReview', () => {
  it('keeps a short review that says something', () => {
    expect(usableHardcoverReview('<b>Loved it.</b>')).toBe('Loved it.');
    expect(usableHardcoverReview('4 stars, and a keeper.')).toBe('4 stars, and a keeper.');
  });
  it.each(['', '   ', '<p></p>', '10/10', '5!', '4 stars', '4.5 out of 5', 'Rating: 4/5'])('drops %j, which is only a rating', (html) => {
    expect(usableHardcoverReview(html)).toBeNull();
  });
  it.each(['★★★★☆', '❤️', '5 ⭐', '⭐⭐⭐⭐⭐'])('drops %j, which has no letters', (html) => {
    expect(usableHardcoverReview(html)).toBeNull();
  });
  it('cleans and hides spoilers as the long reviews are', () => {
    expect(usableHardcoverReview(' Nice. <spoiler>Kal dies</spoiler>Read it. ')).toBe('Nice. Read it.');
    expect(usableHardcoverReview('x'.repeat(4_001))).toBe('x'.repeat(4_000));
  });
  it('leaves the 80-character rule to Goodreads and the AI', () => {
    expect(usableReview('Loved it.')).toBeNull();
    expect(aiReviews([{ id: '1', text: 'Loved it.', rating: 5, likes: 0 }])).toEqual([]);
    expect(aiReviews([{ id: '2', text: 'x'.repeat(80), rating: 5, likes: 0 }])).toHaveLength(1);
  });
});

describe('withMoreReviews', () => {
  it('lets the sources take turns and keeps 15 a side', () => {
    const { helpful } = withMoreReviews(sources(10), { ...NO_MORE_TEXT, goodreads: readers(10, 5), hardcover: readers(10, 5) }).audible!;
    expect(helpful.map(({ id }) => id)).toEqual(Array.from({ length: 5 }, (_, i) => [`a${i}`, `goodreads:${i}`, `hardcover:${i}`]).flat());
    expect(helpful[1]).toMatchObject({ body: `${LONG} 0`, ratings: { overall: 5, story: null, performance: null } });
  });
  it('skips a source that has run out', () => {
    const { helpful } = withMoreReviews(sources(1), { ...NO_MORE_TEXT, goodreads: readers(3, 4), hardcover: readers(2, 4) }).audible!;
    expect(helpful.map(({ id }) => id)).toEqual(['a0', 'goodreads:0', 'hardcover:0', 'goodreads:1', 'hardcover:1', 'goodreads:2']);
  });
  it('puts a review below four stars with the critical ones', () => {
    const mixed = withMoreReviews(sources(0), { ...NO_MORE_TEXT, goodreads: [...readers(1, 3.5), { ...readers(1, 4)[0], id: 'four' }] }).audible!;
    expect(mixed.critical.map(({ id }) => id)).toEqual(['goodreads:0']);
    expect(mixed.helpful.map(({ id }) => id)).toEqual(['goodreads:four']);
  });
  it('cuts Audible to 15 a side only once another reader is added', () => {
    const more = { ...NO_MORE_TEXT, critics: [critic('npr')] };
    expect(withMoreReviews(sources(20, 20), more).audible).toEqual(sources(20, 20).audible);
    const cut = withMoreReviews(sources(20, 20), { ...more, hardcover: readers(1, 5) }).audible!;
    expect([cut.helpful.length, cut.critical.length]).toEqual([15, 15]);
  });
  it('adds the other critics after the Guardian and passes the saved time and version through', () => {
    const saved = { ...sources(1), critics: [critic('guardian')], savedAt: 5, version: 2 };
    const mixed = withMoreReviews(saved, { ...NO_MORE_TEXT, critics: [critic('npr')] });
    expect(mixed).toEqual({ ...saved, critics: [critic('guardian'), critic('npr')] });
  });
  it('does not change its input', () => {
    const input = { ...sources(10, 10), critics: [critic('guardian')] };
    const more = { ...NO_MORE_TEXT, critics: [critic('npr')], goodreads: readers(10, 5), hardcover: readers(10, 2) };
    const before = structuredClone({ input, more });
    withMoreReviews(input, more);
    expect({ input, more }).toEqual(before);
  });
  it('gives the extra reviews when nothing is saved from Audible', () => {
    const more = { ...NO_MORE_TEXT, goodreads: readers(1, 5) };
    for (const saved of [undefined, { audible: null, critics: [] }]) {
      const mixed = withMoreReviews(saved, more);
      expect(mixed.audible?.rating).toBeNull();
      expect(mixed.audible?.helpful.map(({ id }) => id)).toEqual(['goodreads:0']);
      expect(mixed.audible?.critical).toEqual([]);
    }
  });
});
