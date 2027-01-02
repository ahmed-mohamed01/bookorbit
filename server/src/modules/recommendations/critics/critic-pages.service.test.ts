import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import type { QueuedFeelBook } from '../feel/feel.service';
import { workKey } from '../pipeline/work-identity';
import type { ReviewWantedRepository } from '../reviews/review-wanted.repository';
import type { PageOutcome } from '../web/web-page.fetcher';
import { WebSearchError, type WebSearchAnswer } from '../web/web-search.client';
import { CRITIC_SEARCH_SPACING_MS, CriticPagesService } from './critic-pages.service';
import type { CriticPage, CriticSite, CriticSiteConfig } from './critic-site';

const CRITIC_BOOKS_PER_WARM = 200;
const CRITIC_PAGES_PER_DAY = 30;
const CRITIC_SEARCHES_PER_DAY = 20;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Three books searched for one after another. */
const THREE_SEARCHES = 2 * CRITIC_SEARCH_SPACING_MS;
const PAGE_GAP = 3_500;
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

type LibraryBook = Awaited<ReturnType<ReviewWantedRepository['criticPage']>>[number];
const libraryBook = (name: string, bookId: number, group: LibraryBook['group'] = 6): LibraryBook => ({ ...book(name, false), bookId, group });
/** Ranked as given; `put` moves or adds a book to the front of its group. */
function libraryOf(books: LibraryBook[]) {
  const ranked = [...books];
  let walks = 0;
  return {
    /** A walk starts with nothing seen; a look between walks does not. */
    walks: () => walks,
    criticPage: vi.fn((limit: number, seen: ReadonlySet<number>) => {
      if (!seen.size) walks++;
      const next: LibraryBook[] = [];
      for (const entry of ranked) {
        if (next.length === limit) break;
        if (!seen.has(entry.bookId)) next.push(entry);
      }
      return Promise.resolve(next);
    }),
    put(entry: LibraryBook) {
      const old = ranked.findIndex(({ bookId }) => bookId === entry.bookId);
      if (old >= 0) ranked.splice(old, 1);
      const at = ranked.findIndex(({ group }) => group >= entry.group);
      ranked.splice(at < 0 ? ranked.length : at, 0, entry);
    },
  };
}

/** MemoryDiscoverCache looks for expired rows at every write, which is slow for a whole library. Nothing here expires. */
class CriticTestCache extends MemoryDiscoverCache {
  private readonly rows = new Map<string, unknown>();

  override get<T>(kind: string, domain: string, key: string): Promise<T | undefined> {
    return Promise.resolve(this.rows.get(`${kind}/${domain}/${key}`) as T | undefined);
  }

  override set(kind: string, domain: string, key: string, value: unknown): Promise<void> {
    this.rows.set(`${kind}/${domain}/${key}`, value);
    return Promise.resolve();
  }
}

