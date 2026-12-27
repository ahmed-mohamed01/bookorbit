import { readFileSync } from 'node:fs';
import { Permission } from '@bookorbit/types';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PERMISSION_KEY } from '../../../common/decorators/require-permission.decorator';
import type { MultipartRequest } from '../../../common/types/multipart-request';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { discoverListsConfig } from '../lists/list.config';
import { TierAdminController } from './tier-admin.controller';
import { parseTierData } from './tier-data';
import { TierImportService } from './tier-import.service';
import { TierStoreRepository } from './tier-store.repository';

const tierlists = readFileSync(new URL('./__fixtures__/inkdrake-tierlists.csv', import.meta.url));
const series = readFileSync(new URL('./__fixtures__/inkdrake-series.csv', import.meta.url));
const record = {
  singleton: true,
  uploaded: true,
  version: '00000000-0000-4000-8000-000000000001',
  importedAt: new Date(0),
  lists: 2,
  ratings: 10,
  series: 6,
};

function upload(files: [string, Buffer][]): MultipartRequest {
  return {
    isMultipart: () => true,
    parts: function* () {
      for (const [fieldname, contents] of files) {
        yield { fieldname, type: 'file', file: { truncated: false }, toBuffer: () => Promise.resolve(contents) };
      }
    },
  } as unknown as MultipartRequest;
}

function seriesCsvWithRows(totalRows: number): Buffer {
  const fixtureRows = series.toString().trimEnd().split('\n');
  const extraRows = Array.from({ length: totalRows - fixtureRows.length }, (_, i) => `extra-${i},Extra Series,extra-${i},0`);
  return Buffer.from([...fixtureRows, ...extraRows].join('\n'));
}

describe('tier import', () => {
  const store = { current: vi.fn(), replace: vi.fn<TierStoreRepository['replace']>(), snapshot: vi.fn() };
  const discover = { markAllDue: vi.fn<DiscoverStoreRepository['markAllDue']>() };
  let service: TierImportService;

  beforeEach(async () => {
    vi.resetAllMocks();
    const module = await Test.createTestingModule({
      controllers: [TierAdminController],
      providers: [
        TierImportService,
        { provide: discoverListsConfig.KEY, useValue: { tierListsPath: null } },
        { provide: TierStoreRepository, useValue: store },
        { provide: DiscoverStoreRepository, useValue: discover },
      ],
    }).compile();
    service = module.get(TierImportService);
  });

  it('uses the recommendations namespace and requires the admin permission for both routes', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TierAdminController)).toBe('recommendations/tier-lists');
    for (const route of [TierAdminController.prototype.status, TierAdminController.prototype.import]) {
      expect(Reflect.getMetadata(PERMISSION_KEY, route)).toBe(Permission.ManageAppSettings);
    }
  });

  it('is off without a source and retains the directory import summary when the source is unavailable', async () => {
    await expect(service.status()).resolves.toEqual({ enabled: false, lists: 0, ratings: 0, series: 0, importedAt: null });
    await expect(service.stats()).resolves.toBeUndefined();
    await expect(service.import({ isMultipart: () => false } as MultipartRequest)).rejects.toThrow('disabled or missing files');
    store.current.mockResolvedValue({ ...record, uploaded: false });
    await expect(service.status()).resolves.toMatchObject({ enabled: false, lists: 2 });
    await expect(service.stats()).resolves.toBeUndefined();
    expect(store.replace).not.toHaveBeenCalled();
    expect(store.snapshot).not.toHaveBeenCalled();
  });

  it('reports a configured directory with either file missing as disabled', async () => {
    const source = new TierImportService(
      { ...discoverListsConfig(), tierListsPath: new URL('./__fixtures__/missing/', import.meta.url).pathname },
      store as unknown as TierStoreRepository,
      discover as unknown as DiscoverStoreRepository,
    );
    store.current.mockResolvedValue({ ...record, uploaded: false });
    await expect(source.status()).resolves.toMatchObject({ enabled: false });
    await expect(source.stats()).resolves.toBeUndefined();
  });

  it.each([20_000, 100_000])('imports a %i-row series CSV and only stores series referenced by tier lists', async (totalRows) => {
    store.replace.mockResolvedValue(record);

    await expect(
      service.import(
        upload([
          ['tierlists', tierlists],
          ['series', seriesCsvWithRows(totalRows)],
        ]),
      ),
    ).resolves.toMatchObject({ series: 6, lists: 2, ratings: 10 });

    expect(store.replace).toHaveBeenCalledOnce();
    expect(store.replace.mock.calls[0][0].series.map(({ id }) => id)).toEqual(['01ABC', '01DEF', '01GHI', '01JKL', '01MNO', '01PQR']);
  });

  it.each([
    [seriesCsvWithRows(100_001), 'too many rows'],
    [Buffer.from(`${series.toString().trimEnd()}\nextra,Extra Series,extra,0,,,,,,,`), 'too many columns'],
  ])('rejects a series CSV that exceeds its bounds (%#)', async (csv, message) => {
    await expect(
      service.import(
        upload([
          ['tierlists', tierlists],
          ['series', csv],
        ]),
      ),
    ).rejects.toThrow(message);
    expect(store.replace).not.toHaveBeenCalled();
  });

  it('validates both uploads and marks builds due only after replacing the tier lists', async () => {
    store.current.mockResolvedValue(record);
    store.snapshot.mockResolvedValue(parseTierData(tierlists, series));
    store.replace.mockResolvedValue(record);
    const initial = await service.stats();
    expect(initial?.lists).toHaveLength(2);
    await expect(service.import(upload([['tierlists', tierlists]]))).rejects.toThrow('one tierlists file and one series file');
    await expect(
      service.import(
        upload([
          ['tierlists', Buffer.from('bad')],
          ['series', series],
        ]),
      ),
    ).rejects.toThrow('Invalid tier lists CSV header');
    expect(store.replace).not.toHaveBeenCalled();
    expect(discover.markAllDue).not.toHaveBeenCalled();
    expect(await service.stats()).toBe(initial);
    await expect(
      service.import(
        upload([
          ['tierlists', tierlists],
          ['series', series],
        ]),
      ),
    ).resolves.toEqual({
      enabled: true,
      lists: 2,
      ratings: 10,
      series: 6,
      importedAt: record.importedAt.toISOString(),
    });
    expect(store.replace).toHaveBeenCalledExactlyOnceWith(parseTierData(tierlists, series), true);
    expect(discover.markAllDue).toHaveBeenCalledExactlyOnceWith(expect.any(Date));
    expect(store.replace.mock.invocationCallOrder[0]).toBeLessThan(discover.markAllDue.mock.invocationCallOrder[0]);
    expect(await service.stats()).not.toBe(initial);
    expect(store.snapshot).toHaveBeenCalledTimes(2);
  });
});
