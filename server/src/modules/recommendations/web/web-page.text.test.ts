import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';

import { WEB_TEXT_MAX_CHARS } from './web-lists.config';
import { PageComplexityError, pageText } from './web-page.text';

vi.mock('cheerio', async (importOriginal) => {
  const cheerio = await importOriginal<typeof import('cheerio')>();
  return { ...cheerio, load: vi.fn(cheerio.load) };
});

describe('pageText', () => {
  it('keeps the article and leaves scripts, menus and footers out', () => {
    const html = `<html><head><title>Best fantasy of 2026 | Example Reviews</title>
      <meta property="og:site_name" content="Example Reviews">
      <meta property="article:published_time" content="2026-12-01T09:00:00Z">
      <script>var secret = "token"</script><style>.x{}</style></head>
      <body><nav>Home Books Shop</nav><article><h1>Best fantasy of 2026</h1><ol><li>The Salt King<br>by Natasha Pulley</li><li>Green City Wars</li></ol></article>
      <aside>Sponsored: buy now</aside><footer>Copyright</footer></body></html>`;
    const text = pageText(html, 'https://www.example.com/best-fantasy');
    expect(text).toMatchObject({
      title: 'Best fantasy of 2026 | Example Reviews',
      siteName: 'Example Reviews',
      publishedAt: '2026-12-01T09:00:00.000Z',
      truncated: false,
    });
    expect(text.text).toBe('Best fantasy of 2026\nThe Salt King\nby Natasha Pulley\nGreen City Wars');
  });

  it('names the site by its host when it does not name itself, and ignores a date from the future', () => {
    const html = '<html><head><title>List</title><meta property="article:published_time" content="2999-01-01"></head><body><p>Text</p></body></html>';
    expect(pageText(html, 'https://www.books.example/list')).toMatchObject({ siteName: 'books.example', publishedAt: null });
  });

  it('dates a Collider list by when it came out, and any other page by its last change', () => {
    const html =
      '<html><head><meta property="article:published_time" content="2026-01-01"><meta property="article:modified_time" content="2026-09-01"></head><body><p>x</p></body></html>';
    expect(pageText(html, 'https://collider.com/a/').publishedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(pageText(html, 'https://a.example/').publishedAt).toBe('2026-09-01T00:00:00.000Z');
  });

  it('reads a date from JSON-LD', () => {
    const html =
      '<html><head><script type="application/ld+json">{"@type":"Article","datePublished":"2026-11-20"}</script></head><body><p>x</p></body></html>';
    expect(pageText(html, 'https://a.example/').publishedAt).toBe('2026-11-20T00:00:00.000Z');
  });

  it.each([
    ['deep nesting', '<div>'.repeat(5_000)],
    ['nested optional tags', '<ul><li>'.repeat(500)],
    ['unrelated closing tags', '<div></span>'.repeat(5_000)],
    ['HTML elements with stray closing slashes inside SVG', '<svg><foreignObject>' + '<div/>'.repeat(5_000)],
    ['nested tags following a bogus closing tag', "</ <a attr='>" + '<div>'.repeat(5_000)],
    ['nested tags after an ignored raw text tag', '<select><style></select>' + '<div>'.repeat(5_000)],
    ['unfinished markup', '<a'.repeat(100_000)],
    ['too many void elements', '<img>'.repeat(50_001)],
    ['too many implicit elements', '</p>'.repeat(50_001)],
    ['too many attributes on one tag', `<div ${Array.from({ length: 401 }, (_, index) => `a${index}=""`).join(' ')}>`],
    ['too many attributes across the page', `<img${' a=""'.repeat(400)}>`.repeat(126)],
  ])('rejects %s before parsing in under half a second', (_scenario, html) => {
    vi.mocked(load).mockClear();
    const started = performance.now();
    expect(() => pageText(html, 'https://a.example/')).toThrow(PageComplexityError);
    expect(performance.now() - started).toBeLessThan(500);
    expect(load).not.toHaveBeenCalled();
  });

  it('allows void tags, optional end tags and literal markup in comments and attributes', () => {
    const markup = '<div>'.repeat(500);
    const html = `<!-- ${markup} --!><article data-preview="${markup}" data-extra='${markup}' data-raw=${markup.replaceAll('>', '')}>
      ${'<img><br>'.repeat(500)}<ul>${'<li>Book'.repeat(500)}</ul><p>Last book</article>`;
    expect(pageText(html, 'https://a.example/').text).toContain('Book\nLast book');
  });

  it('allows consecutive list terms and table rows with omitted end tags', () => {
    const html = `<dl>${'<dt>Title<dd>Author'.repeat(500)}</dl><table>${'<tr><td>Title<th>Author'.repeat(500)}</table>`;
    expect(pageText(html, 'https://a.example/').text).toContain('Title');
  });

  it('cuts a very long page to the model budget', () => {
    const items = Array.from({ length: 5000 }, (_, index) => `<li>Book number ${index} by Author ${index}</li>`).join('');
    const text = pageText(`<html><body><ul>${items}</ul></body></html>`, 'https://a.example/');
    expect(text.truncated).toBe(true);
    expect(text.text.length).toBe(WEB_TEXT_MAX_CHARS);
  });
});

describe('script text', () => {
  it.each(['const comment = /^(?:<!--)?(.*?)/;', '<!-- older markup -->', '<!-- <scripture> text --> <script>'])(
    'reads the article after %s',
    (script) => {
      expect(pageText(`<script>${script}</script><article>Platform Decay</article>`, 'https://example.org/').text).toBe('Platform Decay');
    },
  );

  it.each(['<!-- <script> -->', '<!-- <ScRiPt\n src=x>'])('refuses a double-escaped script with %s before parsing', (script) => {
    vi.mocked(load).mockClear();
    expect(() => pageText(`<script>${script}</script>${'<div>'.repeat(500)}`, 'https://example.org/')).toThrow(PageComplexityError);
    expect(load).not.toHaveBeenCalled();
  });
});