describe('CriticPagesService', () => {
  const debug = vi.spyOn(Logger.prototype, 'debug');
  const warn = vi.spyOn(Logger.prototype, 'warn');

  let random: MockInstance<typeof Math.random>;

  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(START);
    random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    guesses.mockReset().mockReturnValue([]);
    debug.mockReset().mockImplementation(() => undefined);
    warn.mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => {
    random.mockRestore();
    vi.useRealTimers();
  });

  async function setup(sites: CriticSite[] = ['kirkus'], on = true, library?: Pick<ReviewWantedRepository, 'criticPage'>) {
    const cache = new CriticTestCache();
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
    const create = () => new CriticPagesService(search as never, pages as never, cache as never, sites.map(config), library);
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

  describe('background pace, order and troubles', () => {
    it('exceeds the old caps, with fresh page gaps and shared search spacing', async () => {
      const { service, asked, onSaved, onPage } = await setup(['kirkus', 'bookmarks']);
      let delay = 0;
      onPage.mockImplementation((name, url) => ({
        kind: 'page',
        url,
        html: JSON.stringify(page(`Secret ${name}`)),
        ...(name === 'P0' ? { crawlDelayMs: 8_000 } : {}),
      }));
      const random = vi.spyOn(Math, 'random').mockImplementation(() => (delay++ % 4) / 4);
      try {
        guesses.mockImplementation((title, site) =>
          title.startsWith('Secret P') ? [`https://${site}.test/review/${encodeURIComponent(title)}`] : [],
        );
        service.warm(
          Array.from({ length: 55 }, (_, i) => book(i < 33 ? `P${i}` : `S${i}`)),
          onSaved,
        );
        await pass(HOUR - 1);
        const searches = asked.filter(({ kind }) => kind === 'search');
        expect(searches).toHaveLength(44);
        expect(searches.slice(1).map(({ at }, i) => at - searches[i].at)).toEqual(Array(43).fill(10_000));
        for (const site of ['kirkus', 'bookmarks']) {
          const times = asked.filter((r) => r.site === site && r.kind === 'page' && r.name.startsWith('P'));
          expect(times).toHaveLength(33);
          expect(times[1].at - times[0].at).toBe(8_000);
          const gaps = times.slice(2).map(({ at }, i) => at - times[i + 1].at);
          expect(Math.min(...gaps)).toBeGreaterThanOrEqual(2_000);
          expect(Math.max(...gaps)).toBeLessThanOrEqual(5_000);
          expect(new Set(gaps).size).toBeGreaterThan(1);
        }
      } finally {
        random.mockRestore();
      }
    });

    it('promotes a persisted open over a newer build and the other site', async () => {
      const { service, create, cache, asked, onSaved } = await setup(['kirkus', 'bookmarks']);
      const key = workKey(book('Opened'));
      guesses.mockImplementation((title, site) => (title.endsWith('Opened') ? [`https://${site}.test/a`, `https://${site}.test/b`] : []));
      for (const site of ['kirkus', 'bookmarks']) {
        await cache.set('feel', 'critic-state', site, { pausedUntil: START.getTime() + 1_000, pauses: 1 });
        await cache.set('feel', 'critic-guess', `${site}:${key}`, { [`https://${site}.test/a`]: 'missed', [`https://${site}.test/b`]: 'missed' });
      }
      service.open(opened('Opened'));
      service.warm([book('Build')], onSaved);
      await pass(0);
      await pass(1_000);
      create().resume(onSaved);
      await pass(MINUTE);
      expect(asked.slice(0, 4).map(({ name }) => name)).toEqual(Array(4).fill('Opened'));
    });

    it('keeps the newest thousand opened books while a site is paused', async () => {
      const { cache, service, create, asked, onSaved } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: Date.now() + MINUTE, pauses: 1 });
      guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
      // The first 901 are as an earlier run saved them: every open rewrites the whole row.
      const earlier = Array.from({ length: 901 }, (_, i) => book(`O${900 - i}`));
      await cache.set('feel', 'critic-opened-kirkus', 'next', earlier);
      for (let i = 901; i < 1_001; i++) service.open(opened(`O${i}`));
      await pass(MINUTE);
      create().resume(onSaved);
      await pass(HOUR - 1);
      expect(asked).toHaveLength(1_000);
      expect(asked[0].name).toBe('O1000');
      expect(asked.at(-1)?.name).toBe('O1');
    });

    it('keeps an expired 429 backoff level across restart and preserves the guessed address', async () => {
      const { service, create, cache, onPage, asked, saved, onSaved } = await setup();
      const url = 'https://kirkus.test/review/Secret%20Open';
      guesses.mockReturnValue([url]);
      onPage.mockReturnValueOnce({ kind: 'refused', reason: 'status', status: 429, retryAfterSeconds: 1 } as PageOutcome);
      onPage.mockReturnValueOnce({ kind: 'refused', reason: 'robots', status: 429 });
      service.open(opened('Open'));
      await pass(0);
      expect(await saved('Open')).toBeUndefined();
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: START.getTime() + 2 * MINUTE, pauses: 0 });
      await pass(3 * MINUTE);
      const restarted = create();
      restarted.resume(onSaved);
      await pass(0);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: START.getTime() + 8 * MINUTE, pauses: 0 });
      await pass(5 * MINUTE);
      restarted.resume(onSaved);
      await pass(0);
      expect(asked.map(({ name }) => name)).toEqual(['Open', 'Open', 'Open']);
      expect(await saved('Open')).toMatchObject({ status: 'found' });
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: 0, cooldownLevel: 0 });
    });

    it('leaves guesses intact through consecutive network outages and retries by the hour', async () => {
      const { service, cache, onPage, asked, onSaved } = await setup();
      const url = 'https://kirkus.test/review/Secret%20Open';
      guesses.mockReturnValue([url]);
      onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
      service.warm([book('Open')], onSaved);
      const tick = setInterval(() => service.resume(onSaved), MINUTE);
      await pass(4 * HOUR);
      clearInterval(tick);
      expect(await cache.get('feel', 'critic-guess', `kirkus:${workKey(book('Open'))}`)).toBeUndefined();
      expect(asked.filter(({ at }) => at >= 2 * HOUR).length).toBeLessThanOrEqual(2);
      expect((await service.switches()).kirkus).toBe(true);
    });

    it('walks 5,000 library works in bounded order and keeps ownership beyond the offer list', async () => {
      const books = Array.from({ length: 5_000 }, (_, i) => ({ ...book(`L${i}`, false), bookId: i, group: 6 as const }));
      const library = libraryOf(books);
      const { service, onSaved, asked } = await setup(['kirkus'], true, library);
      guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
      service.warm([...books.slice(0, 1_001).map(({ title }) => book(title.split(' ')[1])), book('Offer', false)], onSaved);
      const tick = setInterval(() => service.resume(onSaved), MINUTE);
      await pass(12 * HOUR);
      clearInterval(tick);
      expect(asked).toHaveLength(5_001);
      for (const [index, { name }] of asked.entries()) expect(name).toBe(index < 5_000 ? `L${index}` : 'Offer');
      expect(library.criticPage.mock.calls.every(([limit]) => limit <= 200)).toBe(true);
      expect(onSaved).toHaveBeenCalledTimes(1_001);
      expect(onSaved.mock.calls.at(-1)?.[0].title).toBe('Secret L1000');
    }, 30_000);

    describe('a book that always fails', () => {
      const address = (title: string, site: string, n = 1) => `https://${site}.test/review/${encodeURIComponent(title)}/${n}`;
      const good = (name: string, url: string): PageOutcome => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) });
      const failing = (name: string, url: string): PageOutcome => (name.startsWith('Bad') ? { kind: 'failed', reason: 'timeout' } : good(name, url));

      it.each(['timeout', 'status 500'])('steps aside for the next book after a %s, opened or not, and never cools the site down', async (reason) => {
        const library = libraryOf([libraryBook('Bad', 0), ...Array.from({ length: 300 }, (_, i) => libraryBook(`L${i}`, i + 1))]);
        const { service, asked, onPage, saved, later } = await setup(['kirkus'], true, library);
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockImplementation((name, url) => (name.startsWith('Bad') ? { kind: 'failed', reason } : good(name, url)));
        await later(0);
        await pass(PAGE_GAP);
        expect(asked.map(({ name }) => name)).toEqual(['Bad', 'L0']);
        service.open(opened('BadOpened'));
        await pass(2 * PAGE_GAP);
        service.open(opened('Opened'));
        await pass(2 * PAGE_GAP);
        expect(await saved('Opened')).toMatchObject({ status: 'found' });
        for (let minute = 0; minute < 60; minute++) await later(MINUTE);
        expect(await saved('L299')).toMatchObject({ status: 'found' });
        expect(warn).not.toHaveBeenCalled();
        for (const name of ['Bad', 'BadOpened']) {
          expect(await saved(name)).toMatchObject({ status: 'failed' });
          expect(asked.filter((request) => request.name === name).length).toBeLessThanOrEqual(5);
        }
      });

      it('has its next address tried, then its search, when one address keeps failing', async () => {
        const { service, cache, asked, pages, onPage, onSaved, saved, later } = await setup();
        guesses.mockImplementation((title, site) => [address(title, site), address(title, site, 2)]);
        onPage.mockImplementation((name, url) =>
          url.endsWith('/1')
            ? { kind: 'failed', reason: 'timeout' }
            : url.endsWith('/2')
              ? { kind: 'failed', reason: 'status 404' }
              : good(name, url),
        );
        service.warm([book('One')], onSaved);
        await pass(0);
        await later(2 * MINUTE);
        await pass(MINUTE);
        expect(pages.page.mock.calls.map(([url]) => url)).toEqual([
          address('Secret One', 'kirkus'),
          address('Secret One', 'kirkus', 2),
          'https://kirkus.test/review/Secret%20One',
        ]);
        expect(asked.filter(({ kind }) => kind === 'search')).toHaveLength(1);
        expect(await saved('One')).toMatchObject({ status: 'found' });
        expect(await cache.get('feel', 'critic-guess', `kirkus:${workKey(book('One'))}`)).toEqual({ [address('Secret One', 'kirkus', 2)]: 'missed' });
        expect(await cache.get('feel', 'critic-attempt', `kirkus:${workKey(book('One'))}`)).toBeNull();
      });

      it('is not written off for months by a search while its address could not be read', async () => {
        const { service, onPage, onSearch, onSaved, names, saved, later } = await setup();
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
        onSearch.mockReturnValue(nothing);
        service.warm([book('One')], onSaved);
        for (let minute = 0; minute < 60; minute++) await later(MINUTE);
        expect(await saved('One')).toMatchObject({ status: 'failed' });
        expect(names('page')).toHaveLength(4);
        expect(names('search')).toHaveLength(3);
      });

      it('has its address read again the same day when it failed once and the search finds nothing', async () => {
        const { service, onPage, onSearch, onSaved, names, saved, later } = await setup();
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockReturnValueOnce({ kind: 'failed', reason: 'timeout' }).mockReturnValueOnce({ kind: 'failed', reason: 'timeout' });
        onSearch.mockReturnValue(nothing);
        service.warm([book('Offer', false)], onSaved);
        service.open(opened('Opened'));
        for (let minute = 0; minute < 10; minute++) await later(MINUTE);
        expect(names('page').slice(0, 2)).toEqual(['Opened', 'Offer']);
        for (const name of ['Opened', 'Offer']) expect(await saved(name)).toMatchObject({ status: 'found' });
      });

      it('is tried again soon when one address failed, the other is gone and the search finds nothing', async () => {
        const { service, onPage, onSearch, names, saved, later } = await setup();
        guesses.mockImplementation((title, site) => [address(title, site), address(title, site, 2)]);
        onPage.mockReturnValueOnce({ kind: 'failed', reason: 'timeout' }).mockReturnValueOnce({ kind: 'failed', reason: 'status 404' });
        onSearch.mockReturnValue(nothing);
        service.open(opened('Opened'));
        for (let minute = 0; minute < 10; minute++) await later(MINUTE);
        expect(names('page')).toHaveLength(3);
        expect(await saved('Opened')).toMatchObject({ status: 'found' });
      });

      it('never turns a site off by answering 500 when the rest is answered', async () => {
        const library = libraryOf([libraryBook('Bad', 0), ...Array.from({ length: 29 }, (_, i) => libraryBook(`L${i}`, i + 1))]);
        const { service, onPage, later } = await setup(['kirkus'], true, library);
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockImplementation((name, url) => (name === 'Bad' ? { kind: 'failed', reason: 'status 500' } : good(name, url)));
        for (let tick = 0; tick < 6 * 24 * 12; tick++) await later(5 * MINUTE);
        expect(await service.switches()).toMatchObject({ kirkus: true, offReason: {} });
      }, 30_000);

      it.each([
        ['three of them are all that is left to try', 0],
        ['three new ones a day come with books that have no page', 5],
      ])(
        'never turns a site off when %s',
        async (_, gone) => {
          const bad = (day: number) => [0, 1, 2].map((i) => libraryBook(`Bad${day}x${i}`, 1_000 + day * 10 + i));
          const library = libraryOf([...bad(0), ...Array.from({ length: 30 }, (_, i) => libraryBook(`L${i}`, i))]);
          const { service, onPage, onSearch, answerFor, later } = await setup(['kirkus'], true, library);
          guesses.mockImplementation((title, site) => [address(title, site)]);
          onSearch.mockImplementation((name, site) => (name.startsWith('Gone') ? nothing : answerFor(name, site)));
          onPage.mockImplementation((name, url) =>
            name.startsWith('Bad')
              ? { kind: 'failed', reason: 'status 500' }
              : name.startsWith('Gone')
                ? { kind: 'failed', reason: 'status 404' }
                : good(name, url),
          );
          for (let day = 1; day <= 6; day++) {
            if (gone) for (const entry of bad(day)) library.put(entry);
            for (let i = 0; i < gone; i++) library.put(libraryBook(`Gone${day}x${i}`, 2_000 + day * 10 + i));
            for (let tick = 0; tick < 24 * 12; tick++) await later(5 * MINUTE);
          }
          expect(await service.switches()).toMatchObject({ kirkus: true, offReason: {} });
        },
        30_000,
      );

      it.each<[string, string[], object, number]>([
        ['does not cool the site down when it failed on an earlier day', [], {}, 0],
        ['cools the site down with three that are new', ['New1', 'New2', 'New3'], {}, 1],
        ['cools the site down when it is already cooling', [], { cooldownLevel: 1 }, 1],
        ['cools the site down after a bad day', [], { badDays: 1 }, 1],
      ])('%s', async (_, fresh, state, cooldowns) => {
        const { service, cache, onPage, onSaved } = await setup();
        const old = ['Bad1', 'Bad2', 'Bad3'];
        for (const name of old)
          await cache.set('feel', 'critic-page', `kirkus:${workKey(book(name))}`, { status: 'failed', savedAt: START.getTime() - 2 * DAY });
        await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, day: START.toISOString().slice(0, 10), ...state });
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
        service.warm(
          [...old, ...fresh].map((name) => book(name)),
          onSaved,
        );
        await pass(MINUTE);
        expect(warn.mock.calls.filter(([message]) => String(message).includes('critic_cooldown'))).toHaveLength(cooldowns);
      });

      it('cools down after three different books in a row fail', async () => {
        const { service, names, onPage, onSaved } = await setup();
        guesses.mockImplementation((title, site) => [address(title, site)]);
        onPage.mockImplementation(failing);
        service.warm(
          ['Bad1', 'Bad2', 'Bad3', 'Good'].map((name) => book(name)),
          onSaved,
        );
        await pass(MINUTE);
        expect(names('page')).toEqual(['Bad1', 'Bad2', 'Bad3']);
        expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.critic_cooldown]'));
      });
    });

    describe('trouble that is not of the book', () => {
      const likely = (title: string, site: string) => [`https://${site}.test/review/${encodeURIComponent(title)}`];
      const libraryBooks = (count: number) => libraryOf(Array.from({ length: count }, (_, i) => libraryBook(`L${i}`, i)));
      const down = (ms: number) => Date.now() - START.getTime() < ms;
      const good = (name: string, url: string): PageOutcome => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) });
      type Outage = [string, PageOutcome];

      it.each([16 * MINUTE, 3 * HOUR])('puts an opened book first again once searches work after %s ms', async (outage) => {
        const { service, onSearch, asked, answerFor, saved, later } = await setup(['kirkus'], true, libraryBooks(1_500));
        const worked: string[] = [];
        onSearch.mockImplementation((name, site) => {
          if (down(outage)) throw new WebSearchError('fixture outage');
          worked.push(name);
          return answerFor(name, site);
        });
        service.open(opened('Opened'));
        for (let minute = 0; minute < outage / MINUTE + 65; minute++) await later(MINUTE);
        expect(worked.slice(0, 2)).toContain('Opened');
        if (outage < HOUR) expect(new Set(asked.slice(0, 4).map(({ name }) => name))).toEqual(new Set(['Opened']));
        expect(await saved('Opened')).toMatchObject({ status: 'found' });
      });

      it('puts an opened book first that an earlier version had set behind the library', async () => {
        const { service, cache, asked, onSaved } = await setup(['kirkus'], true, libraryBooks(300));
        await cache.set('feel', 'critic-opened-kirkus', 'next', [book('Opened')]);
        await cache.set('feel', 'critic-attempt', `kirkus:${workKey(book('Opened'))}`, { searchOutages: 3 });
        service.resume(onSaved);
        await pass(MINUTE);
        expect(asked[0].name).toBe('Opened');
      });

      it('does not let an opened book whose search always fails hold up all other searches', async () => {
        const { service, onSearch, names, answerFor, later } = await setup(['kirkus', 'bookmarks'], true, libraryBooks(3_000));
        onSearch.mockImplementation((name, site) => {
          if (name === 'Odd') throw new WebSearchError('fixture query');
          return answerFor(name, site);
        });
        service.open(opened('Odd'));
        for (let minute = 0; minute < 8 * 60; minute++) await later(MINUTE);
        expect(names('search').filter((name) => name !== 'Odd').length).toBeGreaterThan(500);
      });

      it('costs a library book no day when the search server was down on its turn', async () => {
        const { onSearch, answerFor, saved, later } = await setup(['kirkus'], true, libraryBooks(1));
        onSearch.mockImplementation((name, site) => {
          if (down(6 * HOUR)) throw new WebSearchError('fixture outage');
          return answerFor(name, site);
        });
        for (let minute = 0; minute < 9 * 60; minute++) await later(MINUTE);
        expect(await saved('L0')).toMatchObject({ status: 'found' });
      });

      it.each<Outage>([
        ['a 429', { kind: 'refused', reason: 'status', status: 429 }],
        ['a 503', { kind: 'refused', reason: 'status', status: 503 }],
        ['an unread robots.txt', { kind: 'refused', reason: 'robots', unread: true }],
        ['a timeout', { kind: 'failed', reason: 'timeout' }],
        ['a 500', { kind: 'failed', reason: 'status 500' }],
        ['a page it cannot read', { kind: 'page', url: 'https://kirkus.test/review/maintenance', html: 'null' }],
      ])('gives no book up for a day after hours of %s, and an opened one goes first after it', async (_, outcome) => {
        const { service, onPage, onSearch, asked, answerFor, saved, later } = await setup(['kirkus'], true, libraryBooks(200));
        // An address that cannot be read has its second try a day later, so those books are found by search.
        const searched = outcome.kind === 'page';
        guesses.mockImplementation((title, site) => (searched ? [] : likely(title, site)));
        onSearch.mockImplementation(answerFor);
        const outage = 4 * HOUR;
        onPage.mockImplementation((name, url) => (down(outage) ? outcome : good(name, url)));
        service.open(opened('Opened'));
        for (let minute = 0; minute < 4 * 60; minute++) await later(MINUTE);
        expect((await service.switches()).kirkus).toBe(true);
        const before = asked.length;
        for (let minute = 0; minute < 3 * 60; minute++) await later(MINUTE);
        const after = asked.slice(before).filter(({ kind }) => kind === 'page');
        if (outcome.kind === 'refused') expect(after.slice(0, 2).map(({ name }) => name)).toContain('Opened');
        for (const name of ['Opened', ...Array.from({ length: 200 }, (_, i) => `L${i}`)])
          expect(await saved(name)).toMatchObject({ status: 'found' });
      });

      it('does not let one opened page that always answers 503 hold up the site', async () => {
        const { service, onPage, saved, later } = await setup(['kirkus'], true, libraryBooks(1_000));
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (name === 'Odd' ? { kind: 'refused', reason: 'status', status: 503 } : good(name, url)));
        service.open(opened('Odd'));
        for (let minute = 0; minute < 8 * 60; minute++) await later(MINUTE);
        expect(await saved('L999')).toMatchObject({ status: 'found' });
      });

      it('asks for a newly opened book within the hour, after a day with only books that always fail, and then goes back to its pace', async () => {
        const { service, cache, onPage, saved, later } = await setup(['kirkus'], true, libraryBooks(4));
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (name.startsWith('L') ? { kind: 'failed', reason: 'status 500' } : good(name, url)));
        for (let minute = 0; minute < 30 * 60; minute++) await later(MINUTE);
        service.open(opened('New'));
        for (let minute = 0; minute < 61; minute++) await later(MINUTE);
        expect(await saved('New')).toMatchObject({ status: 'found' });
        for (let minute = 0; minute < 3 * 60; minute++) {
          await later(MINUTE);
          expect((await cache.get<{ cooldownUntil?: number }>('feel', 'critic-state', 'kirkus'))?.cooldownUntil ?? 0).toBe(0);
        }
      });

      it('searches for an opened book after an outage though all others have likely addresses', async () => {
        const { service, onSearch, onPage, answerFor, saved, later } = await setup(['kirkus'], true, libraryBooks(4_000));
        guesses.mockImplementation((title, site) => (title.endsWith('Opened') ? [] : likely(title, site)));
        onPage.mockImplementation((name, url) => ({ ...good(name, url), crawlDelayMs: 10_000 }));
        onSearch.mockImplementation((name, site) => {
          if (down(HOUR)) throw new WebSearchError('fixture outage');
          return answerFor(name, site);
        });
        service.open(opened('Opened'));
        for (let minute = 0; minute < 3 * 60; minute++) await later(MINUTE);
        expect(await saved('Opened')).toMatchObject({ status: 'found' });
      });

      it.each([
        [true, 20],
        [false, 5],
      ])('asks a site that only times out for one page an hour, however many books are opened (put off before: %s)', async (before, count) => {
        const { service, cache, onPage, names, saved, later } = await setup(['kirkus'], true, libraryBooks(50));
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (down(8 * HOUR) ? { kind: 'failed', reason: 'timeout' } : good(name, url)));
        const books = Array.from({ length: count }, (_, i) => `Opened${i}`);
        // The site's rest is at its last step.
        await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, cooldownLevel: 4 });
        for (const name of books) {
          const put = { status: 'failed', savedAt: START.getTime() - HOUR, waitMs: HOUR };
          if (before) await cache.set('feel', 'critic-page', `kirkus:${workKey(book(name))}`, put);
          service.open(opened(name));
        }
        for (let minute = 0; minute < 8 * 60; minute++) await later(MINUTE);
        expect(names('page').length).toBeGreaterThanOrEqual(8);
        expect(names('page').length).toBeLessThanOrEqual(9);
        for (let minute = 0; minute < 5 * 60; minute++) await later(MINUTE);
        for (const name of books) expect(await saved(name)).toMatchObject({ status: 'found' });
      });

      it('calls no address missed while the site answers nothing, and finds the review once it does', async () => {
        const { service, cache, onPage, onSearch, onSaved, saved, later } = await setup();
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (down(3 * DAY) ? { kind: 'page', url, html: 'null' } : good(name, url)));
        onSearch.mockReturnValue(nothing);
        service.warm([book('One')], onSaved);
        await pass(MINUTE);
        for (let hour = 0; hour < 3 * 24; hour++) {
          await later(HOUR);
          expect(await saved('One')).not.toMatchObject({ status: 'not reviewed' });
        }
        expect(Object.values((await cache.get<object>('feel', 'critic-guess', `kirkus:${workKey(book('One'))}`))!)).toEqual([expect.any(Number)]);
        for (let hour = 0; hour < 2 * 24; hour++) await later(HOUR);
        expect(await saved('One')).toMatchObject({ status: 'found' });
      });

      it('calls an address missed that is unreadable again after others were answered', async () => {
        const { service, onPage, onSearch, onSaved, saved, later } = await setup();
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (name === 'One' ? { kind: 'page', url, html: 'null' } : good(name, url)));
        onSearch.mockReturnValue(nothing);
        service.warm([book('One'), book('Two')], onSaved);
        await pass(MINUTE);
        for (let hour = 0; hour < 30; hour++) await later(HOUR);
        expect(await saved('One')).toMatchObject({ status: 'not reviewed' });
      });

      it('leaves most searches to others when many opened books have a query that always fails', async () => {
        const { service, onSearch, names, answerFor, later } = await setup(['kirkus'], true, libraryBooks(9_000));
        onSearch.mockImplementation((name, site) => {
          if (name.startsWith('Odd')) throw new WebSearchError('fixture query');
          return answerFor(name, site);
        });
        for (let i = 0; i < 20; i++) service.open(opened(`Odd${i}`));
        for (let minute = 0; minute < 24 * 60; minute++) await later(MINUTE);
        const most = DAY / CRITIC_SEARCH_SPACING_MS;
        expect(names('search').filter((name) => !name.startsWith('Odd')).length).toBeGreaterThan(most / 2);
      });

      it('follows Retry-After for a 503 as for a 429', async () => {
        const { service, cache, onPage, onSaved } = await setup();
        guesses.mockImplementation(likely);
        onPage.mockReturnValue({ kind: 'refused', reason: 'status', status: 503, retryAfterSeconds: 3_600 });
        service.warm([book('One')], onSaved);
        await pass(0);
        expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: START.getTime() + HOUR });
      });

      it('reads an unreadable likely address again a day later, not seconds later', async () => {
        const { service, pages, cache, onPage, onSearch, onSaved, saved, later } = await setup();
        guesses.mockImplementation(likely);
        onPage.mockImplementation((name, url) => (down(HOUR) ? { kind: 'page', url, html: 'null' } : good(name, url)));
        onSearch.mockReturnValue(nothing);
        service.warm([book('One')], onSaved);
        for (let minute = 0; minute < 60; minute++) await later(MINUTE);
        expect(pages.page).toHaveBeenCalledTimes(1);
        expect(await saved('One')).toMatchObject({ status: 'failed' });
        for (let hour = 0; hour < 25; hour++) await later(HOUR);
        expect(await saved('One')).toMatchObject({ status: 'found' });
        expect(await cache.get('feel', 'critic-attempt', `kirkus:${workKey(book('One'))}`)).toBeFalsy();
      });

      it('forgets missed addresses once the ninety days of "not reviewed" end', async () => {
        const { service, onPage, onSearch, onSaved, saved } = await setup();
        guesses.mockImplementation(likely);
        onPage.mockReturnValueOnce({ kind: 'failed', reason: 'status 404' });
        onSearch.mockReturnValue(nothing);
        service.warm([book('One')], onSaved);
        await pass(MINUTE);
        expect(await saved('One')).toMatchObject({ status: 'not reviewed' });
        await pass(90 * DAY);
        service.warm([book('One')], onSaved);
        await pass(MINUTE);
        expect(await saved('One')).toMatchObject({ status: 'found' });
      });

      it('puts a book first that is opened again after the site refused it', async () => {
        const { service, onPage, asked, later } = await setup(['kirkus'], true, libraryBooks(500));
        guesses.mockImplementation(likely);
        onPage.mockReturnValueOnce({ kind: 'refused', reason: 'status', status: 403 });
        service.open(opened('Opened'));
        await pass(MINUTE);
        expect(asked).toHaveLength(1);
        service.open(opened('Opened'));
        for (let hour = 0; hour < 24; hour++) await later(HOUR);
        await pass(MINUTE);
        expect(asked[1].name).toBe('Opened');
      });

      it('rests five minutes after a failed database read', async () => {
        const { service, cache, asked, later } = await setup();
        const list = vi.spyOn(cache, 'getMany').mockRejectedValue(new Error('db'));
        await cache.set('feel', 'critic-opened-kirkus', 'next', [book('Opened')]);
        service.resume(vi.fn());
        await pass(0);
        list.mockRestore();
        for (let minute = 0; minute < 4; minute++) await later(MINUTE);
        expect(asked).toHaveLength(0);
        await later(MINUTE);
        expect(asked[0]?.name).toBe('Opened');
      });

      it('keeps an opened book whose row could not be saved, and saves it once the database answers', async () => {
        const { service, cache, asked } = await setup();
        const save = vi.spyOn(cache, 'set').mockRejectedValue(new Error('db'));
        service.open(opened('Opened'));
        await pass(MINUTE);
        save.mockRestore();
        await pass(5 * MINUTE);
        expect(asked[0]?.name).toBe('Opened');
      });
    });

    it.each([
      ['searches', 'search', 8_000, 9_000],
      ['pages with likely addresses only', 'page', 20_000, 26_000],
    ] as const)(
      'has no daily cap on %s',
      async (_, kind, atLeast, size) => {
        const library = libraryOf(Array.from({ length: size }, (_, i) => libraryBook(`L${i}`, i)));
        const { onSearch, names, later } = await setup(['kirkus'], true, library);
        onSearch.mockReturnValue(nothing);
        if (kind === 'page') guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
        for (let hour = 0; hour <= 24; hour++) await later(hour ? HOUR : 0);
        expect(names(kind).length).toBeGreaterThan(atLeast);
      },
      60_000,
    );

    describe('remembered own books', () => {
      const row = (cache: MemoryDiscoverCache, name: string) => cache.get<QueuedFeelBook | null>('feel', 'critic-own', workKey(book(name)));
      const own = (name: string, description: string | null = null): QueuedFeelBook => ({ ...book(name), description });

      it('are written once, no longer than the record reads, and again only when they change', async () => {
        const { service, cache, onSaved } = await setup(['kirkus'], true, libraryOf([]));
        const write = vi.spyOn(cache, 'setMany');
        for (const text of ['a'.repeat(6_000), 'a'.repeat(6_000), 'b']) {
          service.warm([own('One', text)], onSaved);
          await pass(0);
        }
        const writes = write.mock.calls.filter(([, domain]) => domain === 'critic-own');
        expect(writes.map(([, , rows]) => [...rows.values()])).toEqual([[own('One', 'a'.repeat(3_000))], [own('One', 'b')]]);
      });

      it('are emptied once every site that is on has answered, and kept until then', async () => {
        const { service, cache, onSaved } = await setup(['kirkus', 'bookmarks'], true, libraryOf([]));
        const answer = (site: string, name: string) =>
          cache.set('feel', 'critic-page', `${site}:${workKey(book(name))}`, { status: 'not reviewed', savedAt: Date.now() });
        for (const name of ['One', 'Two']) await cache.set('feel', 'critic-own', workKey(book(name)), own(name, 'c'.repeat(6_000)));
        for (const site of ['kirkus', 'bookmarks']) await answer(site, 'One');
        await answer('kirkus', 'Two');
        service.warm([own('One'), own('Two')], onSaved);
        await pass(0);
        expect(await row(cache, 'One')).toBeNull();
        expect(await row(cache, 'Two')).toEqual(own('Two'));
        await service.setSwitch('bookmarks', false);
        service.warm([own('Two')], onSaved);
        await pass(0);
        expect(await row(cache, 'Two')).toBeNull();
      });
    });

    it('takes the longer of Retry-After and the present step', async () => {
      const { service, onPage, onSaved, asked, later } = await setup();
      onPage.mockReturnValue({ kind: 'refused', reason: 'status', status: 429, retryAfterSeconds: 1 });
      guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
      service.warm(
        Array.from({ length: 50 }, (_, i) => book(`N${i}`)),
        onSaved,
      );
      for (let minute = 0; minute < 24 * 60; minute++) await later(MINUTE);
      expect(asked.length).toBeLessThan(30);
    });

    it('forgets saved search outages after a good search', async () => {
      const { service, cache, onSearch, later } = await setup();
      onSearch.mockRejectedValueOnce(new WebSearchError('fixture outage'));
      onSearch.mockReturnValue({ results: [{ url: 'https://other.test/', title: 'Other' }], failedEngines: 0, engines: 1 });
      service.open(opened('One'));
      await pass(0);
      const attempt = () => cache.get('feel', 'critic-attempt', `kirkus:${workKey(book('One'))}`);
      expect(await attempt()).toMatchObject({ outageAt: START.getTime() });
      await later(5 * MINUTE);
      expect(await attempt()).toBeNull();
    });

    it('keeps a search result that is not read yet when another book is opened', async () => {
      const { service, names, saved } = await setup();
      guesses.mockImplementation((title) => (title.endsWith('First') ? ['https://kirkus.test/review/Secret%20First'] : []));
      service.open(opened('First'));
      await pass(100);
      service.open(opened('Second'));
      await pass(100);
      expect(names('search')).toEqual(['Second']);
      service.open(opened('Third'));
      await pass(MINUTE);
      expect(names('search')).toEqual(['Second', 'Third']);
      expect(await saved('Second')).toMatchObject({ status: 'found' });
    });

    it('says nothing about critics while every site is off', async () => {
      const { service } = await setup(['kirkus', 'bookmarks'], false);
      expect(await service.openStatus(opened('One'))).toBeUndefined();
    });

    it('gives a book added, rated or started during a walk its place, at both sites, and goes on where it was', async () => {
      const library = libraryOf([libraryBook('Rated0', 9_000, 3), ...Array.from({ length: 3_000 }, (_, i) => libraryBook(`L${i}`, i))]);
      const { create, service, asked, later, names } = await setup(['kirkus', 'bookmarks'], true, library);
      guesses.mockImplementation((title, site) => [`https://${site}.test/review/${encodeURIComponent(title)}`]);
      const minutes = async (count: number, critics = service) => {
        for (let minute = 0; minute < count; minute++) await later(MINUTE, critics);
      };
      await minutes(30);
      library.put(libraryBook('New', 9_001, 5));
      library.put(libraryBook('L2500', 2_500, 3));
      library.put(libraryBook('L2900', 2_900, 2));
      const before = asked.length;
      const changedAt = Date.now() - START.getTime();
      await minutes(10);
      for (const site of ['kirkus', 'bookmarks']) {
        const after = asked.slice(before).filter((request) => request.site === site);
        const first = after.findIndex(({ name }) => name === 'L2900');
        expect(after.slice(first, first + 3).map(({ name }) => name)).toEqual(['L2900', 'L2500', 'New']);
        expect(after[first + 2].at - changedAt).toBeLessThan(10 * MINUTE);
        expect(Number(after[first + 3].name.slice(1))).toBe(Number(after[first - 1].name.slice(1)) + 1);
      }
      // A restart, and books that leave the library behind the walk.
      await minutes(4 * 60, create());
      expect(names('page')).toHaveLength(2 * 3_002);
      expect(new Set(names('page')).size).toBe(3_002);
      expect(library.criticPage.mock.calls.every(([limit]) => limit <= 200)).toBe(true);
    }, 30_000);

    it('skips no book when answered ones leave the library during a walk', async () => {
      const books = Array.from({ length: 450 }, (_, i) => libraryBook(`L${i}`, i));
      let removed = 0;
      const library = {
        criticPage: vi.fn((limit: number, seen: ReadonlySet<number>) =>
          Promise.resolve(
            books
              .slice(removed)
              .filter(({ bookId }) => !seen.has(bookId))
              .slice(0, limit),
          ),
        ),
      };
      const { asked, later } = await setup(['kirkus'], true, library);
      guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
      await later(5 * MINUTE);
      await pass(5 * MINUTE);
      removed = 50;
      for (let minute = 0; minute < 40; minute++) await later(MINUTE);
      expect(asked.map(({ name }) => name)).toEqual(books.map(({ title }) => title.split(' ')[1]));
    });

    it('goes past a library book whose search always fails, to the recommended ones', async () => {
      const library = libraryOf([libraryBook('Odd', 0)]);
      const { service, onSearch, onSaved, answerFor, saved, later } = await setup(['kirkus'], true, library);
      onSearch.mockImplementation((name, site) => (name === 'Odd' ? { results: [], failedEngines: 1, engines: 1 } : answerFor(name, site)));
      service.warm([book('Offer', false)], onSaved);
      for (let minute = 0; minute < 3 * 60; minute++) await later(MINUTE);
      expect(await saved('Offer')).toMatchObject({ status: 'found' });
    });

    it('simulates 31 hours on three UTC days of two-site fills with builds, opens and outages', async () => {
      // Midnights at 3 and 27 hours. Every step is a real timer, so outside the busy hours the sites ask for a minute between pages.
      vi.setSystemTime(new Date('2026-12-29T21:00:00Z'));
      const SPAN = 31 * HOUR;
      const dayOf = (at: number) => Math.floor((at + 21 * HOUR) / DAY);
      const busy = [
        { start: 0, end: HOUR },
        { start: 3 * HOUR, end: 4 * HOUR + 20 * MINUTE },
        { start: 28 * HOUR + 20 * MINUTE, end: 30 * HOUR + 20 * MINUTE },
      ];
      const crawlDelay = (at: number) => (busy.some(({ start, end }) => at >= start && at < end) ? {} : { crawlDelayMs: MINUTE });
      const epoch = Date.now();
      const books = Array.from({ length: 4_000 }, (_, i) => libraryBook(`L${i}`, i));
      const library = libraryOf(books);
      const { service, onSaved, onPage, onSearch, answerFor, asked, cache } = await setup(['kirkus', 'bookmarks'], true, library);
      const active = new Set<string>();
      const violations: string[] = [];
      const opens = new Map<string, number>();
      const faults = [HOUR + 1, 9 * HOUR + 1, 28 * HOUR + 50 * MINUTE + 1];
      const rests: { site?: string; start: number; end: number }[] = [{ start: HOUR, end: 3 * HOUR }];
      let draws = 0;
      random.mockImplementation(() => (draws++ % 10) / 10);
      let throttle = 0;
      let refused = false;
      guesses.mockImplementation((title, site) => [`https://${site}.test/review/${encodeURIComponent(title)}`]);
      const request = async (site: string) => {
        const at = Date.now();
        if (active.has(site)) violations.push(`overlap at ${site}`);
        active.add(site);
        const state = await cache.get<{ pausedUntil: number; cooldownUntil?: number }>('feel', 'critic-state', site);
        if (state && at < Math.max(state.pausedUntil, state.cooldownUntil ?? 0)) violations.push(`request during rest at ${site}`);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active.delete(site);
      };
      onPage.mockImplementation(async (name, url) => {
        const site = new URL(url).hostname.split('.')[0];
        await request(site);
        const at = Date.now() - epoch;
        if (at >= HOUR && at < 2 * HOUR) return { kind: 'failed', reason: 'timeout' };
        if (site === 'kirkus' && at >= 5 * HOUR && throttle < 3) {
          throttle++;
          rests.push({ site, start: at - 2, end: at + [2, 5, 10][throttle - 1] * MINUTE });
          return { kind: 'refused', reason: 'status', status: 429, retryAfterSeconds: 60 };
        }
        if (site === 'bookmarks' && at >= 4 * HOUR + 20 * MINUTE && !refused) {
          refused = true;
          rests.push({ site, start: at - 2, end: at + DAY });
          return { kind: 'refused', reason: 'status', status: 403 };
        }
        if (name === 'L1') return { kind: 'failed', reason: 'timeout', ...crawlDelay(at) };
        if (name === 'L2') return { kind: 'failed', reason: 'status 500', ...crawlDelay(at) };
        return Number(name.slice(1)) % 4 === 0
          ? { kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)), ...crawlDelay(at) }
          : { kind: 'failed', reason: 'status 404', ...crawlDelay(at) };
      });
      let searchFaults = 0;
      onSearch.mockImplementation(async (name, site) => {
        await request(site);
        if (searchFaults < faults.length && Date.now() - epoch >= faults[searchFaults]) {
          searchFaults++;
          rests.push({ start: Date.now() - epoch - 2, end: Date.now() - epoch + 5 * MINUTE });
          throw new WebSearchError('synthetic outage');
        }
        return Number(name.slice(1)) % 4 === 0 ? answerFor(name, site) : nothing;
      });
      const offers = Array.from({ length: 300 }, (_, i) => book(`R${i}`, false));
      const build = () => service.warm(offers, onSaved);
      build();
      const tick = setInterval(() => service.resume(onSaved), MINUTE);
      const builds = setInterval(build, 10 * HOUR);
      // Twenty-four opens while both sites run, twelve while one is paused.
      const openTimes = [
        ...Array.from({ length: 5 }, (_, i) => (3 + i * 11) * MINUTE),
        ...Array.from({ length: 7 }, (_, i) => 3 * HOUR + (5 + i * 10) * MINUTE),
        ...Array.from({ length: 12 }, (_, i) => 5 * HOUR + 30 * MINUTE + i * 110 * MINUTE),
        ...Array.from({ length: 12 }, (_, i) => 28 * HOUR + (30 + i * 12) * MINUTE),
      ];
      for (const [i, at] of openTimes.entries())
        setTimeout(() => {
          const name = `O${i}`;
          opens.set(name, Date.now() - epoch);
          service.open(opened(name));
        }, at);
      for (const [name, at] of [
        ['L1', 40 * MINUTE],
        ['L2', 8 * HOUR],
        ['L1', 29 * HOUR],
      ] as const)
        setTimeout(() => service.open(opened(name)), at);
      const changes: { name: string; kind: string; at: number }[] = [];
      for (const [index, at] of [3 * HOUR + 10 * MINUTE, 12 * HOUR, 29 * HOUR + 40 * MINUTE].entries()) {
        for (const [kind, name, id, group] of [
          ['added', `N${index}`, 30_000 + index, 5],
          ['rated', `L${3_800 + index}`, 3_800 + index, 3],
          ['started', `L${3_900 + index}`, 3_900 + index, 2],
        ] as const)
          setTimeout(() => {
            changes.push({ name, kind, at });
            library.put(libraryBook(name, id, group));
          }, at);
      }
      await pass(SPAN - 1);
      clearInterval(tick);
      clearInterval(builds);

      expect(violations).toEqual([]);
      const offset = START.getTime() - epoch;
      const searches = asked.filter(({ kind }) => kind === 'search');
      for (const { start } of busy)
        expect(searches.filter(({ at }) => at + offset >= start && at + offset < start + HOUR).length).toBeGreaterThan(250);
      expect(asked.some(({ name }) => name === 'L3799')).toBe(false);
      expect(throttle).toBe(3);
      expect(refused).toBe(true);
      expect(searchFaults).toBe(3);
      for (let i = 1; i < searches.length; i++) expect(searches[i].at - searches[i - 1].at).toBeGreaterThanOrEqual(10_002);

      expect(await service.switches()).toMatchObject({ kirkus: true, bookmarks: true, offReason: {} });
      const changeWaits = changes.flatMap(({ name, kind, at }) =>
        ['kirkus', 'bookmarks'].map((site) => {
          const wait = asked.find((request) => request.site === site && request.name === name)!.at + offset - at;
          const rest = rests.find((entry) => entry.site === site && at >= entry.start && at < entry.end);
          expect(wait - (rest ? rest.end - at : 0)).toBeLessThanOrEqual(10 * MINUTE);
          return { kind, site, seconds: Math.round(wait / 1_000) };
        }),
      );
      const daily = Array.from({ length: 3 }, () => ({ pages: 0, searches: 0, finds: 0, siteAnswers: 0, books: new Set<string>() }));
      for (const request of asked) daily[dayOf(request.at + offset)][request.kind === 'page' ? 'pages' : 'searches']++;
      let longest = 0;
      let longestOutsideTrouble = 0;
      let checkedOpens = 0;
      const answeredAt: number[] = [];
      for (const site of ['kirkus', 'bookmarks']) {
        const pages = asked.filter((r) => r.site === site && r.kind === 'page');
        for (let i = 1; i < pages.length; i++) expect(pages[i].at - pages[i - 1].at).toBeGreaterThanOrEqual(2_002);
        const quiet = pages.filter(({ at }) => at + offset >= 6 * HOUR && at + offset < 28 * HOUR);
        for (let i = 1; i < quiet.length; i++) expect(quiet[i].at - quiet[i - 1].at).toBeGreaterThanOrEqual(MINUTE);
        for (const name of [...[...books, ...offers].map(({ title }) => title.split(' ')[1]), 'N0', 'N1', 'N2', ...opens.keys()]) {
          const saved = await cache.get<{ status: string; savedAt: number }>('feel', 'critic-page', `${site}:${workKey(book(name))}`);
          const answered = saved?.status === 'found' || saved?.status === 'not reviewed';
          const open = opens.get(name);
          if (open !== undefined) {
            const troubled = rests.some((rest) => (!rest.site || rest.site === site) && open < rest.end && open + 2 * MINUTE >= rest.start);
            if (!troubled) expect(answered).toBe(true);
            if (answered) {
              const wait = saved.savedAt - epoch - open;
              longest = Math.max(longest, wait);
              if (!troubled) {
                checkedOpens++;
                longestOutsideTrouble = Math.max(longestOutsideTrouble, wait);
                expect(wait).toBeLessThanOrEqual(2 * MINUTE);
              }
            }
          }
          if (!answered) continue;
          const day = daily[dayOf(saved.savedAt - epoch)];
          day.siteAnswers++;
          answeredAt.push(saved.savedAt - epoch);
          day.books.add(name);
          if (saved.status === 'found') day.finds++;
        }
      }
      expect(checkedOpens).toBeGreaterThan(50);
      for (const { start } of busy) expect(answeredAt.filter((at) => at >= start && at < start + HOUR).length).toBeGreaterThan(300);
      console.info(
        JSON.stringify({
          daily: daily.map(({ books, ...counts }) => ({ ...counts, booksAnswered: books.size })),
          longestOpenedWaitMs: longest,
          longestOutsideTroubleMs: longestOutsideTrouble,
          changeWaits,
          badBookRequests: asked.filter(({ name }) => name === 'L1' || name === 'L2').length,
        }),
      );
    });

    it('simulates five UTC days of a small library that is soon answered', async () => {
      vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
      const epoch = Date.now();
      const sites = ['kirkus', 'bookmarks'] as const;
      const bad = ['L3', 'L50', 'L399'];
      const library = libraryOf(Array.from({ length: 400 }, (_, i) => libraryBook(`L${i}`, i)));
      const { service, onSaved, onPage, onSearch, asked, cache } = await setup([...sites], true, library);
      guesses.mockImplementation((title, site) => [`https://${site}.test/review/${encodeURIComponent(title)}`]);
      onSearch.mockReturnValue(nothing);
      const timedOut = new Set<string>();
      onPage.mockImplementation((name, url) => {
        if (bad.includes(name)) return { kind: 'failed', reason: 'status 500' };
        if (name.startsWith('O') && !timedOut.has(url)) {
          timedOut.add(url);
          return { kind: 'failed', reason: 'timeout' };
        }
        return { kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) };
      });
      const events: { name: string; at: number }[] = [];
      for (let day = 0; day < 5; day++) {
        // Only the three bad books are left to ask for on the third and fourth day.
        if (day === 2 || day === 3) continue;
        // The second is opened while the bad books have their daily turn.
        for (const [name, hour] of [[`O${day}`, 15], ...(day ? [[`O${day}b`, day === 1 ? 1.3 : 3] as const] : [])] as const) {
          const openAt = day * DAY + hour * HOUR;
          events.push({ name, at: openAt });
          setTimeout(() => service.open(opened(name)), openAt);
        }
        for (const [i, group] of ([2, 3, 5] as const).entries()) {
          const at = day * DAY + (6 + 3 * i) * HOUR + 7 * MINUTE;
          events.push({ name: `N${day}x${i}`, at });
          setTimeout(() => library.put(libraryBook(`N${day}x${i}`, 1_000 + day * 10 + i, group)), at);
        }
      }
      const tick = setInterval(() => service.resume(onSaved), MINUTE);
      await pass(5 * DAY - 1);
      clearInterval(tick);

      expect(await service.switches()).toMatchObject({ kirkus: true, bookmarks: true, offReason: {} });
      const waits: number[] = [];
      for (const { name, at } of events)
        for (const site of sites) {
          const saved = await cache.get<{ status: string; savedAt: number }>('feel', 'critic-page', `${site}:${workKey(book(name))}`);
          expect(saved?.status).toBe('found');
          waits.push(saved!.savedAt - epoch - at);
        }
      // A site down to its bad books is asked once an hour, so a new book may wait that long.
      expect(Math.max(...waits)).toBeLessThanOrEqual(HOUR);
      expect(waits.filter((wait) => wait > 10 * MINUTE).length).toBeLessThanOrEqual(6);
      // The first day's rests come from three books that are still new then.
      const rests = warn.mock.calls.map(([message]) => Number(/critic_cooldown\].* cooldownUntil=(\d+)/.exec(String(message))?.[1]) - epoch);
      expect(Math.max(...rests)).toBeLessThan(DAY);
      expect(library.walks()).toBeLessThanOrEqual(2 * 5 * 8);
      console.info(
        JSON.stringify({
          small: {
            longestWaitS: Math.max(...waits) / 1_000,
            walks: library.walks(),
            queries: library.criticPage.mock.calls.length,
            requests: asked.length,
          },
        }),
      );
    }, 30_000);

    it('gives a book added between two walks its place within ten minutes, without a whole new walk', async () => {
      const library = libraryOf(Array.from({ length: 250 }, (_, i) => libraryBook(`L${i}`, i)));
      const { service, asked, later } = await setup(['kirkus', 'bookmarks'], true, library);
      guesses.mockImplementation((title, site) => [`https://${site}.test/review/${encodeURIComponent(title)}`]);
      for (let minute = 0; minute < 180; minute++) await later(MINUTE);
      const walks = library.walks();
      library.put(libraryBook('New', 900, 2));
      const since = asked.length;
      for (let minute = 0; minute < 10; minute++) await later(MINUTE);
      expect(
        asked
          .slice(since)
          .map(({ name, site }) => `${name} ${site}`)
          .sort(),
      ).toEqual(['New bookmarks', 'New kirkus']);
      expect(library.walks()).toBe(walks);
      expect(await service.switches()).toMatchObject({ kirkus: true, bookmarks: true });
    });

    it('goes past library books that need a search while searches rest, and comes back to them', async () => {
      const books = [
        ...Array.from({ length: 250 }, (_, i) => libraryBook(`S${i}`, i)),
        ...Array.from({ length: 250 }, (_, i) => libraryBook(`P${i}`, 1_000 + i)),
      ];
      const library = libraryOf(books);
      const { service, onSearch, names, later, answerFor, saved } = await setup(['kirkus'], true, library);
      guesses.mockImplementation((title) => (title.startsWith('Secret P') ? [`https://kirkus.test/review/${encodeURIComponent(title)}`] : []));
      onSearch.mockRejectedValue(new WebSearchError('fixture outage'));
      for (let minute = 0; minute < 60; minute++) await later(MINUTE);
      expect(names('page')).toEqual(books.slice(250).map(({ title }) => title.split(' ')[1]));
      expect(library.criticPage.mock.calls.length).toBeLessThan(60);
      const walks = library.walks();
      onSearch.mockImplementation(answerFor);
      for (let minute = 0; minute < 3 * 60; minute++) await later(MINUTE);
      for (const name of ['S0', 'S249']) expect(await saved(name)).toMatchObject({ status: 'found' });
      expect(library.walks()).toBeLessThanOrEqual(walks + 1);
      expect(new Set(names('page')).size).toBe(names('page').length);
      expect(await service.switches()).toMatchObject({ kirkus: true });
    });

    it('takes retries that come due one after another together, in at most one walk an hour', async () => {
      const library = libraryOf(Array.from({ length: 600 }, (_, i) => libraryBook(`L${i}`, i)));
      const { service, cache, names, onSearch, later } = await setup(['kirkus'], true, library);
      onSearch.mockReturnValue(nothing);
      // Two hundred failed a day ago, one every three minutes, so they come due over ten hours.
      for (let i = 0; i < 600; i++)
        await cache.set('feel', 'critic-page', `kirkus:${workKey(book(`L${i}`))}`, {
          status: i < 200 ? 'failed' : 'not reviewed',
          savedAt: START.getTime() - (i < 200 ? DAY - (i + 1) * 3 * MINUTE : 0),
        });
      for (let minute = 0; minute < 12 * 60; minute++) await later(MINUTE);
      expect(new Set(names('search')).size).toBe(200);
      expect(library.walks()).toBeLessThanOrEqual(12);
      expect(await service.switches()).toMatchObject({ kirkus: true });
    });

    it('rests six hours after a walk that found nothing, or until a saved retry is due', async () => {
      const books = Array.from({ length: 250 }, (_, i) => ({ ...book(`L${i}`, false), bookId: i, group: 6 as const }));
      const library = libraryOf(books);
      const { service, cache, asked, later } = await setup(['kirkus'], true, library);
      const answer = (name: string, status: string, savedAt: number) =>
        cache.set('feel', 'critic-page', `kirkus:${workKey(book(name))}`, { status, savedAt });
      for (let i = 0; i < 250; i++) await answer(`L${i}`, 'not reviewed', START.getTime());
      const { walks } = library;
      const minutes = async (count: number) => {
        for (let minute = 0; minute < count; minute++) await later(MINUTE);
      };
      await later(0);
      expect(walks()).toBe(1);
      await minutes(6 * 60 - 1);
      expect(walks()).toBe(1);
      service.open(opened('Opened'));
      await pass(0);
      expect(asked.map(({ name }) => name)).toEqual(['Opened', 'Opened']);
      await answer('L7', 'failed', Date.now() - DAY + 2 * HOUR);
      await minutes(1);
      expect(walks()).toBe(2);
      await minutes(119);
      expect(walks()).toBe(3);
      expect(asked.at(-1)?.name).toBe('L7');
    });

    it('reads the likely address of a second opened book while the first needs a resting search', async () => {
      const { service, onSearch, asked, onSaved } = await setup();
      guesses.mockImplementation((title) => (/Second|Build/.test(title) ? [`https://kirkus.test/review/${encodeURIComponent(title)}`] : []));
      onSearch.mockRejectedValue(new WebSearchError('fixture outage'));
      service.warm([book('Outage')], onSaved);
      await pass(0);
      service.warm([book('Build')], onSaved);
      service.open(opened('Second'));
      service.open(opened('First'));
      await pass(MINUTE);
      expect(asked.map(({ name }) => name)).toEqual(['Outage', 'Second', 'Build']);
    });

    it('tries a book in trouble again after each cooldown, so a short outage does not cost it a day', async () => {
      const { service, onPage, saved, names, later } = await setup();
      guesses.mockReturnValue(['https://kirkus.test/review/Secret%20Open']);
      onPage.mockImplementation((name, url) =>
        Date.now() < START.getTime() + 7 * MINUTE
          ? { kind: 'failed', reason: 'timeout' }
          : { kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) },
      );
      service.open(opened('Open'));
      for (let minute = 0; minute < 10; minute++) await later(MINUTE);
      expect(names('page')).toHaveLength(3);
      expect(await saved('Open')).toMatchObject({ status: 'found' });
    });

    it('takes a likely address that leads elsewhere as no such page, never as trouble with the site', async () => {
      const { service, cache, onPage, onSearch, names, onSaved } = await setup();
      guesses.mockImplementation((title) => [`https://kirkus.test/review/${encodeURIComponent(title)}`]);
      onPage.mockReturnValue({ kind: 'page', url: 'https://kirkus.test/', html: '<html>' });
      onSearch.mockReturnValue(nothing);
      const books = Array.from({ length: 6 }, (_, i) => `N${i}`);
      service.warm(
        books.map((name) => book(name)),
        onSaved,
      );
      await pass(2 * MINUTE);
      expect(names('page')).toEqual(books);
      expect(warn).not.toHaveBeenCalled();
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pausedUntil: 0, pauses: 0 });
    });

    it('does not predict a lookup soon for a refused book behind a library walk, unless it is opened again', async () => {
      const library = { criticPage: vi.fn().mockResolvedValue([]) };
      const { service, cache } = await setup(['kirkus'], true, library);
      await cache.set('feel', 'critic-attempt', `kirkus:${workKey(book('Open'))}`, { refused: true });
      expect(await service.openStatus(opened('Open'), false)).toBe('stopped');
      expect(await service.openStatus(opened('Open'))).toBe('queued');
    });

    it('predicts a same-response lookup and excludes saved answers, pauses, missing search and later attempts', async () => {
      const { cache, service } = await setup();
      const status = () => service.openStatus(opened('Open'));
      expect(await status()).toBe('queued');
      const key = `kirkus:${workKey(book('Open'))}`;
      await cache.set('feel', 'critic-page', key, { status: 'failed', savedAt: Date.now() });
      expect(await status()).toBe('stopped');
      await cache.set('feel', 'critic-page', key, { status: 'failed', savedAt: Date.now() - DAY });
      expect(await status()).toBe('queued');
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: Date.now() + MINUTE, pauses: 1 });
      expect(await status()).toBe('stopped');
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, cooldownUntil: Date.now() + HOUR });
      expect(await status()).toBe('stopped');
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, cooldownUntil: Date.now() + MINUTE });
      expect(await status()).toBe('queued');
      await cache.set('feel', 'critic-page', key, { status: 'not reviewed', savedAt: Date.now() });
      expect(await status()).toBe('complete');
      await cache.set('feel', 'critic-page', key, { status: 'not reviewed', savedAt: Date.now() - 91 * DAY });
      await cache.set('web-lists', 'settings', 'v1', {});
      expect(await status()).toBe('stopped');
      await service.setSwitch('kirkus', false);
      expect(await status()).toBeUndefined();
      vi.spyOn(cache, 'get').mockRejectedValueOnce(new Error('cache unavailable'));
      expect(await status()).toBeUndefined();
    });
    it('only predicts a lookup during a long search rest when a likely address remains', async () => {
      const { service, onSearch, onSaved } = await setup();
      onSearch.mockRejectedValue(new WebSearchError('fixture outage'));
      service.warm([book('Background')], onSaved);
      await pass(35 * MINUTE);
      expect(await service.openStatus(opened('Priority'))).toBe('stopped');
      guesses.mockReturnValue(['https://kirkus.test/review/Secret%20Priority']);
      expect(await service.openStatus(opened('Priority'))).toBe('queued');
    });
  });

  describe('finding a page', () => {
    it('reads one page per book, ten seconds between searches, and tells of own books only', async () => {
      const { service, asked, onSaved, waiting } = await setup();
      service.warm([book('One'), book('Two', false), book('One')], onSaved);
      expect(asked).toEqual([]);
      await pass(HOUR);
      expect(asked.map(({ kind, name, at }) => [kind, name, at])).toEqual([
        ['search', 'One', 0],
        ['page', 'One', 0],
        ['search', 'Two', CRITIC_SEARCH_SPACING_MS],
        ['page', 'Two', CRITIC_SEARCH_SPACING_MS],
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

    it('keeps two sites side by side, with ten seconds between any two searches', async () => {
      const { service, asked, onSaved } = await setup(['kirkus', 'bookmarks']);
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      const searches = asked.filter(({ kind }) => kind === 'search');
      expect(searches.map(({ site }) => site)).toEqual(['kirkus', 'bookmarks', 'kirkus', 'bookmarks']);
      for (const [index, { at }] of searches.entries())
        if (index) expect(at - searches[index - 1].at).toBeGreaterThanOrEqual(CRITIC_SEARCH_SPACING_MS);
    });

    it('runs one fill a site at a time, and a running fill takes the books added', async () => {
      const { service, asked, onSaved } = await setup();
      service.warm([book('One')], onSaved);
      service.warm([book('Two')], onSaved);
      service.resume(onSaved);
      await pass(HOUR);
      const searches = asked.filter(({ kind }) => kind === 'search');
      expect(searches.map(({ name }) => name).sort()).toEqual(['One', 'Two']);
      expect(searches[1].at - searches[0].at).toBeGreaterThanOrEqual(CRITIC_SEARCH_SPACING_MS);
    });

    it('keeps every offered book that still needs a page up to the waiting limit', async () => {
      const { service, saved, onSaved, waiting } = await setup();
      service.warm([book('Done')], onSaved);
      await pass(HOUR);
      expect(await saved('Done')).toMatchObject({ status: 'found' });
      const books = Array.from({ length: CRITIC_BOOKS_PER_WARM + 5 }, (_, index) => book(`N${index}`));
      service.warm([book('Done'), ...books], onSaved);
      await pass(0);
      // The first has been read by now.
      expect(await waiting()).toEqual(books.slice(1).map(({ title }) => title.split(' ')[1]));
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
      ['a skipped page', { kind: 'skipped', reason: 'size' }],
      ['an unreadable page', { kind: 'page', url: 'https://kirkus.test/review/x', html: 'null' }],
      ['a page the parser breaks on', { kind: 'page', url: 'https://kirkus.test/review/x', html: '<html>' }],
      ['a redirect to another site', { kind: 'page', url: 'https://elsewhere.test/review/x', html: JSON.stringify(page('Secret One')) }],
    ])('asks again after two minutes, and after a day once others were answered, without a build, for %s', async (_, outcome) => {
      const { cache, service, names, onPage, onSaved, saved, later, waiting } = await setup();
      onPage.mockReturnValueOnce(outcome);
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await saved('One')).toBeUndefined();
      await later(2 * MINUTE);
      expect(await saved('One')).toMatchObject({ status: 'found' });

      const good = (name: string, url: string): PageOutcome => ({ kind: 'page', url, html: JSON.stringify(page(`Secret ${name}`)) });
      onPage.mockImplementation((name, url) => (name === 'Bad' ? outcome : good(name, url)));
      service.warm([book('Bad')], onSaved);
      await pass(0);
      for (let minute = 0; minute < 16; minute++) await later(MINUTE);
      service.warm([book('Good')], onSaved);
      for (let minute = 0; minute < 120; minute++) await later(MINUTE);
      const failed = await cache.get<{ savedAt: number }>('feel', 'critic-page', `kirkus:${workKey(book('Bad'))}`);
      expect(failed).toEqual({ status: 'failed', savedAt: expect.any(Number) });
      expect(await waiting()).toEqual(['Bad']);
      const asked = names('page').length;
      onPage.mockImplementation(good);
      await later(failed!.savedAt + DAY - MINUTE - Date.now());
      expect(names('page')).toHaveLength(asked);
      await later(MINUTE);
      await pass(MINUTE);
      expect(names('page')).toHaveLength(asked + 1);
      expect(await saved('Bad')).toMatchObject({ status: 'found' });
      expect(await waiting()).toEqual([]);
    });

    it.each(['timeout', 'status 500'])('retries a %s on its page at growing waits before it marks that book failed', async (reason) => {
      const { service, asked, onPage, onSaved, later, saved } = await setup();
      onPage.mockReturnValue({ kind: 'failed', reason });
      service.warm([book('A')], onSaved);
      await pass(0);
      for (let minute = 0; minute < 16; minute++) await later(MINUTE);
      expect(await saved('A')).toBeUndefined();
      await later(MINUTE);
      expect(asked.filter(({ kind }) => kind === 'page').map(({ at }) => at / MINUTE)).toEqual([0, 2, 7, 17]);
      expect(asked.filter(({ kind }) => kind === 'search')).toHaveLength(1);
      expect(await saved('A')).toMatchObject({ status: 'failed' });
      // With nothing else to ask for, its repeats count for the site.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[discover.critic_cooldown]'));
    });

    it('starts the two-minute cooldown after three unreadable pages', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation((_, url) => ({ kind: 'page', url, html: 'null' }));
      service.warm(
        ['A', 'B', 'C', 'D'].map((name) => book(name)),
        onSaved,
      );
      await pass(THREE_SEARCHES);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.critic_cooldown]'));
      await later(2 * MINUTE - 1);
      expect(names('page')).toHaveLength(3);
      await later(1);
      expect(names('page')).toEqual(['A', 'B', 'C', 'D']);
    });

    it('does not count failures that are not in a row', async () => {
      const { service, names, onPage, onSaved } = await setup();
      onPage.mockReturnValueOnce({ kind: 'failed', reason: 'timeout' }).mockReturnValueOnce({ kind: 'failed', reason: 'status 500' });
      service.warm(
        ['A', 'B', 'C', 'D', 'E'].map((name) => book(name)),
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

    it('keeps an opened book first through an outage, but for every fourth try', async () => {
      const { service, names, onSearch, onSaved, later, waiting } = await setup();
      onSearch.mockReturnValue({ results: [], failedEngines: 1, engines: 1 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(0);
      await later(5 * MINUTE);
      service.open(opened('Two'));
      await later(10 * MINUTE);
      await later(20 * MINUTE);
      expect(names('search')).toEqual(['One', 'Two', 'Two', 'Two']);
      await later(40 * MINUTE);
      expect(names('search').at(-1)).toBe('One');
      await later(HOUR);
      expect(names('search').at(-1)).toBe('Two');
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
      expect(searches().slice(7)).toEqual([255, 255 + 1 / 6, 255 + 2 / 6]);
      down = true;
      service.warm([book('D')], onSaved);
      await minutes(16);
      expect(searches().slice(10)).toEqual([261, 266, 276]);
      expect(warn.mock.calls.slice(7).map(([line]) => /rest for (\d+) minutes$/.exec(String(line))?.[1])).toEqual(['5', '10', '20']);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pausedUntil: 0, pauses: 0 });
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

  describe('saved rows from older versions', () => {
    it('ignores a spent legacy page cap and handles waiting books the same day', async () => {
      const { cache, service, names, onSaved, waiting } = await setup();
      const legacy = { pages: CRITIC_PAGES_PER_DAY, searches: 0 };
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, legacy);
      service.warm([book('One'), book('Two')], onSaved);
      await pass(MINUTE);
      expect(names('search')).toEqual(['One', 'Two']);
      expect(names('page')).toEqual(['One', 'Two']);
      expect(await cache.get('feel', 'critic-days', `kirkus:${TODAY}`)).toEqual(legacy);
      expect(await waiting()).toEqual([]);
    });

    it('ignores a spent legacy search cap', async () => {
      const { cache, service, names, onSearch, onSaved } = await setup();
      onSearch.mockReturnValue(nothing);
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: 0, searches: CRITIC_SEARCHES_PER_DAY });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual(['One', 'Two']);
    });

    it('goes on from the saved list and honors a legacy pause after restart', async () => {
      const { cache, service, create, names, onSaved, later } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: START.getTime() + DAY, pauses: 1 });
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(names('search')).toEqual([]);
      const restarted = create();
      await later(DAY - HOUR - 1, restarted);
      expect(names('page')).toEqual([]);
      await later(1, restarted);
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
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({
        pausedUntil: START.getTime() + DAY,
        pauses: 1,
        dayAnswered: false,
      });
      await later(DAY);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pausedUntil: 0, pauses: 0, dayAnswered: true });
    });

    it.each<PageOutcome>([refused, { kind: 'refused', reason: 'status', status: 200, challenge: true }])(
      'turns the site off at the third refusal, keeps what it showed, and stays off until an admin turns it on: %o',
      async (outcome) => {
        const { cache, service, create, asked, onPage, onSaved, later } = await setup();
        service.warm([book('Zero')], onSaved);
        await pass(5 * MINUTE);
        onPage.mockReturnValue(outcome);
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
      },
    );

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
    it('sends no search for a site turned off while it waits its turn, and calls that no outage', async () => {
      const { service, asked, onSaved, later } = await setup(['kirkus', 'bookmarks']);
      service.warm([book('One')], onSaved);
      await pass(CRITIC_SEARCH_SPACING_MS - 1);
      await service.setSwitch('bookmarks', false);
      await pass(HOUR);
      expect(asked.map(({ site }) => site)).toEqual(['kirkus', 'kirkus']);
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

    it('puts a refused book behind the others and still gives it a later turn', async () => {
      const { service, names, onPage, onSaved, later } = await setup();
      onPage.mockReturnValueOnce({ kind: 'refused', reason: 'robots' });
      service.warm([book('Refused'), book('Untried')], onSaved);
      await pass(0);
      await later(DAY);
      await pass(CRITIC_SEARCH_SPACING_MS);
      expect(names('page')).toEqual(['Refused', 'Untried', 'Refused']);
    });

    it('asks first for the failed book tried longest ago', async () => {
      const { cache, service, names, onSaved } = await setup();
      for (const [index, name] of ['D', 'A', 'B', 'C'].entries()) {
        await cache.set('feel', 'critic-page', `kirkus:${workKey(book(name))}`, { savedAt: START.getTime() - DAY - HOUR + index, status: 'failed' });
      }
      service.warm(
        ['C', 'B', 'A', 'D'].map((name) => book(name)),
        onSaved,
      );
      await pass(MINUTE);
      expect(names('page')).toEqual(['D', 'A', 'B', 'C']);
    });

    it.each<[string, PageOutcome]>([
      ['failed pages', { kind: 'skipped', reason: 'type' }],
      ['unreadable pages', { kind: 'page', url: 'https://kirkus.test/review/x', html: 'null' }],
    ])('counts %s across fills and restarts', async (_, outcome) => {
      const { cache, service, create, names, onPage, onSaved, later } = await setup();
      onPage.mockReturnValue(outcome);
      service.warm([book('A'), book('B')], onSaved);
      await pass(MINUTE);
      expect(names('page')).toEqual(['A', 'B']);
      const restarted = create();
      restarted.warm([book('C'), book('D')], onSaved);
      await pass(0);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: Date.now() + 2 * MINUTE, pauses: 0 });
      await later(2 * MINUTE, restarted);
      expect(names('page')).toEqual(['A', 'B', 'C', 'D']);
    });

    it('cools down without another refusal when robots.txt could not be reached', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 2 });
      onPage.mockReturnValue({ kind: 'refused', reason: 'robots', unread: true });
      service.warm([book('One')], onSaved);
      await pass(0);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ cooldownUntil: START.getTime() + 2 * MINUTE, pauses: 2 });
      await later(2 * MINUTE - 1);
      expect(names('page')).toHaveLength(1);
      await later(1);
      await later(5 * MINUTE);
      expect(names('page')).toHaveLength(3);
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: {} });
    });

    it('records readability on the UTC day the page answers', async () => {
      vi.setSystemTime(new Date('2026-12-28T23:59:50Z'));
      const { cache, service, onSearch, onSaved, answerFor } = await setup();
      onSearch.mockImplementation(async (name, site) => {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return answerFor(name, site);
      });
      service.warm([book('One')], onSaved);
      await pass(HOUR);
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ day: '2026-12-29', dayAnswered: true });
      expect(await cache.get('feel', 'critic-days', `kirkus:${TODAY}`)).toBeUndefined();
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
    ])('stays on after three whole UTC days of %s, is asked once an hour, and goes back to its pace at the first good page', async (_, outcome) => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      service.warm([book('Zero')], onSaved);
      await pass(MINUTE);
      onPage.mockImplementation(outcome);
      service.warm(many, onSaved);
      await pass(3 * CRITIC_SEARCH_SPACING_MS);
      for (let day = 0; day < 3; day++) await nextDay(later);
      expect((await state(cache))?.badDays).toBe(2);
      expect(await service.failingSince()).toEqual({});
      await nextDay(later);
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: {} });
      const { kirkus: since } = await service.failingSince();
      expect(Date.parse(since!) - START.getTime()).toBeLessThan(HOUR);
      const before = names('page').length;
      for (let minute = 0; minute < 10 * 60; minute++) await later(MINUTE);
      expect(names('page').length - before).toBeGreaterThanOrEqual(9);
      expect(names('page').length - before).toBeLessThanOrEqual(11);
      onPage.mockImplementation(good);
      for (let minute = 0; minute < 2 * 60; minute++) await later(MINUTE);
      expect(names('page').length - before).toBeGreaterThan(40);
      expect(await service.failingSince()).toEqual({});
      expect(await state(cache)).not.toHaveProperty('failingSince');
    });

    it('asks a failing site for opened books first, yet lets another book show that it works again', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      const since = new Date(START.getTime() - 4 * DAY).toISOString();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, badDays: 3, failingSince: Date.parse(since) });
      expect(await service.failingSince()).toEqual({ kirkus: since });
      onPage.mockImplementation((name, url) => (name === 'Opened' ? { kind: 'failed', reason: 'status 500' } : good(name, url)));
      service.warm(many, onSaved);
      service.open(opened('Opened'));
      for (let minute = 0; minute < 2 * 60 + 30; minute++) await later(MINUTE);
      expect(names('page')).toEqual(['Opened', 'Opened', 'Opened']);
      for (let minute = 0; minute < 3 * 60; minute++) await later(MINUTE);
      expect(await service.failingSince()).toEqual({});
      expect(names('page').length).toBeGreaterThan(40);
    });

    it('keeps to one page an hour, three of four for an opened book that was put off', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, badDays: 3, lastBadDay: '2026-12-20' });
      onPage.mockImplementation(failed('status 500'));
      service.warm(many, onSaved);
      service.open(opened('Opened'));
      for (let minute = 0; minute < 16 * 60; minute++) await later(MINUTE);
      const pages = names('page');
      expect(pages.length).toBeGreaterThanOrEqual(14);
      expect(pages.length).toBeLessThanOrEqual(17);
      expect(pages.filter((name) => name === 'Opened').length).toBeGreaterThanOrEqual(10);
      expect(await service.failingSince()).toEqual({ kirkus: '2026-12-20T00:00:00.000Z' });
    });

    it('turns a site on again that an earlier version turned off as failing, and no other', async () => {
      const { cache, service } = await setup();
      const save = (offReason: object) => cache.set('feel', 'critic-settings', 'switches', { kirkus: false, bookmarks: false, offReason });
      await save({ kirkus: 'failing', bookmarks: 'blocked' });
      // That version saved no start.
      await cache.set('feel', 'critic-state', 'kirkus', { pausedUntil: 0, pauses: 0, badDays: 3, lastBadDay: '2026-12-20' });
      expect(await service.failingSince()).toEqual({ kirkus: '2026-12-20T00:00:00.000Z' });
      expect(await service.switches()).toEqual({ kirkus: true, bookmarks: false, offReason: { bookmarks: 'blocked' } });
      await service.setSwitch('kirkus', false);
      expect(await service.switches()).toEqual({ kirkus: false, bookmarks: false, offReason: { bookmarks: 'blocked' } });
      await save({});
      expect(await service.switches()).toMatchObject({ kirkus: false, bookmarks: false });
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

    it('starts again after one good page, even when another fill fails on that same day', async () => {
      const { cache, service, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(unreadable);
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      await nextDay(later);
      await nextDay(later);
      expect((await state(cache))?.badDays).toBe(2);
      const read = names('page').length;
      onPage.mockImplementation((name, url) => (names('page').length === read + 1 ? good(name, url) : unreadable(name, url)));
      await later(HOUR);
      await pass(3 * CRITIC_SEARCH_SPACING_MS);
      expect(names('page').length).toBe(read + 4);
      expect(await state(cache)).toMatchObject({ pausedUntil: 0, pauses: 0, badDays: 0, dayAnswered: true });
      await later(11 * HOUR);
      expect((await state(cache))?.badDays).toBe(0);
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

    it('backs off to one page an hour after a prolonged network outage and restart', async () => {
      const { service, create, names, onPage, onSaved, later } = await setup();
      onPage.mockImplementation(failed('timeout'));
      service.warm(many, onSaved);
      await pass(THREE_SEARCHES);
      expect(names('page')).toHaveLength(3);
      const restarted = create();
      for (const delay of [2, 5, 10, 30]) await later(delay * MINUTE, restarted);
      expect(names('page')).toHaveLength(7);
      await later(HOUR - 1, restarted);
      expect(names('page')).toHaveLength(7);
      await later(1, restarted);
      expect(names('page')).toHaveLength(8);
      await later(HOUR, restarted);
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

    it('are read before any search, paced and counted in the fill log', async () => {
      const { cache, service, asked, onSaved, saved } = await setup();
      service.warm([book('One'), book('Two')], onSaved);
      await pass(HOUR);
      expect(asked.map(({ kind, name, at }) => [kind, name, at])).toEqual([
        ['page', 'One', 0],
        ['page', 'Two', PAGE_GAP],
      ]);
      expect(await saved('One')).toMatchObject({ status: 'found', url: address('Secret One') });
      expect(await days(cache)).toBeUndefined();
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
        ['page', PAGE_GAP],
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
      const { cache, service, names, onPage, onSaved, saved, later } = await setup();
      onPage.mockImplementation((name, url) => (isGuess(url) ? outcome(name, url) : good(name, url)));
      const books = ['A', 'B', 'C', 'D'];
      service.warm(
        books.map((name) => book(name)),
        onSaved,
      );
      await pass(HOUR);
      for (let minute = 0; minute < 11; minute++) await later(MINUTE);
      expect(names('search')).toEqual(books);
      for (const name of books) expect(await saved(name)).toMatchObject({ status: 'found', url: `https://kirkus.test/review/Secret%20${name}` });
      expect(await cache.get('feel', 'critic-state', 'kirkus')).toMatchObject({ pausedUntil: 0, pauses: 0 });
      expect(warn.mock.calls.every(([line]) => String(line).includes('[discover.critic_cooldown]'))).toBe(true);
    });

    it('are asked once, whatever comes after: an outage, a restart or an unsure search, and again after 90 days', async () => {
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
      expect(guessed(pages)).toEqual([address('Secret One'), address('Secret One')]);
    });

    it.each(['timeout', 'status 500'])('keeps a guessed address after %s and reads it again the next day', async (reason) => {
      const { cache, service, pages, names, onPage, onSearch, onSaved, saved, later } = await setup();
      for (let i = 0; i < 4; i++) onPage.mockReturnValueOnce({ kind: 'failed', reason });
      onSearch.mockReturnValue(nothing);
      service.warm([book('One')], onSaved);
      await pass(0);
      for (let minute = 0; minute < 60; minute++) await later(MINUTE);
      expect(names('search')).toEqual(['One', 'One', 'One']);
      expect(await cache.get('feel', 'critic-guess', `kirkus:${workKey(book('One'))}`)).toBeUndefined();
      expect(await saved('One')).toMatchObject({ status: 'failed' });
      await later(DAY);
      expect(guessed(pages)).toHaveLength(5);
      expect(await saved('One')).toMatchObject({ status: 'found' });
    });

    it('cools a site after three consecutive guessed-page failures', async () => {
      const { service, names, onPage, onSaved } = await setup();
      onPage.mockReturnValue({ kind: 'failed', reason: 'timeout' });
      service.warm(
        ['A', 'B', 'C', 'D'].map((name) => book(name)),
        onSaved,
      );
      await pass(30 * MINUTE);
      expect(names('page')).toEqual(['A', 'B', 'C']);
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[discover.critic_cooldown]'));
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

    it('keeps reading guesses between searches', async () => {
      const { service, asked, onPage, onSaved } = await setup();
      onPage.mockImplementation((name, url) => (isGuess(url) && name !== 'E' ? gone : good(name, url)));
      service.warm(
        ['A', 'B', 'C', 'D', 'E'].map((name) => book(name)),
        onSaved,
      );
      await pass(MINUTE);
      const searches = asked.filter(({ kind }) => kind === 'search');
      const pages = asked.filter(({ kind }) => kind === 'page');
      expect(searches.map(({ name }) => name)).toEqual(['A', 'B', 'C', 'D']);
      expect(searches[1].at - searches[0].at).toBe(CRITIC_SEARCH_SPACING_MS);
      expect(pages.slice(0, 3).map(({ name, at }) => [name, at])).toEqual([
        ['A', 0],
        ['A', PAGE_GAP],
        ['B', 2 * PAGE_GAP],
      ]);
      expect(pages.filter(({ at }) => at > searches[0].at && at < searches[1].at).map(({ name }) => name)).toEqual(['A', 'B']);
      expect(pages.map(({ name }) => name)).toHaveLength(9);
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

    it('still searches after a missed guess when the legacy search count was spent', async () => {
      const { cache, service, names, onPage, onSaved } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: 0, searches: CRITIC_SEARCHES_PER_DAY });
      onPage.mockImplementation((name, url) => (isGuess(url) && name === 'A' ? gone : good(name, url)));
      service.warm([book('A'), book('B')], onSaved);
      await pass(MINUTE);
      expect(names('page')).toEqual(['A', 'A', 'B']);
      expect(names('search')).toEqual(['A']);
    });

    it('still reads new guesses when the legacy page count was spent', async () => {
      const { cache, service, asked, onSaved } = await setup();
      await cache.set('feel', 'critic-days', `kirkus:${TODAY}`, { pages: CRITIC_PAGES_PER_DAY, searches: 0 });
      service.warm([book('One'), book('Two')], onSaved);
      await pass(MINUTE);
      service.warm([book('Three')], onSaved);
      await pass(MINUTE);
      expect(asked.map(({ kind, name }) => [kind, name])).toEqual([
        ['page', 'One'],
        ['page', 'Two'],
        ['page', 'Three'],
      ]);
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
      expect(await saved('One (Vol. 2)')).toMatchObject({ status: 'not reviewed' });
      expect(await cache.get('feel', 'critic-guess', `kirkus:${workKey(book('One (Vol. 2)'))}`)).toBeNull();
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
