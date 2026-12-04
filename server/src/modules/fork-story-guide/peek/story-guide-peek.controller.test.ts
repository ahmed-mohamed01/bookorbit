import { ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';

import { makeUser } from '../../../common/test-utils/make-user';
import { StoryGuidePeekController } from './story-guide-peek.controller';
import { MAX_PEEK_PLACES } from './story-guide-peek.dto';
import { StoryGuidePeekService } from './story-guide-peek.service';

const user = makeUser();

describe('StoryGuidePeekController', () => {
  it('passes validated places and the current user to the service', async () => {
    const resolve = vi.fn<StoryGuidePeekService['resolve']>().mockResolvedValue({ targets: [null] });
    const module = await Test.createTestingModule({
      controllers: [StoryGuidePeekController],
      providers: [{ provide: StoryGuidePeekService, useValue: { resolve } }],
    }).compile();
    const adapter = new FastifyAdapter();
    adapter.getInstance().addHook('onRequest', (request, _, done) => {
      Object.assign(request, { user });
      done();
    });
    const app = module.createNestApplication<NestFastifyApplication>(adapter);
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    try {
      await app.init();
      const url = '/api/v1/story-guide-content/files/12/peek';
      const post = (payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

      const ok = await post({ places: [{ book: 1, s: 3, o: 40, q: 'The door opened.' }, { s: 0 }] });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ targets: [null] });
      expect(resolve).toHaveBeenCalledExactlyOnceWith(12, [{ book: 1, s: 3, o: 40, q: 'The door opened.' }, { s: 0 }], user);

      for (const bad of [
        { places: [] },
        { places: [{ s: -1 }] },
        { places: [{ s: 1.5 }] },
        { places: [{ s: 0, extra: true }] },
        { places: Array.from({ length: MAX_PEEK_PLACES + 1 }, () => ({ s: 0 })) },
      ]) {
        expect((await post(bad)).statusCode).toBe(400);
      }
      expect(resolve).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
