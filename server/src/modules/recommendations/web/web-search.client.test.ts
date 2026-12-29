import { describe, expect, it } from 'vitest';

import { readSearxng, searchFailing, WebSearchError } from './web-search.client';

describe('readSearxng', () => {
  it('keeps http and https results once each, without fragments', () => {
    const answer = readSearxng({
      results: [
        { url: 'https://example.com/best-fantasy#top', title: 'Best fantasy', engines: ['bing', 'brave'] },
        { url: 'https://example.com/best-fantasy', title: 'Again', engines: ['duckduckgo'] },
        { url: 'javascript:alert(1)', title: 'No' },
        { url: 'ftp://example.com/list', title: 'No' },
        { url: 'not a url', title: 'No' },
        { title: 'No url' },
      ],
      unresponsive_engines: [['google', 'timeout']],
    });
    expect(answer.results).toEqual([{ url: 'https://example.com/best-fantasy', title: 'Best fantasy' }]);
    expect(answer).toMatchObject({ failedEngines: 1, engines: 4 });
  });

  it('preserves only bounded string snippets', () => {
    const { results } = readSearxng({
      results: [
        { url: 'https://example.com/list', content: 'x'.repeat(800) },
        { url: 'https://example.com/other', content: { text: 'ignore' } },
      ],
    });
    expect(results[0].snippet).toHaveLength(500);
    expect(results[1]).not.toHaveProperty('snippet');
  });

  it('reads an empty list as no results', () => {
    expect(readSearxng({ results: [] })).toEqual({ results: [], failedEngines: 0, engines: 0 });
  });

  it.each([[null], [{}], [{ results: 'x' }], [[]]])('takes %j, which has no list of results, as a failed search', (body) => {
    expect(() => readSearxng(body)).toThrow(WebSearchError);
  });
});

describe('searchFailing', () => {
  it('is an outage when most engines failed, or none answered while some failed', () => {
    expect(searchFailing({ results: [{ url: 'https://a.example/', title: '' }], failedEngines: 3, engines: 4 })).toBe(true);
    expect(searchFailing({ results: [], failedEngines: 1, engines: 1 })).toBe(true);
  });

  it('is not an outage when a query simply found nothing', () => {
    expect(searchFailing({ results: [], failedEngines: 0, engines: 0 })).toBe(false);
    expect(searchFailing({ results: [{ url: 'https://a.example/', title: '' }], failedEngines: 1, engines: 4 })).toBe(false);
  });
});
