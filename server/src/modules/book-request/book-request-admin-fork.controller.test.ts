import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { ReleaseSearchProgress, ReleaseSearchResult } from '@bookorbit/types';
import { BookRequestAdminController } from './book-request-admin.controller';
import { BookRequestAdminForkController } from './book-request-admin-fork.controller';
import { BookRequestService } from './book-request.service';
import { BookRequestBatchService } from './batch/book-request-batch.service';
import { DownloadClientConfigService } from './download-clients/download-client-config.service';
import { RequestFulfillmentService } from './fulfillment/request-fulfillment.service';
import { RequestImportService } from './fulfillment/request-import.service';
import { RequestSeedService } from './fulfillment/request-seed.service';
import { RequestUploadService } from './fulfillment/request-upload.service';
import { ReleaseCoverService } from './indexers/release-cover.service';
import { RequestVerificationService } from './fulfillment/request-verification.service';

const result = { releases: [], indexers: [], cached: false } as unknown as ReleaseSearchResult;
const progress = { ...result, pending: [] } as ReleaseSearchProgress;

describe('BookRequestAdminForkController', () => {
  let app: NestFastifyApplication;
  const search = vi.fn();
  const fulfillment = { listReleases: vi.fn().mockResolvedValue(result), prepareReleaseSearch: vi.fn() };
  const batches = { create: vi.fn().mockResolvedValue({ requestId: 21 }), listUnits: vi.fn().mockResolvedValue([]) };

  beforeEach(async () => {
    search.mockReset().mockImplementation((onProgress) => {
      onProgress(progress);
      return Promise.resolve(result);
    });
    fulfillment.prepareReleaseSearch.mockReset().mockResolvedValue(search);
    const module = await Test.createTestingModule({
      controllers: [BookRequestAdminController, BookRequestAdminForkController],
      providers: [
        { provide: RequestFulfillmentService, useValue: fulfillment },
        { provide: BookRequestBatchService, useValue: batches },
        ...[
          BookRequestService,
          DownloadClientConfigService,
          RequestImportService,
          RequestSeedService,
          RequestVerificationService,
          RequestUploadService,
          ReleaseCoverService,
        ].map((provide) => ({
          provide,
          useValue: {},
        })),
      ],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('serves static batch paths alongside parameterized admin paths', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/admin/book-requests/batch',
      payload: { sourceRequestId: 7, indexerId: 1, releaseGuid: 'release', downloadClientId: 1, unitIndexes: [0] },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ requestId: 21 });

    const units = await app.inject({ method: 'GET', url: '/admin/book-requests/batch/21/units' });
    expect(units.statusCode).toBe(200);
    expect(units.json()).toEqual([]);

    const releases = await app.inject({ method: 'GET', url: '/admin/book-requests/7/releases' });
    expect(releases.statusCode).toBe(200);
    expect(releases.json()).toEqual(result);
  });

  it('emits progress then result with the default cache options', async () => {
    const response = await app.inject({ method: 'POST', url: '/admin/book-requests/7/releases/stream', payload: { refresh: false } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream');
    expect(response.body).toBe(`event: progress\ndata: ${JSON.stringify(progress)}\n\nevent: result\ndata: ${JSON.stringify(result)}\n\n`);
    expect(fulfillment.prepareReleaseSearch).toHaveBeenCalledWith(7, { refresh: false, overrides: undefined });
  });

  it('forces refresh for nested overrides', async () => {
    await app.inject({ method: 'POST', url: '/admin/book-requests/7/releases/stream', payload: { overrides: { title: 'Dune' } } });
    expect(fulfillment.prepareReleaseSearch).toHaveBeenCalledWith(7, { refresh: true, overrides: { title: 'Dune' } });
  });

  it.each([{ refresh: 'yes' }, { overrides: { title: 42 } }, { overrides: { extra: true } }, { extra: true }])(
    'rejects invalid DTOs before opening a stream',
    async (payload) => {
      const response = await app.inject({ method: 'POST', url: '/admin/book-requests/7/releases/stream', payload });
      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain('application/json');
      expect(fulfillment.prepareReleaseSearch).not.toHaveBeenCalled();
    },
  );

  it.each([new NotFoundException('missing'), new BadRequestException('not searchable')])(
    'returns pre-search failures as HTTP errors',
    async (error) => {
      fulfillment.prepareReleaseSearch.mockRejectedValue(error);
      const response = await app.inject({ method: 'POST', url: '/admin/book-requests/7/releases/stream', payload: {} });
      expect(response.statusCode).toBe(error.getStatus());
      expect(response.headers['content-type']).toContain('application/json');
      expect(search).not.toHaveBeenCalled();
    },
  );

  it('emits a terminal error after progress if searching throws', async () => {
    search.mockImplementation((onProgress) => {
      onProgress(progress);
      return Promise.reject(new BadRequestException('Search unavailable'));
    });
    const response = await app.inject({ method: 'POST', url: '/admin/book-requests/7/releases/stream', payload: {} });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(`event: progress\ndata: ${JSON.stringify(progress)}\n\nevent: error\ndata: {"message":"Search unavailable"}\n\n`);
  });
});
