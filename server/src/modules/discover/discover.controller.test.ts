import { ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DiscoverController } from './discover.controller';
import { DiscoverService } from './discover.service';

describe('DiscoverController', () => {
  let app: NestFastifyApplication;
  const user = { id: 42 };
  const service = { get: vi.fn(), dismiss: vi.fn(), undoDismissal: vi.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [DiscoverController],
      providers: [{ provide: DiscoverService, useValue: service }],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalGuards({
      canActivate: (context) => {
        context.switchToHttp().getRequest<{ user: typeof user }>().user = user;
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
    const response = await app.inject({ method: 'GET', url: '/discover' });
    expect(response.statusCode).toBe(200);
    expect(service.get).toHaveBeenCalledWith(user);
  });

  it('posts a valid dismissal for the current user', async () => {
    const work = { title: '銀河', authors: [] };
    const workKey = 'a'.repeat(32);
    service.dismiss.mockResolvedValue({ workKey });
    const response = await app.inject({ method: 'POST', url: '/discover/dismissals', payload: work });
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
    const response = await app.inject({ method: 'POST', url: '/discover/dismissals', payload });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a malformed work key with 400', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/discover/dismissals/not-a-work-key' });
    expect(response.statusCode).toBe(400);
    expect(service.undoDismissal).not.toHaveBeenCalled();
  });

  it('returns 204 for a valid undo even when the dismissal is absent', async () => {
    const workKey = 'a'.repeat(32);
    const response = await app.inject({ method: 'DELETE', url: `/discover/dismissals/${workKey}` });
    expect(response.statusCode).toBe(204);
    expect(service.undoDismissal).toHaveBeenCalledWith(user, workKey);
  });
});
