import { NotFoundException, ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { LibraryAwardsService } from './awards/library-awards.service';
import { normalizeSettings } from './browse/browse-settings';
import { DiscoverBrowseService } from './browse/discover-browse.service';
import { RecommendationsController } from './discover.controller';
import { RecommendationsService } from './discover.service';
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
  const opinions = { get: vi.fn() };
  const libraryAwards = { get: vi.fn() };
  const browse = { browse: vi.fn(), header: vi.fn(), getSettings: settings.get, saveSettings: settings.save };
  const service = {
    get: vi.fn(),
    getAwards: vi.fn(),
    getAwardYears: vi.fn(),
    dismiss: vi.fn(),
    undoDismissal: vi.fn(),
    like: vi.fn(),
    undoLike: vi.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RecommendationsController],
      providers: [
        { provide: RecommendationsService, useValue: service },
        { provide: DiscoverOpinionsService, useValue: opinions },
        { provide: DiscoverBrowseService, useValue: browse },
        { provide: LibraryAwardsService, useValue: libraryAwards },
      ],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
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
    expect(opinions.get).toHaveBeenCalledWith({ title, author: 'Le Guin' }, user.id, false);
  });

  it('passes summary=skip on as a request to write no new summary', async () => {
    const response = await app.inject({ method: 'GET', url: '/recommendations/opinions?title=Title&author=Author&summary=skip' });
    expect(response.statusCode).toBe(200);
    expect(opinions.get).toHaveBeenLastCalledWith({ title: 'Title', author: 'Author' }, user.id, true);
  });

  it('normalizes a supplied Audible ASIN the same way as other ASIN routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/recommendations/opinions?title=Title&author=Author&audibleId=%20b08g9prs1k%20' });
    expect(response.statusCode).toBe(200);
    expect(opinions.get).toHaveBeenLastCalledWith({ title: 'Title', author: 'Author', audibleId: 'B08G9PRS1K' }, user.id, false);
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
  ])('rejects an invalid opinions query %s', async (query) => {
    opinions.get.mockClear();
    const response = await app.inject({ method: 'GET', url: `/recommendations/opinions${query}` });
    expect(response.statusCode).toBe(400);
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
});
