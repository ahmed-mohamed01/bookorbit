import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { QueuedFeelBook } from '../feel/feel.service';
import { workKey } from '../pipeline/work-identity';
import type { PageOutcome } from '../web/web-page.fetcher';
import { WebSearchError, type WebSearchAnswer } from '../web/web-search.client';
import {
  CRITIC_BOOKS_PER_WARM,
  CRITIC_PAGES_PER_DAY,
  CRITIC_SEARCH_SPACING_MS,
  CRITIC_SEARCHES_PER_DAY,
  CriticPagesService,
} from './critic-pages.service';
import type { CriticPage, CriticSite, CriticSiteConfig } from './critic-site';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Three books searched for one after another. */
const THREE_SEARCHES = 2 * CRITIC_SEARCH_SPACING_MS;
const START = new Date('2026-12-28T12:00:00Z');
const TODAY = '2026-12-28';

const page = (title: string, extra: Partial<CriticPage> = {}): CriticPage => ({
  title,
  authors: ['A. Writer'],
  isbns: [],
  verdict: 'positive',
  starred: true,
  label: 'GET IT',
  quote: 'A secret verdict.',
  quotes: [{ outlet: 'The Paper', text: 'Secret praise.' }],
  forAi: ['One secret sentence.', 'Another.'],
  publishedAt: '2020-01-02T00:00:00.000Z',
  ...extra,
});
const guesses = vi.fn<(title: string, site: CriticSite) => string[]>();
const config = (site: CriticSite): CriticSiteConfig => ({
  site,
  host: `${site}.test`,
  query: (title, author) => `${site} "${title}" ${author}`,
  guesses: (title) => guesses(title, site),
  isReviewUrl: ({ pathname }) => pathname.startsWith('/review/'),
  parse: (html) => JSON.parse(html) as CriticPage | null,
});
const book = (name: string, own = true): QueuedFeelBook => ({
  title: `Secret ${name}`,
  authors: ['A. Writer'],
  description: null,
  genres: [],
  audibleId: null,
  ...(own ? { own: true as const } : {}),
});
const opened = (name: string) => ({ title: `Secret ${name}`, author: 'A. Writer' });

