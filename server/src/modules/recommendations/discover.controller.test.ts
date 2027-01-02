import { Permission } from '@bookorbit/types';
import { NotFoundException, ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import { LibraryAwardsService } from './awards/library-awards.service';
import { normalizeSettings } from './browse/browse-settings';
import { DiscoverBrowseService } from './browse/discover-browse.service';
import { CriticPagesService } from './critics/critic-pages.service';
import { RecommendationsController } from './discover.controller';
import { RecommendationsService } from './discover.service';
import { ReviewFetchStatusService } from './reviews/review-fetch-status.service';
import { ReaderStateService } from './reader-state/reader-state.service';
import { LatestFeedService } from './latest/latest-feed.service';
import { MyReviewsService } from './my-reviews/my-reviews.service';
import { ReaderTastesService } from './tastes/reader-tastes.service';
import { TasteModelsService } from './tastes/taste-models.service';
import { TasteSettingsService } from './tastes/taste-settings.service';
import { WebListsService } from './web/web-lists.service';
import { DiscoverOpinionsService } from './opinions/discover-opinions.service';

describe('RecommendationsController', () => {
  let app: NestFastifyApplication;
  const user = { id: 42 };
  const otherUser = { id: 43 };
  const savedSettings = new Map<number, ReturnType<typeof normalizeSettings>>();
  const settings = {
    get: vi.fn((userId: number) => savedSettings.get(userId) ?? normalizeSettings(null)),
    save: vi.fn((userId: number, raw: Parameters<typeof normalizeSettings>[0]) => {
      const normalized = normalizeSettings(raw);
      savedSettings.set(userId, normalized);
      return normalized;
    }),
  };
  const opinions = { get: vi.fn(), recheckCritics: vi.fn() };
  const libraryAwards = { get: vi.fn() };
  const latest = { latest: vi.fn(), card: vi.fn(), markOpened: vi.fn() };
  const webLists = {
    settings: vi.fn(),
    saveSettings: vi.fn((raw: object) => Promise.resolve({ enabled: false, ...raw })),
    status: vi.fn(() =>
      Promise.resolve({
        running: false,
        nextRunAt: null,
        last: null,
        reddit: { enabled: true, month: '2026-12', reads: 12, cap: 1000, stopped: 'credit' },
      }),
    ),
    start: vi.fn(() => Promise.resolve({ started: true })),
  };
  const criticPages = {
    switches: vi.fn(() => Promise.resolve({ kirkus: true, bookmarks: false, offReason: {} })),
    failingSince: vi.fn(() => Promise.resolve({})),
    setSwitch: vi.fn(() => Promise.resolve()),
  };
  const mine = '0b7f3c52-6c1e-4d0f-9b63-0a4d5a9f1c11';
  const tastes = {
    list: vi.fn(() => Promise.resolve({ tastes: [], alone: [], unknown: [], builtAt: null })),
    setHidden: vi.fn((userId: number, id: string, hidden: boolean) =>
      id === mine && userId === user.id ? Promise.resolve({ id, hidden }) : Promise.reject(new NotFoundException()),
    ),
  };
  const reviewSettings = new Map<number, boolean>();
  const myReviews = {
    markShown: vi.fn((userId: number) => ({ enabled: reviewSettings.get(userId) ?? true, shown: true })),
    settings: vi.fn((userId: number) => ({ enabled: reviewSettings.get(userId) ?? true })),
    setEnabled: vi.fn((userId: number, enabled: boolean) => {
      reviewSettings.set(userId, enabled);
      return { enabled };
    }),
  };
  const tasteSettings = {
    get: vi.fn(() => Promise.resolve({ enabled: false, connectionId: null, model: null })),
    set: vi.fn((change: object) => Promise.resolve({ enabled: false, connectionId: null, model: null, ...change })),
  };
  const tasteModels = {
    models: vi.fn(() => Promise.resolve({ suggested: { connectionId: 3, model: 'vendor/qwen3-embedding-8b' }, connections: [] })),
    save: vi.fn((change: object) => Promise.resolve({ enabled: false, connectionId: null, model: null, ...change })),
  };
  const browse = { browse: vi.fn(), header: vi.fn(), listCatalog: vi.fn(), getSettings: settings.get, saveSettings: settings.save };
  const readerState = {
    saved: vi.fn().mockResolvedValue({ books: [], lists: [], page: 2, pageCount: 2 }),
    saveBook: vi.fn().mockResolvedValue({ workKey: 'a'.repeat(32) }),
    removeBook: vi.fn(),
    saveList: vi.fn(),
    removeList: vi.fn(),
    hidden: vi.fn().mockResolvedValue({ books: [], page: 1, pageCount: 1 }),
    mutes: vi.fn().mockResolvedValue([{ kind: 'author', name: 'A Writer' }]),
    unmute: vi.fn(),
  };
  const service = {
    get: vi.fn(),
    getAwards: vi.fn(),
    getAwardYears: vi.fn(),
    dismiss: vi.fn(),
    undoDismissal: vi.fn(),
    like: vi.fn(),
    undoLike: vi.fn(),
    setFeelRanking: vi.fn((enabled: boolean) => Promise.resolve({ enabled })),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RecommendationsController],
      providers: [
        { provide: RecommendationsService, useValue: service },
        { provide: DiscoverOpinionsService, useValue: opinions },
        { provide: DiscoverBrowseService, useValue: browse },
        { provide: LibraryAwardsService, useValue: libraryAwards },
        { provide: LatestFeedService, useValue: latest },
        { provide: WebListsService, useValue: webLists },
        { provide: CriticPagesService, useValue: criticPages },
        { provide: ReaderStateService, useValue: readerState },
        { provide: TasteSettingsService, useValue: tasteSettings },
        { provide: TasteModelsService, useValue: tasteModels },
        { provide: ReaderTastesService, useValue: tastes },
        { provide: MyReviewsService, useValue: myReviews },
        {
          provide: ReviewFetchStatusService,
          useValue: {
            get: () => ({ settings: {}, reddit: { defaultReads: 987 } }),
            save: (settings: object) => ({ settings, reddit: { defaultReads: 987 } }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ maxParamLength: 1000 }));
    app.useGlobalGuards({
      canActivate: (context) => {
        const request = context.switchToHttp().getRequest<{ user: typeof user; headers: Record<string, unknown> }>();
        request.user = request.headers['x-test-reader'] === 'other' ? otherUser : user;
        return true;
      },
    });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => app?.close());

  it('protects both review-fetching handlers and accepts sparse updates, zero and null', async () => {
    const url = '/recommendations/review-fetching';
    for (const route of ['reviewFetching', 'saveReviewFetching'] as const) {
      expect(Reflect.getMetadata(PERMISSION_KEY, RecommendationsController.prototype[route])).toBe(Permission.ManageAppSettings);
    }
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-reddit-default-monthly-reads']).toBeUndefined();
    expect(response.json().reddit.defaultReads).toBe(987);
    for (const payload of [
      {},
      { goodreadsReviews: false },
      { goodreadsReviews: true },
      { restartGoodreads: true },
      { redditReadsPerMonth: 2147483647 },
      { redditReadsPerMonth: null },
      { redditReadsPerMonth: 0, redditBooksPerDay: 0 },
      { redditBooksPerDay: 500 },
    ]) {
      const reply = await app.inject({ method: 'PUT', url, payload });
      expect(reply.statusCode).toBe(200);
      expect(reply.headers['x-reddit-default-monthly-reads']).toBeUndefined();
      expect(reply.json().reddit.defaultReads).toBe(987);
      expect(reply.json().settings).toMatchObject(payload);
    }
  });

  it.each([
    { goodreadsReviews: null },
    { goodreadsReviews: 'true' },
    { restartGoodreads: null },
    { restartGoodreads: 'true' },
    { redditReadsPerMonth: -1 },
    { redditReadsPerMonth: 2147483648 },
    { redditReadsPerMonth: 1.5 },
    { redditBooksPerDay: -1 },
    { redditBooksPerDay: 501 },
    { redditBooksPerDay: null },
    { redditBooksPerDay: 4.5 },
    { key: 'unexpected' },
  ])('rejects invalid review settings %j', async (payload) => {
    expect((await app.inject({ method: 'PUT', url: '/recommendations/review-fetching', payload })).statusCode).toBe(400);
  });

  it('marks the review switch as shown for the signed-in reader only', async () => {
    const reply = await app.inject({ method: 'POST', url: '/recommendations/my-reviews/shown', headers: { 'x-test-reader': 'other' } });
    expect(reply.statusCode).toBe(201);
    expect(reply.json()).toEqual({ enabled: true, shown: true });
    expect(myReviews.markShown).toHaveBeenCalledExactlyOnceWith(otherUser.id);
  });

  it('gets and sets only the signed-in reader’s review preference', async () => {
    const url = '/recommendations/my-reviews';
    const headers = { 'x-test-reader': 'other' };
    expect((await app.inject({ method: 'GET', url, headers })).json()).toEqual({ enabled: true });
    expect((await app.inject({ method: 'PUT', url, headers, payload: { enabled: false } })).json()).toEqual({ enabled: false });
    expect(myReviews.setEnabled).toHaveBeenCalledWith(otherUser.id, false);
    expect((await app.inject({ method: 'GET', url })).json()).toEqual({ enabled: true });
    for (const payload of [{ enabled: 'false' }, { enabled: false, userId: user.id }, {}]) {
      expect((await app.inject({ method: 'PUT', url, headers, payload })).statusCode).toBe(400);
    }
  });

  it('serves saved and hidden pages and mutes for the current reader', async () => {
    const headers = { 'x-test-reader': 'other' };
    const saved = await app.inject({ method: 'GET', url: '/recommendations/saved?page=2', headers });
    const hidden = await app.inject({ method: 'GET', url: '/recommendations/dismissals', headers });
    const mutes = await app.inject({ method: 'GET', url: '/recommendations/mutes', headers });
    expect(saved.json()).toEqual({ books: [], lists: [], page: 2, pageCount: 2 });
    expect(hidden.json()).toEqual({ books: [], page: 1, pageCount: 1 });
    expect(mutes.json()).toEqual([{ kind: 'author', name: 'A Writer' }]);
    expect(readerState.saved).toHaveBeenCalledWith(otherUser, 2);
    expect(readerState.hidden).toHaveBeenCalledWith(otherUser, 1);
    expect(readerState.mutes).toHaveBeenCalledWith(otherUser);
  });

  it('saves an Audible book and accepts merged work hashes when removing books', async () => {
    const payload = { title: 'A book', authors: ['A Writer'], audibleId: 'B08G9PRS1K', seriesIndex: '2.5' };
    const saved = await app.inject({ method: 'PUT', url: '/recommendations/saved/books', payload });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ workKey: 'a'.repeat(32) });
    expect(readerState.saveBook).toHaveBeenCalledWith(user, expect.objectContaining(payload));
    const hash = 'A'.repeat(64);
    expect((await app.inject({ method: 'DELETE', url: `/recommendations/saved/books/${hash}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/recommendations/dismissals/${hash}` })).statusCode).toBe(204);
    expect(readerState.removeBook).toHaveBeenCalledWith(user, hash.toLowerCase());
    expect(service.undoDismissal).toHaveBeenCalledWith(user, hash.toLowerCase());
  });

  it('saves and removes a list and removes mutes for the current reader', async () => {
    const url = '/recommendations/saved/lists/list:npr:2026';
    expect((await app.inject({ method: 'PUT', url })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: '/recommendations/mutes?kind=author&name=A%20Writer' })).statusCode).toBe(204);
    expect(readerState.saveList).toHaveBeenCalledWith(user, 'list:npr:2026');
    expect(readerState.removeList).toHaveBeenCalledWith(user, 'list:npr:2026');
    expect(readerState.unmute).toHaveBeenCalledWith(user, 'author', 'A Writer');
    readerState.saveList.mockRejectedValueOnce(new NotFoundException());
    expect((await app.inject({ method: 'PUT', url })).statusCode).toBe(404);
  });

  it.each([
    { method: 'GET', path: 'latest/cards/web%3Aconsensus?page=2', status: 200, handler: latest.card, args: [user, 'web:consensus', 2] },
    { method: 'POST', path: 'latest/cards/web%3Aconsensus/opened', status: 204, handler: latest.markOpened, args: [user, 'web:consensus'] },
    { method: 'PUT', path: 'saved/lists/web%3Aconsensus', status: 204, handler: readerState.saveList, args: [user, 'web:consensus'] },
    { method: 'DELETE', path: 'saved/lists/web%3Aconsensus', status: 204, handler: readerState.removeList, args: [user, 'web:consensus'] },
  ] as const)('accepts the web consensus card ID for $method $path', async ({ method, path, status, handler, args }) => {
    const response = await app.inject({ method, url: `/recommendations/${path}` });
    expect(response.statusCode).toBe(status);
    expect(handler).toHaveBeenLastCalledWith(...args);
  });

  it.each(['unknown:consensus', 'web:', 'web:bad id', `web:${'a'.repeat(301)}`])('rejects the invalid card ID %s', async (id) => {
    const response = await app.inject({ method: 'GET', url: `/recommendations/latest/cards/${encodeURIComponent(id)}` });
    expect(response.statusCode).toBe(400);
  });

  it('validates saved metadata, card ids, pages and mute queries', async () => {
    const invalid = { title: 'Book', authors: [], audibleId: 'invalid' };
    expect((await app.inject({ method: 'PUT', url: '/recommendations/saved/books', payload: invalid })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/recommendations/saved/lists/bad' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/recommendations/mutes?kind=book&name=Test' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/recommendations/saved?page=0' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/recommendations/dismissals?page=invalid' })).statusCode).toBe(400);
  });

  it('reads picks for the current user', async () => {
    service.get.mockResolvedValue({ generatedAt: null, personal: 'building', sections: [] });
    const response = await app.inject({ method: 'GET', url: '/recommendations' });
    expect(response.statusCode).toBe(200);
    expect(service.get).toHaveBeenCalledWith(user);
  });

  it('passes browse defaults and validated query parameters to the service', async () => {
    browse.browse.mockResolvedValue({ headers: [] });
    const response = await app.inject({ method: 'GET', url: '/recommendations/browse' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ headers: [] });
    expect(browse.browse).toHaveBeenLastCalledWith(user, expect.objectContaining({ page: 1, sort: 'newest', q: '' }));

    const filtered = await app.inject({
      method: 'GET',
      url: '/recommendations/browse?page=2&sort=source&q=Piranesi&library=7',
      headers: { 'x-test-reader': 'other' },
    });
    expect(filtered.statusCode).toBe(200);
    expect(browse.browse).toHaveBeenLastCalledWith(otherUser, expect.objectContaining({ page: 2, sort: 'source', q: 'Piranesi', library: 7 }));
  });

  it.each(['page=0', 'page=1.5', 'page=1&page=2', 'sort=alphabetical', 'library=bad', 'library=2147483648', 'size=20'])(
    'rejects an invalid browse query %s',
    async (query) => {
      browse.browse.mockClear();
      const response = await app.inject({ method: 'GET', url: `/recommendations/browse?${query}` });
      expect(response.statusCode).toBe(400);
      expect(browse.browse).not.toHaveBeenCalled();
    },
  );

  it('passes the decoded header id, validates Show all queries and returns unknown header errors', async () => {
    browse.header.mockResolvedValueOnce({ header: { id: 'npr:2025:sff' } }).mockRejectedValueOnce(new NotFoundException());
    const found = await app.inject({ method: 'GET', url: '/recommendations/browse/headers/npr%3A2025%3Asff?page=2&q=Book' });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toEqual({ header: { id: 'npr:2025:sff' } });
    expect(browse.header).toHaveBeenLastCalledWith(user, 'npr:2025:sff', expect.objectContaining({ page: 2, q: 'Book' }));
    const unknown = await app.inject({ method: 'GET', url: '/recommendations/browse/headers/unknown' });
    expect(unknown.statusCode).toBe(404);
    expect(browse.header).toHaveBeenLastCalledWith(user, 'unknown', expect.objectContaining({ page: 1, q: '' }));
    const invalid = await app.inject({ method: 'GET', url: '/recommendations/browse/headers/npr:2025:sff?library=7' });
    expect(invalid.statusCode).toBe(400);
  });

  it('saves and reads normalized settings for the current reader and returns defaults for another reader', async () => {
    const payload = { sourcesOff: ['npr', 'unknown'], awardsOff: ['hugo'], pageSize: 30, libraryId: 7 };
    const expected = { sourcesOff: ['npr'], awardsOff: ['hugo'], pageSize: 20, libraryId: 7 };
    const saved = await app.inject({ method: 'PUT', url: '/recommendations/settings', payload });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual(expected);
    expect(settings.save).toHaveBeenCalledWith(user.id, payload);
    const read = await app.inject({ method: 'GET', url: '/recommendations/settings' });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(expected);
    const other = await app.inject({ method: 'GET', url: '/recommendations/settings', headers: { 'x-test-reader': 'other' } });
    expect(other.statusCode).toBe(200);
    expect(other.json()).toEqual({ sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null });
  });

  it.each([{ sourcesOff: ['npr', 3] }, { awardsOff: 'hugo' }, { pageSize: '20' }, { libraryId: 2147483648 }, { userId: 43 }])(
    'rejects invalid settings fields %j',
    async (invalid) => {
      settings.save.mockClear();
      const payload = { sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null, ...invalid };
      const response = await app.inject({ method: 'PUT', url: '/recommendations/settings', payload });
      expect(response.statusCode).toBe(400);
      expect(settings.save).not.toHaveBeenCalled();
    },
  );

  it('returns the current reader’s catalog and validates year ranges and defaults', async () => {
    service.getAwards.mockResolvedValue({ awards: [] });
    service.getAwardYears.mockResolvedValue({ years: [] });
    const awards = await app.inject({ method: 'GET', url: '/recommendations/awards' });
    expect(awards.statusCode).toBe(200);
    expect(awards.json()).toEqual({ awards: [] });
    expect(service.getAwards).toHaveBeenCalledWith(user);

    for (const query of ['', '?from=2024&limit=8', '?from=-1&limit=1']) {
      const years = await app.inject({ method: 'GET', url: `/recommendations/awards/hugo/years${query}` });
      expect(years.statusCode).toBe(200);
      expect(years.json()).toEqual({ years: [] });
    }
    expect(service.getAwardYears.mock.calls).toEqual([
      ['hugo', undefined, 4, user],
      ['hugo', 2024, 8, user],
      ['hugo', -1, 1, user],
    ]);
  });

  it.each(['locus_sf', 'locus_fantasy'])('accepts the %s award archive', async (id) => {
    service.getAwardYears.mockResolvedValue({ years: [] });
    const response = await app.inject({ method: 'GET', url: `/recommendations/awards/${id}/years` });
    expect(response.statusCode).toBe(200);
    expect(service.getAwardYears).toHaveBeenLastCalledWith(id, undefined, 4, user);
  });

  it.each([
    'unknown/years',
    'hugo/years?limit=0',
    'hugo/years?limit=9',
    'hugo/years?limit=2.5',
    'hugo/years?from=2024.5',
    'hugo/years?from=invalid',
    'hugo/years?from=',
    'hugo/years?from=9007199254740992',
    'hugo/years?from=2024&from=2023',
    'hugo/years?extra=2024',
  ])('rejects an invalid awards route %s', async (path) => {
    service.getAwardYears.mockClear();
    const response = await app.inject({ method: 'GET', url: `/recommendations/awards/${path}` });
    expect(response.statusCode).toBe(400);
    expect(service.getAwardYears).not.toHaveBeenCalled();
  });

  it('returns the lists catalog for the authenticated reader', async () => {
    const result = {
      lists: [{ id: 'npr', title: 'NPR Books We Love', about: 'NPR selections.', years: [{ year: 2025, headerId: 'npr:2025:sff', total: 4 }] }],
    };
    browse.listCatalog.mockResolvedValue(result);
    const response = await app.inject({ method: 'GET', url: '/recommendations/lists', headers: { 'x-test-reader': 'other' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(result);
    expect(browse.listCatalog).toHaveBeenCalledWith(otherUser);
  });

  it('returns the awards of the current reader’s own library books', async () => {
    const books = { 12: [{ awardId: 'hugo', title: 'Hugo Award', category: 'Best Novel', year: 2026, result: 'winner' }] };
    libraryAwards.get.mockResolvedValue({ books });
    const response = await app.inject({ method: 'GET', url: '/recommendations/library-awards', headers: { 'x-test-reader': 'other' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ books });
    expect(libraryAwards.get).toHaveBeenCalledWith(otherUser);
  });

  it('returns the opinions response for a valid book and reader', async () => {
    const result = { audible: null, critics: [], summary: null, summaryState: 'nothing' };
    opinions.get.mockResolvedValue(result);
    const title = 'a'.repeat(500);
    const response = await app.inject({ method: 'GET', url: `/recommendations/opinions?title=${title}&author=Le%20Guin` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(result);
    expect(opinions.get).toHaveBeenCalledWith({ title, author: 'Le Guin' }, user.id, false, user);
  });

  it('passes summary=skip on as a request to write no new summary', async () => {
    const response = await app.inject({ method: 'GET', url: '/recommendations/opinions?title=Title&author=Author&summary=skip' });
    expect(response.statusCode).toBe(200);
    expect(opinions.get).toHaveBeenLastCalledWith({ title: 'Title', author: 'Author' }, user.id, true, user);
  });

  it('normalizes a supplied Audible ASIN the same way as other ASIN routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/recommendations/opinions?title=Title&author=Author&audibleId=%20b08g9prs1k%20' });
    expect(response.statusCode).toBe(200);
    expect(opinions.get).toHaveBeenLastCalledWith({ title: 'Title', author: 'Author', audibleId: 'B08G9PRS1K' }, user.id, false, user);
  });

  it.each([
    '',
    '?title=Title',
    '?author=Author',
    '?title=%20&author=Author',
    '?title=Title&author=!',
    `?title=${'a'.repeat(501)}&author=Author`,
    `?title=Title&author=${'a'.repeat(256)}`,
    '?title=Title&title=Other&author=Author',
    '?title=Title&author=Author&extra=1',
    '?title=Title&author=Author&audibleId=',
    '?title=Title&author=Author&audibleId=invalid',
    '?title=Title&author=Author&audibleId=B08G9PRS1K&audibleId=B08G9PRS1K',
    '?title=Title&author=Author&summary=later',
    '?title=Title&author=Author&recheck=all',
  ])('rejects an invalid opinions query %s', async (query) => {
    opinions.get.mockClear();
    const response = await app.inject({ method: 'GET', url: `/recommendations/opinions${query}` });
    expect(response.statusCode).toBe(400);
    expect(opinions.get).not.toHaveBeenCalled();
  });

  it('routes a critic recheck without opening any source', async () => {
    const result = { audible: null, critics: [], summary: null, summaryState: 'nothing' };
    opinions.recheckCritics.mockResolvedValue(result);
    opinions.get.mockClear();
    const response = await app.inject({
      method: 'GET',
      url: '/recommendations/opinions?title=Fixture%20Spindles&author=A.%20Fixture&recheck=critics',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(result);
    expect(opinions.recheckCritics).toHaveBeenCalledWith(
      { title: 'Fixture Spindles', author: 'A. Fixture' },
      expect.objectContaining({ id: expect.any(Number) }),
    );
    expect(opinions.get).not.toHaveBeenCalled();
  });

  it('posts a valid dismissal for the current user', async () => {
    const work = { title: '銀河', authors: [] };
    const workKey = 'a'.repeat(32);
    service.dismiss.mockResolvedValue({ workKey });
    const response = await app.inject({ method: 'POST', url: '/recommendations/dismissals', payload: work });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ workKey });
    expect(service.dismiss).toHaveBeenCalledWith(user, work);
  });

  it.each([
    { title: ' ... ! ', authors: [] },
    { title: 'a'.repeat(501), authors: [] },
    { title: 'Title', authors: Array(51).fill('Author') },
    { title: 'Title', authors: ['a'.repeat(256)] },
    { title: 'Title', authors: [123] },
    { title: 'Title' },
    { title: 'Title', authors: [], workKey: 'client-key' },
  ])('rejects an invalid dismissal payload', async (payload) => {
    const response = await app.inject({ method: 'POST', url: '/recommendations/dismissals', payload });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a malformed work key with 400', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/recommendations/dismissals/not-a-work-key' });
    expect(response.statusCode).toBe(400);
    expect(service.undoDismissal).not.toHaveBeenCalled();
  });

  it('returns 204 for a valid undo even when the dismissal is absent', async () => {
    const workKey = 'a'.repeat(32);
    const response = await app.inject({ method: 'DELETE', url: `/recommendations/dismissals/${workKey}` });
    expect(response.statusCode).toBe(204);
    expect(service.undoDismissal).toHaveBeenCalledWith(user, workKey);
  });

  it('posts a like with the shown work key and Audible ID, and undoes it with 204', async () => {
    const workKey = 'b'.repeat(32);
    service.like.mockResolvedValue({ workKey });
    const payload = { workKey, title: 'Liked', authors: ['An Author'], seriesName: 'Saga', audibleId: 'B08G9PRS1K' };
    const response = await app.inject({ method: 'POST', url: '/recommendations/likes', payload });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ workKey });
    expect(service.like).toHaveBeenCalledWith(user, { title: 'Liked', authors: ['An Author'], seriesName: 'Saga', audibleId: 'B08G9PRS1K' });

    const undo = await app.inject({ method: 'DELETE', url: `/recommendations/likes/${workKey.toUpperCase()}` });
    expect(undo.statusCode).toBe(204);
    expect(service.undoLike).toHaveBeenCalledWith(user, workKey);
  });

  it.each([{ title: 'Title', authors: [], workKey: 'client-key' }, { title: 'Title', authors: [], audibleId: 'a'.repeat(33) }, { title: 'Title' }])(
    'rejects an invalid like payload',
    async (payload) => {
      service.like.mockClear();
      const response = await app.inject({ method: 'POST', url: '/recommendations/likes', payload });
      expect(response.statusCode).toBe(400);
      expect(service.like).not.toHaveBeenCalled();
    },
  );

  it('rejects a malformed liked work key with 400', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/recommendations/likes/not-a-work-key' });
    expect(response.statusCode).toBe(400);
  });

  it('turns feel ranking on and rejects a non-boolean', async () => {
    const saved = await app.inject({ method: 'PUT', url: '/recommendations/feel-ranking', payload: { enabled: true } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ enabled: true });
    expect(service.setFeelRanking).toHaveBeenCalledExactlyOnceWith(true);
    const bad = await app.inject({ method: 'PUT', url: '/recommendations/feel-ranking', payload: { enabled: 'yes' } });
    expect(bad.statusCode).toBe(400);
  });

  it('gives and hides the current reader’s own tastes only', async () => {
    const headers = { 'x-test-reader': 'other' };
    expect((await app.inject({ method: 'GET', url: '/recommendations/tastes', headers })).json()).toEqual({
      tastes: [],
      alone: [],
      unknown: [],
      builtAt: null,
    });
    expect(tastes.list).toHaveBeenCalledExactlyOnceWith(otherUser.id);
    const hide = (payload: object, id = mine, as = {}) => app.inject({ method: 'PUT', url: `/recommendations/tastes/${id}`, payload, headers: as });
    expect((await hide({ hidden: true })).json()).toEqual({ id: mine, hidden: true });
    expect((await hide({ hidden: true }, mine, headers)).statusCode).toBe(404);
    expect((await hide({ hidden: true }, 'mine')).statusCode).toBe(400);
    expect((await hide({ hidden: 'yes' })).statusCode).toBe(400);
    expect((await hide({})).statusCode).toBe(400);
  });

  it('gives the taste ranking, its matching models, saves a change and validates it', async () => {
    const url = '/recommendations/taste-ranking';
    expect((await app.inject({ method: 'GET', url })).json()).toEqual({ enabled: false, connectionId: null, model: null });
    expect((await app.inject({ method: 'GET', url: `${url}/models` })).json()).toEqual({
      suggested: { connectionId: 3, model: 'vendor/qwen3-embedding-8b' },
      connections: [],
    });
    const saved = await app.inject({ method: 'PUT', url, payload: { connectionId: 3, model: ' vendor/embed ' } });
    expect(saved.statusCode).toBe(200);
    expect(tasteModels.save).toHaveBeenCalledExactlyOnceWith({ connectionId: 3, model: 'vendor/embed' });
    expect((await app.inject({ method: 'PUT', url, payload: { connectionId: null, model: null } })).statusCode).toBe(200);
    tasteModels.save.mockClear();
    for (const payload of [{ enabled: 'yes' }, { connectionId: 0 }, { connectionId: 1.5 }, { model: 7 }, { model: 'm'.repeat(201) }, { other: 1 }]) {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(400);
    }
    expect(tasteModels.save).not.toHaveBeenCalled();
  });

  it('keeps the taste ranking routes for admins who manage app settings', () => {
    for (const route of ['tasteRanking', 'tasteRankingModels', 'setTasteRanking'] as const) {
      expect(Reflect.getMetadata(PERMISSION_KEY, RecommendationsController.prototype[route])).toBe(Permission.ManageAppSettings);
    }
  });

  it('saves web list settings, validating each field, and starts a run', async () => {
    const saved = await app.inject({
      method: 'PUT',
      url: '/recommendations/web-lists/settings',
      payload: { enabled: true, searchUrl: 'http://192.168.1.10:8082', modelUrl: null, queriesPerRun: 5 },
    });
    expect(saved.statusCode).toBe(200);
    expect(webLists.saveSettings).toHaveBeenCalledExactlyOnceWith({
      enabled: true,
      searchUrl: 'http://192.168.1.10:8082',
      modelUrl: null,
      queriesPerRun: 5,
    });
    for (const payload of [{ queriesPerRun: 11 }, { intervalHours: 1 }, { enabled: 'yes' }, { model: 'qwen3; rm -rf /' }, { apiKey: 'x' }]) {
      expect((await app.inject({ method: 'PUT', url: '/recommendations/web-lists/settings', payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/recommendations/web-lists/status' })).json()).toMatchObject({
      running: false,
      reddit: { enabled: true, month: '2026-12', reads: 12, cap: 1000, stopped: 'credit' },
    });
    const run = await app.inject({ method: 'POST', url: '/recommendations/web-lists/run' });
    expect(run.statusCode).toBe(202);
    expect(run.json()).toEqual({ started: true });
  });

  it('keeps every web list route for admins who manage app settings', () => {
    const routes = ['webListsSettings', 'saveWebListsSettings', 'webListsStatus', 'runWebLists'] as const;
    for (const route of routes) {
      expect(Reflect.getMetadata(PERMISSION_KEY, RecommendationsController.prototype[route])).toBe(Permission.ManageAppSettings);
    }
  });

  it('gives the critic sites, saves one switch and validates it', async () => {
    webLists.settings.mockResolvedValue({ searchUrl: null });
    const url = '/recommendations/critic-sites/settings';
    const state = { kirkus: true, bookmarks: false, offReason: {}, failingSince: {}, searchReady: false };
    expect((await app.inject({ method: 'GET', url })).json()).toEqual(state);
    const saved = await app.inject({ method: 'PUT', url, payload: { site: 'kirkus', enabled: true } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual(state);
    expect(criticPages.setSwitch).toHaveBeenCalledExactlyOnceWith('kirkus', true);
    for (const payload of [{ site: 'nyt', enabled: true }, { site: 'kirkus', enabled: 'yes' }, { site: 'kirkus' }, { enabled: true }]) {
      expect((await app.inject({ method: 'PUT', url, payload })).statusCode).toBe(400);
    }
    expect(criticPages.setSwitch).toHaveBeenCalledOnce();
  });

  it('keeps the critic site routes for admins who manage app settings', () => {
    for (const route of ['criticSitesSettings', 'saveCriticSitesSettings'] as const) {
      expect(Reflect.getMetadata(PERMISSION_KEY, RecommendationsController.prototype[route])).toBe(Permission.ManageAppSettings);
    }
  });

  it('serves the Latest feed, an encoded card with its page, and records an open for the current reader only', async () => {
    latest.latest.mockResolvedValue({ cards: [], opened: [] });
    expect((await app.inject({ method: 'GET', url: '/recommendations/latest' })).statusCode).toBe(200);
    expect(latest.latest).toHaveBeenCalledWith(user);

    latest.card.mockResolvedValue({ card: {}, best: [], rest: [], page: 2, pageCount: 2 });
    const id = 'list:guardian:books/2026/dec/11/the-best-recent-science-fiction';
    const card = await app.inject({ method: 'GET', url: `/recommendations/latest/cards/${encodeURIComponent(id)}?page=2` });
    expect(card.statusCode).toBe(200);
    expect(latest.card).toHaveBeenCalledWith(user, id, 2);

    const opened = await app.inject({
      method: 'POST',
      url: `/recommendations/latest/cards/${encodeURIComponent('made:more_like:abc')}/opened`,
      headers: { 'x-test-reader': 'other' },
    });
    expect(opened.statusCode).toBe(204);
    expect(latest.markOpened).toHaveBeenCalledExactlyOnceWith(otherUser, 'made:more_like:abc');
  });

  it.each(['new', '', 'Critics', 'x'.repeat(5000)])('browses as if no group or award was given for the value "%.20s"', async (value) => {
    browse.browse.mockReset().mockResolvedValue({ rows: [] });
    for (const name of ['group', 'award', 'group[]', 'award[]']) {
      const response = await app.inject({ method: 'GET', url: `/recommendations/browse?sort=oldest&${encodeURIComponent(name)}=${value}` });
      expect(response.statusCode).toBe(200);
      const query = browse.browse.mock.lastCall?.[1] as { sort: string; group?: string; award?: string };
      expect([query.sort, query.group, query.award]).toEqual(['oldest', undefined, undefined]);
    }
  });

  it.each(['group=critics&group=awards', 'award=hugo_novel&award=hugo_novel', 'group[]=critics', 'group%5B%5D=critics&group%5B%5D=awards'])(
    'browses as if no group or award was given for %s',
    async (search) => {
      browse.browse.mockReset().mockResolvedValue({ rows: [] });
      expect((await app.inject({ method: 'GET', url: `/recommendations/browse?${search}` })).statusCode).toBe(200);
      const query = browse.browse.mock.lastCall?.[1] as { group?: string; award?: string };
      expect([query.group, query.award]).toEqual([undefined, undefined]);
    },
  );

  it('keeps a known group, and still rejects other invalid browse parameters', async () => {
    browse.browse.mockReset().mockResolvedValue({ rows: [] });
    expect((await app.inject({ method: 'GET', url: '/recommendations/browse?group=critics' })).statusCode).toBe(200);
    expect(browse.browse.mock.lastCall?.[1]).toMatchObject({ group: 'critics' });
    browse.browse.mockClear();
    for (const search of ['sort=bogus', 'byYear=2', 'page=0', 'unknown=1', 'library%5B%5D=1', 'sort%5B%5D=newest']) {
      expect((await app.inject({ method: 'GET', url: `/recommendations/browse?group=new&${search}` })).statusCode).toBe(400);
    }
    expect(browse.browse).not.toHaveBeenCalled();
  });

  it('validates the preview query on Latest and Saved without changing the default calls', async () => {
    latest.latest.mockResolvedValue({ cards: [], opened: [] });
    expect((await app.inject({ method: 'GET', url: '/recommendations/latest?books=1' })).statusCode).toBe(200);
    expect(latest.latest).toHaveBeenLastCalledWith(user, undefined, true);
    expect((await app.inject({ method: 'GET', url: '/recommendations/saved?page=2&books=1' })).statusCode).toBe(200);
    expect(readerState.saved).toHaveBeenLastCalledWith(user, 2, true);
    for (const route of ['latest', 'saved']) {
      expect((await app.inject({ method: 'GET', url: `/recommendations/${route}?books=yes` })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: `/recommendations/${route}?books=1&books=0` })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'GET', url: '/recommendations/latest?books=0' })).statusCode).toBe(200);
    expect(latest.latest).toHaveBeenLastCalledWith(user);
  });

  it.each(['not-a-card', 'list:', `list:${'a'.repeat(301)}`, 'list:bad%20id'])('rejects the malformed Latest card id %s', async (id) => {
    latest.card.mockClear();
    const response = await app.inject({ method: 'GET', url: `/recommendations/latest/cards/${encodeURIComponent(id)}` });
    expect(response.statusCode).toBe(400);
    expect(latest.card).not.toHaveBeenCalled();
  });

  it('rejects a Latest page below 1', async () => {
    const response = await app.inject({ method: 'GET', url: '/recommendations/latest/cards/list%3Anpr%3A2026%3Asff?page=0' });
    expect(response.statusCode).toBe(400);
  });
});