describe('CriticPagesService', () => {
  const debug = vi.spyOn(Logger.prototype, 'debug');
  const warn = vi.spyOn(Logger.prototype, 'warn');

  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(START);
    guesses.mockReset().mockReturnValue([]);
    debug.mockReset().mockImplementation(() => undefined);
    warn.mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => vi.useRealTimers());

  async function setup(sites: CriticSite[] = ['kirkus'], on = true) {
    const cache = new MemoryDiscoverCache();
    const asked: { kind: 'search' | 'page'; site: string; name: string; at: number }[] = [];
    const named = (text: string) => /Secret (\w+)/.exec(decodeURIComponent(text))![1];
    const answerFor = (name: string, site: string): WebSearchAnswer => ({
      results: [{ url: `https://${site}.test/review/Secret%20${name}`, title: `Secret ${name}` }],
      failedEngines: 0,
      engines: 3,
    });
    const onSearch = vi.fn((name: string, site: string): WebSearchAnswer | Promise<WebSearchAnswer> => answerFor(name, site));
    const onPage = vi.fn((name: string, url: string): PageOutcome | Promise<PageOutcome> => ({
      kind: 'page',
      url,
      html: JSON.stringify(page(`Secret ${name}`)),
    }));
    const search = {
      search: vi.fn(async (_: string, query: string) => {
        const site = query.split(' ')[0];
        asked.push({ kind: 'search', site, name: named(query), at: Date.now() - START.getTime() });
        return onSearch(named(query), site);
      }),
    };
    const pages = {
      page: vi.fn((url: string) => {
        asked.push({ kind: 'page', site: new URL(url).hostname.split('.')[0], name: named(url), at: Date.now() - START.getTime() });
        return Promise.resolve(onPage(named(url), url));
      }),
    };
    await cache.set('web-lists', 'settings', 'v1', { enabled: false, searchUrl: 'http://search.test' });
    const create = () => new CriticPagesService(search as never, pages as never, cache as never, sites.map(config));
    const service = create();
    if (on) for (const site of sites) await service.setSwitch(site, true);
    const onSaved = vi.fn<(book: QueuedFeelBook) => Promise<void>>().mockResolvedValue(undefined);
    const waiting = async (site = 'kirkus') =>
      ((await cache.get<QueuedFeelBook[]>('feel', `critic-waiting-${site}`, 'next')) ?? []).map(({ title }) => named(title));
    const saved = (name: string, site = 'kirkus') => cache.get<{ status: string }>('feel', 'critic-page', `${site}:${workKey(book(name))}`);
    const names = (kind: 'search' | 'page') => asked.filter((request) => request.kind === kind).map(({ name }) => name);
    /** Resumes at a time and lets minutes pass, as the tick does. */
    const later = async (ms: number, critics = service) => {
      await vi.advanceTimersByTimeAsync(ms);
      critics.resume(onSaved);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { cache, asked, onSearch, onPage, search, pages, service, create, onSaved, waiting, saved, names, later, answerFor };
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const nothing: WebSearchAnswer = { results: [], failedEngines: 0, engines: 3 };

  describe('finding a page', () => {
    it('reads one page per book, five minutes between searches, and tells of own books only', async () => {
      const { service, asked, onSaved, waiting } = await setup();
      service.warm([book('One'), book('Two', false), book('One')], onSaved);
      expect(asked).toEqual([]);
      await pass(HOUR);
      expect(asked.map(({ kind, name, at }) => [kind, name, at])).toEqual([
        ['search', 'One', 0],
        ['page', 'One', 0],
        ['search', 'Two', 5 * MINUTE],
        ['page', 'Two', 5 * MINUTE],
      ]);
      expect(onSaved.mock.calls.map(([{ title }]) => title)).toEqual(['Secret One']);
      expect(await waiting()).toEqual([]);
    });

    it('never asks for a found page again, not even after a restart', async () => {
      const { service, create, asked, onSaved } = await setup();
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      await pass(400 * DAY);
      create().warm([book('One')], onSaved);
      await pass(HOUR);
      expect(asked).toHaveLength(2);
    });

    it('does not tell of an own book whose page has no text for the AI', async () => {
      const { service, onPage, onSaved, saved } = await setup();
      onPage.mockImplementation((name, url) => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`, { forAi: [] })) }));
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await saved('One')).toMatchObject({ status: 'found' });
      expect(onSaved).not.toHaveBeenCalled();
      expect(await service.withText([book('One')])).toEqual(new Map());
    });

    it('goes on when telling of a page fails', async () => {
      const { service, names, onSaved } = await setup();
      onSaved.mockRejectedValueOnce(new Error('queue is down'));
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(['One', 'Two']);
    });

    it('keeps two sites side by side, with five minutes between any two searches', async () => {
      const { service, asked, onSaved } = await setup(['kirkus', 'bookmarks']);
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      const searches = asked.filter(({ kind }) => kind === 'search');
      expect(searches.map(({ site }) => site)).toEqual(['kirkus', 'bookmarks', 'kirkus', 'bookmarks']);
      for (const [index, { at }] of searches.entries()) if (index) expect(at - searches[index - 1].at).toBeGreaterThanOrEqual(5 * MINUTE);
    });

    it('runs one fill a site at a time, and a running fill takes the books added', async () => {
      const { service, asked, onSaved } = await setup();
      service.warm([book('One')], onSaved);
      service.warm([book('Two')], onSaved);
      service.resume(onSaved);
      await pass(HOUR);
      const searches = asked.filter(({ kind }) => kind === 'search');
      expect(searches.map(({ name }) => name).sort()).toEqual(['One', 'Two']);
      expect(searches[1].at - searches[0].at).toBeGreaterThanOrEqual(MINUTE);
    });

    it('adds at most 200 books that still need a page', async () => {
      const { service, saved, onSaved, waiting } = await setup();
      service.warm([book('Done')], onSaved);
      await pass(HOUR);
      expect(await saved('Done')).toMatchObject({ status: 'found' });
      const books = Array.from({ length: CRITIC_BOOKS_PER_WARM + 5 }, (_, index) => book(`N${index}`));
      service.warm([book('Done'), ...books], onSaved);
      await pass(0);
      // The first has been read by now.
      expect(await waiting()).toEqual(books.slice(1, CRITIC_BOOKS_PER_WARM).map(({ title }) => title.split(' ')[1]));
    });
  });

  describe('not reviewed', () => {
    it.each<[string, string[], (test: Awaited<ReturnType<typeof setup>>) => void]>([
      ['a search with no result', [], ({ onSearch }) => onSearch.mockReturnValue(nothing)],
      ['only a plainly different book', [], ({ onSearch, answerFor }) => onSearch.mockReturnValue(answerFor('Other', 'kirkus'))],
      [
        'a page about another book of that title',
        ['One'],
        ({ onPage }) =>
          onPage.mockImplementation((name, url) => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`, { authors: ['B. Other'] })) })),
      ],
      ['a page that is gone', ['One'], ({ onPage }) => onPage.mockReturnValue({ kind: 'failed', reason: 'status 404' })],
    ])('saves %s for 90 days', async (_, read, arrange) => {
      const test = await setup();
      const { service, names, onSaved, saved, waiting } = test;
      arrange(test);
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(read);
      expect(await saved('One')).toEqual({ status: 'not reviewed', savedAt: START.getTime() });
      expect(await waiting()).toEqual([]);
      expect(await service.forBook(opened('One'))).toEqual([]);
      expect(onSaved).not.toHaveBeenCalled();

      await pass(89 * DAY);
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One']);
      await pass(DAY);
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One', 'One']);
    });
  });

  describe('failed pages', () => {
    it.each<[string, PageOutcome]>([
      ['a timeout', { kind: 'failed', reason: 'timeout' }],
      ['a server error', { kind: 'failed', reason: 'status 500' }],
      ['a skipped page', { kind: 'skipped', reason: 'size' }],
      ['an unreadable page', { kind: 'page', url: 'https://kirkus.test/review/x', html: 'null' }],
      ['a page the parser breaks on', { kind: 'page', url: 'https://kirkus.test/review/x', html: '<html>' }],
      ['a redirect to another site', { kind: 'page', url: 'https://elsewhere.test/review/x', html: JSON.stringify(page('Secret One')) }],
    ])('asks again after a day, without a build, for %s', async (_, outcome) => {
      const { service, names, onPage, onSaved, saved, later, waiting } = await setup();
      onPage.mockReturnValueOnce(outcome);
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await saved('One')).toMatchObject({ status: 'failed' });
      expect(await waiting()).toEqual(['One']);
      await later(DAY - MINUTE);
      expect(names('page')).toEqual(['One']);
      await later(MINUTE);
      expect(names('page')).toEqual(['One', 'One']);
      expect(await saved('One')).toMatchObject({ status: 'found' });
      expect(await waiting()).toEqual([]);
    });

    const many = ['A', 'B', 'C', 'D', 'E', 'F'];

    it('ends the UTC day at three unreadable pages in a row, with one warning', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation((_, url) => ({ kind: 'page', url, html: 'null' }));
      service.warm(
        many.map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=UnreadablePages'));
      await later(10 * HOUR);
      service.warm([book('G')], onSaved);
      await pass(MINUTE);
      expect(names('page')).toHaveLength(3);
      await later(HOUR);
      expect(names('page')).toHaveLength(4);
    });

    it('rests an hour at three other failures in a row', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
      service.warm(
        many.map((name) => book(name)),
        onSaved,
      );
      await pass(THREE_SEARCHES);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      await later(HOUR - 1);
      expect(names('page')).toHaveLength(3);
      await later(1);
      expect(names('page')).toHaveLength(4);
    });

    it('does not count failures that are not in a row', async () => {
      const { service, names, onPage, onSaved } = await setup();
      onPage.mockImplementation((name, url) =>
        name === 'C' ? { kind: 'page', url, html: JSON.stringify(page('Secret C')) } : { kind: 'failed', reason: 'timeout' },
      );
      service.warm(
        many.slice(0, 5).map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      expect(names('page')).toEqual(['A', 'B', 'C', 'D', 'E']);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('search outages', () => {
    it.each<[string, () => WebSearchAnswer | Promise<WebSearchAnswer>]>([
      ['a failed search', () => Promise.reject(new WebSearchError('search answered 500'))],
      ['no answer while engines failed', () => ({ results: [], failedEngines: 2, engines: 3 })],
    ])('saves nothing at %s and lets both sites rest for five minutes', async (_, answer) => {
      const { service, names, onSearch, onSaved, saved, later, asked } = await setup(['kirkus', 'bookmarks']);
      onSearch.mockImplementationOnce(answer);
      service.warm([book('One')], onSaved);
      await pass(5 * MINUTE - 1);
      expect(asked).toHaveLength(1);
      expect(await saved('One')).toBeUndefined();
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[discover\.critic_search\] \[fail\] site=kirkus /));
      await later(1);
      await pass(HOUR);
      expect(names('page')).toEqual(['One', 'One']);
    });

    it('tries the other books first afterwards, so one book cannot hold up the list', async () => {
      const { service, names, onSearch, onSaved, later } = await setup();
      onSearch.mockImplementation((name, site) =>
        name === 'Odd'
          ? { results: [], failedEngines: 1, engines: 3 }
          : { results: [{ url: `https://${site}.test/review/Secret%20${name}`, title: `Secret ${name}` }], failedEngines: 0, engines: 3 },
      );
      service.warm([book('Odd'), book('One')], onSaved);
      await pass(MINUTE);
      await later(4 * MINUTE);
      await pass(5 * MINUTE);
      expect(names('search')).toEqual(['Odd', 'One', 'Odd']);
    });

    it('starts with another book after each outage, even when a reader opens the one just tried', async () => {
      const { service, names, onSearch, onSaved, later, waiting } = await setup();
      onSearch.mockReturnValue({ results: [], failedEngines: 1, engines: 1 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(0);
      await later(5 * MINUTE);
      service.open(opened('Two'));
      await later(10 * MINUTE);
      await later(20 * MINUTE);
      expect(names('search')).toEqual(['One', 'Two', 'One', 'Two']);
      expect((await waiting()).sort()).toEqual(['One', 'Two']);
    });

    it('rests twice as long after each outage in a row, up to an hour, goes on by itself, and starts again after an answer', async () => {
      const { cache, service, asked, onSearch, onSaved, later, answerFor } = await setup();
      let down = true;
      onSearch.mockImplementation((name, site) => (down ? { results: [], failedEngines: 2, engines: 2 } : answerFor(name, site)));
      service.warm([book('A'), book('B'), book('C')], onSaved);
      await pass(0);
      const minutes = async (count: number) => {
        for (let minute = 0; minute < count; minute++) await later(MINUTE);
      };
      const searches = () => asked.filter(({ kind }) => kind === 'search').map(({ at }) => at / MINUTE);
      await minutes(200);
      expect(searches()).toEqual([0, 5, 15, 35, 75, 135, 195]);
      expect(warn.mock.calls.map(([line]) => /rest for (\d+) minutes$/.exec(String(line))?.[1])).toEqual(['5', '10', '20', '40', '60', '60', '60']);
      down = false;
      await minutes(61);
      down = true;
      await minutes(11);
      expect(searches().slice(7)).toEqual([255, 260, 265, 270]);
      expect(warn.mock.calls.slice(7).map(([line]) => /rest for (\d+) minutes$/.exec(String(line))?.[1])).toEqual(['5', '10']);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({ pausedUntil: 0, pauses: 0 });
      expect((await service.switches()).kirkus).toBe(true);
    });

    it('keeps the search words out of its log line', async () => {
      const { service, onSearch, onSaved } = await setup();
      onSearch.mockRejectedValueOnce(new SyntaxError('Unexpected token in "Secret One"'));
      service.warm([book('One')], onSaved);
      await pass(MINUTE);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=SyntaxError'));
      expect(warn.mock.calls.join()).not.toMatch(/secret/i);
    });
  });

  describe('answers with failed engines or other sites', () => {
    const other = { url: 'https://kirkus.test/review/other', title: 'Another Book', snippet: 'by B. Other' };
    const list = { url: 'https://www.kirkus.test/lists/', title: 'Lists' };
    const junk = { url: 'https://dictionary.example/the', title: 'THE definition' };
    const own = { url: 'https://kirkus.test/review/Secret%20One', title: 'Secret One' };

    it.each<[string, WebSearchAnswer]>([
      ['three of five engines failed', { results: [junk, other, own], failedEngines: 3, engines: 5 }],
      ['all engines but one failed', { results: [own], failedEngines: 9, engines: 10 }],
    ])("uses the book's page when %s", async (_, answer) => {
      const { service, onSearch, onSaved, saved } = await setup();
      onSearch.mockReturnValue(answer);
      service.warm([book('One')], onSaved);
      await pass(MINUTE);
      expect(await saved('One')).toMatchObject({ status: 'found' });
      expect(warn).not.toHaveBeenCalled();
    });

    it.each<[string, WebSearchAnswer]>([
      ['another review of the site', { results: [junk, other], failedEngines: 3, engines: 5 }],
      ['another page of the site', { results: [junk, list], failedEngines: 3, engines: 5 }],
    ])('says not reviewed when %s came back, however many engines failed', async (_, answer) => {
      const { service, onSearch, onSaved, saved, waiting } = await setup();
      onSearch.mockReturnValue(answer);
      service.warm([book('One')], onSaved);
      await pass(MINUTE);
      expect(await saved('One')).toMatchObject({ status: 'not reviewed' });
      expect(await waiting()).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('takes only other sites from few engines as an outage when most failed', async () => {
      const { service, names, onSearch, onSaved, saved, later } = await setup();
      onSearch.mockReturnValueOnce({ results: [junk], failedEngines: 3, engines: 5 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(5 * MINUTE - 1);
      expect(names('search')).toEqual(['One']);
      expect(await saved('One')).toBeUndefined();
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.critic_search] [fail] site=kirkus '));
      await later(1);
      await pass(5 * MINUTE);
      expect(names('page')).toEqual(['Two', 'One']);
    });

    it.each([
      ['no engine failed', 0, 1],
      ['half of them failed', 1, 2],
    ])('is unsure at only other sites when %s: goes on, and tries the book again after 7 days', async (_, failedEngines, engines) => {
      const { service, names, onSearch, onSaved, saved, waiting, later, answerFor } = await setup();
      onSearch.mockReturnValueOnce({ results: [junk], failedEngines, engines });
      onSearch.mockImplementation(answerFor);
      service.warm([book('One'), book('Two')], onSaved);
      await pass(5 * MINUTE);
      expect(names('search')).toEqual(['One', 'Two']);
      expect(names('page')).toEqual(['Two']);
      expect(await saved('One')).toEqual({ status: 'unsure', savedAt: START.getTime() });
      expect(await waiting()).toEqual(['One']);
      expect(await service.forBook(opened('One'))).toEqual([]);
      expect(warn).not.toHaveBeenCalled();

      await later(7 * DAY - 5 * MINUTE - 1);
      expect(names('search')).toHaveLength(2);
      await later(1);
      expect(names('page')).toEqual(['Two', 'One']);
      expect(await saved('One')).toMatchObject({ status: 'found' });
    });
  });

  describe('daily limits', () => {
    it('stops at the page cap and goes on the next UTC day with no build', async () => {
      const { cache, service, names, onSaved, later, waiting } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: CRITIC_PAGES_PER_DAY - 1, searches: 0 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One']);
      expect(await cache.get('feel', 'critic-days', `kirkus:${TODAY}`)).toEqual({ pages: CRITIC_PAGES_PER_DAY, searches: 1 });
      expect(await waiting()).toEqual(['Two']);
      await later(11 * HOUR - 1);
      expect(names('search')).toEqual(['One']);
      await later(1);
      expect(names('page')).toEqual(['One', 'Two']);
    });

    it('stops at the search cap', async () => {
      const { cache, service, names, onSearch, onSaved } = await setup();
      onSearch.mockReturnValue(nothing);
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: 0, searches: CRITIC_SEARCHES_PER_DAY - 1 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One']);
    });

    it('goes on from the saved list after a restart', async () => {
      const { cache, service, create, names, onSaved, later } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: CRITIC_PAGES_PER_DAY, searches: 0 });
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual([]);
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: 0, searches: 0 });
      await later(0, create());
      expect(names('page')).toEqual(['One']);
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  describe('refusals', () => {
    const refused: PageOutcome = { kind: 'refused', reason: 'status', status: 403 };

    it.each<PageOutcome>([refused, { kind: 'refused', reason: 'robots' }])(
      'pauses only that site for a day, also after a restart: %o',
      async (outcome) => {
        const { service, create, names, asked, onPage, onSaved, saved, later } = await setup(['kirkus', 'bookmarks']);
        onPage.mockImplementation((name, url) =>
          url.includes('kirkus') ? outcome : { kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) },
        );
        service.warm([book('One'), book('Two')], onSaved);
        await pass(HOUR);
        expect(asked.filter(({ kind, site }) => kind === 'page' && site === 'kirkus')).toHaveLength(1);
        expect(asked.filter(({ kind, site }) => kind === 'page' && site === 'bookmarks')).toHaveLength(2);
        expect(await saved('One')).toBeUndefined();
        const before = asked.length;
        await later(22 * HOUR, create());
        expect(asked).toHaveLength(before);
        await later(HOUR + MINUTE);
        expect(names('search').length).toBeGreaterThan(before / 2);
      },
    );

    it('forgets earlier pauses once a page is read', async () => {
      const { cache, service, onPage, onSaved, later } = await setup();
      onPage.mockReturnValueOnce(refused);
      service.warm([book('One'), book('Two')], onSaved);
      await pass(0);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({
        pausedUntil: START.getTime() + DAY,
        pauses: 1,
        badDays: 1,
        lastBadDay: TODAY,
      });
      await later(DAY);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({ pausedUntil: 0, pauses: 0 });
    });

    it('turns the site off at the third pause in a row, keeps what it showed, and stays off until an admin turns it on', async () => {
      const { cache, service, create, asked, onPage, onSaved, later } = await setup();
      service.warm([book('Zero')], onSaved);
      await pass(5 * MINUTE);
      onPage.mockReturnValue(refused);
      service.warm([book('One')], onSaved);
      await pass(0);
      await later(DAY);
      expect((await service.switches()).kirkus).toBe(true);
      await later(DAY);
      expect(await service.switches()).toEqual({ kirkus: false, bookmarks: false, offReason: { kirkus: 'blocked' } });
      expect(await service.forBook(opened('Zero'))).toHaveLength(1);

      const before = asked.length;
      await later(3 * DAY, create());
      await later(3 * DAY);
      expect(asked).toHaveLength(before);

      onPage.mockImplementation((name, url) => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) }));
      await service.setSwitch('kirkus', true);
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: {} });
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({ pausedUntil: 0, pauses: 0 });
      await later(0);
      expect(asked).toHaveLength(before + 2);
    });

    it('keeps the pause when a site that is on is saved as on again', async () => {
      const { service, asked, onPage, onSaved, later } = await setup();
      onPage.mockReturnValueOnce(refused);
      service.warm([book('One')], onSaved);
      await pass(MINUTE);
      await service.setSwitch('kirkus', true);
      await later(HOUR);
      expect(asked).toHaveLength(2);
    });
  });

  describe('switched off', () => {
    it('asks for nothing while the switch is off, checks once an hour, and goes on once it is on', async () => {
      const { cache, service, asked, onSaved, later } = await setup(['kirkus'], false);
      const get = vi.spyOn(cache, 'get');
      service.warm([book('One')], onSaved);
      await pass(0);
      const checks = () => get.mock.calls.filter(([, domain]) => domain === 'critic-settings').length;
      const first = checks();
      for (let minute = 0; minute < 59; minute++) await later(MINUTE);
      expect(checks()).toBe(first);
      await later(MINUTE);
      expect(checks()).toBe(first + 1);
      expect(asked).toEqual([]);
      await service.setSwitch('kirkus', true);
      await later(0);
      expect(asked).toHaveLength(2);
    });

    it('asks for nothing without a search server', async () => {
      const { cache, service, asked, onSaved, later } = await setup();
      await cache.set('web-lists', 'settings', 'v1', { enabled: true, searchUrl: null });
      service.warm([book('One')], onSaved);
      await pass(0);
      await later(2 * HOUR);
      expect(asked).toEqual([]);
    });

    it('stops a running fill, also between a search and its page', async () => {
      const { service, names, onSearch, onSaved, answerFor } = await setup();
      onSearch.mockImplementation(async (name, site) => {
        if (name === 'Two') await service.setSwitch('kirkus', false);
        return answerFor(name, site);
      });
      service.warm([book('One'), book('Two'), book('Three')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One', 'Two']);
      expect(names('page')).toEqual(['One']);
    });
  });

  describe('an opened book', () => {
    it('goes first in a running fill, and tells nobody', async () => {
      const { service, names, onSaved } = await setup();
      service.warm([book('One'), book('Two')], onSaved);
      await pass(1_000);
      service.open(opened('Three'));
      await pass(HOUR);
      expect(names('page')).toEqual(['One', 'Three', 'Two']);
      expect(onSaved.mock.calls.map(([{ title }]) => title)).toEqual(['Secret One', 'Secret Two']);
    });

    it('starts a fill when none runs', async () => {
      const { service, names, onSaved } = await setup();
      service.open(opened('One'));
      await pass(0);
      expect(names('page')).toEqual(['One']);
      expect(onSaved).not.toHaveBeenCalled();
    });

    it("stays the reader's own when it waited as one", async () => {
      const { service, names, onSaved } = await setup();
      service.warm([book('One'), book('Two'), book('Three')], onSaved);
      await pass(1_000);
      service.open(opened('Three'));
      await pass(HOUR);
      expect(names('page')).toEqual(['One', 'Three', 'Two']);
      expect(onSaved).toHaveBeenCalledTimes(3);
    });

    it('is not kept while the site is off', async () => {
      const { service, waiting } = await setup(['kirkus'], false);
      service.open(opened('One'));
      await pass(0);
      expect(await waiting()).toEqual([]);
    });
  });

  describe('saved pages', () => {
    it('gives one opinion per site, with what the AI may read', async () => {
      const { service, onPage, onSaved } = await setup(['kirkus', 'bookmarks']);
      const quotes = [
        { outlet: 'The Paper', text: 'Secret praise.' },
        { outlet: 'The Post', text: 'Too long.' },
      ];
      onPage.mockImplementation((name, url) => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`, { quotes })) }));
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      const [kirkus, bookmarks, ...more] = await service.forBook(opened('One'));
      expect(more).toEqual([]);
      expect(kirkus).toEqual({
        review: {
          source: 'kirkus',
          title: 'Secret One',
          url: 'https://kirkus.test/review/Secret%20One',
          byline: null,
          stars: null,
          publishedAt: '2020-01-02T00:00:00.000Z',
          excerpt: 'A secret verdict.',
          tone: 'positive',
          starred: true,
        },
        excerpt: 'One secret sentence.\nAnother.',
      });
      expect(bookmarks).toMatchObject({ review: { source: 'bookmarks' }, excerpt: 'The Paper: Secret praise.\nThe Post: Too long.' });
      expect(await service.withText([book('One'), book('Two')])).toEqual(new Map([[workKey(book('One')), ['kirkus', 'bookmarks']]]));

      await service.setSwitch('kirkus', false);
      expect((await service.forBook(opened('One'))).map(({ review }) => review.source)).toEqual(['bookmarks']);
      expect(await service.withText([book('One')])).toEqual(new Map([[workKey(book('One')), ['bookmarks']]]));
    });

    it('gives nothing and warns without a title when the store fails', async () => {
      const { cache, service } = await setup();
      vi.spyOn(cache, 'getMany').mockRejectedValue(new Error('Failed query, params: Secret One'));
      expect(await service.forBook(opened('One'))).toEqual([]);
      expect(await service.withText([book('One')])).toEqual(new Map());
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls.join()).not.toMatch(/secret/i);
    });
  });

  describe('fixes after review', () => {
    const timeout: PageOutcome = { kind: 'failed', reason: 'timeout' };

    it('sends no search for a site turned off while it waits its turn, and calls that no outage', async () => {
      const { cache, service, asked, onSaved, later } = await setup(['kirkus', 'bookmarks']);
      service.warm([book('One')], onSaved);
      await pass(10_000);
      await service.setSwitch('bookmarks', false);
      await pass(HOUR);
      expect(asked.map(({ site }) => site)).toEqual(['kirkus', 'kirkus']);
      expect(await cache.get('feel', 'critic-days', `bookmarks:${TODAY}`)).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      await service.setSwitch('bookmarks', true);
      await later(0);
      expect(asked.filter(({ site }) => site === 'bookmarks')).toHaveLength(2);
    });

    it('asks for books never tried before those that failed, whatever order a build gives', async () => {
      const { service, onPage, onSaved, saved, later } = await setup();
      const bad = ['A', 'B', 'C'];
      const good = Array.from({ length: 40 }, (_, index) => `G${index}`);
      onPage.mockImplementation((name, url) => ({
        kind: 'page',
        url,
        html: bad.includes(name) ? 'null' : JSON.stringify(page(`Secret ${name}`)),
      }));
      const books = [...bad, ...good].map((name) => book(name));
      for (let hour = 0; hour < 4 * 24; hour++) {
        if (hour % 24 === 0) service.warm(books, onSaved);
        await later(HOUR);
      }
      const statuses = await Promise.all(good.map(async (name) => (await saved(name))?.status));
      expect(statuses.filter((status) => status === 'found')).toHaveLength(40);
    });

    it('lets a failed book have its turn after an untried one that ends every fill', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation((name) => (name === 'Failed' ? timeout : { kind: 'refused', reason: 'robots', unread: true }));
      service.warm([book('Failed')], onSaved);
      await pass(5 * MINUTE);
      service.warm([book('Untried')], onSaved);
      await pass(0);
      for (let day = 0; day < 3; day++) {
        await later(DAY + MINUTE);
        await pass(5 * MINUTE);
      }
      expect(names('page')).toEqual(['Failed', 'Untried', 'Failed', 'Untried', 'Failed', 'Untried', 'Failed', 'Untried']);
    });

    it('asks first for the failed book tried longest ago', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation((name, url) => (name === 'D' ? timeout : { kind: 'page', url, html: 'null' }));
      service.warm([book('D')], onSaved);
      await pass(MINUTE);
      service.warm(
        ['A', 'B', 'C'].map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      await later(2 * DAY);
      expect(names('page')).toEqual(['D', 'A', 'B', 'C', 'D']);
    });

    it.each<[string, PageOutcome]>([
      ['failures', timeout],
      ['unreadable pages', { kind: 'page', url: 'https://kirkus.test/review/x', html: 'null' }],
    ])('starts counting %s anew with each fill', async (_, outcome) => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation((name, url) => (name === 'D' ? { kind: 'page', url, html: JSON.stringify(page('Secret D')) } : outcome));
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: CRITIC_PAGES_PER_DAY - 2, searches: 0 });
      service.warm(
        ['A', 'B', 'C', 'D'].map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      expect(names('page')).toEqual(['A', 'B']);
      await later(11 * HOUR);
      await pass(THREE_SEARCHES);
      expect(names('page')).toEqual(['A', 'B', 'C', 'D']);
    });

    it('pauses a day but never turns a site off when robots.txt could not be reached', async () => {
      const outcome: PageOutcome = { kind: 'refused', reason: 'robots', unread: true };
      const { cache, service, asked, onPage, onSaved, later } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 2 });
      onPage.mockReturnValue(outcome);
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({ pausedUntil: START.getTime() + DAY, pauses: 2 });
      await later(DAY - 1);
      expect(asked).toHaveLength(2);
      await later(1);
      await later(DAY);
      expect(asked).toHaveLength(6);
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: {} });
    });

    it('charges a book asked for around midnight to one day', async () => {
      vi.setSystemTime(new Date('2026-12-28T23:59:50Z'));
      const { cache, service, onSearch, onSaved, answerFor } = await setup();
      onSearch.mockImplementation(async (name, site) => {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return answerFor(name, site);
      });
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(await cache.get('feel', 'critic-days', `kirkus:${TODAY}`)).toEqual({ pages: 1, searches: 1 });
      expect(await cache.get('feel', 'critic-days', 'kirkus:2026-12-29')).toBeUndefined();
    });

    it('counts a refusal onto what is saved by then, not onto what was there before the page', async () => {
      const { cache, service, onPage, onSaved } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 2 });
      onPage.mockImplementation(async () => {
        await service.setSwitch('kirkus', false);
        await service.setSwitch('kirkus', true);
        return { kind: 'refused', reason: 'status', status: 403 };
      });
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pauses: 1 });
      expect((await service.switches()).kirkus).toBe(true);
    });

    it('goes on once a site is on, also when a check came just before that was saved', async () => {
      const { cache, service, asked, onSaved, later } = await setup(['kirkus'], false);
      service.warm([book('One')], onSaved);
      await pass(0);
      const saving = Promise.withResolvers<void>();
      const set = cache.set.bind(cache);
      vi.spyOn(cache, 'set').mockImplementation(async (kind, domain, key, value) => {
        if (domain === 'critic-settings') await saving.promise;
        return set(kind, domain, key, value);
      });
      const change = service.setSwitch('kirkus', true);
      await later(0);
      saving.resolve();
      await change;
      await later(0);
      expect(asked).toHaveLength(2);
    });

    it('judges the page by what the search result showed', async () => {
      const { service, names, onSearch, onPage, onSaved, saved } = await setup();
      const at = (title: string, snippet: string, slug = 'Secret%20One') => ({ url: `https://kirkus.test/review/${slug}`, title, snippet });
      const answers = [
        [at('Secret One', 'A. Writer: The Sub.')],
        [at('Secret Two', 'A. Writer: a story.', 'Secret%20Two')],
        [at('Secret Three', 'A. Writer', 'Secret%20Three'), at('Secret Three: Again', 'A. Writer', 'other')],
      ];
      onSearch.mockImplementation(() => ({ results: answers.shift()!, failedEngines: 0, engines: 3 }));
      onPage.mockImplementation((name, url) => ({
        kind: 'page',
        url,
        html: JSON.stringify(page(name === 'Three' ? 'Secret Three: Again' : `Secret ${name}`)),
      }));
      service.warm([book('One: The Sub'), book('Two: The Sub'), book('Three')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(['One', 'Three']);
      expect(await saved('One: The Sub')).toMatchObject({ status: 'found' });
      expect(await saved('Two: The Sub')).toMatchObject({ status: 'not reviewed' });
      expect(await saved('Three')).toMatchObject({ status: 'not reviewed' });
    });
  });

  describe('days without a readable page', () => {
    const at = (url: string) => ({ kind: 'page' as const, url });
    const good = (name: string, url: string): PageOutcome => ({ ...at(url), html: JSON.stringify(page(`Secret ${name}`)) });
    const unreadable = (_: string, url: string): PageOutcome => ({ ...at(url), html: 'null' });
    const failed = (reason: string) => (): PageOutcome => ({ kind: 'failed', reason });
    const many = Array.from({ length: 60 }, (_, index) => book(`N${index}`));
    const state = (cache: MemoryDiscoverCache) => cache.get<{ badDays?: number }>('feel', 'critic-state', 'kirkus');
    /** To noon of the next day, with a tick every hour. */
    const nextDay = async (later: (ms: number) => Promise<void>) => {
      for (let hour = 0; hour < 24; hour++) await later(HOUR);
    };

    it.each<[string, (name: string, url: string) => PageOutcome]>([
      ['a 503', () => ({ kind: 'refused', reason: 'status', status: 503 })],
      ['a robots.txt that answers 503', () => ({ kind: 'refused', reason: 'robots', unread: true, status: 503 })],
      ['pages it cannot read', unreadable],
      ['a 500', failed('status 500')],
      ['a redirect to another page', (name) => good(name, 'https://kirkus.test/login')],
      ['too many redirects', () => ({ kind: 'skipped', reason: 'redirects' })],
    ])('turns the site off on the third day of %s, keeps what it showed, and starts at zero when turned on', async (_, outcome) => {
      const { cache, service, asked, onPage, onSaved, later } = await setup();
      service.warm([book('Zero')], onSaved);
      await pass(MINUTE);
      onPage.mockImplementation(outcome);
      service.warm(many, onSaved);
      await pass(3 * CRITIC_SEARCH_SPACING_MS);
      await nextDay(later);
      expect(await service.switches()).toMatchObject({ kirkus: true, offReason: {} });
      expect((await state(cache))?.badDays).toBe(2);
      await nextDay(later);
      expect(await service.switches()).toEqual({ kirkus: false, bookmarks: false, offReason: { kirkus: 'failing' } });
      expect(await service.forBook(opened('Zero'))).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^\[discover\.critic_block\] \[fail\] site=kirkus durationMs=\d+ .*off=true errorClass=\w+ error="/),
      );
      const before = asked.length;
      await nextDay(later);
      expect(asked).toHaveLength(before);
      await service.setSwitch('kirkus', true);
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: {} });
      expect(await state(cache)).toEqual({ pausedUntil: 0, pauses: 0 });
    });

    it.each(['timeout', 'TypeError'])('does not count a day on which nothing answered: %s', async (reason) => {
      const { cache, service, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(unreadable);
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      onPage.mockImplementation(failed(reason));
      for (let day = 0; day < 4; day++) await nextDay(later);
      expect((await service.switches()).kirkus).toBe(true);
      expect((await state(cache))?.badDays).toBe(1);
    });

    it('does not count a rest to which our own network added a failure', async () => {
      const { cache, service, onPage, onSaved } = await setup();
      onPage.mockImplementation((name) => ({ kind: 'failed', reason: name === 'N1' ? 'timeout' : 'status 500' }));
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      expect((await state(cache))?.badDays).toBeUndefined();
    });

    it('neither counts nor forgets on days when no page was asked for', async () => {
      const { cache, service, onSearch, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(unreadable);
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      onSearch.mockReturnValue({ results: [], failedEngines: 3, engines: 3 });
      await nextDay(later);
      await nextDay(later);
      expect((await state(cache))?.badDays).toBe(1);
    });

    it('starts again after one good page, and does not count a fill that read one', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(unreadable);
      service.warm(many, onSaved);
      await pass(3 * CRITIC_SEARCH_SPACING_MS);
      await nextDay(later);
      expect((await state(cache))?.badDays).toBe(2);
      const read = names('page').length;
      onPage.mockImplementation((name, url) => (names('page').length === read + 1 ? good(name, url) : unreadable(name, url)));
      await nextDay(later);
      expect(names('page').length).toBe(read + 4);
      expect(await state(cache)).toEqual({ pausedUntil: 0, pauses: 0 });
      expect((await service.switches()).kirkus).toBe(true);
    });

    it('calls a third refusal a block, not failing', async () => {
      const { service, onPage, onSaved, later } = await setup();
      onPage.mockReturnValue({ kind: 'refused', reason: 'status', status: 403 });
      service.warm(many, onSaved);
      await pass(0);
      for (let day = 0; day < 2; day++) await later(DAY);
      expect((await service.switches()).offReason).toEqual({ kirkus: 'blocked' });
    });

    it('rests an hour once a UTC day, then until the next, also after a restart', async () => {
      const { service, create, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(failed('timeout'));
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      expect(names('page')).toHaveLength(3);
      const restarted = create();
      await later(HOUR, restarted);
      await pass(THREE_SEARCHES);
      expect(names('page')).toHaveLength(6);
      for (let hour = 0; hour < 10; hour++) await later(HOUR, restarted);
      expect(names('page')).toHaveLength(6);
      await later(HOUR, restarted);
      await pass(THREE_SEARCHES);
      expect(names('page')).toHaveLength(9);
    });

    it('says how long a refusal took and what it was', async () => {
      const { service, onPage, onSaved } = await setup();
      onPage.mockReturnValue({ kind: 'refused', reason: 'status', status: 403 });
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(
          /^\[discover\.critic_block\] \[fail\] site=kirkus durationMs=\d+ pauses=1 off=false errorClass=SiteRefused error="status 403" - /,
        ),
      );
    });
  });

  describe('likely addresses', () => {
    const address = (title: string, site: CriticSite = 'kirkus', n = 1) => `https://${site}.test/review/guess-${n}/${encodeURIComponent(title)}`;
    const good = (name: string, url: string, extra: Partial<CriticPage> = {}): PageOutcome => ({
      kind: 'page',
      url,
      html: JSON.stringify(page(`Secret ${name}`, extra)),
    });
    const gone: PageOutcome = { kind: 'failed', reason: 'status 404' };
    const isGuess = (url: string) => url.includes('/guess-');
    const days = (cache: MemoryDiscoverCache) => cache.get('feel', 'critic-days', `kirkus:${TODAY}`);
    const guessed = (pages: { page: { mock: { calls: [string][] } } }) => pages.page.mock.calls.map(([url]) => url).filter(isGuess);

    beforeEach(() => guesses.mockImplementation((title, site) => [address(title, site)]));

    it('are read before any search, and counted as pages', async () => {
      const { cache, service, asked, onSaved, saved } = await setup();
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(asked.map(({ kind, name, at }) => [kind, name, at])).toEqual([
        ['page', 'One', 0],
        ['page', 'Two', MINUTE],
      ]);
      expect(await saved('One')).toMatchObject({ status: 'found', url: address('Secret One') });
      expect(await days(cache)).toEqual({ pages: 2, searches: 0 });
      expect(onSaved).toHaveBeenCalledTimes(2);
      expect(debug).toHaveBeenLastCalledWith(expect.stringContaining(' asked=0 guessed=2 guessHits=2 found=2 '));
    });

    it('tries the second when the first is gone', async () => {
      guesses.mockImplementation((title, site) => [address(title, site), address(title, site, 2)]);
      const { service, asked, onPage, onSaved, saved } = await setup();
      onPage.mockImplementationOnce(() => gone);
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(asked.map(({ kind, at }) => [kind, at])).toEqual([
        ['page', 0],
        ['page', MINUTE],
      ]);
      expect(await saved('One')).toMatchObject({ status: 'found', url: address('Secret One', 'kirkus', 2) });
    });

    const elsewhere = (name: string, url: string): PageOutcome => good(name, url);
    it.each<[string, (name: string, url: string) => PageOutcome]>([
      ['a missing page', () => gone],
      ['a page that is gone for good', () => ({ kind: 'failed', reason: 'status 410' })],
      ['another page of the site', (name) => elsewhere(name, 'https://kirkus.test/')],
      ['another review of the site', (name) => elsewhere(name, 'https://kirkus.test/review/other')],
      ['another site', (name) => elsewhere(name, 'https://elsewhere.test/review/x')],
      ['too many redirects', () => ({ kind: 'skipped', reason: 'redirects' })],
      ['something that is no page', () => ({ kind: 'skipped', reason: 'type' })],
      ['a page it cannot read', (_, url) => ({ kind: 'page', url, html: 'null' })],
      ['a page the parser breaks on', (_, url) => ({ kind: 'page', url, html: '<html>' })],
      ["another author's book of that name", (name, url) => good(name, url, { authors: ['B. Other'] })],
    ])('that lead to %s only mean the search is needed', async (_, outcome) => {
      const { cache, service, names, onPage, onSaved, saved } = await setup();
      onPage.mockImplementation((name, url) => (isGuess(url) ? outcome(name, url) : good(name, url)));
      const books = ['A', 'B', 'C', 'D'];
      service.warm(
        books.map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      expect(names('search')).toEqual(books);
      for (const name of books) expect(await saved(name)).toMatchObject({ status: 'found', url: `https://kirkus.test/review/Secret%20${name}` });
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toEqual({ pausedUntil: 0, pauses: 0 });
      expect(warn).not.toHaveBeenCalled();
    });

    it('are asked once, whatever comes after: an outage, a restart, an unsure search or 90 days', async () => {
      const { service, create, pages, names, onSearch, onPage, onSaved, saved, later } = await setup();
      onPage.mockReturnValue(gone);
      onSearch.mockReturnValueOnce({ results: [], failedEngines: 1, engines: 1 });
      onSearch.mockReturnValueOnce({ results: [{ url: 'https://other.test/', title: 'Other' }], failedEngines: 0, engines: 1 });
      onSearch.mockReturnValue(nothing);
      service.warm([book('One')], onSaved);
      await pass(MINUTE);
      const restarted = create();
      await later(HOUR, restarted);
      expect(await saved('One')).toMatchObject({ status: 'unsure' });
      await later(8 * DAY, restarted);
      expect(await saved('One')).toMatchObject({ status: 'not reviewed' });
      await pass(91 * DAY);
      restarted.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('search')).toHaveLength(4);
      expect(guessed(pages)).toEqual([address('Secret One')]);
    });

    it.each(['timeout', 'status 500'])('that fail with a %s are tried once more after a day, then left for the search', async (reason) => {
      const { service, pages, names, onPage, onSaved, saved, later } = await setup();
      onPage.mockImplementation((name, url) => (isGuess(url) ? { kind: 'failed', reason } : good(name, url)));
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(await saved('One')).toMatchObject({ status: 'failed' });
      expect(debug).toHaveBeenLastCalledWith(expect.stringContaining(' failed=1 '));
      await later(DAY - HOUR - 1);
      expect(guessed(pages)).toHaveLength(1);
      await later(1);
      expect(guessed(pages)).toHaveLength(2);
      expect(names('search')).toEqual([]);
      await later(DAY);
      expect(guessed(pages)).toHaveLength(2);
      expect(await saved('One')).toMatchObject({ status: 'found' });
    });

    it('end the fill at three failures in a row', async () => {
      const { service, names, onPage, onSaved } = await setup();
      onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
      service.warm(
        ['A', 'B', 'C', 'D'].map((name) => book(name)),
        onSaved,
      );
      await pass(30 * MINUTE);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=FailedPages'));
    });

    it('pause the site at a refusal', async () => {
      const { cache, service, asked, onPage, onSaved, saved } = await setup();
      onPage.mockReturnValue({ kind: 'refused', reason: 'status', status: 403 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(asked).toHaveLength(1);
      expect(await saved('One')).toBeUndefined();
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pausedUntil: START.getTime() + DAY, pauses: 1 });
    });

    it('are read a minute apart while a search waits its five minutes', async () => {
      const { service, asked, onPage, onSaved } = await setup();
      onPage.mockImplementation((name, url) => (isGuess(url) && name !== 'E' ? gone : good(name, url)));
      service.warm(
        ['A', 'B', 'C', 'D', 'E'].map((name) => book(name)),
        onSaved,
      );
      await pass(6 * MINUTE);
      expect(asked.map(({ kind, name, at }) => [kind, name, at / MINUTE])).toEqual([
        ['page', 'A', 0],
        ['search', 'A', 0],
        ['page', 'A', 1],
        ['page', 'B', 2],
        ['page', 'C', 3],
        ['page', 'D', 4],
        ['search', 'B', 5],
        ['page', 'B', 5],
        ['page', 'E', 6],
      ]);
    });

    it('go on while searches rest, also for a book added then', async () => {
      const { cache, service, asked, names, onSearch, onPage, onSaved, later } = await setup();
      onSearch.mockReturnValue({ results: [], failedEngines: 1, engines: 1 });
      onPage.mockImplementation((name, url) => (name === 'A' ? gone : good(name, url)));
      service.warm([book('A'), book('B')], onSaved);
      await pass(3 * MINUTE);
      expect(names('page')).toEqual(['A', 'B']);
      const get = vi.spyOn(cache, 'get');
      for (let second = 0; second < 60; second++) await later(1_000);
      expect(get).not.toHaveBeenCalled();
      service.open(opened('C'));
      await pass(0);
      expect(asked.at(-1)).toMatchObject({ kind: 'page', name: 'C', at: 4 * MINUTE });
      await pass(30_000);
      expect(names('search')).toEqual(['A']);
      await later(30_000);
      expect(names('search')).toEqual(['A', 'A']);
    });

    it('go on when the searches of the day are spent, and the rest waits for the next day', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: 0, searches: CRITIC_SEARCHES_PER_DAY });
      onPage.mockImplementation((name, url) => (isGuess(url) && name === 'A' ? gone : good(name, url)));
      service.warm([book('A'), book('B')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(['A', 'B']);
      service.warm([book('C')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      await later(10 * HOUR - 1);
      expect(names('search')).toEqual([]);
      await later(1);
      expect(names('search')).toEqual(['A']);
    });

    it('stop when the pages of the day are spent', async () => {
      const { cache, service, asked, onSaved } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: CRITIC_PAGES_PER_DAY - 1, searches: 0 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      service.warm([book('Three')], onSaved);
      await pass(HOUR);
      expect(asked.map(({ kind, name }) => [kind, name])).toEqual([['page', 'One']]);
    });

    it('need the page itself to bear out a subtitle', async () => {
      const { service, onSearch, onPage, onSaved, saved } = await setup();
      const titles: Record<string, string> = {
        Bare: 'Secret Bare',
        Whole: 'Secret Whole: The Sub',
        More: 'Secret More: The Sub',
        Dash: 'Secret Dash – The Sub',
      };
      onSearch.mockReturnValue(nothing);
      onPage.mockImplementation((name, url) => ({ kind: 'page', url, html: JSON.stringify(page(titles[name])) }));
      service.warm([book('Bare: The Sub'), book('Whole: The Sub'), book('More'), book('Dash')], onSaved);
      await pass(HOUR);
      expect(await saved('Bare: The Sub')).toMatchObject({ status: 'not reviewed' });
      expect(await saved('Whole: The Sub')).toMatchObject({ status: 'found' });
      expect(await saved('More')).toMatchObject({ status: 'found' });
      expect(await saved('Dash')).toMatchObject({ status: 'not reviewed' });
    });

    it("are missed, and the book searched for, when the page is another volume's", async () => {
      const { cache, service, asked, onSearch, onSaved, saved } = await setup();
      onSearch.mockReturnValue(nothing);
      service.warm([book('One (Vol. 2)'), book('Two (Cradle Book 8)')], onSaved);
      await pass(HOUR);
      expect(asked.map(({ kind, name }) => [kind, name])).toEqual([
        ['page', 'One'],
        ['search', 'One'],
        ['page', 'Two'],
      ]);
      expect(await cache.get('feel', 'critic-guess', `kirkus:${workKey(book('One (Vol. 2)'))}`)).toEqual({
        [address('Secret One (Vol. 2)')]: 'missed',
      });
      expect(await saved('Two (Cradle Book 8)')).toMatchObject({ status: 'found' });
    });

    it('are tried for a book whose search was unsure before there were guesses, and not for one that failed today', async () => {
      const { cache, service, names, onSaved, saved } = await setup();
      for (const [name, status] of [
        ['Unsure', 'unsure'],
        ['Failed', 'failed'],
        ['None', 'not reviewed'],
      ])
        await cache.set('feel', 'critic-page', `kirkus:${workKey(book(name))}`, { savedAt: START.getTime() - HOUR, status });
      service.warm([book('Unsure'), book('Failed'), book('None')], onSaved);
      await pass(HOUR);
      expect(names('page')).toEqual(['Unsure']);
      expect(await saved('Unsure')).toMatchObject({ status: 'found' });
    });
  });

  it('lets both sites search in turn when every search starts a rest', async () => {
    const { service, asked, onSearch, onSaved, later } = await setup(['kirkus', 'bookmarks']);
    onSearch.mockReturnValue({ results: [], failedEngines: 1, engines: 1 });
    service.warm([book('One'), book('Two')], onSaved);
    await pass(0);
    for (let minute = 0; minute < 4 * 60; minute++) await later(MINUTE);
    const sites = asked.map(({ site }) => site);
    expect(sites.length).toBeGreaterThan(5);
    for (const [index, site] of sites.entries()) if (index) expect(site).not.toBe(sites[index - 1]);
  });

  it('ends with one warning, without text, when the store fails, and can run again after an hour', async () => {
    const { cache, service, names, onPage, onSaved, later } = await setup();
    onPage.mockImplementationOnce((name, url) => {
      vi.spyOn(cache, 'set').mockRejectedValueOnce(Object.assign(new Error('Failed query, params: Secret'), { name: 'DrizzleQueryError' }));
      return { kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) };
    });
    service.warm([book('One')], onSaved);
    await pass(0);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errorClass=DrizzleQueryError'));
    await later(HOUR);
    expect(names('page')).toEqual(['One', 'One']);
  });

  it('logs the site and counts, never a title', async () => {
    const { service, onSaved } = await setup();
    service.warm([book('One')], onSaved);
    await pass(HOUR);
    const lines = debug.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      expect.stringMatching(/^\[discover\.critic_pages\] \[start\] site=kirkus /),
      expect.stringMatching(
        /^\[discover\.critic_pages\] \[end\] site=kirkus durationMs=\d+ asked=1 guessed=0 guessHits=0 found=1 notReviewed=0 unsure=0 failed=0 notQueued=0 stopped=empty /,
      ),
    ]);
    expect(lines.join()).not.toMatch(/secret/i);
  });

  it('does nothing with no site to read', async () => {
    const { cache, service, onSaved } = await setup([]);
    const get = vi.spyOn(cache, 'getMany');
    service.warm([book('One')], onSaved);
    service.open(opened('One'));
    service.resume(onSaved);
    expect(await service.forBook(opened('One'))).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });
});
